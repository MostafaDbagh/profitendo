import {deliveryPeriod,latestCompleteDay} from './period.js';
import type {PrismaClient} from '../generated/prisma/client.js';
import {billingState} from '../billing/entitlements.js';
import {reportRecipient,partnerRecipients} from './delivery-access.js';
import {hash} from '../workflows/shared.js';

export async function queueDailyReports(db:PrismaClient, now = new Date()) {
  // Compare calendar dates in each business timezone, even when a local day has 23 or 25 hours.
  const due = await db.$queryRaw<{businessId:string;userId:string;day:string}[]>`
    SELECT pref.business_id AS "businessId", pref.user_id AS "userId", previous.day::text AS day
    FROM report_preferences pref JOIN businesses b ON b.id=pref.business_id
    JOIN memberships member ON member.business_id=pref.business_id AND member.user_id=pref.user_id
    JOIN auth_users u ON u.id=pref.user_id
    CROSS JOIN LATERAL (SELECT
      timezone(coalesce(b.reporting_timezone,b.timezone), ${now}::timestamptz)::date AS reporting_day,
      timezone(b.timezone, ${now}::timestamptz)::date AS ledger_day) clocks
    CROSS JOIN LATERAL (SELECT (CASE
      WHEN pref.report_types=ARRAY['CASH']::text[] THEN ledger_day
      WHEN 'CASH'=ANY(pref.report_types) THEN LEAST(reporting_day,ledger_day)
      ELSE reporting_day END - 1) AS day) previous
    WHERE pref.enabled AND b.suspended_at IS NULL AND NOT b.subscription_blocked
      AND member.role='OWNER' AND member.disabled_at IS NULL AND u.disabled_at IS NULL AND u.email_verified_at IS NOT NULL
      AND (EXISTS (SELECT 1 FROM manual_subscription_payments m JOIN billing_plans p ON p.id=m.plan_id
            WHERE m.business_id=b.id AND p.tier='PRO' AND m.superseded_at IS NULL AND m.starts_at<=${now} AND m.ends_at>${now})
        OR EXISTS (SELECT 1 FROM billing_checkouts c JOIN billing_plans p ON p.id=c.plan_id
            WHERE c.business_id=b.id AND p.tier='PRO' AND c.paid_from<=${now} AND c.paid_until>${now}
              AND NOT c.access_hold AND c.activated_transaction=c.paid_transaction
              AND c.provider_status IN ('ACTIVE','CANCELLED','SUSPENDED')
              AND EXISTS (SELECT 1 FROM paid_approvals a WHERE a.business_id=b.id AND a.plan_id=p.id AND a.status='APPROVED')))
      AND NOT EXISTS (SELECT 1 FROM report_deliveries d WHERE d.business_id=b.id AND d.user_id=pref.user_id
            AND d.request_key='daily:' || previous.day::text)
    ORDER BY b.id,pref.user_id LIMIT 100`;
  let queued = 0;
  for (const {businessId,userId,day} of due) {
    queued += await db.$transaction(async tx => {
      const pref = await tx.reportPreference.findUnique({where:{businessId_userId:{businessId,userId}}});
      const state = await billingState(tx,businessId,now);
      if (!pref?.enabled || !state.active || state.subscription?.plan.tier!=='PRO') return 0;
      const member = await reportRecipient(tx,businessId,userId,pref.reportTypes,null);
      if (!member || member.role!=='OWNER' || day!==latestCompleteDay(member.business,pref.reportTypes,now)) return 0;
      const period = await deliveryPeriod(tx,member.business,pref.reportTypes,day,day);
      const {count} = await tx.reportDelivery.createMany({skipDuplicates:true,data:[{
        ...period,businessId,userId,requestKey:`daily:${day}`,requestHash:hash({day}),automatic:true,fromDay:day,toDay:day,
        reportTypes:pref.reportTypes,language:pref.language,extraEmails:pref.extraEmails,
        partnerRecipients:partnerRecipients(pref.partnerRecipients),createdAt:now,
      }]});
      return count;
    });
  }
  return queued;
}
