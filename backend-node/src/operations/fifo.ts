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
export async function takeLayers(tx:Tx,key:{businessId:string;locationId:string;productId:string},amount:bigint,digits:number){
 const layers=await tx.fifoLayer.findMany({where:{...key,remaining:{gt:0}},orderBy:[{acquiredAt:'asc'},{originOrder:'asc'},{id:'asc'}]});let left=amount;const slices:CostSlice[]=[];
 for(const layer of layers){
  if(!left)break;
  const quantity=scaled(layer.quantity.toFixed(4)),total=scaled(layer.totalCost.toFixed(4));
  const remaining=scaled(layer.remaining.toFixed(4)),remainingCost=scaled(layer.remainingCost.toFixed(4));
  const take=left<remaining?left:remaining;
  // Earlier postings may have used a different precision. Subtract the value
  // actually posted. A coarser rounded target can temporarily trail that value.
  const allocationDigits=allocationPrecision(total,digits);
  const target=cumulativeCost(total,quantity,quantity-remaining+take,allocationDigits);
  const additional=target-(total-remainingCost);
  const cost=additional>0n?additional:0n;
  slices.push({quantity:fixed(take),unitCost:layer.unitCost.toFixed(4),acquiredAt:layer.acquiredAt.toISOString(),
   originId:layer.originId,originOrder:layer.originOrder.toString(),amount:checked(cost),allocationDigits});
  await tx.fifoLayer.update({where:{id:layer.id},data:{remaining:fixed(remaining-take),remainingCost:fixed(remainingCost-cost)}});
  left-=take;
 }
 if(left)fail();return slices;
}
export async function originalLayers(tx:Tx,businessId:string,type:string,sourceLineId:string){
 const movement=await tx.stockMovement.findUnique({where:{businessId_type_sourceLineId:{businessId,type,sourceLineId}}});
 return movement?.costLayers as CostSlice[]|null|undefined;
}
