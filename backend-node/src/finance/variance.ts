import type { AuthContext, AuthService, Tx } from '../auth/service.js';
import type { Prisma, CashClose } from '../generated/prisma/client.js';
import { post } from '../books/post.js';
import { requireLocation } from '../locations/access.js';
import { scaled } from '../operations/decimal.js';
import { entitled, fail } from '../workflows/shared.js';
import { businessDay } from './cash.js';
import type { VarianceInput } from './contracts.js';

const source = 'CASH_VARIANCE';

export async function approvedCashVariance(tx: Tx, businessId: string, range: {gte:Date;lt:Date},
  scope: {locationId?:string;location?:Prisma.LocationWhereInput}) {
  const locations = scope.location
    ? (await tx.location.findMany({where:{businessId, ...scope.location, ...(scope.locationId && {id:scope.locationId})},select:{id:true}})).map(l=>l.id)
    : null;
  const entries = await tx.journalEntry.findMany({
    where:{businessId,source, postedAt:range, locationId:locations?{in:locations}:scope.locationId},
    select:{currency:true,lines:{where:{purpose:'cash'},select:{amount:true}}},take:10001,
  });
  if(entries.length>10000) fail('REPORT_TOO_LARGE',422);
  return {
    amount: entries.reduce((total,e)=>total+scaled(e.lines[0]!.amount.toFixed(4)),0n),
    currencies: [...new Set(entries.map(e=>e.currency))],
  };
}

export async function withVarianceEntries(tx:Tx,businessId:string,rows:CashClose[]) {
  const ids = rows.filter(row=>!row.variance.isZero()).map(row=>row.id);
  const entries = ids.length ? await tx.journalEntry.findMany({
    where:{businessId,source,sourceId:{in:ids}}, select:{number:true,sourceId:true},
  }) : [];
  const byClose = new Map(entries.map(e=>[e.sourceId,e.number]));
  return rows.map(row=>({...row,varianceEntry:byClose.get(row.id)??null}));
}

// The original close remains immutable. Its unique journal source is the approval.
export async function approveVariance(auth: AuthService,ctx:AuthContext,businessId:string,id:string,input:VarianceInput){
  try{
    return await auth.transaction(async tx=>{
      const row = await tx.cashClose.findFirst({where:{businessId,id}});
      if(!row)fail('NOT_FOUND',404);
      const access=await requireLocation(auth,tx,ctx,businessId,row.locationId,'cash.close',false);
      if(access.membership.role!=='OWNER'||!access.permissions['payments.manage'])fail('FORBIDDEN',403);
      await entitled(tx,businessId);
      await tx.$queryRaw`SELECT id FROM businesses WHERE id=${businessId}::uuid FOR UPDATE`;
      if(row.variance.isZero() || !row.variance.equals(input.variance) || row.currency!==input.currency)fail('CASH_TOTAL_CHANGED');
      if(await tx.journalEntry.findFirst({where:{businessId,source,sourceId:id}}))fail('REVISION_CONFLICT');
      const {timezone,booksStartedAt}=access.business;
      if(row.day<businessDay(booksStartedAt,timezone))fail('PERIOD_CLOSED');
      // Backdated closes belong to their drawer day. The audit records the real approval time.
      const now=new Date();
      const postedAt=row.day===businessDay(now,timezone)?now:
        (await tx.$queryRaw<{at:Date}[]>`SELECT (${row.day}::date + time '12:00') AT TIME ZONE ${timezone} AS at`)[0]!.at;
      if(businessDay(postedAt,timezone)!==row.day)fail('INVALID_DATE',422);
      const purpose='cashvariance';
      if(!await tx.chartAccount.findFirst({where:{businessId,purpose}})){
        // Preserve existing custom codes, including a custom account at 6100.
        const used=new Set((await tx.chartAccount.findMany({where:{businessId},select:{code:true}})).map(a=>a.code));
        let code='6100';
        for(let n=1;used.has(code);n++)code='PL-6100-'+n;
        await tx.chartAccount.create({data:{businessId,code,purpose,name:'Cash over and short',nameAr:'فروقات الصندوق',category:'expenses',nature:'debit'}});
      }
      const amount=scaled(row.variance.toFixed(4));
      const entry=await post(tx,{businessId,source,sourceId:id,actorId:ctx.user.id,locationId:row.locationId,
        currency:row.currency,reference:input.reason,postedAt},{cash:amount,[purpose]:-amount});
      if(!entry)fail('UNBALANCED_ENTRY');
      await tx.authAudit.create({data:{businessId,userId:ctx.user.id,action:'cash.variance.approved',targetId:id,
        changes:{number:entry.number,day:row.day,variance:input.variance,currency:row.currency,reason:input.reason}}});
      return {number:entry.number};
    });
  }catch(error){
    if((error as {code?:string}).code==='P2002')fail('REVISION_CONFLICT');
    throw error;
  }
}
