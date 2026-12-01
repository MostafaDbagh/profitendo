import { createHash, randomUUID } from 'node:crypto';
import { validateReferences } from './references.js';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { requireBusiness } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import type { ImportMatchKey, ProductInput, ProductPatch } from './contracts.js';
import type { Prisma } from '../generated/prisma/client.js';
type Row=Prisma.ProductGetPayload<{include:{barcodes:true}}>;
const conflict=()=>new ApiError(409,'REVISION_CONFLICT','Reload before saving');
function present(row:Row,cost:boolean){
  const {purchasePrice,sellingPrice,minimumStock,barcodes,...rest}=row;
  return {...rest,sellingPrice:sellingPrice.toFixed(4),minimumStock:minimumStock.toFixed(4),
    ...(cost?{purchasePrice:purchasePrice.toFixed(4)}:{}),barcodes:barcodes.map(b=>b.value).sort()};
}
function unique(error:unknown):never {
  if((error as {code?:string}).code==='P2002')throw new ApiError(409,'PRODUCT_IDENTIFIER_EXISTS','SKU or barcode already belongs to a product in this business');
  throw error;
}
export class CatalogueService {
  constructor(readonly auth:AuthService){}
  async list(ctx:AuthContext,businessId:string,query:{page:number;search?:string;state:'active'|'inactive'|'all'}){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const where:Prisma.ProductWhereInput={businessId,...(query.state==='all'?{}:{active:query.state==='active'}),
        ...(query.search?{OR:[{name:{contains:query.search,mode:'insensitive'}},{sku:{contains:query.search,mode:'insensitive'}},{barcodes:{some:{value:query.search}}}]}:{})};
      const items=await tx.product.findMany({where,skip:(query.page-1)*25,take:25,orderBy:[{name:'asc'},{id:'asc'}],include:{barcodes:true}});
      return {page:query.page,pageSize:25,total:await tx.product.count({where}),currency:access.business.baseCurrency,items:items.map(row=>present(row,access.permissions['catalogue.cost']))};
    });
  }
  async importMatches(ctx:AuthContext,businessId:string,keys:ImportMatchKey[]){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const values=(kind:ImportMatchKey['kind'])=>keys.filter(key=>key.kind===kind).map(key=>key.value);
      const codes=values('barcode');
      const rows=await tx.product.findMany({where:{businessId,OR:[
        {id:{in:values('id')}},
        {sku:{in:[...values('sku'),...codes].map(code=>code.toUpperCase())}},
        {active:true,name:{in:values('name'),mode:'insensitive'}},
        {barcodes:{some:{value:{in:codes}}}},
      ]},include:{barcodes:true}});
      const matches=keys.map(({kind,value})=>{
        const found=rows.filter(row=>{
          if(kind==='id')return row.id===value;
          if(kind==='name')return row.active&&row.name.toLowerCase()===value.toLowerCase();
          return row.sku===value.toUpperCase()||(kind==='barcode'&&row.barcodes.some(b=>b.value===value));
        });
        if(found.length>1)return {ambiguous:true};
        const row=found[0];
        return {product:row?.active?present(row,access.permissions['catalogue.cost']):null};
      });
      return {matches};
    });
  }
  async get(ctx:AuthContext,businessId:string,selector:{id:string}|{barcode:string}){
    return this.auth.transaction(async tx=>{
      const access=await requireBusiness(this.auth,tx,ctx,businessId,'catalogue.view');
      const matches=await tx.product.findMany({where:{businessId,...('id' in selector?{id:selector.id}:{OR:[{barcodes:{some:{value:selector.barcode}}},{sku:selector.barcode.toUpperCase()}]})},include:{barcodes:true},take:2});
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
      await validateReferences(tx,businessId,{category:input.category},current.category);
      const {revision,barcodes,...data}=input;
      const changed=await tx.product.updateMany({where:{id,businessId,revision},data:{...data,revision:{increment:1}}});if(!changed.count)throw conflict();
      if(barcodes!==undefined){await tx.productBarcode.deleteMany({where:{businessId,productId:id}});await tx.productBarcode.createMany({data:barcodes.map(value=>({businessId,productId:id,value}))});}
      // The general business audit must not leak confidential price values.
      await tx.authAudit.create({data:{userId:ctx.user.id,businessId,action:'product.updated',targetId:id,changes:{fields:Object.keys(input).filter(key=>key!=='revision')}}});
      return present(await tx.product.findUniqueOrThrow({where:{id},include:{barcodes:true}}),access.permissions['catalogue.cost']);
    });}catch(error){return unique(error);}
  }
}
