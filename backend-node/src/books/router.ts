import { earlierBusinessDay, latestCloseDay } from '../reports/period.js';
import { firstOpenDrawer } from './cash-close.js';
import { confirmLedgerStart, ledgerStartDay, ledgerStartState, openingInstant } from './start.js';
import { journalSource } from './source.js';
import { Router } from 'express';
import { z } from 'zod';
import { authHttp } from '../auth/http.js';
import type { AuthService, AuthContext, Tx } from '../auth/service.js';
import { billingState, planFeatures } from '../billing/entitlements.js';
import { requireBusiness, requireOwnerPin } from '../businesses/access.js';
import { decimal } from '../catalogue/contracts.js';
import { validateBody } from '../errors.js';
import { businessDay } from '../finance/cash.js';
import { scaled } from '../operations/decimal.js';
import { exactMoney, currencyDigits } from '../sales/money.js';
import { fail, hash } from '../workflows/shared.js';
import { post } from './post.js';
import { filters, report, pendingMatch } from './reports.js';
import { activeClosings, closeYear, reverseYearEnds, yearEndPlan } from './year-end.js';

const confirmation = { confirm: z.literal(true) };
const command = z.discriminatedUnion('action', [
  z.object({
    ...confirmation, action: z.literal('confirmStart'), expectedStart: z.iso.date(),
    day: z.iso.date().refine(day => day >= '0001-01-01'),
  }).strict(),
  z
    .object({
      ...confirmation,
      action: z.literal('open'),
      expectedStart: z.iso.date().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/),
      cash: decimal,
      bank: decimal,
      inventory: decimal,
      supplier: decimal,
      refund: decimal,
      card: decimal,
      tax: decimal,
    })
    .strict(),
  z.object({
    ...confirmation, action: z.literal('close'), day: z.iso.date(),
    expectedStart: z.iso.date().optional(), expectedClosedThrough: z.iso.date().nullish(),
  }).strict(),
  z.object({
    ...confirmation, action: z.literal('closeYear'), day: z.iso.date().refine(d => d.endsWith('-12-31')),
    token: z.string().min(1).max(128), expectedStart: z.iso.date().optional(),
  }).strict(),
  z
    .object({
      ...confirmation,
      action: z.literal('reopen'),
      reason: z.string().trim().min(5).max(500),
      day: z.iso.date(),
      reopenToken: z.string().min(1).max(128).nullish(),
    })
    .strict(),
  z
    .object({
      ...confirmation,
      action: z.literal('match'),
      day: z.iso.date().optional(),
      number: z.number().int().positive().max(2147483647),
      amount: decimal,
      fee: decimal,
      reference: z.string().trim().min(1).max(150),
    })
    .strict(),
]);

async function access(auth: AuthService, tx: Tx, session: AuthContext, businessId: string) {
  const a = await requireBusiness(auth, tx, session, businessId, 'reports.view');
  if (
    a.membership.role !== 'OWNER' ||
    !a.permissions['locations.all'] ||
    !a.permissions['catalogue.cost'] ||
    !a.permissions['payments.view']
  )
    fail('FORBIDDEN', 403);
  requireOwnerPin(a);
  const state = await billingState(tx, businessId);
  if (!state.active) fail('SUBSCRIPTION_REQUIRED', 402);
  const features = planFeatures(state.subscription?.plan.tier, state.active);
  if (!features.growth) fail('PLAN_FEATURE_REQUIRED', 403);
  return { ...a, features };
}

// Reopening consumes one specific lock. Pair each reopen with its close ID so
// repeated closes on the same day remain distinct even at identical timestamps.
async function currentClose(tx: Tx, businessId: string, start: Date, current: string) {
  const events = await tx.authAudit.findMany({
    where: {
      businessId, action: { in: ['books.close', 'books.reopen'] }, createdAt: { gte: start },
      changes: { path: ['day'], equals: current },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, action: true, targetId: true, changes: true },
  });
  const reopened = new Set(events.filter(e => e.action === 'books.reopen').map(e => e.targetId));
  const last = events.find(e => e.action === 'books.close' && !reopened.has(e.id));
  if (!last) fail('REVISION_CONFLICT');
  const stored = last.changes as { previous?: string | null };
  if (stored.previous !== undefined) return { id: last.id, previous: stored.previous };
  // Old closes did not store their previous boundary. Replay the older events
  // only up to this lock, leaving any subsequent reclose cycles out of it.
  const history = await tx.authAudit.findMany({
    where: { businessId, action: { in: ['books.close', 'books.reopen'] }, createdAt: { gte: start } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, action: true, changes: true },
  });
  const stack: string[] = [];
  for (const record of history) {
    if (record.id === last.id) return { id: last.id, previous: stack.at(-1) ?? null };
    const change = record.changes as { day: string; previous?: string | null };
    if (record.action === 'books.close') {
      if (change.previous === null) stack.length = 0;
      stack.push(change.day);
    } else if (stack.at(-1) === change.day) {
      stack.pop();
    }
  }
  fail('REVISION_CONFLICT');
}

