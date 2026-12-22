import type {Prisma} from '../generated/prisma/client.js';
import type {AuthService,AuthContext} from '../auth/service.js';
import {requireBusiness} from '../businesses/access.js';
import {ApiError} from '../errors.js';
import {fixed,scaled} from '../operations/decimal.js';
import {productExportCsv} from './export.js';
export type InsightQuery={page:number;search?:string;state:'active'|'inactive'|'all';filter:'all'|'low'|'top';export:boolean;lang?:'ar'|'en';productIds?:string[]};
export async function productInsights(auth:AuthService,ctx:AuthContext,businessId:string,q:InsightQuery){return auth.transaction(async tx=>{
 const a=await requireBusiness(auth,tx,ctx,businessId,'catalogue.view');
 const stock=a.permissions['inventory.view']&&a.permissions['locations.view'],sales=a.permissions['sales.view']&&a.permissions['locations.view'];
 if((q.filter==='low'&&!stock)||(q.filter==='top'&&!sales))throw new ApiError(403,'FORBIDDEN','Permission required');
 const scope={businessId,...(a.permissions['locations.all']?{}:{assignments:{some:{businessId,membershipId:a.membership.id}}})};
 const locations=stock||sales?await tx.location.findMany({where:scope,select:{id:true,name:true,archivedAt:true}}):[];
 const active=locations.filter(l=>!l.archivedAt),locationIds=locations.map(l=>l.id);
 const productWhere:Prisma.ProductWhereInput={businessId,deletedAt:null,...(q.state==='all'?{}:{active:q.state==='active'}),...(q.search?{OR:[{name:{contains:q.search,mode:'insensitive' as const}},{sku:{contains:q.search,mode:'insensitive' as const}},{barcodes:{some:{value:q.search}}}]}:{})};
 const selectedIds=q.productIds && [...new Set(q.productIds)];
 if(selectedIds)productWhere.id={in:selectedIds};
 const paginated=q.filter==='all'&&!q.export;
 const total=paginated?await tx.product.count({where:productWhere}):0;
 const products=await tx.product.findMany({where:productWhere,include:{barcodes:true},orderBy:[{name:'asc'},{id:'asc'}],skip:paginated?(q.page-1)*25:0,take:paginated?25:10001});
 if(selectedIds && products.length!==selectedIds.length)throw new ApiError(404,'PRODUCT_NOT_FOUND','Selected product unavailable');
 if(products.length>10000)throw new ApiError(422,'REPORT_TOO_LARGE','Narrow the product search');
 const ids=products.map(p=>p.id);
 const balances=stock?await tx.stockBalance.findMany({where:{businessId,productId:{in:ids},locationId:{in:active.map(l=>l.id)}}}):[];
 // Aggregate in PostgreSQL so a popular product still returns one row regardless of its invoice history.
 const sold=sales&&ids.length&&locationIds.length?await tx.$queryRaw<{product_id:string;count:bigint;units:string}[]>`
   SELECT line.product_id, COUNT(DISTINCT line.sale_id) AS count, SUM(line.base_quantity)::text AS units
   FROM sale_lines AS line
   JOIN sales AS sale ON sale.business_id=line.business_id AND sale.id=line.sale_id
   WHERE line.business_id=${businessId}::uuid AND line.product_id=ANY(${ids}::uuid[])
     AND sale.status='COMPLETED' AND sale.location_id=ANY(${locationIds}::uuid[])
   GROUP BY line.product_id`:[];
 const counts=new Map(sold.map(row=>[row.product_id,row]));
 const balanceMap=new Map(balances.map(b=>[`${b.productId}:${b.locationId}`,b]));
 let rows=products.map(p=>{const {purchasePrice,sellingPrice,minimumStock,barcodes,...rest}=p;let available=0n,onHand=0n;const stockByLocation: {id:string;name:string;available:string;lowStock:boolean}[]=[];const lowLocations: {id:string;name:string;available:string}[]=[];
  if(stock)for(const location of active){const b=balanceMap.get(`${p.id}:${location.id}`),qty=b?scaled(b.onHand.toFixed(4))-scaled(b.reserved.toFixed(4)):0n;available+=qty;onHand+=b?scaled(b.onHand.toFixed(4)):0n;const entry={id:location.id,name:location.name,available:fixed(qty)};const lowStock=p.active&&qty<=scaled(minimumStock.toFixed(4));stockByLocation.push({...entry,lowStock});if(lowStock)lowLocations.push(entry);}
  return {...rest,barcodes:barcodes.map(b=>b.value),sellingPrice:sellingPrice.toFixed(4),minimumStock:minimumStock.toFixed(4),...(a.permissions['catalogue.cost']?{purchasePrice:purchasePrice.toFixed(4)}:{}),...(stock?{onHand:fixed(onHand),available:fixed(available),lowStock:lowLocations.length>0,lowLocations,stockByLocation}:{}),...(sales?{saleCount:Number(counts.get(p.id)?.count??0),unitsSold:counts.get(p.id)?.units??'0.0000'}:{})};});
 if(q.filter==='low')rows=rows.filter(p=>p.lowStock);
 if(q.filter==='top')rows=rows.filter(p=>(p.saleCount??0)>0).sort((a,b)=>(b.saleCount??0)-(a.saleCount??0)||a.sku.localeCompare(b.sku)).slice(0,10);
 if(q.export){const headers=['name','sku','unit','category','subcategory','brand','description','barcodes','active','minimumStock','sellingPrice',...(a.permissions['catalogue.cost']?['purchasePrice']:[]),...(sales?['saleCount','unitsSold']:[]),...(stock?['onHand','available','lowStock']:[])];return {filename:selectedIds?'products-selected.csv':'products.csv',csv:productExportCsv(headers,rows,q.lang)};}
 return {page:q.page,pageSize:25,total:paginated?total:rows.length,currency:a.business.baseCurrency,items:paginated?rows:rows.slice((q.page-1)*25,q.page*25)};
});}
