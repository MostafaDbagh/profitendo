import { parseCsv } from './csv.js';
import { productNameChecks } from './product-names.js';
import { baseUnits } from './references.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { encrypt, decrypt } from '../auth/crypto.js';
import { requireBusiness } from '../businesses/access.js';
import { billingState } from '../billing/entitlements.js';
import { ApiError } from '../errors.js';
import { productSchema, type ProductInput } from './contracts.js';
import { columns, parseWorkbook, importHeaderMap, importUnit, importDecimal } from './workbook.js';
type Issue={row:number;field:string;code:string};
type Parsed={row:number;product:ProductInput};
async function access(auth:AuthService,tx:Tx,ctx:AuthContext,businessId:string){
  const result=await requireBusiness(auth,tx,ctx,businessId,'catalogue.create');
  if(!result.permissions['catalogue.cost'])throw new ApiError(403,'FORBIDDEN','Purchase-cost permission is required');
  return result;
}
async function requireSubscription(tx:Tx,businessId:string){
  if(!(await billingState(tx,businessId)).active)throw new ApiError(402,'SUBSCRIPTION_REQUIRED','An active subscription is required');
}
async function referenceSets(tx: Tx, businessId: string) {
  const definitions = await tx.catalogueReference.findMany({
    where: { businessId }, select: { kind: true, code: true, name: true, active: true },
  });
  return {
    units: new Set([...baseUnits, ...definitions.filter(r => r.kind === 'UNIT' && r.active).map(r => r.code)]),
    retiredCategories: new Set(definitions.filter(r => r.kind === 'CATEGORY' && !r.active).map(r => r.name)),
  };
}

