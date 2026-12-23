import {z} from 'zod';
import type {Tx} from '../auth/service.js';

// Cash closing and journal days keep their original clock after the first posting.
export function reportTimezone(business:{timezone:string;reportingTimezone?:string|null}){
 return business.reportingTimezone ?? business.timezone;
}

const day=z.iso.date().refine(value=>value>='0001-01-01');
export const dateRangeFields={from:day.optional(),to:day.optional()};
type DateRange={from?:string;to?:string};
export const orderedDateRange=({from,to}:DateRange)=>!from||!to||from<=to;

export async function businessDateRange(tx:Tx,timezone:string,{from,to}:DateRange){
 if(!from&&!to)return undefined;
 const [bounds]=await tx.$queryRaw<[{start:Date|null;end:Date|null}]>`SELECT
  (${from??null}::date)::timestamp AT TIME ZONE ${timezone} AS start,
  (${to??null}::date + 1)::timestamp AT TIME ZONE ${timezone} AS end`;
 return {...(bounds.start&&{gte:bounds.start}),...(bounds.end&&{lt:bounds.end})};
}
