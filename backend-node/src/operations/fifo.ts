import type {Tx} from '../auth/service.js';
import {ApiError} from '../errors.js';
import {fixed,scaled} from './decimal.js';
import {checked} from '../sales/money.js';
export type CostSlice={quantity:string;unitCost:string;acquiredAt:string;originId:string;originOrder?:string;amount?:string;allocationDigits?:number};
const fail=()=>{throw new ApiError(409,'FIFO_REVIEW_REQUIRED','Review stock valuation before continuing');};
export function costOf(layers:CostSlice[],digits:number){
 const raw=layers.filter(l=>l.amount===undefined).reduce((sum,l)=>sum+scaled(l.quantity)*scaled(l.unitCost),0n),step=10n**BigInt(8-digits);
 return checked(layers.reduce((sum,l)=>sum+(l.amount===undefined?0n:scaled(l.amount)),0n)+((raw+step/2n)/step)*10n**BigInt(4-digits));
}
// Allocate the rounded original value cumulatively; splitting a layer must never
// create or destroy a cent, including through repeated returns and transfers.
function allocationPrecision(total:bigint,digits:number){
 // Use enough decimal places to represent the full historical amount.
 while(total % (10n ** BigInt(4-digits)) !== 0n)digits++;
 return digits;
}
function cumulativeCost(total:bigint, quantity:bigint, consumed:bigint, digits:number){
 const quantum = 10n ** BigInt(4-digits);
 const units = total / quantum;
 return ((units * consumed * 2n + quantity) / (2n * quantity)) * quantum;
}
export function sliceCosts(layers:CostSlice[],offset:bigint,amount:bigint,digits:number){
 const result:CostSlice[]=[];
 let skip=offset,left=amount;
 if(offset<0n||amount<0n)fail();
 for(const layer of layers){
  const q=scaled(layer.quantity);
  if(skip>=q){skip-=q;continue;}
  const take=left<q-skip?left:q-skip;
  if(take>0n){
   const total=scaled(layer.amount??costOf([layer],digits));
   const allocationDigits=allocationPrecision(total,layer.allocationDigits??digits);
   const cost=cumulativeCost(total,q,skip+take,allocationDigits)-cumulativeCost(total,q,skip,allocationDigits);
   result.push({...layer,allocationDigits,quantity:fixed(take),amount:checked(cost)});
  }
  left-=take;skip=0n;
  if(!left)break;
 }
 if(left||skip)fail();
 return result;
}
export function sliceCostAmount(layers:CostSlice[],offset:bigint,amount:bigint,digits:number){return costOf(sliceCosts(layers,offset,amount,digits),digits);}
export function fifoLayerData(key:{businessId:string;locationId:string;productId:string},l:CostSlice,digits:number){
 const totalCost=costOf([l],digits);
 return {...key,quantity:l.quantity,remaining:l.quantity,totalCost,remainingCost:totalCost,unitCost:l.unitCost,acquiredAt:new Date(l.acquiredAt),originId:l.originId,...(l.originOrder?{originOrder:BigInt(l.originOrder)}:{})};
}
export async function addLayers(tx:Tx,key:{businessId:string;locationId:string;productId:string},layers:CostSlice[],digits:number){
 for(const l of layers)await tx.fifoLayer.create({data:fifoLayerData(key,l,digits)});
}
export async function takeLayers(tx:Tx,key:{businessId:string;locationId:string;productId:string},amount:bigint,digits:number,originId?:string){
 const [slices] = await takeLayerBatch(tx, key, [{ productId: key.productId, amount }], digits, originId);
 return slices!;
}

