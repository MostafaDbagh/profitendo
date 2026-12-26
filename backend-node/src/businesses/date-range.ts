import {z} from 'zod';
import type {Tx} from '../auth/service.js';
import {businessDay} from '../finance/cash.js';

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

// PostgreSQL normalizes non-existent local midnights. A time change can
// skip a whole calendar day, in which case no posting can belong to it.
export async function localDayStart(tx:Tx, timezone:string, day:string) {
 if(day < '0001-01-01')return null;
 const at=(await businessDateRange(tx,timezone,{from:day}))?.gte;
 return at && businessDay(at,timezone)===day ? at : null;
}
