import { numericInput } from '../../lib/numericInput';
import { LoadingState } from '../page-layout/PageResults';
import RequiredMark from '../RequiredMark';
import { formatQuantity } from '../../lib/quantity';
import { currencyPrecision, formatMoneyAmount, roundedLineValue } from '../../lib/currencyFormat';
import CopyableCode from '@/components/CopyableCode';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { useState } from 'react';
import { useResource } from './useBusinessApi';
import { Field } from '../auth-v2/Fields';
import { Feedback, Modal, buttonClass, panelClass, primaryClass } from './UI';
import { decimalPattern, format, scale, scaleTotal } from '../completion-v2/Shared';

const copy = {
  en: {
    title: 'Which cost do we use to calculate profit?',
    current: 'We use the product cost. Discounted purchases update the average cost at the receiving location.',
    hint: 'If you buy the same product at different prices, you can use the cost of the oldest items first. When those sell out, we use the next purchase cost.',
    active: 'You’re using the oldest purchase cost first.',
    activeHint:
      'Each sale uses the cost of the oldest units still in stock at that location. Once they sell out, we use the next purchase cost.',
    example: 'You buy 2 bottles for 5 each, then 2 more for 7 each. You sell each bottle for 9.',
    first: 'First 2 bottles',
    next: 'Next 2 bottles',
    profit: 'Profit per bottle before other expenses',
    effect: 'Your selling prices and past sales stay the same.',
    review: 'Review stock and costs',
    openingHint:
      'For each product, we’ll treat the stock already at each location as one batch. Enter the cost of one unit. If a quantity is wrong, correct it in Stock count first.',
    before: 'Stock value now',
    after: 'Stock value after the change',
    impact: 'The difference counts towards today’s profit.',
    permanent: 'Once you start, you can’t switch back.',
    confirm: 'I checked the quantities and costs. Use the oldest purchase cost first for future sales.',
    activate: 'Use oldest cost first',
    location: 'Location',
    quantity: 'In stock',
    cost: 'Cost per unit',
    blocked: 'Finish transfers that are still on the way, then reload this list.',
    empty: 'No stock to check. We’ll use the costs on your next deliveries.',
    FIFO_REVIEW_REQUIRED: 'Check the quantity and cost of each product before continuing.',
    FIFO_ALREADY_ACTIVE:
      'Someone already confirmed different costs. Your changes were not applied. Reload to see the current setting.',
    OWNER_PIN_REQUIRED: 'Unlock the accounting settings with your owner PIN first.',
    FIFO_TRANSFERS_OPEN: 'Finish transfers that are still on the way, then reload this list.',
    FIFO_REVIEW_TOO_LARGE: 'There are too many items to review at once. Contact support for help.',
    success: 'New sales now use the oldest purchase cost first.',
  },
  ar: {
    title: 'أيّ تكلفة نعتمد لحساب ربحك؟',
    current: 'نستخدم تكلفة المنتج، وعند استلام مشتريات بخصم نحدّث متوسط التكلفة في موقع الاستلام.',
    hint: 'إذا اشتريت المنتج نفسه بأسعار مختلفة، يمكنك البدء بتكلفة الدفعة الأقدم. بعد بيع كل قطعها نستخدم تكلفة الدفعة التالية.',
    active: 'تستخدم الآن تكلفة الدفعة الأقدم أولاً.',
    activeHint: 'عند البيع نستخدم تكلفة أقدم دفعة متبقية في هذا الموقع. بعد بيع كل قطعها نستخدم تكلفة الدفعة التالية.',
    example: 'اشتريت عبوتين بسعر 5 للعبوة، ثم عبوتين بسعر 7 للعبوة. بعت كل عبوة بسعر 9.',
    first: 'أول عبوتين',
    next: 'العبوتان التاليتان',
    profit: 'ربح كل عبوة قبل المصاريف الأخرى',
    effect: 'تبقى أسعار البيع والمبيعات السابقة كما هي.',
    review: 'مراجعة المخزون والتكاليف',
    openingHint:
      'سنعتبر الكمية الموجودة حالياً من كل منتج في كل موقع دفعة واحدة. أدخل تكلفة القطعة الواحدة. إذا كانت الكمية غير صحيحة، صحّحها من شاشة الجرد أولاً.',
    before: 'قيمة المخزون الآن',
    after: 'قيمة المخزون بعد التعديل',
    impact: 'يدخل فرق القيمة في حساب ربح اليوم.',
    permanent: 'بعد التفعيل لا يمكنك الرجوع إلى الطريقة السابقة.',
    confirm: 'راجعت الكميات والتكاليف وأوافق على استخدام تكلفة الدفعة الأقدم أولاً في المبيعات القادمة.',
    activate: 'اعتماد تكلفة الدفعة الأقدم أولاً',
    location: 'الموقع',
    quantity: 'الكمية المتوفرة',
    cost: 'تكلفة القطعة الواحدة',
    blocked: 'أكمل تحويلات المخزون التي ما زالت في الطريق ثم أعد تحميل القائمة.',
    empty: 'لا توجد بضاعة لمراجعتها. سنستخدم التكاليف المسجّلة عند استلام البضاعة القادمة.',
    FIFO_REVIEW_REQUIRED: 'راجع كمية كل منتج وتكلفته قبل المتابعة.',
    FIFO_ALREADY_ACTIVE: 'سبق تأكيد تكاليف مختلفة. لم تُحفظ تعديلاتك. أعد تحميل الصفحة لعرض الإعداد الحالي.',
    OWNER_PIN_REQUIRED: 'افتح إعدادات المحاسبة برمز المالك أولاً.',
    FIFO_TRANSFERS_OPEN: 'أكمل تحويلات المخزون التي ما زالت في الطريق ثم أعد تحميل القائمة.',
    FIFO_REVIEW_TOO_LARGE: 'عدد المنتجات كبير لمراجعتها دفعة واحدة. تواصل مع الدعم للمساعدة.',
    success: 'نعتمد الآن تكلفة الدفعة الأقدم أولاً في المبيعات الجديدة.',
  },
};

