import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {AuthContext,AuthService} from '../auth/service.js';
import {requireBusiness} from '../businesses/access.js';
import {billingState} from '../billing/entitlements.js';
import {ApiError} from '../errors.js';
import {barcode,productSchema,type ImportMatchKey} from './contracts.js';
import {baseUnits} from './references.js';
import {importCandidates,ReceiptMatchIndex} from './receipt-matches.js';
import {present as presentProduct} from './service.js';
import {productNameChecks} from './product-names.js';

const itemSchema=productSchema.pick({name:true,sku:true,unit:true,purchasePrice:true,sellingPrice:true})
 .extend({sku:productSchema.shape.sku.optional(),barcode:barcode.optional()}).strict();
export const receiptProductsSchema=z.object({items:z.array(z.unknown()).min(1).max(100)}).strict();
type Item=z.infer<typeof itemSchema>;

function identifiers(item:Item):ImportMatchKey[]{
 const keys:ImportMatchKey[]=[];
 // Creation must also catch a proposed SKU already used as another product’s barcode.
 if(item.sku)keys.push({kind:'barcode',value:item.sku});
 if(item.barcode)keys.push({kind:'barcode',value:item.barcode});
 if(!keys.length)keys.push({kind:'name',value:item.name});
 return keys;
}

export async function addReceiptProducts(auth:AuthService,ctx:AuthContext,businessId:string,items:unknown[]){
 const parsed=items.map(item=>itemSchema.safeParse(item));
 const valid=parsed.flatMap(r=>r.success?[r.data]:[]);
 const write=()=>auth.transaction(async tx=>{
  const access=await requireBusiness(auth,tx,ctx,businessId,'catalogue.create');
  if(!access.permissions['catalogue.view']||!access.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Catalogue view and cost access required');
  if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','Active subscription required');
  // Re-resolve in the same transaction as creation, including rows created
  // earlier in this file. Replaying a committed batch finds those products.
  await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
  const found=await importCandidates(tx,businessId,valid.flatMap(identifiers));
  const checks=await productNameChecks(tx,businessId,valid.map(item=>item.name));
  const newNames=new Set<string>();
  const index=new ReceiptMatchIndex(found);
  const known=new Map(found.map(p=>[p.id,{sku:p.sku,active:p.active}]));
  const custom=valid.map(p=>p.unit).filter(u=>!baseUnits.includes(u));
  const references=custom.length?await tx.catalogueReference.findMany({where:{businessId,kind:'UNIT',active:true,code:{in:custom}},select:{code:true}}):[];
  const units=new Set([...baseUnits,...references.map(r=>r.code)]);
  const inserts=[];
  const results:{id?:string;created?:boolean;error?:string}[]=[];
  for(const row of parsed){
   if(!row.success){results.push({error:'CREATE_DETAILS'});continue;}
   const item=row.data,ids=new Set(identifiers(item).flatMap(key=>[...index.find(key)]));
   if(ids.size){
    const id=ids.values().next().value!,product=known.get(id)!;
    if(ids.size>1||(item.sku&&item.sku!==product.sku))results.push({error:'AMBIGUOUS'});
    else if(!product.active)results.push({error:'PRODUCT_INACTIVE'});
    else results.push({id});
    continue;
   }
   if(!units.has(item.unit)){results.push({error:'UNIT'});continue;}
   const check=checks.get(item.name)!;
   if(check.taken||newNames.has(check.key)){results.push({error:'PRODUCT_NAME_EXISTS'});continue;}
   newNames.add(check.key);
   const id=randomUUID(),sku=item.sku??'PRD-'+randomUUID().toUpperCase();
   const {barcode,...fields}=item;
   const record={...fields,businessId,id,sku,active:true};
   inserts.push({record,barcode});
   known.set(id,record);index.add({...record,barcodes:barcode?[{value:barcode}]:[]});
   results.push({id,created:true});
  }
  if(inserts.length){
   await tx.product.createMany({data:inserts.map(i=>i.record)});
   const barcodes=inserts.flatMap(i=>i.barcode?[{businessId,productId:i.record.id,value:i.barcode}]:[]);
   if(barcodes.length)await tx.productBarcode.createMany({data:barcodes});
   if(!access.business.currencyLockedAt)await tx.business.update({where:{id:businessId},data:{currencyLockedAt:new Date(),revision:{increment:1}}});
   await tx.authAudit.createMany({data:inserts.map(({record})=>({businessId,userId:ctx.user.id,action:'product.created',targetId:record.id,changes:{sku:record.sku}}))});
  }
  const saved=inserts.length?await tx.product.findMany({where:{businessId,id:{in:inserts.map(i=>i.record.id)}},include:{barcodes:true}}):[];
  const products=new Map([...found,...saved].map(p=>[p.id,presentProduct(p,true)]));
  return {results:results.map(r=>r.id?{product:products.get(r.id)!,created:Boolean(r.created)}:{error:r.error})};
 });
 // A concurrent single-product creation may win the unique index race.
 try{return await write();}catch(error){if((error as {code?:string}).code!=='P2002')throw error;return write();}
}
