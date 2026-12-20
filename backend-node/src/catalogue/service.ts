import { revalueProduct } from '../operations/valuation.js';
import { pageTotal, productFilter } from './product-search.js';
import { createHash, randomUUID } from 'node:crypto';
import { ReceiptMatchIndex, importCandidates } from './receipt-matches.js';
import { validateReferences } from './references.js';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { requireBusiness } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import type { ImportMatchKey, ProductInput, ProductPatch } from './contracts.js';
import type { Prisma } from '../generated/prisma/client.js';
type Row=Prisma.ProductGetPayload<{include:{barcodes:true}}>;
const conflict=()=>new ApiError(409,'REVISION_CONFLICT','Reload before saving');
export function present(row:Row,cost:boolean){
  const {purchasePrice,sellingPrice,minimumStock,barcodes,...rest}=row;
  return {...rest,sellingPrice:sellingPrice.toFixed(4),minimumStock:minimumStock.toFixed(4),
    ...(cost?{purchasePrice:purchasePrice.toFixed(4)}:{}),barcodes:barcodes.map(b=>b.value).sort()};
}
function unique(error:unknown):never {
  if((error as {code?:string}).code==='P2002')throw new ApiError(409,'PRODUCT_IDENTIFIER_EXISTS','SKU or barcode already belongs to a product in this business');
  throw error;
}

