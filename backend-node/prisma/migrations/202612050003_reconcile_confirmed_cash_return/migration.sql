-- The owner confirmed this legacy cash return belongs to the original open
-- drawer. Other historical credits were approved under a separate payout flow.
BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE;

SELECT id FROM businesses
WHERE id = '5497ae97-73f4-44aa-82f5-53639d416ade'
FOR UPDATE;

WITH refund AS (
  INSERT INTO money_entries (
    id, business_id, location_id, kind, source_id, client_key, request_hash,
    method, amount, currency, reference, reason, actor_id, actor_name, created_at
  )
  SELECT gen_random_uuid(), a.business_id, a.location_id, 'CUSTOMER_REFUND', a.id,
         gen_random_uuid(), 'legacy-cash-return:' || a.id, 'CASH', a.total, a.currency,
         s.reference, a.reason, a.completed_by, a.completed_name, a.completed_at
  FROM adjustments a
  JOIN businesses b ON b.id = a.business_id
  JOIN sales s ON s.business_id = a.business_id AND s.location_id = a.location_id AND s.id = a.source_id
  JOIN sale_payments p ON p.business_id = s.business_id AND p.sale_id = s.id
  WHERE a.business_id = '5497ae97-73f4-44aa-82f5-53639d416ade'
    AND a.location_id = '1496b048-fc8e-4286-b020-8051a57a31a2'
    AND a.id = '874fc321-84f6-4124-b8ab-bef9b473f030'
    AND a.kind = 'CUSTOMER_RETURN' AND a.status = 'COMPLETED'
    AND a.total = 20000 AND a.currency = 'SYP' AND s.currency = a.currency
    AND s.status = 'COMPLETED' AND p.method = 'CASH'
    AND (a.completed_at AT TIME ZONE b.timezone)::date = DATE '2026-12-04'
    AND NOT EXISTS (
      SELECT 1 FROM money_entries e WHERE e.business_id = a.business_id
        AND e.source_id = a.id AND e.kind = 'CUSTOMER_REFUND'
    )
    AND NOT EXISTS (
      SELECT 1 FROM cash_closes c WHERE c.business_id = a.business_id
        AND c.location_id = a.location_id AND c.day = '2026-12-04'
    )
  RETURNING id, business_id, source_id
)
INSERT INTO auth_audit (id,business_id,action,target_id,changes)
SELECT gen_random_uuid(),business_id,'payment.recorded',id::text,
       jsonb_build_object('kind','CUSTOMER_REFUND','returnId',source_id,'reconciled',true)
FROM refund;

COMMIT;
