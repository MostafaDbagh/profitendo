// Optional HTTP benchmark. Use a migrated, isolated *_test database.
// The fixture inserts only report inputs. This is not a posting or stock test.
import { expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { setupRetail, api, businessId, day, db, product, shop, supplierId, userId } from './retail-fixture.js';

const asOf = new Date('2025-12-30T12:00:00Z');
setupRetail({ start: asOf.toISOString(), booksOffset: -35 });

async function loadMonth(saleCount = 4000) {
  for (let i = 0; i < 4; i++) await product('2.50');
  // Insert in batches so the immutable-sale trigger can check every line
  // within the same statement timeout as a real checkout.
  for (let start = 1; start <= saleCount; start += 500) {
    await db.$executeRaw`
    WITH docs AS (
      INSERT INTO sales (id,business_id,location_id,reference,client_key,request_hash,status,business_name,
        location_name,location_code,timezone,currency,currency_digits,subtotal,discount,total,actor_id,
        actor_name,priced_by,priced_name,expires_at,created_at)
      SELECT gen_random_uuid(),${businessId}::uuid,${shop}::uuid,'S-'||n,gen_random_uuid(),'sample','DRAFT','Sample',
        'Shop','SHOP','UTC','USD',2,40,0,40,${userId}::uuid,'Tester',${userId}::uuid,'Tester',
        ${asOf},${asOf}::timestamptz-(n%30)*interval '1 day'
      FROM generate_series(${start}::int,${Math.min(saleCount, start + 499)}::int) n RETURNING business_id,id
    )
    INSERT INTO sale_lines (id,business_id,sale_id,product_id,unit_key,sku,name,unit,barcodes,
      factor,quantity,base_quantity,unit_price,unit_cost,gross,discount,total,cost_amount)
    SELECT gen_random_uuid(),d.business_id,d.id,p.id,'BASE',p.sku,p.name,p.unit,'{}',1,1,1,10,2.5,10,0,10,2.5
    FROM docs d JOIN products p ON p.business_id=d.business_id`;
    // The previous sample can leave empty-table estimates. Refresh early so
    // the per-line trigger looks up one sale instead of scanning a tenant.
    if (start === 1) await db.$executeRaw`ANALYZE sales`;
  }
  await db.$executeRaw`
    UPDATE sales SET status='COMPLETED', checkout_key=gen_random_uuid(), checkout_hash='sample',
        completed_by=${userId}::uuid, completed_at=created_at
    WHERE business_id=${businessId}::uuid`;
  await db.$executeRaw`
    WITH docs AS (
      INSERT INTO purchase_documents (id,business_id,location_id,supplier_id,reference,client_key,request_hash,
        kind,status,location_name,supplier_name,currency,document_date,actor_id,actor_name,completed_at,created_at)
      SELECT gen_random_uuid(),${businessId}::uuid,${shop}::uuid,${supplierId}::uuid,'R-'||n,gen_random_uuid(),'sample',
        'RECEIPT','COMPLETED','Shop','Vendor','USD',${asOf}::date-n%30,${userId}::uuid,'Tester',
        ${asOf}::timestamptz-(n%30)*interval '1 day', ${asOf}::timestamptz-(n%30)*interval '1 day'
      FROM generate_series(1,1500) n RETURNING business_id,id
    )
    INSERT INTO purchase_lines (id,business_id,document_id,product_id,sku,name,unit,barcodes,
      factor,quantity,base_quantity,unit_cost)
    SELECT gen_random_uuid(),d.business_id,d.id,p.id,p.sku,p.name,p.unit,'{}',1,3,3,2.50
    FROM docs d JOIN products p ON p.business_id=d.business_id`;
  // Make the measurements and subsequent FK checks independent of when
  // autovacuum notices this bulk load. Keep the normal statement timeout.
  await db.$executeRaw`ANALYZE sales, sale_lines, purchase_documents, purchase_lines`;
}

it('times a busy month through the authenticated API and verifies report results', async () => {
  await loadMonth();
  const range = 'from=' + day(-29) + '&to=' + day();
  const today = 'from=' + day() + '&to=' + day();
  const reports = '/workflows/reports?view=';
  const month = { sales: '160000.0000', estimatedCost: '40000.0000', estimatedProfit: '120000.0000' };
  const summary = { ...month, purchases: '45000.0000', saleCount: 4000 };
  async function measure(label: string, path: string, expected: object, concurrency = 1) {
    const samples: number[] = [];
    let worstLag = 0;
    let previous = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      worstLag = Math.max(worstLag, now - previous - 10);
      previous = now;
    }, 10);
    try {
      // One warmup per endpoint. Stay inside the production request budget.
      for (let i = 0; i <= (concurrency === 1 ? 4 : 2); i++) {
        await Promise.all(Array.from({ length: i === 0 ? 1 : concurrency }, async () => {
          const start = performance.now();
          const response = await api(path);
          const elapsed = performance.now() - start;
          expect(response.status, response.text.slice(0, 150)).toBe(200);
          expect(response.body).toMatchObject(expected);
          if (i > 0) samples.push(elapsed);
        }));
        await new Promise(resolve => setTimeout(resolve, 15));
      }
    } finally {
      clearInterval(timer);
    }
    samples.sort((a, b) => a - b);
    console.log('LATENCY', JSON.stringify({ label, concurrency, samples: samples.length,
      medianMs: Math.round((samples[samples.length / 2 - 1]! + samples[samples.length / 2]!) / 2),
      maxMs: Math.round(samples.at(-1)!), maxTimerDelayMs: Math.round(worstLag) }));
  }
  await measure('Sales list', '/sales?' + range, { total: 4000 });
  await measure('Purchase history', '/operations/purchases?includeValues=true',
    { total: 1500, invoiceTotals: [{ currency: 'USD', value: '45000.0000' }] });
  await measure('Today', reports + 'summary&' + today, { saleCount: 133 });
  await measure('Monthly summary', reports + 'summary&' + range, summary);
  await measure('Monthly profit', reports + 'profit&' + range, month);
  await measure('Branches and products', '/workflows/reports/plan-insights?' + range,
    { consolidated: { sales: month.sales, profit: month.estimatedProfit } });
  await measure('Monthly summary', reports + 'summary&' + range, summary, 4);
}, 180000);

it('summarizes more than 10,000 sales while preserving the itemized export limit', async () => {
  await loadMonth(10001);
  const path = '/workflows/reports?from=' + day(-29) + '&to=' + day();
  const start = performance.now();
  const summary = await api(path + '&view=summary');
  const elapsed = performance.now() - start;
  expect(summary.status, summary.text.slice(0, 150)).toBe(200);
  expect(summary.body).toMatchObject({
    saleCount: 10001, sales: '400040.0000', estimatedCost: '100010.0000', estimatedProfit: '300030.0000',
  });
  console.log('LATENCY', JSON.stringify({ label: '10,001 sales summary', samples: 1, elapsedMs: Math.round(elapsed) }));
  const rows = await api(path + '&view=sales&export=true');
  expect(rows.status).toBe(422);
  expect(rows.body.error.code).toBe('REPORT_TOO_LARGE');
}, 60000);
