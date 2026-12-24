import { displayDay } from '../../lib/displayDate';
import { useState } from 'react';
import { formatQuantity } from '../../lib/quantity';
import { Field } from '../auth-v2/Fields';
import { decimalPattern } from '../completion-v2/Shared';
import { Feedback, LoadingState, Pager, Select, Table, primaryClass, panelClass } from './UI';
import { mutedButtonClass } from '../page-layout/tokens';
import { useResource } from './useBusinessApi';

const labels = {
  sales: ['Net sales', 'صافي المبيعات'],
  cost: ['Cost of goods sold', 'تكلفة البضاعة المباعة'],
  gross: ['Gross profit', 'مجمل الربح'],
  expenses: ['Expenses', 'المصاريف'],
  adjustments: ['Stock adjustments and losses', 'فروقات المخزون والخسائر'],
  purchaseDiscounts: ['Supplier invoice discounts', 'خصومات فواتير المشتريات'],
  profit: ['Net profit', 'صافي الربح'],
  assets: ['Assets', 'الأصول'],
  liabilities: ['Liabilities', 'الالتزامات'],
  capital: ['Capital less withdrawals', 'رأس المال بعد المسحوبات'],
  earnings: ['Cumulative earnings', 'الأرباح المتراكمة'],
  equity: ['Equity', 'حقوق الملكية'],
  debit: ['Debit', 'مدين'],
  credit: ['Credit', 'دائن'],
  opening: ['Opening balance', 'الرصيد الافتتاحي'],
  closing: ['Closing balance', 'الرصيد الختامي'],
  account: ['Account', 'الحساب'],
  from: ['From', 'من'],
  to: ['Through', 'حتى'],
  location: ['Location', 'الموقع'],
  all: ['All locations', 'جميع المواقع'],
  currency: ['Currency', 'العملة'],
  save: ['Confirm', 'تأكيد'],
  savedBooks: ['Saved successfully', 'تم الحفظ بنجاح'],
  amount: ['Statement amount', 'المبلغ في كشف البنك'],
  fee: ['Card fee', 'رسوم البطاقة'],
  reference: ['Bank transaction ID', 'رقم العملية البنكية'],
  match: ['Confirm match', 'تأكيد المطابقة'],
  reason: ['Reason for reopening', 'سبب إعادة الفتح'],
  reopen: ['Reopen last period', 'إعادة فتح آخر فترة'],
  lock: ['Close through this date', 'إقفال حتى هذا التاريخ'],
  closed: ['Closed through', 'مغلق حتى'],
  start: ['Books start on', 'بداية السجلات'],
  running: ['Running balance', 'الرصيد التراكمي'],
  MATCH_AMOUNT: [
    'The statement amount must match the payment after fees.',
    'يجب أن يطابق مبلغ الكشف قيمة الدفعة بعد الرسوم.',
  ],
  INVALID_PERIOD: [
    'Choose a completed day after the last close and confirm opening balances first.',
    'اختر يوماً منتهياً بعد آخر إقفال وأكّد الأرصدة الافتتاحية أولاً.',
  ],
  PERIOD_CLOSED: ['Reopen this period before posting.', 'أعد فتح الفترة قبل التسجيل.'],
  UNBALANCED_ENTRY: ['The totals do not balance. Review the journal.', 'الإجماليات غير متوازنة. راجع اليومية.'],
  PLAN_FEATURE_REQUIRED: [
    'Accounting reports are available with Growth and Pro.',
    'التقارير المحاسبية متاحة في خطتي النمو والاحترافية.',
  ],
  FIFO_ACTIVATION: ['Started using the oldest purchase cost first', 'بدء اعتماد تكلفة الدفعة الأقدم أولاً'],
  PRODUCT_DELETED: ['Product deleted', 'حذف منتج'],
  CATALOGUE_COST: ['Purchase cost updated', 'تعديل تكلفة الشراء'],
  TRANSFER_OUT: ['Stock sent to another location', 'بضاعة محوّلة إلى موقع آخر'],
  TRANSFER_IN: ['Stock received from another location', 'بضاعة مستلمة من موقع آخر'],
  TRANSFER_RETURN: ['Stock returned to source', 'بضاعة معادة إلى موقع الإرسال'],
  TRANSFER_DISPATCH: ['Stock in transit', 'بضاعة في الطريق'],
  LOYALTY_GIFT: ['Loyalty gift', 'هدية ولاء'],
  INITIAL: ['Opening balances', 'الأرصدة الافتتاحية'],
  SALE: ['Sale', 'بيع'],
  SALE_PAYMENT: ['Sale payment', 'تحصيل فاتورة بيع'],
  PURCHASE_DISCOUNT: ['Purchase discount', 'خصم مشتريات'],
  RECEIPT: ['Goods received', 'استلام بضاعة'],
  LOSS: ['Transfer loss', 'فاقد تحويل'],
  OPENING: ['Opening stock', 'مخزون افتتاحي'],
  CASH_VARIANCE: ['Cash over and short', 'فروقات الصندوق'],
  NEGATIVE_INVENTORY: [
    'Inventory has a negative balance at this date. Review receipt and sale dates before closing.',
    'رصيد المخزون سالب في هذا التاريخ. راجع تواريخ الاستلام والبيع قبل الإقفال.',
  ],
  CASH_CLOSE_REQUIRED: ['Close all drawers with cash activity in Treasury before closing this period.', 'أغلق الصناديق التي شهدت حركة نقدية من الخزينة قبل إقفال الفترة.'],
  CASH_VARIANCE_PENDING: ['Review and approve outstanding cash differences in Treasury before closing.', 'راجع فروقات الصندوق واعتمدها في الخزينة قبل الإقفال.'],
  SETTLEMENT: ['Card settlement', 'تسوية بطاقة'],
  COUNT: ['Stock count', 'جرد'],
  DAMAGE: ['Damage', 'تلف'],
  reversed: ['Reversed by', 'عُكس بالقيد'],
  reverses: ['Reversal of', 'عكس القيد'],
};
const money = (v) => (
  <bdi dir="ltr" className="tabular-nums">
    {String(v).replace(/(\.\d{2})00$/, '$1')}
  </bdi>
);
const cell = 'p-3 whitespace-nowrap';
function Source({ api, path, ar, t }) {
  const [open, setOpen] = useState(false);
  const { data, error, reload } = useResource(api, open ? path : null);
  return (
    <div className="space-y-2 break-words">
      <button className={mutedButtonClass} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {ar ? 'العملية الأصلية' : 'Source transaction'}
      </button>
      {open && (
        <>
          <Feedback error={error} c={t} retry={reload} />
          {!data && !error && <LoadingState>{t('loading')}</LoadingState>}
          {data && (
            <>
              <p>{[data.actor, data.method && t(data.method), data.detail].filter(Boolean).join(' · ')}</p>
              <ul>
                {data.items?.map((l, i) => (
                  <li key={i}>
                    {l.name} · <bdi>{l.sku}</bdi> ·{' '}
                    <bdi>{formatQuantity(l.quantity)} {l.unit}</bdi>
                    {l.previousCost !== undefined && (
                      <p className="text-slate-600">
                        {ar ? 'تكلفة القطعة قبل التعديل وبعده' : 'Unit cost before and after'}{' '}
                        <bdi dir="ltr" className="tabular-nums">{formatQuantity(l.previousCost)} → {formatQuantity(l.unitCost)} {data.currency}</bdi>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
function Lines({ items, t }) {
  return (
    <Table tools={false} compact headers={['account', 'debit', 'credit']} c={t}>
      {items.map(({ name, amount }) => (
        <tr key={name}>
          <td className="p-3">{name}</td>
          <td className={cell}>{amount.startsWith('-') ? '—' : money(amount)}</td>
          <td className={cell}>{amount.startsWith('-') ? money(amount.slice(1)) : '—'}</td>
        </tr>
      ))}
    </Table>
  );
}
function Setup({ data, t, ar, names, submit, busy, baseCurrency, reload }) {
  const [through, setThrough] = useState('');
  const missing = data.pendingCashClose;
  const yesterday = new Date(Date.parse(data.today) - 86400000).toISOString().slice(0, 10);
  const lastDay = data.latestCloseDay ?? yesterday;
  const blocked = through > lastDay || (missing && through >= missing.day);
  const location = missing && data.locations.find((row) => row.id === missing.locationId);
  const nextDay = data.closedThrough && new Date(Date.parse(data.closedThrough) + 86400000).toISOString().slice(0, 10);
  const firstDay = nextDay && nextDay > data.start ? nextDay : data.start;
  const opening = ['cash', 'bank', 'card', ...(data.needsOpening ? ['inventory'] : []), 'supplier', 'refund', 'tax'];
  return (
    <div className="space-y-4">
      {data.canOpen && data.closedThrough && <p>{t('PERIOD_CLOSED')}</p>}
      {data.canOpen && !data.closedThrough && (
        <form
          className={panelClass + ' space-y-4'}
          onSubmit={(e) => submit(e, { action: 'open', inventory: '0', currency: baseCurrency })}
        >
          <h4 className="font-semibold">
            {t('INITIAL')} · {baseCurrency}
          </h4>
          <p className="text-sm text-slate-600">
            {ar
              ? 'أدخل الأرصدة قبل أول عملية في السجلات. لا تكرر العمليات المسجلة. يُحسب رأس المال من الفرق. يمكن تأكيد الأرصدة مرة واحدة فقط.'
              : 'Enter balances before the first recorded transaction. Exclude recorded activity. The difference becomes opening capital. Confirm once only.'}
          </p>
          <p className="text-sm text-slate-600">
            {data.needsOpening
              ? ar
                ? 'أدخل قيمة المخزون الموجود فقط. لن تتغير الكميات.'
                : 'Enter the value of existing stock only. Quantities stay unchanged.'
              : ar
                ? 'سجّل مخزون بداية النشاط من صفحة «الرصيد الافتتاحي».'
                : 'Use the opening stock workflow for inventory.'}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            {opening.map((k) => (
              <Field
                key={k}
                id={'initial-' + k}
                name={k}
                label={names[k]}
                defaultValue="0"
                inputMode="decimal"
                pattern={decimalPattern}
                required
              />
            ))}
          </div>
          <label className="flex gap-2 text-sm">
            <input type="checkbox" required />
            {ar ? 'راجعت أرصدة البداية ولن يتم تكرارها' : 'I verified these opening balances and excluded duplicates.'}
          </label>
          <button className={primaryClass} disabled={busy}>
            {t('save')}
          </button>
        </form>
      )}
      <form className={panelClass + ' space-y-4'} onSubmit={(e) => blocked ? e.preventDefault() : submit(e, { action: 'close' })}>
        <p className="text-sm">
          {ar
            ? 'الإقفال يمنع تسجيل قيود في جميع المواقع والعملات حتى التاريخ المختار.'
            : 'Closing blocks postings for every location and currency through the selected day.'}
        </p>
        {lastDay < yesterday && <p className="text-sm text-amber-900">
          {ar ? 'يجب انتهاء اليوم في توقيت الدفاتر وتوقيت التقارير. آخر يوم متاح للإقفال' :
            'The day must end in both the ledger and reporting timezones. You can close through'}{' '}
          <bdi dir="ltr">{displayDay(lastDay, ar ? 'ar' : 'en')}</bdi>
        </p>}
        {missing && <div role="status" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold break-words">
            {ar ? 'أول صندوق غير مغلق' : 'First unclosed drawer'} · <bdi>{location?.name}</bdi> · <bdi dir="ltr">{displayDay(missing.day, ar ? 'ar' : 'en')}</bdi>
          </p>
          <p>{ar ? 'لإقفال هذه الفترة حتى ذلك اليوم أو بعده، أغلق الصندوق من الخزينة ثم حدّث الحالة.' :
            'To close through this date or later, close the drawer in Treasury, then refresh its status.'}</p>
          <button type="button" disabled={busy} onClick={reload}
            className="rounded font-semibold underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-600">
            {ar ? 'تحديث الحالة' : 'Refresh status'}
          </button>
        </div>}
        <Field
          label={t('lock')}
          value={through}
          onChange={(event) => setThrough(event.target.value)}
          type="date"
          id="books-day"
          name="day"
          required
          min={firstDay}
          disabled={busy || firstDay > lastDay || data.needsOpening}
          max={lastDay}
        />
        <button className={primaryClass} disabled={busy || data.needsOpening || firstDay > lastDay || blocked}>
          {t('lock')}
        </button>
      </form>
      {data.closedThrough && (
        <form
          className={panelClass + ' space-y-4'}
          onSubmit={(e) => submit(e, { action: 'reopen', day: data.closedThrough })}
        >
          <Field
            id="reopen-reason"
            name="reason"
            label={t('reason')}
            placeholder={ar ? 'مثال، مراجعة إقفال الصندوق' : 'e.g. Review a missed till close'}
            minLength={5}
            maxLength={500}
            required
          />
          <button className={mutedButtonClass} disabled={busy}>
            {t('reopen')}
          </button>
        </form>
      )}
    </div>
  );
}

export default function Books({ context, api, c, lang, accounts, view, title, initialLedger }) {
  const ar = lang === 'ar',
    t = (k) => labels[k]?.[ar ? 1 : 0] ?? c(k);
  const names = Object.fromEntries(
    accounts
      .filter((a) => a.purpose && !a.purpose.startsWith('group_'))
      .map((a) => [a.purpose, a.name]),
  );
  const [filters, setFilters] = useState(
    view === 'ledger' ? (initialLedger ?? { account: 'cash' }) : view === 'match' ? { pending: '1' } : {},
  );
  const [page, setPage] = useState(1),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const root = '/businesses/' + context.business.id + '/books';
  const path = root + '?' + new URLSearchParams({ ...filters, page, ...(view === 'setup' && {closing:'1'}) });
  const { data, error: loadError, reload } = useResource(api, path, { retainOnReload: true });
  const change = (key) => (event) => {
    const next = { ...filters, [key]: event.target.value };
    if (!next[key]) delete next[key];
    setPage(1);
    setFilters(next);
    setNotice('');
    setError('');
  };
  async function submit(event, fields) {
    event.preventDefault();
    if (busy) return;
    const body = { ...fields, ...Object.fromEntries(new FormData(event.currentTarget)), confirm: true };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(root, { method: 'POST', body });
      setNotice('savedBooks');
      setPage(1);
      reload();
    } catch (e) {
      setError(e.message);
      if (e.message === 'CASH_CLOSE_REQUIRED') reload();
    } finally {
      setBusy(false);
    }
  }
  const trial = data?.trial ?? [],
    account = trial.find((a) => a.purpose === filters.account);
  const summary =
    view === 'balance'
      ? ['assets', 'liabilities', 'capital', 'earnings', 'equity']
      : ['sales', 'cost', 'gross', 'expenses', 'adjustments', 'purchaseDiscounts', 'profit'];
  return (
    <section className="space-y-4 min-w-0">
      <h3 className="text-lg font-bold">{title}</h3>
      <Feedback error={loadError || error} notice={notice} c={t} retry={loadError ? reload : undefined} />
      {view !== 'setup' && loadError !== 'PLAN_FEATURE_REQUIRED' && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {view !== 'balance' && (
            <Field id="books-from" type="date" label={t('from')} value={filters.from || ''} onChange={change('from')} />
          )}
          <Field id="books-to" type="date" label={t('to')} value={filters.to || ''} onChange={change('to')} />
          {data && data.currencies.length > 1 && (
            <Select id="books-currency" label={t('currency')} value={data.currency} onChange={change('currency')}>
              {data.currencies.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          )}
          {data && view !== 'balance' && (
            <Select
              id="books-location"
              label={t('location')}
              value={filters.locationId || ''}
              onChange={change('locationId')}
            >
              <option value="">{t('all')}</option>
              {data.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          )}
          {view === 'ledger' && (
            <Select id="ledger-account" label={t('account')} value={filters.account} onChange={change('account')}>
              {Object.entries(names).map(([k, n]) => (
                <option key={k} value={k}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}
      {!data && !loadError && <LoadingState>{c('loading')}</LoadingState>}
      {data && (
        <>
          <p className="text-sm text-slate-600">
            {data.currency} · {t('start')} <bdi>{displayDay(data.start, lang)}</bdi>
            {data.closedThrough && (
              <>
                {' '}
                · {t('closed')} <bdi>{displayDay(data.closedThrough, lang)}</bdi>
              </>
            )}
          </p>
          {data.stockReview && (
            <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {ar
                ? 'التقارير مؤقتة. راجع قيمة المخزون والعملات والأرصدة الافتتاحية قبل اعتماد الأرباح والميزانية.'
                : 'Provisional figures. Check stock valuation, currencies and opening balances before relying on profit or equity.'}
            </p>
          )}
          {data.needsOpening && (
            <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              {ar
                ? 'الأرقام غير مكتملة. أكّد أرصدة البداية من الأرصدة والإقفال.'
                : 'Figures are incomplete. Confirm opening balances in Opening and closing.'}
            </p>
          )}
          {view === 'setup' && (
            <Setup key={data.closedThrough || 'open'} {...{ data, t, ar, names, submit, busy, reload }} baseCurrency={context.business.baseCurrency} />
          )}
          {['income', 'balance'].includes(view) && (
            <dl className={panelClass + ' divide-y divide-slate-100'}>
              {summary.filter((k) => data.metrics[k] !== undefined).map((k) => (
                <div
                  key={k}
                  className={
                    'flex justify-between gap-3 py-3 ' +
                    (['gross', 'profit', 'equity'].includes(k) ? 'font-bold' : 'text-sm')
                  }
                >
                  <dt>{t(k)}</dt>
                  <dd>{money(data.metrics[k])}</dd>
                </div>
              ))}
            </dl>
          )}
          {view === 'trial' && (
            <Table
              tools={false}
              compact
              headers={['account', 'opening', 'debit', 'credit', 'closing']}
              c={t}
              empty={!trial.length}
            >
              {trial.map((row) => (
                <tr key={row.purpose}>
                  <td className={cell}>{names[row.purpose]}</td>
                  {['opening', 'debit', 'credit', 'balance'].map((k) => (
                    <td key={k} className={cell}>
                      {money(row[k])}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-bold">
                <td className={cell}>{c('total')}</td>
                <td />
                <td className={cell}>{money(data.metrics.debit)}</td>
                <td className={cell}>{money(data.metrics.credit)}</td>
                <td />
              </tr>
            </Table>
          )}
          {['ledger', 'trial'].includes(view) && (
            <p className="text-sm text-slate-600">
              {ar
                ? 'الأرصدة الموجبة مدينة والسالبة دائنة.'
                : 'Positive balances are debits. Negative balances are credits.'}
            </p>
          )}
          {view === 'ledger' && (
            <p className={panelClass + ' text-sm'}>
              {t('opening')} {money(account?.opening ?? '0')} · {t('closing')} {money(account?.balance ?? '0')}
            </p>
          )}
          {['journal', 'ledger', 'match'].includes(view) && (
            <>
              {view === 'match' && (
                <p className="text-sm text-slate-600">
                  {ar
                    ? 'اختر تاريخ التسوية كما ورد في كشف البنك. تُسجّل الرسوم في التاريخ نفسه.'
                    : 'Use the settlement date on your bank statement. Fees post on the same date.'}
                </p>
              )}
              {!data.entries.length && <p className={panelClass}>{c('empty')}</p>}
              {data.entries.map((e) => {
                const change = e.lines.find((l) => l.purpose === filters.account);
                const settlement = e.lines.find(
                  (l) => l.purpose === 'card' || (e.source !== 'INITIAL' && l.purpose === 'bank'),
                );
                const location = data.locations.find((l) => l.id === e.locationId)?.name;
                return (
                  <details key={e.number} className={panelClass + ' space-y-3 text-sm'}>
                    <summary className="cursor-pointer break-words">
                      <bdi>
                        #{e.number} · {displayDay(e.day, lang)}
                      </bdi>{' '}
                      · <strong>{t(e.source)}</strong> {e.source !== 'FIFO_ACTIVATION' && e.reference} {location && ' · ' + location}
                      {change && (
                        <>
                          {' '}
                          · {money(change.amount)} · {t('running')} {money(e.running)}
                        </>
                      )}
                      {view === 'match' && settlement && <> · {money(settlement.amount)}</>}
                    </summary>
                    {e.reverses && (
                      <p>
                        {t('reverses')} #{e.reverses}
                      </p>
                    )}
                    {e.reversedBy.map((r) => (
                      <p key={r.number}>
                        {t('reversed')} #{r.number}
                      </p>
                    ))}
                    {e.matches.map((m) => (
                      <p key={m.id}>
                        {t('reference')} · {m.reference} · {displayDay(m.day, lang)}
                      </p>
                    ))}
                    {!['INITIAL', 'SETTLEMENT', 'LOYALTY_GIFT'].includes(e.source) && (
                      <Source {...{ api, ar, t }} path={root + '/' + e.number + '/source'} />
                    )}
                    <Lines items={e.lines.map((l) => ({ ...l, name: names[l.purpose] }))} t={t} />
                    {view === 'match' && settlement && e.resolvedLater && (
                      <p className="text-sm text-slate-600">{ar ? 'كانت معلّقة في هذا التاريخ وتمت تسويتها أو عكسها لاحقاً.' : 'Outstanding on this date. Matched or reversed later.'}</p>
                    )}
                    {view === 'match' && settlement && !e.resolvedLater && (
                      <form
                        className="grid gap-3 sm:grid-cols-2"
                        onSubmit={(event) => submit(event, { action: 'match', number: e.number, fee: '0' })}
                      >
                        <Field id={'settlement-day-' + e.number} name="day" type="date"
                          label={ar ? 'تاريخ التسوية' : 'Settlement date'}
                          min={e.day} max={data.today} defaultValue={data.today} required />
                        <Field
                          id={'bank-' + e.number}
                          name="reference"
                          label={t('reference')}
                          placeholder="TX-10345"
                          required
                          maxLength={150}
                        />
                        <Field
                          id={'amount-' + e.number}
                          name="amount"
                          label={t('amount')}
                          inputMode="decimal"
                          pattern={decimalPattern}
                          placeholder="0.00"
                          hint={
                            settlement.amount.startsWith('-')
                              ? ar
                                ? 'أدخل المبلغ المسحوب شاملًا الرسوم دون إشارة السالب.'
                                : 'Enter the withdrawal including fees as a positive amount.'
                              : ar
                                ? 'أدخل المبلغ المودع بعد خصم الرسوم.'
                                : 'Enter the deposit after fees.'
                          }
                          required
                        />
                        {settlement.purpose === 'card' && (
                          <Field
                            id={'fee-' + e.number}
                            name="fee"
                            label={t('fee')}
                            defaultValue="0"
                            inputMode="decimal"
                            pattern={decimalPattern}
                            required
                          />
                        )}
                        <button className={primaryClass + ' self-end'} disabled={busy}>
                          {t('match')}
                        </button>
                      </form>
                    )}
                  </details>
                );
              })}
              {data.total > data.pageSize && <Pager {...{ data, setPage, c }} />}
            </>
          )}
        </>
      )}
    </section>
  );
}
