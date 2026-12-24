import { duplicateName } from './product-names.js';
import { revalueProduct } from '../operations/valuation.js';
import { pageTotal, productFilter } from './product-search.js';
import { createHash, randomUUID } from 'node:crypto';
import { ReceiptMatchIndex, importCandidates } from './receipt-matches.js';
import { validateReferences } from './references.js';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { WorkflowService } from '../workflows/service.js';
import { billingState, requirePlanFeature } from '../billing/entitlements.js';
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
  if(duplicateName(error))throw new ApiError(409,'PRODUCT_NAME_EXISTS','This product name is already in use');
  if((error as {code?:string}).code==='P2002')throw new ApiError(409,'PRODUCT_IDENTIFIER_EXISTS','SKU or barcode already belongs to a product in this business');
  throw error;
}

export class CatalogueService {
  constructor(readonly auth:AuthService){}
  async list(ctx:AuthContext,businessId:string,query:{page:number;search?:string;state:'active'|'inactive'|'all'|'deleted'}){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const filter=await productFilter(tx,businessId,query);
      const deleted=query.state==='deleted';
      const where={...filter,deletedAt:deleted?{not:null}:null,
        ...(query.state==='all'||deleted?{}:{active:query.state==='active'})};
      const items=await tx.product.findMany({where,skip:(query.page-1)*25,take:25,
        orderBy:[deleted?{deletedAt:'desc'}:{name:'asc'},{id:'asc'}],include:{barcodes:true}});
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
      const matches=await tx.product.findMany({where:{...where,deletedAt:null},include:{barcodes:true},take:2});
      if(matches.length>1)throw new ApiError(409,'PRODUCT_CODE_AMBIGUOUS','This code matches multiple products. Select the product from the list.');
      const row=matches[0];
      if(!row)throw new ApiError(404,'PRODUCT_NOT_FOUND','Product not found');
      // Scanner lookup must distinguish an inactive item from an unknown barcode.
      if('barcode' in selector && !row.active)throw new ApiError(409,'PRODUCT_INACTIVE','This product is inactive');
      return {currency:access.business.baseCurrency,product:present(row,access.permissions['catalogue.cost'])};
    });
  }
  async create(ctx:AuthContext,businessId:string,input:Omit<ProductInput,'sku'> & {
    sku?:string;clientKey?:string;openingStock?:{locationId:string;quantity:string;confirm:true}
  }){
    const {clientKey, ...payload} = input;
    const {openingStock,...product} = payload;
    const requestHash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    async function replay(tx:Tx) {
      if (!clientKey) return null;
      const prior = await tx.productCreateRequest.findUnique({
        where:{businessId_clientKey:{businessId,clientKey}},include:{product:{include:{barcodes:true}}},
      });
      if (!prior) return null;
      if (prior.requestHash !== requestHash) throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Product creation key was already used with different details');
      if(prior.product.deletedAt)throw new ApiError(409,'PRODUCT_DELETED','Product deleted');
      return present(prior.product,true);
    }
    const authorize = async (tx:Tx) => {
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.create');
      if(!access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Purchase-cost permission is required');
      if(openingStock){
        if(!access.permissions['migration.manage'])throw new ApiError(403,'FORBIDDEN','Opening stock permission required');
        requireOwnerPin(access);
        await requirePlanFeature(tx,businessId,'growth');
      }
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
      if(openingStock){
        // Roll the product back as well if stock, valuation or journal posting fails.
        const workflow=new WorkflowService(this.auth);
        const draft=await workflow.createInTransaction(tx,ctx,businessId,{
          kind:'OPENING',clientKey:randomUUID(),locationId:openingStock.locationId,
          reason:'Opening stock',lines:[{productId:created.id,unit:created.unit,quantity:openingStock.quantity,condition:'RESTOCK'}],
        });
        await workflow.transitionInTransaction(tx,ctx,businessId,draft.id,{revision:draft.revision,action:'confirm'});
      }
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
      const current=await tx.product.findFirst({where:{id,businessId,deletedAt:null}});
      if(!current)throw new ApiError(404,'PRODUCT_NOT_FOUND','Product not found');
      if(input.active===false&&current.active&&!access.permissions['catalogue.delete'])throw new ApiError(403,'FORBIDDEN','Deactivation permission required');
      if(current.revision!==input.revision)throw conflict();
      // The catalogue price is shared even when a user edits just one location.
      // The inventory pencil sends only purchasePrice and revision. A discounted
      // receipt can leave the carrying cost below the unchanged catalogue price.
      // Saving the full product form with an unchanged quote must preserve that pool.
      const costOnly = input.purchasePrice !== undefined &&
        Object.keys(input).every(key => key === 'revision' || key === 'purchasePrice');
      const changingCost = input.purchasePrice !== undefined &&
        (!current.purchasePrice.equals(input.purchasePrice) || (costOnly && !access.business.fifoStartedAt));
      if(changingCost){
        if(!access.permissions['locations.all']||!access.permissions['inventory.revalue'])
          throw new ApiError(403,'FORBIDDEN','All-location revaluation permission required');
        requireOwnerPin(access);
        if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','Active subscription required');
      }
      if(input.active && !current.active){
        if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','An active subscription is required to reactivate products');
        // A legacy duplicate must not reappear alongside a current product,
        // even when the reactivation request does not include a name change.
        const matches=await tx.$queryRaw<{id:string}[]>`
          SELECT id FROM products WHERE business_id=${businessId}::uuid AND active
            AND product_name_key(name)=product_name_key(${input.name??current.name}) LIMIT 1`;
        if(matches.length)throw new ApiError(409,'PRODUCT_NAME_EXISTS','This product name is already in use');
      }
      const newUnit=input.unit!==current.unit?input.unit:undefined;
      await validateReferences(tx,businessId,{category:input.category,unit:newUnit},current.category);
      // Unit corrections only relabel the catalogue item. Keep quantities, pack factors and document snapshots intact.
      const {revision,barcodes,...data}=input;
      const changed=await tx.product.updateMany({where:{id,businessId,revision,deletedAt:null},data:{...data,revision:{increment:1}}});if(!changed.count)throw conflict();
      if(changingCost && input.purchasePrice!==undefined && !access.business.fifoStartedAt){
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