// Stock balances are already locked in the posting transaction. Keep the
// caller's line order within each product, including singles and packs that
// draw from the same layer. Return one cost history per original line.
export async function takeLayerBatch(
  tx: Tx, { businessId, locationId }: { businessId: string; locationId: string },
  lines: { productId: string; amount: bigint }[], digits: number, originId?: string,
) {
  type Request = { left: bigint; slices: CostSlice[] };
  const pending = new Map<string, Request[]>();
  const result = lines.map(({ productId, amount }) => {
    if (amount <= 0n) fail();
    const queue = pending.get(productId) ?? [];
    const slices: CostSlice[] = [];
    queue.push({ left: amount, slices });
    pending.set(productId, queue);
    return slices;
  });
  // Bound memory on products with a long receipt history. Exhausted layers
  // and fulfilled products drop out before reading the next batch.
  while (pending.size) {
    const layers = await tx.fifoLayer.findMany({
      // A receipt cancellation must undo that receipt's own layers. Fail
      // atomically if earlier consumption left too little of that origin.
      where: { businessId, locationId, productId: { in: [...pending.keys()] }, remaining: { gt: 0 },
        ...(originId !== undefined && { originId }) },
      orderBy: [{ productId: 'asc' }, { acquiredAt: 'asc' }, { originOrder: 'asc' }, { id: 'asc' }],
      take: 512,
    });
    if (!layers.length) fail();
    const changes = [];
    for (const layer of layers) {
      const queue = pending.get(layer.productId);
      if (!queue) continue;
      const quantity = scaled(layer.quantity.toFixed(4)), total = scaled(layer.totalCost.toFixed(4));
      let remaining = scaled(layer.remaining.toFixed(4)), remainingCost = scaled(layer.remainingCost.toFixed(4));
      const allocationDigits = allocationPrecision(total, digits);
      while (queue.length && remaining > 0n) {
        const request = queue[0]!;
        const take = request.left < remaining ? request.left : remaining;
        // Earlier postings may have used a different precision. Subtract
        // exactly what was posted even when today's rounded target is lower.
        const target = cumulativeCost(total, quantity, quantity - remaining + take, allocationDigits);
        const additional = target - (total - remainingCost);
        const cost = additional > 0n ? additional : 0n;
        request.slices.push({
          quantity: fixed(take), unitCost: layer.unitCost.toFixed(4), acquiredAt: layer.acquiredAt.toISOString(),
          originId: layer.originId, originOrder: layer.originOrder.toString(), amount: checked(cost), allocationDigits,
        });
        remaining -= take;
        remainingCost -= cost;
        request.left -= take;
        if (!request.left) queue.shift();
      }
      if (!queue.length) pending.delete(layer.productId);
      changes.push({ id: layer.id, remaining: fixed(remaining), cost: fixed(remainingCost) });
    }
    const updated = await tx.$executeRaw`
      UPDATE fifo_layers f SET remaining = r.remaining, remaining_cost = r.cost
      FROM jsonb_to_recordset(${JSON.stringify(changes)}::jsonb) AS r(id uuid, remaining numeric, cost numeric)
      WHERE f.business_id = ${businessId}::uuid AND f.location_id = ${locationId}::uuid AND f.id = r.id`;
    if (updated !== changes.length) fail();
  }
  return result;
}
export async function originalLayers(tx:Tx,businessId:string,type:string,sourceLineId:string){
 if(type==='SALE'){
  const slices=(await correctedSales(tx,businessId,[sourceLineId])).get(sourceLineId);
  if(slices)return slices;
 }
 const movement=await tx.stockMovement.findUnique({where:{businessId_type_sourceLineId:{businessId,type,sourceLineId}}});
 return movement?.costLayers as CostSlice[]|null|undefined;
}

// Completed sale movements are immutable. A later supplier discount can
// reprice their slices; a customer return must restore the latest amounts.
export async function correctedSales(tx:Tx,businessId:string,ids:string[]){
 if(!ids.length)return new Map<string,CostSlice[]>();
 const rows=await tx.$queryRaw<{id:string;slices:CostSlice[]}[]>`
   SELECT DISTINCT ON (s.key) s.key AS id,s.value AS slices
   FROM purchase_amendments a
   CROSS JOIN LATERAL jsonb_each(a.corrected->'sales') s
   WHERE a.business_id=${businessId}::uuid AND s.key=ANY(${ids}::text[])
   ORDER BY s.key,(a.corrected->>'entry')::int DESC`;
 return new Map(rows.map(r=>[r.id,r.slices]));
}