// A catch-up entry can appear without changing the lock date. A stale form
// must not reverse a journal the owner was never shown.
async function reopenPlan(tx: Tx, businessId: string, start: Date, through: string) {
  const { id, previous } = await currentClose(tx, businessId, start, through);
  const affected = await tx.journalEntry.findMany({
    where: activeClosings(businessId, through, previous), orderBy: [{ day: 'asc' }, { number: 'asc' }],
    select: { number: true, day: true },
  });
  return {
    id, previous,
    preview: {
      reopenYearEnds: [...new Set(affected.map(row => row.day))],
      reopenToken: hash({ businessId, id, through, previous, affected }),
    },
  };
}

export function booksRouter(auth: AuthService) {
  const router = Router({ mergeParams: true }),
    { ctx } = authHttp(auth);
  router.get('/', async (req, res) => {
    const businessId = String((req.params as Record<string, string>).businessId);
    const query = filters.safeParse(req.query);
    if (!query.success || (query.data.account && query.data.pending)) fail('VALIDATION_ERROR', 422);
    const q = query.data;
    res.json(
      await auth.transaction(async (tx) => {
        const { business: b, features } = await access(auth, tx, ctx(res), businessId);
        const now = new Date();
        const today = businessDay(now, b.timezone);
        const currencies = [
          ...new Set([
            b.baseCurrency,
            ...(await tx.journalEntry.groupBy({ by: ['currency'], where: { businessId } })).map((r) => r.currency),
          ]),
        ];
        const currency = q.currency ?? b.baseCurrency;
        if (!currencies.includes(currency)) fail('VALIDATION_ERROR', 422);
        if (
          q.account &&
          !(await tx.chartAccount.findFirst({ where: { businessId, purpose: q.account }, select: { code: true } }))
        )
          fail('VALIDATION_ERROR', 422);
        const locations = await tx.location.findMany({
          where: { businessId },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        });
        if (q.locationId && !locations.some((l) => l.id === q.locationId)) fail('NOT_FOUND', 404);
        const initialized = await tx.authAudit.findFirst({
          where: { businessId, action: 'books.open', createdAt: { gte: b.booksStartedAt } },
        });
        const result = await report(tx, businessId, q, currency, q.to ?? today);
        if (!features.pro) {
          // Keep the ledger intact. The income statement only shows profit totals on Growth.
          for (const key of ['expenses', 'cost', 'adjustments', 'purchaseDiscounts']) delete result.metrics[key];
        }
        const inventory = result.trial.find((row) => row.purpose === 'inventory');
        const foreignStock =
          currencies.length > 1 &&
          !!(await tx.journalLine.findFirst({
            where: {
              businessId,
              purpose: 'inventory',
              entry: { currency: { not: b.baseCurrency }, day: { lte: result.to } },
            },
            select: { entryNumber: true },
          }));
        const stockReview =
          foreignStock ||
          inventory?.balance.startsWith('-') ||
          (!!inventory &&
            inventory.balance !== '0.0000' &&
            result.to === today &&
            !q.locationId &&
            !(await tx.stockBalance.findFirst({ where: { businessId, onHand: { gt: 0 } }, select: { id: true } })) &&
            !(await tx.stockTransfer.findFirst({ where: { businessId, status: { in: ['IN_TRANSIT','PARTIAL'] } }, select: { id: true } })));
        return {
          ...result,
          stockReview: !!stockReview,
          currencies,
          locations,
          today,
          ...ledgerStartState(b),
          needsOpening: b.booksNeedsOpening,
          canOpen: !initialized,
          closedThrough: b.booksClosedThrough,
          ...(q.closing && {
            latestCloseDay: latestCloseDay(b, now),
            pendingCashClose: await firstOpenDrawer(tx, b, today),
            yearEnd: (await yearEndPlan(tx, businessId, b.booksClosedThrough, latestCloseDay(b, now)))?.preview ?? null,
            ...(b.booksClosedThrough
              ? (await reopenPlan(tx, businessId, b.booksStartedAt, b.booksClosedThrough)).preview
              : { reopenYearEnds: [], reopenToken: null }),
          }),
        };
      }),
    );
  });
  router.get('/:number/source', async (req, res) => {
    const businessId = String((req.params as Record<string, string>).businessId);
    const number = z.coerce.number().int().positive().max(2147483647).safeParse(req.params.number);
    if (!number.success) fail('VALIDATION_ERROR', 422);
    res.json(
      await auth.transaction(async (tx) => {
        await access(auth, tx, ctx(res), businessId);
        return journalSource(tx, businessId, number.data);
      }),
    );
  });
  router.post('/', validateBody(command), async (req, res) => {
    const businessId = String((req.params as Record<string, string>).businessId);
    const input = req.body as z.infer<typeof command>;
    try {
      res.json(
        await auth.transaction(async (tx) => {
          const { business: b, user } = await access(auth, tx, ctx(res), businessId);
          const now = new Date(),
            today = businessDay(now, b.timezone),
            actorId = user.id;
          if (input.action === 'confirmStart') return confirmLedgerStart(tx, b, actorId, earlierBusinessDay(b, now), input);
          if (input.action === 'open' || input.action === 'close' || input.action === 'closeYear') {
            // A pre-upgrade form only knows the original cutover. Never open
            // or close a wider period than the owner reviewed on this device.
            const expected = input.expectedStart ?? businessDay(b.booksStartedAt, b.timezone);
            if (expected !== ledgerStartDay(b)) fail('REVISION_CONFLICT');
          }
          if (input.action === 'open') {
            if (
              input.currency !== b.baseCurrency ||
              (await tx.authAudit.findFirst({
                where: { businessId, action: 'books.open', createdAt: { gte: b.booksStartedAt } },
              }))
            )
              fail('REVISION_CONFLICT');
            const value = (v: string) => exactMoney(v, currencyDigits(input.currency));
            const balances = {
              cash: value(input.cash),
              bank: value(input.bank),
              inventory: value(input.inventory),
              card: value(input.card),
              supplier: -value(input.supplier),
              refund: -value(input.refund),
              tax: -value(input.tax),
            };
            if (!b.booksNeedsOpening && balances.inventory) fail('USE_OPENING_STOCK', 422);
            const capital = -Object.values(balances).reduce((s, v) => s + v, 0n);
            await post(
              tx,
              {
                businessId,
                source: 'INITIAL',
                sourceId: businessId,
                reference: '',
                currency: input.currency,
                postedAt: await openingInstant(tx, b),
                actorId,
              },
              { ...balances, capital },
            );
            await tx.business.update({ where: { id: businessId }, data: { booksNeedsOpening: false } });
          } else if (input.action === 'close' || input.action === 'closeYear') {
            if (input.action === 'close' && input.expectedClosedThrough !== undefined &&
                input.expectedClosedThrough !== b.booksClosedThrough) fail('REVISION_CONFLICT');
            const advances = input.day > (b.booksClosedThrough ?? '');
            if (
              b.booksNeedsOpening ||
              input.day > latestCloseDay(b, now) ||
              input.day < ledgerStartDay(b) ||
              (input.action === 'close' && !advances)
            )
              fail('INVALID_PERIOD', 422);
            const annual = input.action === 'closeYear'
              ? await yearEndPlan(tx, businessId, b.booksClosedThrough, latestCloseDay(b, now))
              : null;
            if (input.action === 'closeYear' && (annual?.preview.day !== input.day || annual.preview.token !== input.token))
              fail('YEAR_CLOSE_CHANGED');
            const start = ledgerStartDay(b);
            const pending = await tx.$queryRaw<{ id: string }[]>`
              SELECT c.id FROM cash_closes c WHERE c.business_id=${businessId}::uuid
                AND c.day BETWEEN ${start} AND ${input.day} AND c.day > ${b.booksClosedThrough ?? ''}
                AND c.variance <> 0 AND NOT EXISTS (
                  SELECT 1 FROM journal_entries j WHERE j.business_id=c.business_id
                    AND j.source='CASH_VARIANCE' AND j.source_id=c.id
                ) LIMIT 1`;
            if (pending.length) fail('CASH_VARIANCE_PENDING');
            // Recheck under the same serializable transaction as the lock.
            const until = new Date(Date.parse(input.day) + 86400000).toISOString().slice(0, 10);
            if (await firstOpenDrawer(tx, b, until)) fail('CASH_CLOSE_REQUIRED');
            // Backdated invoices can precede their receipts. Check the cumulative
            // inventory account through the requested day in each currency.
            const negative = await tx.$queryRaw<{ currency: string }[]>`
              SELECT e.currency FROM journal_entries e
              JOIN journal_lines l ON l.business_id=e.business_id AND l.entry_number=e.number
              WHERE e.business_id=${businessId}::uuid AND e.day<=${input.day} AND l.purpose='inventory'
              GROUP BY e.currency HAVING SUM(l.amount)<0 LIMIT 1`;
            if (negative.length) fail('NEGATIVE_INVENTORY');
            // Serialize even when posting a closing journal inside an existing
            // lock. Never move the boundary backwards during a catch-up close.
            await tx.business.update({
              where: { id: businessId }, data: { booksClosedThrough: advances ? input.day : b.booksClosedThrough },
            });
            if (input.action === 'closeYear') {
              if (!annual) fail('YEAR_CLOSE_CHANGED');
              if (advances) await tx.authAudit.create({ data: {
                businessId, userId: actorId, action: 'books.close',
                changes: { action: 'close', day: input.day, previous: b.booksClosedThrough, annual: true },
              } });
              return closeYear(tx, businessId, actorId, now, annual);
            }
          } else if (input.action === 'reopen') {
            if (input.day !== b.booksClosedThrough) fail('REVISION_CONFLICT');
            const { id, previous, preview } = await reopenPlan(tx, businessId, b.booksStartedAt, input.day);
            if (input.reopenToken !== preview.reopenToken) fail('YEAR_CLOSE_CHANGED');
            await tx.business.update({ where: { id: businessId }, data: { booksClosedThrough: previous } });
            await reverseYearEnds(tx, businessId, actorId, now, input.day, previous, input.reason);
            await tx.authAudit.create({ data: {
              businessId, userId: actorId, action: 'books.reopen', targetId: id,
              changes: { action: input.action, day: input.day, reason: input.reason },
            } });
            return { ok: true };
          } else {
            const entry = await tx.journalEntry.findFirst({
              where: { businessId, number: input.number, ...pendingMatch },
              include: { lines: true },
            });
            if (!entry) {
              const existing = await tx.journalEntry.findFirst({
                where: { businessId, number: input.number },
                select: { number: true },
              });
              if (!existing) fail('NOT_FOUND', 404);
              fail('REVISION_CONFLICT');
            }
            const line = entry.lines.find(
              (l) => l.purpose === 'card' || (entry.source !== 'INITIAL' && l.purpose === 'bank'),
            );
            if (!line) fail('VALIDATION_ERROR', 422);
            const currency = entry.currency,
              digits = currencyDigits(currency),
              fee = exactMoney(input.fee, digits);
            const gross = scaled(line.amount.toFixed(4)),
              net = gross - fee;
            if (
              (line.purpose === 'bank' && fee !== 0n) ||
              (gross > 0n && net <= 0n) ||
              exactMoney(input.amount, digits) !== (net < 0n ? -net : net)
            )
              fail('MATCH_AMOUNT', 422);
            const day = input.day ?? today;
            if (day < entry.day || day > today) fail('INVALID_PERIOD', 422);
            if (b.booksClosedThrough && day <= b.booksClosedThrough) fail('PERIOD_CLOSED');
            const postedAt = day === today ? now : (await tx.$queryRaw<{ at: Date }[]>`
              SELECT (${day}::date + time '12:00') AT TIME ZONE ${b.timezone} AS at`)[0]!.at;
            if (businessDay(postedAt, b.timezone) !== day) fail('INVALID_PERIOD', 422);
            const match = await tx.bankMatch.create({
              data: {
                businessId,
                entryNumber: entry.number,
                reference: input.reference,
                day,
                amount: input.amount,
                actorId,
              },
            });
            if (line.purpose === 'card')
              await post(
                tx,
                {
                  businessId,
                  locationId: entry.locationId ?? undefined,
                  source: 'SETTLEMENT',
                  sourceId: match.id,
                  reference: input.reference,
                  currency,
                  postedAt,
                  actorId,
                },
                { bank: net, card: -gross, fees: fee },
              );
          }
          await tx.authAudit.create({
            data: {
              businessId,
              userId: actorId,
              action: 'books.' + input.action,
              changes:
                input.action === 'open'
                  ? { currency: input.currency }
                  : input.action === 'match'
                    ? { entry: input.number, day: input.day ?? today }
                    : { ...input, previous: b.booksClosedThrough },
            },
          });
          return { ok: true };
        }),
      );
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') fail('REVISION_CONFLICT');
      throw e;
    }
  });
  return router;
}
