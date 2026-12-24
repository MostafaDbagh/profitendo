import { pageTotal, productFilter } from '../catalogue/product-search.js';
import { receiptAliases } from './purchase-reference.js';
import {addLayers,takeLayers,costOf,fifoLayerData,type CostSlice} from './fifo.js';
import { catalogueValue, catalogueChange, withdrawalCost } from './valuation.js';
import {checked,currencyDigits,roundedLineValue} from '../sales/money.js';
import {Prisma} from '../generated/prisma/client.js';
import { randomUUID } from 'node:crypto';
import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import { requireLocation } from '../locations/access.js';
import { ApiError } from '../errors.js';
import { fixed, quantity, scaled } from './decimal.js';
// Internal posting primitive: callers must authorize every location inside the same
// serializable transaction. No public endpoint accepts arbitrary stock mutations.
export async function postStock(tx:Tx,input:{businessId:string;locationId:string;productId:string;delta:string;type:string;sourceId:string;sourceLineId:string;receiptLineId?:string;reference:string;actorId:string;notes:string;unitCost?:string;layers?:CostSlice[]}){
 if(!/^-?(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(input.delta)||scaled(input.delta)===0n)throw new ApiError(422,'INVALID_QUANTITY','Invalid stock quantity');
 const {delta,unitCost,layers:providedLayers,receiptLineId,...data}=input;
 await tx.$queryRaw`SELECT id FROM businesses WHERE id=${input.businessId}::uuid FOR UPDATE`;
 const prior=await tx.stockMovement.findUnique({where:{businessId_type_sourceLineId:{businessId:input.businessId,type:input.type,sourceLineId:input.sourceLineId}}});
 if(prior){
  if(prior.locationId!==input.locationId||prior.productId!==input.productId||prior.sourceId!==input.sourceId||scaled(prior.quantity.toFixed(4))!==scaled(delta))throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Posting key was used for different stock');
  return prior;
 }
 const key={businessId:input.businessId,locationId:input.locationId,productId:input.productId};
 // Ensure there is a lockable row even for first receipt. Serializable retries
 // cover concurrent inserts as well as concurrent changes to an existing balance.
 await tx.$executeRaw`INSERT INTO stock_balances(id,business_id,location_id,product_id) VALUES(${randomUUID()}::uuid,${key.businessId}::uuid,${key.locationId}::uuid,${key.productId}::uuid) ON CONFLICT(business_id,location_id,product_id) DO NOTHING`;
 await tx.$queryRaw`SELECT id FROM stock_balances WHERE business_id=${key.businessId}::uuid AND location_id=${key.locationId}::uuid AND product_id=${key.productId}::uuid FOR UPDATE`;
 const balance=await tx.stockBalance.findUniqueOrThrow({where:{businessId_locationId_productId:key},select:{id:true,onHand:true,costBasisQuantity:true,costBasisValue:true,carryingValue:true,reserved:true,product:{select:{purchasePrice:true,deletedAt:true}}}});
 if(balance.product.deletedAt)throw new ApiError(409,'PRODUCT_DELETED','Product deleted');
 const next=scaled(balance.onHand.toFixed(4))+scaled(delta);
 if(next<scaled(balance.reserved.toFixed(4)))throw new ApiError(409,'INSUFFICIENT_STOCK','Insufficient available stock');
 const business=await tx.business.findUniqueOrThrow({where:{id:input.businessId}});
 let costLayers:CostSlice[]|undefined,costAmount:string;
 let carryingValue:string|null|undefined;
 const basisValue=balance.costBasisValue??balance.carryingValue;
 const basisQuantity=balance.costBasisQuantity??balance.onHand;
 if(business.fifoStartedAt){
  if(input.type==='PURCHASE_CANCEL'&&!receiptLineId)throw new ApiError(409,'FIFO_REVIEW_REQUIRED','Missing receipt line for cancellation');
  if(scaled(delta)<0n)costLayers=await takeLayers(tx,key,-scaled(delta),currencyDigits(business.baseCurrency),
    input.type==='PURCHASE_CANCEL'?receiptLineId:undefined);
  else{
   if(!providedLayers&&unitCost===undefined)throw new ApiError(409,'FIFO_REVIEW_REQUIRED','A receipt cost is required');
   costLayers=providedLayers??[{quantity:delta,unitCost:unitCost!,acquiredAt:new Date().toISOString(),originId:input.sourceLineId}];
   if(costLayers.reduce((sum,l)=>sum+scaled(l.quantity),0n)!==scaled(delta))throw new ApiError(409,'FIFO_REVIEW_REQUIRED','Cost layers do not match stock quantity');
   await addLayers(tx,key,costLayers,currencyDigits(business.baseCurrency));
  }
  costAmount=costOf(costLayers,currencyDigits(business.baseCurrency));
 }else if(balance.carryingValue!==null||providedLayers?.length){
  const digits=currencyDigits(business.baseCurrency),before=scaled(balance.onHand.toFixed(4));
  const price=scaled(balance.product.purchasePrice.toFixed(4));
  const held=balance.carryingValue===null?catalogueValue(before,price,digits):scaled(balance.carryingValue.toFixed(4));
  if(scaled(delta)<0n){
   const taken=-scaled(delta);
   costAmount=checked(withdrawalCost(held,before,taken,digits,scaled(basisValue!.toFixed(4)),scaled(basisQuantity.toFixed(4))));
   carryingValue=next?fixed(held-scaled(costAmount)):null;
   if(input.type==='TRANSFER_OUT'){
    costLayers=[{quantity:fixed(taken),unitCost:fixed((held*10000n+before/2n)/before),amount:costAmount,
     originId:input.sourceLineId,acquiredAt:new Date().toISOString()}];
   }
  }else{
   costAmount=providedLayers?.length?costOf(providedLayers,digits):checked(catalogueChange(before,next,price,digits));
   carryingValue=fixed(held+scaled(costAmount));
  }
 }else{
  const change=catalogueChange(scaled(balance.onHand.toFixed(4)),next,
    scaled(balance.product.purchasePrice.toFixed(4)),currencyDigits(business.baseCurrency));
  costAmount=checked(change<0n?-change:change);
 }
 await tx.stockBalance.update({where:{id:balance.id},data:{
  onHand:quantity(next),carryingValue,
  costBasisQuantity:carryingValue && scaled(delta)<0n?basisQuantity:null,
  costBasisValue:carryingValue && scaled(delta)<0n?basisValue:null,
 }});
 return tx.stockMovement.create({data:{...data,quantity:delta,costAmount,...(costLayers?{costLayers}:{})}});
}
// Receipts have one positive line per product. Balances, movement history and
// FIFO layers share the caller's serializable document-status transaction.
export async function postReceiptStock(tx:Tx,doc:{businessId:string;locationId:string;sourceId:string;reference:string;actorId:string;notes:string},
 lines:{productId:string;sourceLineId:string;quantity:string;amount?:string;unitCost:string}[]){
 const {businessId,locationId}=doc,type='PURCHASE_RECEIPT';
 const [business]=await tx.$queryRaw<{fifo:boolean;currency:string}[]>`
  SELECT fifo_started_at IS NOT NULL AS fifo, base_currency AS currency
  FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
 if(!business)throw new ApiError(404,'NOT_FOUND','Business not found');
 const prior=await tx.stockMovement.findMany({where:{businessId,type,sourceLineId:{in:lines.map(l=>l.sourceLineId)}},
  select:{sourceLineId:true,sourceId:true,locationId:true,productId:true,quantity:true,costAmount:true}});
 const posted=new Map(prior.map(m=>[m.sourceLineId,m]));
 const pending=lines.filter(l=>{
  if(scaled(l.quantity)<=0n)throw new ApiError(422,'INVALID_QUANTITY','Invalid receipt quantity');
  const previous=posted.get(l.sourceLineId);
  if(previous&&(previous.sourceId!==doc.sourceId||previous.locationId!==locationId||previous.productId!==l.productId||!previous.quantity.equals(l.quantity)))
   throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Posting key was used for different stock');
  return !previous;
 });
 const priorValue=prior.reduce((sum,m)=>{
  if(m.costAmount===null)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Existing receipt movement lacks a recorded cost');
  return sum+scaled(m.costAmount.toFixed(4));
 },0n);
 if(!pending.length)return priorValue;
 const balances=pending.map(l=>({id:randomUUID(),product:l.productId,qty:l.quantity}));
 // Price the exact quantities returned by the write. This avoids reading
 // stock balances again and a second relation query for catalogue prices.
 const updated=await tx.$queryRaw<{product:string;quantity:string;price:string;held:string|null;deleted:boolean}[]>`
  WITH received AS (
  INSERT INTO stock_balances (id,business_id,location_id,product_id,on_hand)
  SELECT r.id,${businessId}::uuid,${locationId}::uuid,r.product,r.qty
  FROM jsonb_to_recordset(${JSON.stringify(balances)}::jsonb) AS r(id uuid,product uuid,qty numeric)
  ORDER BY r.product
  ON CONFLICT (business_id,location_id,product_id) DO UPDATE
  SET on_hand=stock_balances.on_hand+EXCLUDED.on_hand,updated_at=now()
  WHERE stock_balances.on_hand+EXCLUDED.on_hand<=99999999999999.9999
  RETURNING business_id,product_id,on_hand,carrying_value
  )
  SELECT r.product_id AS product, r.on_hand::text AS quantity, p.purchase_price::text AS price,r.carrying_value::text AS held,p.deleted_at IS NOT NULL AS deleted
  FROM received r JOIN products p ON p.business_id=r.business_id AND p.id=r.product_id`;
 if(updated.some(row=>row.deleted))throw new ApiError(409,'PRODUCT_DELETED','Product deleted');
 if(updated.length!==balances.length)throw new ApiError(422,'QUANTITY_OVERFLOW','Quantity exceeds supported limit');
 const acquiredAt=new Date().toISOString(),layers:ReturnType<typeof fifoLayerData>[]=[];
 const digits=currencyDigits(business.currency);
 const byProduct=new Map(updated.map(b=>[b.product,b]));
 const carried:{product:string;value:string}[]=[];
 const moves=pending.map(({sourceLineId,productId,quantity,unitCost,amount})=>{
  const movement={...doc,type,sourceLineId,productId,quantity};
  if(!business.fifo){
   const b=byProduct.get(productId)!,after=scaled(b.quantity);
   const before=after-scaled(quantity),price=scaled(b.price);
   if(amount!==undefined||b.held!==null){
    const previous=b.held===null?catalogueValue(before,price,digits):scaled(b.held);
    const costAmount=amount??checked(roundedLineValue(scaled(quantity),scaled(unitCost),digits));
    carried.push({product:productId,value:fixed(previous+scaled(costAmount))});
    return {...movement,costAmount};
   }
   return {...movement,costAmount:checked(catalogueChange(before,after,price,digits))};
  }
  const slice={quantity,unitCost,...(amount?{amount}:{}),originId:sourceLineId,acquiredAt};
  const layer=fifoLayerData({businessId,locationId,productId},slice,digits);
  layers.push(layer);
  return {...movement,costLayers:[slice],costAmount:layer.totalCost};
 });
 if(carried.length){
  const count=await tx.$executeRaw`UPDATE stock_balances b SET carrying_value=r.value,cost_basis_quantity=NULL,cost_basis_value=NULL
   FROM jsonb_to_recordset(${JSON.stringify(carried)}::jsonb) AS r(product uuid,value numeric)
   WHERE b.business_id=${businessId}::uuid AND b.location_id=${locationId}::uuid AND b.product_id=r.product`;
  if(count!==carried.length)throw new ApiError(409,'REVISION_CONFLICT','Inventory changed');
 }
 if(layers.length)await tx.fifoLayer.createMany({data:layers});
 await tx.stockMovement.createMany({data:moves});
 return moves.reduce((sum,m)=>sum+scaled(m.costAmount),priorValue);
}
async function stockValues(tx:Tx,businessId:string,locationId:string,currency:string,fifo:boolean,balanceIds:string[]){
 const source=fifo?Prisma.sql`
  SELECT b.id, CASE WHEN b.on_hand=COALESCE(l.qty,0) THEN COALESCE(l.cost,0) END AS value,
   CASE WHEN b.on_hand=l.qty THEN ROUND(l.cost/NULLIF(l.qty,0),4) END AS unit_cost
  FROM stock_balances b LEFT JOIN (
   SELECT product_id,SUM(remaining) AS qty,SUM(remaining_cost) AS cost FROM fifo_layers
   WHERE business_id=${businessId}::uuid AND location_id=${locationId}::uuid AND remaining>0 GROUP BY product_id
  ) l ON l.product_id=b.product_id`:Prisma.sql`
  SELECT b.id,COALESCE(ROUND(b.carrying_value/NULLIF(b.on_hand,0),4),p.purchase_price) AS unit_cost,
   COALESCE(b.carrying_value,ROUND(b.on_hand*p.purchase_price,${currencyDigits(currency)}::int)) AS value
  FROM stock_balances b JOIN products p ON p.business_id=b.business_id AND p.id=b.product_id`;
 // Sum the same per-product values shown in the table, including off-page stock.
 // An unreconciled FIFO quantity has an unknown cost, including in the total.
 const [result]=await tx.$queryRaw<{total:string|null;byId:Record<string,{stockValue:string|null;unitCost:string|null}>}[]>`
  WITH valued AS (${source} WHERE b.business_id=${businessId}::uuid AND b.location_id=${locationId}::uuid)
  SELECT CASE WHEN COUNT(*)=COUNT(value) THEN COALESCE(SUM(value),0)::text END AS total,
   COALESCE(jsonb_object_agg(id,jsonb_build_object('stockValue',value::text,'unitCost',unit_cost::text)) FILTER (WHERE id=ANY(${balanceIds}::uuid[])), '{}'::jsonb) AS "byId"
  FROM valued`;
 return result!;
}
// Resolve narrow searches once. This avoids joining every movement in a
// location to its product during both pagination and counting. For broader
// matches use the full relation filter, never a truncated product list.
async function stockSearch(tx:Tx,businessId:string,search:string){
 const product=await productFilter(tx,businessId,{search});
 const candidates=await tx.product.findMany({where:product,select:{id:true},take:26});
 return candidates.length>25?{product}:{productId:{in:candidates.map(r=>r.id)}};
}

export class InventoryService{
 constructor(readonly auth:AuthService){}
 async list(ctx:AuthContext,businessId:string,locationId:string,page:number,search:string,movements:boolean){
  return this.auth.transaction(async tx=>{
   const access=await requireLocation(this.auth,tx,ctx,businessId,locationId,'inventory.view',false);
   const filter=search?await stockSearch(tx,businessId,search):{};
   const where={businessId,locationId,...filter};
   const editableCost=access.permissions['inventory.revalue']&&access.permissions['locations.all']&&access.permissions['catalogue.cost']&&access.permissions['catalogue.edit']&&!access.business.fifoStartedAt;
   const balances=movements?[]:await tx.stockBalance.findMany({where,include:{product:{select:{name:true,sku:true,barcodes:{select:{value:true}},unit:true,minimumStock:true,revision:editableCost}}},skip:(page-1)*25,take:25,orderBy:[{product:{name:'asc'}},{productId:'asc'},{locationId:'asc'}]});
   const currency=access.business.baseCurrency;
   const values=access.permissions['catalogue.cost']?await stockValues(tx,businessId,locationId,currency,!!access.business.fifoStartedAt,balances.map(r=>r.id)):null;
   const summary=values?{stockValuation:{currency,total:values.total}}:{};
   if(movements){const rows=await tx.stockMovement.findMany({where,include:{product:{select:{name:true,sku:true,barcodes:{select:{value:true}},unit:true}}},skip:(page-1)*25,take:25,orderBy:[{createdAt:'desc'},{id:'desc'}]});
    const legacyIds=rows.filter(r=>r.recordedUnit===null).map(r=>r.productId);
    const legacy=new Map(legacyIds.length?(await tx.legacyStockUnit.findMany({
     where:{businessId,productId:{in:legacyIds}},
    })).map(r=>[r.productId,r.unit]):[]);
    const transferIds=rows.filter(row=>['TRANSFER_OUT','TRANSFER_IN','TRANSFER_RETURN'].includes(row.type)).map(row=>row.sourceId);
    const receiptIds=rows.filter(row=>row.type==='PURCHASE_RECEIPT').map(row=>row.sourceId);
    const aliases=await receiptAliases(tx,businessId,rows.filter(r=>r.type==='PURCHASE_RECEIPT').map(r=>r.reference));
    const transfers=await tx.stockTransfer.findMany({where:{businessId,id:{in:transferIds}},select:{id:true,sourceId:true,destinationId:true}});
    const locations=await tx.location.findMany({
     where:{businessId,id:{in:transfers.flatMap(doc=>[doc.sourceId,doc.destinationId])},
      ...(access.permissions['locations.all']?{}:{assignments:{some:{businessId,membershipId:access.membership.id}}})},
     select:{id:true,name:true},
    });
    const receipts=access.permissions['suppliers.view']?await tx.purchaseDocument.findMany({
     where:{businessId,id:{in:receiptIds}},select:{id:true,supplier:{select:{name:true}}},
    }):[];
    const locationNames=new Map(locations.map(location=>[location.id,location.name]));
    const transferById=new Map(transfers.map(doc=>[doc.id,doc]));
    const supplierByReceipt=new Map(receipts.map(doc=>[doc.id,doc.supplier?.name]));
    return {...summary,page,pageSize:25,total:await pageTotal(page,rows.length,()=>tx.stockMovement.count({where})),items:rows.map(({costAmount,costLayers,recordedUnit,...row})=>{
     const outgoing=row.quantity.isNegative();
     let from=outgoing?access.location.name:null;
     let to=outgoing?null:access.location.name;
     const transfer=['TRANSFER_OUT','TRANSFER_IN','TRANSFER_RETURN'].includes(row.type)?transferById.get(row.sourceId):undefined;
     if(transfer){
      const returned=row.type==='TRANSFER_RETURN';
      from=locationNames.get(returned?transfer.destinationId:transfer.sourceId)??null;
      to=locationNames.get(returned?transfer.sourceId:transfer.destinationId)??null;
     }else if(row.type==='PURCHASE_RECEIPT'){
      from=supplierByReceipt.get(row.sourceId)??null;
     }
     const reference=row.type==='PURCHASE_RECEIPT'?aliases.get(row.reference)??row.reference:row.reference;
     return {...row,product:{...row.product,unit:recordedUnit??legacy.get(row.productId)??row.product.unit},reference,quantity:row.quantity.toFixed(4),from,to};
    })};}
   return {...summary,page,pageSize:25,total:await pageTotal(page,balances.length,()=>tx.stockBalance.count({where})),items:balances.map(({carryingValue,costBasisQuantity,costBasisValue,...r})=>({...r,...values?.byId[r.id],onHand:r.onHand.toFixed(4),reserved:r.reserved.toFixed(4),available:fixed(scaled(r.onHand.toFixed(4))-scaled(r.reserved.toFixed(4))),lowStock:r.onHand.minus(r.reserved).lte(r.product.minimumStock),product:{...r.product,minimumStock:r.product.minimumStock.toFixed(4)}}))};
  });
 }
}