// A single bound payload avoids building thousands of SQL parameters while the
// import is locked. The tenant's unique indexes also catch identifiers taken
// since preview. Throwing on any skipped row rolls back all three inserts.
async function insertProducts(tx: Tx, businessId: string, userId: string, importId: string, rows: Parsed[]) {
  const { units, retiredCategories } = await referenceSets(tx, businessId);
  const products = rows.map(({ product }) => {
    if (!units.has(product.unit)) throw new ApiError(422, 'UNIT_UNAVAILABLE', 'Choose an active unit');
    if (retiredCategories.has(product.category)) throw new ApiError(422, 'CATEGORY_UNAVAILABLE', 'Choose an active category');
    return { ...product, id: randomUUID() };
  });
  const conflict = () => new ApiError(409, 'IMPORT_CONFLICT', 'Catalogue changed; preview again');
  const checks = await productNameChecks(tx, businessId, products.map(p => p.name));
  const keys = new Set([...checks.values()].map(check => check.key));
  if (keys.size !== products.length || [...checks.values()].some(check => check.taken)) throw conflict();
  const inserted = await tx.$executeRaw`
    INSERT INTO products (id, business_id, sku, name, category, subcategory, brand, description, unit,
                           purchase_price, selling_price, minimum_stock, active)
    SELECT id, ${businessId}::uuid, sku, name, category, subcategory, brand, description, unit,
           "purchasePrice", "sellingPrice", "minimumStock", active
    FROM jsonb_to_recordset(${JSON.stringify(products)}::jsonb)
      AS p(id uuid, sku text, name text, category text, subcategory text, brand text, description text,
           unit text, "purchasePrice" numeric, "sellingPrice" numeric, "minimumStock" numeric, active boolean)
    ON CONFLICT (business_id, sku) DO NOTHING`;
  if (inserted !== rows.length) throw conflict();
  const barcodes = products.flatMap(p => p.barcodes.map(value => ({ id: p.id, value })));
  if (barcodes.length) {
    const saved = await tx.$executeRaw`
      INSERT INTO product_barcodes (id, business_id, product_id, value)
      SELECT gen_random_uuid(), ${businessId}::uuid, id, value
      FROM jsonb_to_recordset(${JSON.stringify(barcodes)}::jsonb) AS b(id uuid, value text)
      ON CONFLICT (business_id, value) DO NOTHING`;
    if (saved !== barcodes.length) throw conflict();
  }
  const audit = products.map(({ id, sku }) => ({ id, sku }));
  await tx.$executeRaw`
    INSERT INTO auth_audit (id, user_id, business_id, action, target_id, changes)
    SELECT gen_random_uuid(), ${userId}::uuid, ${businessId}::uuid, 'product.created', id,
           jsonb_build_object('sku', sku, 'importId', ${importId}::text)
    FROM jsonb_to_recordset(${JSON.stringify(audit)}::jsonb) AS a(id text, sku text)`;
}
export class ProductImportService {
  constructor(readonly auth:AuthService){}
  authorize(ctx:AuthContext,businessId:string){return this.auth.transaction(tx=>access(this.auth,tx,ctx,businessId));}
  async discard(ctx:AuthContext,businessId:string,id:string){
    await this.auth.transaction(async tx=>{await access(this.auth,tx,ctx,businessId);await tx.productImport.updateMany({where:{id,businessId,actorId:ctx.user.id,status:'PREVIEW'},data:{status:'EXPIRED',payload:''}});});
    return {ok:true};
  }
  async preview(ctx:AuthContext,businessId:string,base64:string,format:'xlsx'|'csv'='xlsx',duplicateMode:'review'|'skip'|'keep'='review'){
    await this.auth.transaction(async tx=>{
      await access(this.auth,tx,ctx,businessId);
      await requireSubscription(tx,businessId);
    });
    const buffer=Buffer.from(base64,'base64');
    const source=format==='csv'?parseCsv(buffer):await parseWorkbook(buffer);
    const headerMap=source[0] && importHeaderMap(source[0].values);
    if(!source[0] || source[0].invalid || !headerMap)throw new ApiError(422,'IMPORT_HEADERS','Use the provided template headers');
    let skipped=0;
    const rows:Parsed[]=[],issues:Issue[]=[];
    for(const item of source.slice(1)){
      if(item.invalid){issues.push({row:item.row,field:'row',code:'PLAIN_VALUES_REQUIRED'});continue;}
      const incoming=Object.fromEntries(headerMap.map((column,i)=>[column,item.values[i]??'']));
      const record=Object.fromEntries(columns.map(column=>[column,incoming[column]??'']));
      if(record.sku==='')record.sku=`PRD-${randomUUID().toUpperCase()}`;
      record.unit=importUnit(record.unit??'');
      if(typeof record.active==='string')record.active=record.active.toLowerCase();
      if(['نعم','yes'].includes(String(record.active)))record.active='true';
      if(['لا','no'].includes(String(record.active)))record.active='false';
      if(typeof record.sku!=='string'||typeof record.barcodes!=='string'){issues.push({row:item.row,field:'sku/barcodes',code:'TEXT_REQUIRED'});continue;}
      for(const field of ['purchasePrice','sellingPrice','minimumStock'])record[field]=importDecimal(record[field]??'');
      const parsed=productSchema.safeParse({...record,sellingPrice:record.sellingPrice||'0',minimumStock:record.minimumStock||'0',active:record.active===''?true:record.active==='true'?true:record.active==='false'?false:record.active,barcodes:String(record.barcodes).split(/\r?\n/).map(v=>v.trim()).filter(Boolean)});
      if(!parsed.success){for(const issue of parsed.error.issues)issues.push({row:item.row,field:String(issue.path[0]??'row'),code:'INVALID_VALUE'});}
      else rows.push({row:item.row,product:parsed.data});
    }
    if(source.length<2)throw new ApiError(422,'IMPORT_EMPTY','The workbook has no product rows');
    return this.auth.transaction(async tx=>{
      const {business}=await access(this.auth,tx,ctx,businessId);
      await requireSubscription(tx,businessId);
      const identifierIssues:Issue[]=[];
      const duplicates:{row:number;name:string;sku:string;fields:string[];action:string}[]=[];
      const checks=await productNameChecks(tx,businessId,rows.map(r=>r.product.name));
      const names=new Set<string>();
      const catalogue=await tx.product.findMany({where:{businessId,sku:{in:rows.map(r=>r.product.sku)}},select:{sku:true}});
      const selected:Parsed[]=[];
      // Only accepted rows reserve identifiers; excluded rows cannot suppress later valid rows.
      const usedSkus=new Set(catalogue.map(p=>p.sku));
      const usedBarcodes=new Set((await tx.productBarcode.findMany({where:{businessId,value:{in:rows.flatMap(entry=>entry.product.barcodes)}},select:{value:true}})).map(p=>p.value));
      for(const entry of rows){
        const {product,row}=entry;
        const fields:string[]=[];
        if(usedSkus.has(product.sku))fields.push('sku');
        if(product.barcodes.some(value=>usedBarcodes.has(value)))fields.push('barcodes');
        const check=checks.get(product.name)!;
        if(check.taken||names.has(check.key))fields.push('name');
        for(const field of fields.filter(field=>field!=='name'))identifierIssues.push({row,field,code:'IDENTIFIER_EXISTS'});
        if(fields.length){
          duplicates.push({row,name:product.name,sku:product.sku,fields,action:duplicateMode});
          if(duplicateMode==='skip'){skipped++;continue;}
          if(fields.includes('name'))issues.push({row,field:'name',code:'PRODUCT_NAME_EXISTS'});
          if(duplicateMode==='keep'){
            if(fields.includes('sku'))product.sku=`PRD-${randomUUID().toUpperCase()}`;
            product.barcodes=product.barcodes.filter(value=>!usedBarcodes.has(value));
          }
        }
        selected.push(entry);usedSkus.add(product.sku);product.barcodes.forEach(value=>usedBarcodes.add(value));names.add(check.key);
      }
      rows.splice(0,rows.length,...selected);
      const allIssues=[...issues,...(duplicateMode==='review'?identifierIssues:[])];
      const {units,retiredCategories}=await referenceSets(tx,businessId);
      for(const row of rows){
        if(!units.has(row.product.unit))allIssues.push({row:row.row,field:'unit',code:'INVALID_VALUE'});
        if(retiredCategories.has(row.product.category))allIssues.push({row:row.row,field:'category',code:'INVALID_VALUE'});
      }
      if(!rows.length&&!allIssues.length)return {id:null,currency:business.baseCurrency,total:0,skipped,duplicates,issues:[],rows:[]};
      if(allIssues.length)return {id:null,currency:business.baseCurrency,total:source.length-1,skipped,duplicates,issues:allIssues,rows};
      await tx.productImport.updateMany({where:{businessId,actorId:ctx.user.id,status:'PREVIEW',expiresAt:{lte:new Date()}},data:{payload:'',status:'EXPIRED'}});
      if(await tx.productImport.count({where:{businessId,actorId:ctx.user.id,status:'PREVIEW'}})>=5)throw new ApiError(429,'IMPORT_PREVIEW_LIMIT','Finish an existing preview or wait for it to expire');
      const id=randomUUID(),expiresAt=new Date(Date.now()+30*60000);
      await tx.productImport.create({data:{id,businessId,actorId:ctx.user.id,currency:business.baseCurrency,rowCount:rows.length,expiresAt,payload:encrypt(this.auth.settings.key,JSON.stringify(rows),`product-import:${id}`)}});
      return {id,currency:business.baseCurrency,total:rows.length,skipped,duplicates,issues,rows,expiresAt};
    });
  }
  async commit(ctx:AuthContext,businessId:string,id:string){
    try{return await this.auth.transaction(async tx=>{
      const {business}=await access(this.auth,tx,ctx,businessId);
      await tx.$queryRaw`SELECT id FROM product_imports WHERE id=${id}::uuid AND business_id=${businessId}::uuid AND actor_id=${ctx.user.id}::uuid FOR UPDATE`;
      const batch=await tx.productImport.findFirst({where:{id,businessId,actorId:ctx.user.id}});
      if(!batch)throw new ApiError(404,'NOT_FOUND','Import not found');
      if(batch.status==='COMPLETED')return {id,count:batch.rowCount,completedAt:batch.completedAt};
      if(batch.status!=='PREVIEW'||batch.expiresAt<=new Date())throw new ApiError(409,'IMPORT_EXPIRED','Upload the workbook again');
      if(batch.currency!==business.baseCurrency)throw new ApiError(409,'IMPORT_CURRENCY_CHANGED','Business currency changed; preview again');
      await requireSubscription(tx,businessId);
      const rows=z.array(z.object({row:z.number().int(),product:productSchema})).min(1).max(500).parse(JSON.parse(decrypt(this.auth.settings.key,batch.payload,`product-import:${id}`)));
      await insertProducts(tx,businessId,ctx.user.id,id,rows);
      if(!business.currencyLockedAt)await tx.business.update({where:{id:businessId},data:{currencyLockedAt:new Date(),revision:{increment:1}}});
      const completedAt=new Date();await tx.productImport.update({where:{id},data:{status:'COMPLETED',completedAt,payload:''}});
      await tx.authAudit.create({data:{userId:ctx.user.id,businessId,action:'products.imported',targetId:id,changes:{count:rows.length}}});
      return {id,count:rows.length,completedAt};
    });}catch(error){
      // A name may have been claimed after preview, including previews made before the name guard.
      const e=error as {code?:string;meta?:{code?:string;driverAdapterError?:{cause?:{originalCode?:string}}}};
      if(e.code==='P2002'||(e.code==='P2010'&&(e.meta?.code==='23505'||e.meta?.driverAdapterError?.cause?.originalCode==='23505')))throw new ApiError(409,'IMPORT_CONFLICT','Catalogue changed; preview again');
      throw error;
    }
  }
}