function CostExample({ c }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
      <p className="leading-6">{c('example')}</p>
      <p className="mt-3 font-semibold">{c('profit')}</p>
      <dl className="mt-1 divide-y divide-slate-200">
        {['first', 'next'].map((key, i) => (
          <div key={key} className="flex flex-wrap items-center justify-between gap-x-3 py-1.5">
            <dt>{c(key)}</dt>
            <dd dir="ltr" className="tabular-nums">
              9 − {i ? 7 : 5} = <strong className="text-emerald-800">{i ? 2 : 4}</strong>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function StockValueChange({ data, costs, c }) {
  const digits = currencyPrecision(data.currency);
  let before = 0n,
    after = 0n;
  for (const line of data.lines) {
    const quantity = scale(line.quantity);
    const cost = scale(costs[line.balanceId] ?? line.suggestedCost);
    if (cost === null || cost < 0n) return null;
    const suggested = scale(line.suggestedCost);
    const original = scaleTotal(line.carryingValue) ?? roundedLineValue(quantity, suggested, digits);
    before += original;
    after += cost === suggested ? original : roundedLineValue(quantity, cost, digits);
  }
  if (before === after) return null;
  return (
    <>
      <dl>
        {Object.entries({ before, after }).map(([label, amount]) => (
          <div key={label} className="flex flex-wrap justify-between gap-x-3">
            <dt>{c(label)}</dt>
            <dd dir="ltr" className="font-semibold tabular-nums break-all">
              {formatMoneyAmount(format(amount), data.currency)}
            </dd>
          </div>
        ))}
      </dl>
      <p>{c('impact')}</p>
    </>
  );
}

function OpeningReview({ context, api, c, lang, close, done, returnFocus }) {
  const { data, error, reload } = useResource(api, `/businesses/${context.business.id}/operations/fifo-review`),
    [costs, setCosts] = useState({}),
    [confirmed, setConfirmed] = useState(false),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState('');
  const draft = useLocalDraft('fifo-opening-costs', { costs }, (saved) => {
    setCosts(saved.costs);
    setConfirmed(false);
  });
  const blocked = data?.inTransit > 0;
  async function submit(e) {
    e.preventDefault();
    if (busy || !data || !confirmed || blocked) return;
    setBusy(true);
    setFailure('');
    try {
      const lines = data.lines.map((l) => ({
        balanceId: l.balanceId,
        unitCost: costs[l.balanceId] ?? l.suggestedCost,
      }));
      const saved = await api(`/businesses/${context.business.id}/operations/fifo-activate`, {
        method: 'POST',
        body: { snapshot: data.snapshot, confirmed: true, lines },
      });
      draft.clear();
      done(saved, data.currency);
    } catch (e) {
      setFailure(e.message);
      setConfirmed(false);
    } finally {
      setBusy(false);
    }
  }
  const refresh = () => {
    setConfirmed(false);
    setCosts({});
    setFailure('');
    reload();
  };
  return (
    <Modal
      title={c('review')}
      description={data?.lines.length ? c('openingHint') : undefined}
      {...{ c, lang, close, busy, returnFocus }}
    >
      <LocalDraftNotice {...{ draft, lang, busy }} />
      <Feedback c={c} error={error || failure} retry={refresh} />
      {!data && !error && <LoadingState>{c('loading')}</LoadingState>}
      {data &&
        (data.activeSince ? (
          <p>{c('active')}</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            {blocked && (
              <div className="space-y-2">
                <p role="alert" className="text-amber-800">
                  {c('blocked')}
                </p>
                <button type="button" className={buttonClass} onClick={refresh}>
                  {c('reload')}
                </button>
              </div>
            )}
            {!data.lines.length ? (
              <p>{c('empty')}</p>
            ) : (
              <ul className="space-y-4 max-h-80 overflow-y-auto">
                {data.lines.map((l) => (
                  <li key={l.balanceId} className="rounded-lg border border-slate-200 p-3 space-y-2 break-words">
                    <p className="font-semibold">
                      {l.name} <CopyableCode className="text-xs text-slate-500">{l.sku}</CopyableCode>
                    </p>
                    <p className="text-sm">
                      {c('location')}: {l.location} · {c('quantity')}: <bdi>{formatQuantity(l.quantity)}</bdi>
                    </p>
                    <Field
                      id={`fifo-cost-${l.balanceId}`}
                      label={`${c('cost')} (${data.currency})`}
                      value={costs[l.balanceId] ?? l.suggestedCost}
                      required
                      inputMode="decimal"
                      dir="ltr"
                      pattern={decimalPattern}
                      disabled={busy}
                      {...numericInput(value => {
                        setCosts((v) => ({ ...v, [l.balanceId]: value }));
                        setConfirmed(false);
                      })}
                    />
                  </li>
                ))}
              </ul>
            )}
            <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-700" aria-live="polite">
              <StockValueChange {...{ data, costs, c }} />
              <p>{c('permanent')}</p>
            </div>
            <label className="flex gap-2 items-start text-sm">
              <input
                type="checkbox"
                className="mt-1 accent-emerald-600"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
                disabled={busy || blocked}
                required
              />
              <span>
                {c('confirm')}
                <RequiredMark />
              </span>
            </label>
            <button type="submit" className={primaryClass} disabled={busy || !confirmed || blocked}>
              {c(busy ? 'saving' : 'activate')}
            </button>
          </form>
        ))}
    </Modal>
  );
}

export default function FifoSettings({ context, api, c: parentCopy, lang, onActivated, activeSince }) {
  const [trigger, setTrigger] = useState(null),
    [activated, setActivated] = useState(false),
    c = (key) => copy[lang]?.[key] || copy.en[key] || parentCopy(key);
  if (!context.permissions['migration.manage']) return null;
  const active = activated || activeSince || context.business.fifoStartedAt;
  return (
    <section className={`${panelClass} space-y-3 max-w-3xl`} data-testid="fifo-settings">
      <h2 className="text-lg font-bold">{c('title')}</h2>
      {active ? (
        <p role="status" className="text-sm font-semibold text-emerald-800">
          {c(activated ? 'success' : 'active')}
        </p>
      ) : (
        <p className="text-sm font-medium text-slate-700">{c('current')}</p>
      )}
      <p className="text-sm leading-6 text-slate-600">{c(active ? 'activeHint' : 'hint')}</p>
      <CostExample c={c} />
      {!active && (
        <>
          <p className="text-sm text-slate-600">{c('effect')}</p>
          <button className={buttonClass} onClick={(e) => setTrigger(e.currentTarget)}>
            {c('review')}
          </button>
        </>
      )}
      {trigger && (
        <OpeningReview
          {...{ context, api, c, lang }}
          returnFocus={trigger}
          close={() => setTrigger(null)}
          done={(saved, currency) => {
            setActivated(true);
            setTrigger(null);
            onActivated?.(saved, currency);
          }}
        />
      )}
    </section>
  );
}