// Check only actual unit changes, in the same serializable transaction as the edit.
// Even a zero balance can have history. Drafts and retired packs retain quantities.
async function requireUnusedUnit(tx:Tx, businessId:string, productId:string) {
  const [row] = await tx.$queryRaw<{used:boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM stock_balances WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM stock_movements WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM fifo_layers WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM product_packs WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM purchase_lines WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM sale_lines WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM transfer_lines WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM adjustment_lines WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid)
        OR EXISTS (SELECT 1 FROM loyalty_rewards WHERE business_id=${businessId}::uuid AND product_id=${productId}::uuid AND NOT voided)
        OR EXISTS (SELECT 1 FROM migration_previews WHERE business_id=${businessId}::uuid
                   AND completed_id IS NULL AND expires_at > now()
                   AND payload->'lines' @> ${JSON.stringify([{productId}])}::jsonb) AS used`;
  if(row!.used)throw new ApiError(409,'PRODUCT_UNIT_IN_USE','This product already has quantities recorded in its current unit');
}

export class CatalogueService {
  constructor(readonly auth:AuthService){}
  async list(ctx:AuthContext,businessId:string,query:{page:number;search?:string;state:'active'|'inactive'|'all'}){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const filter=await productFilter(tx,businessId,query);
      const where=query.state==='all'?filter:{...filter,active:query.state==='active'};
      const items=await tx.product.findMany({where,skip:(query.page-1)*25,take:25,orderBy:[{name:'asc'},{id:'asc'}],include:{barcodes:true}});
      return {page:query.page,pageSize:25,total:await pageTotal(query.page,items.length,()=>tx.product.count({where})),currency:access.business.baseCurrency,items:items.map(row=>present(row,access.permissions['catalogue.cost']))};
    });
  }
  async importMatches(ctx:AuthContext,businessId:string,keys:ImportMatchKey[]){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const rows=await importCandidates(tx,businessId,keys);
      const byId=new Map(rows.map(row=>[row.id,row])),index=new ReceiptMatchIndex(rows);
      const matches=keys.map(key=>{
        const ids=index.find(key);
        if(ids.size>1)return {ambiguous:true};
        const [id]=ids;
        const row=id?byId.get(id):undefined;
        return {product:row?.active?present(row,access.permissions['catalogue.cost']):null};
      });
      return {matches};
    });
  }
  async get(ctx:AuthContext,businessId:string,selector:{id:string}|{barcode:string}){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const where='id' in selector?{businessId,id:selector.id}:await productFilter(tx,businessId,selector);
      const matches=await tx.product.findMany({where,include:{barcodes:true},take:2});
      if(matches.length>1)throw new ApiError(409,'PRODUCT_CODE_AMBIGUOUS','This code matches multiple products. Select the product from the list.');
      const row=matches[0];
      if(!row)throw new ApiError(404,'PRODUCT_NOT_FOUND','Product not found');
      // Scanner lookup must distinguish an inactive item from an unknown barcode.
      if('barcode' in selector && !row.active)throw new ApiError(409,'PRODUCT_INACTIVE','This product is inactive');
      return {currency:access.business.baseCurrency,product:present(row,access.permissions['catalogue.cost'])};
    });
  }
  async create(ctx:AuthContext,businessId:string,input:Omit<ProductInput,'sku'> & {sku?:string;clientKey?:string}){
    const {clientKey, ...product} = input;
    const requestHash = createHash('sha256').update(JSON.stringify(product)).digest('hex');
    async function replay(tx:Tx) {
      if (!clientKey) return null;
      const prior = await tx.productCreateRequest.findUnique({
        where:{businessId_clientKey:{businessId,clientKey}},include:{product:{include:{barcodes:true}}},
      });
      if (!prior) return null;
      if (prior.requestHash !== requestHash) throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Product creation key was already used with different details');
      return present(prior.product,true);
    }
    const authorize = async (tx:Tx) => {
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.create');
      if(!access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Purchase-cost permission is required');
      return access;
    };
    try{return await this.auth.transaction(async tx=>{
      const access=await authorize(tx);
      const prior=await replay(tx);
      if(prior)return prior;
      if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','An active subscription is required to add products');
      await validateReferences(tx,businessId,input);
      const {barcodes,...data}=product;
      const created=await tx.product.create({data:{businessId,...data,sku:product.sku ?? `PRD-${randomUUID().toUpperCase()}`}});
      if(clientKey)await tx.productCreateRequest.create({data:{businessId,clientKey,requestHash,productId:created.id}});
      await tx.productBarcode.createMany({data:barcodes.map(value=>({businessId,productId:created.id,value}))});
      const row=await tx.product.findUniqueOrThrow({where:{id:created.id},include:{barcodes:true}});
      // A base-currency change would silently relabel saved price amounts.
      if(!access.business.currencyLockedAt)await tx.business.update({where:{id:businessId},data:{currencyLockedAt:new Date(),revision:{increment:1}}});
      await tx.authAudit.create({data:{userId:ctx.user.id,businessId,action:'product.created',targetId:row.id,changes:{sku:row.sku}}});
      return present(row,true);
    });}catch(error){
      // A concurrent request may have committed after our serializable snapshot.
      if(clientKey && (error as {code?:string}).code === 'P2002'){
        const prior=await this.auth.transaction(async tx=>{await authorize(tx);return replay(tx);});
        if(prior)return prior;
      }
      return unique(error);
    }
  }
  async update(ctx:AuthContext,businessId:string,id:string,input:ProductPatch){
    try{return await this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.edit');
      if(input.purchasePrice!==undefined && !access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Purchase-cost permission is required');
      const current=await tx.product.findFirst({where:{id,businessId}});
      if(!current)throw new ApiError(404,'PRODUCT_NOT_FOUND','Product not found');
      if(input.active===false&&current.active&&!access.permissions['catalogue.delete'])throw new ApiError(403,'FORBIDDEN','Deactivation permission required');
      if(current.revision!==input.revision)throw conflict();
      if(input.active && !current.active && !(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','An active subscription is required to reactivate products');
      const newUnit=input.unit!==current.unit?input.unit:undefined;
      await validateReferences(tx,businessId,{category:input.category,unit:newUnit},current.category);
      if(newUnit)await requireUnusedUnit(tx,businessId,current.id);
      const {revision,barcodes,...data}=input;
      const changed=await tx.product.updateMany({where:{id,businessId,revision},data:{...data,revision:{increment:1}}});if(!changed.count)throw conflict();
      if(input.purchasePrice!==undefined && !current.purchasePrice.equals(input.purchasePrice) && !access.business.fifoStartedAt){
        if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','Active subscription required');
        await revalueProduct(tx,{businessId,actorId:ctx.user.id,productId:id,sku:current.sku,currency:access.business.baseCurrency,
          oldPrice:current.purchasePrice.toFixed(4),newPrice:input.purchasePrice});
      }
      if(barcodes!==undefined){await tx.productBarcode.deleteMany({where:{businessId,productId:id}});await tx.productBarcode.createMany({data:barcodes.map(value=>({businessId,productId:id,value}))});}
      // The general business audit must not leak confidential price values.
      await tx.authAudit.create({data:{userId:ctx.user.id,businessId,action:'product.updated',targetId:id,changes:{
        fields:Object.keys(input).filter(key=>key!=='revision'),
        ...(newUnit?{unit:{from:current.unit,to:newUnit}}:{}),
      }}});
      return present(await tx.product.findUniqueOrThrow({where:{id},include:{barcodes:true}}),access.permissions['catalogue.cost']);
    });}catch(error){return unique(error);}
  }
}
