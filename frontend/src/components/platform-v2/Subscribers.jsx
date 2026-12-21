import { displayDate } from '../../lib/displayDate';
import { CreditCard, LockKeyhole, Pause, Play } from 'lucide-react';
import { currencyFormatter } from '../../lib/currencyFormat';
import CopyableCode from '../CopyableCode';
import TableTools from '../business-v2/TableTools';
import { Table, TableSearchForm } from '../business-v2/UI';
import RowActionsMenu from '../page-layout/RowActionsMenu';
import TableStatus from '../page-layout/TableStatus';
import '../page-layout/admin-tables.css';

const dash = '—';
const cell = 'px-3 py-3';
const meta = 'text-xs leading-snug text-slate-600';
const actionIcons = { activate: CreditCard, pause: Pause, resume: Play, block: LockKeyhole };
const listCopy = {
  en: { subscription: 'Subscription', schedule: 'Schedule', billing: 'Billing', trialDates: 'Trial period (UTC)' },
  ar: { subscription: 'الاشتراك', schedule: 'المواعيد', billing: 'الدفع', trialDates: 'الفترة التجريبية (UTC)' },
};

function rowValues(row, c, lang) {
  const date = value => value ? displayDate(value, lang, { timeZone: 'UTC' }) : dash;
  const access = row.suspendedAt && c(row.subscriptionBlocked ? 'blocked' : 'paused');
  const remaining = row.trialDaysRemaining != null
    ? `${currencyFormatter(lang).format(row.trialDaysRemaining)} ${c('daysRemaining')}`
    : row.status === 'EXPIRED' && row.trialEndsAt && row.paymentStatus === 'NO_PAYMENTS' ? c('trialFinished') : '';
  const lastPayment = row.lastPayment && currencyFormatter(lang, {
    style: 'currency', currency: row.lastPayment.currency,
  }).format(row.lastPayment.amountMinor / 100);

  return {
    business: row.businessName || row.name,
    registeredAt: row.createdAt ? displayDate(row.createdAt, lang) : dash,
    plan: (lang === 'ar' ? row.plan?.nameAr : row.plan?.name) || (row.kind ? c(row.kind) : dash),
    status: c(row.status), access, remaining,
    trialPeriod: row.trialStartedAt || row.trialEndsAt ? `${date(row.trialStartedAt)} – ${date(row.trialEndsAt)}` : dash,
    trialEndsAt: date(row.trialEndsAt),
    endsAt: date(row.endsAt),
    renewalAt: row.renewalAt ? date(row.renewalAt) : c('noRenewal'),
    paymentStatus: c(row.paymentStatus),
    lastPayment, lastPaymentAt: date(row.lastPayment?.paidAt),
  };
}

function Details({ label, children }) {
  return <div className={meta}>
    <dt className="inline font-medium">{label}</dt>{' '}
    <dd className="inline">{children}</dd>
  </div>;
}

function SubscriberRow({ row, values, c, lang, trials, onAction }) {
  const paused = Boolean(row.suspendedAt);
  const providerManaged = row.hasProviderCheckout && !row.activation;
  const access = row.subscriptionBlocked ? ['resume'] : paused ? ['resume', 'block'] : ['pause', 'block'];
  const items = [...(providerManaged ? [] : ['activate']), ...access].map(id => ({
    id, label: c(id === 'activate' ? 'activateSubscription' : id), icon: actionIcons[id],
    disabled: id === 'activate' && paused, destructive: id === 'block',
    onSelect: trigger => onAction(row, id, trigger),
  }));

  return <tr role="row">
    <td role="cell" className={`${cell} subscription-business`}>
      <p className="break-words font-semibold text-slate-900"><bdi>{values.business}</bdi></p>
      <dl className="mt-1"><Details label={c('registeredAt')}><bdi>{values.registeredAt}</bdi></Details></dl>
    </td>
    <td role="cell" className={`${cell} subscription-customer`}>
      <p className="subscription-mobile-label" aria-hidden="true">{c('customer')}</p>
      {row.owners.length === 0 ? dash : <ul className="space-y-2">
        {row.owners.map(owner => <li key={owner.id} className="min-w-0">
          <p className="break-words font-medium leading-snug"><bdi>{owner.name}</bdi></p>
          <div className="text-xs leading-snug text-slate-600"><CopyableCode kind="email">{owner.email}</CopyableCode></div>
          <div className="flex flex-wrap items-center gap-x-1 text-xs">
            {owner.phone ? <CopyableCode kind="phone">{owner.phone}</CopyableCode> : <span className={meta}>{c('noPhone')}</span>}
            {owner.phone && !owner.phoneVerified && <span className="text-amber-800">{c('phoneUnverified')}</span>}
          </div>
          {owner.disabled && <p className="text-xs text-red-700">{c('disabledOwner')}</p>}
        </li>)}
      </ul>}
    </td>
    <td role="cell" className={cell}>
      <p className="subscription-mobile-label" aria-hidden="true">{c('subscription')}</p>
      <p className="break-words font-medium leading-snug">{values.plan}</p>
      <div className="mt-1.5 flex flex-wrap items-start gap-1">
        <TableStatus status={row.status} className="!whitespace-normal">{values.status}</TableStatus>
        {values.access && <TableStatus status="SUSPENDED" className="!whitespace-normal">{values.access}</TableStatus>}
      </div>
    </td>
    <td role="cell" className={cell}>
      <p className="subscription-mobile-label" aria-hidden="true">{c('schedule')}</p>
      {values.remaining && <p className={`mb-1 text-sm font-semibold leading-snug ${row.trialDaysRemaining != null ? 'text-emerald-700' : 'text-slate-700'}`}>{values.remaining}</p>}
      <dl className="space-y-1">
        {trials && <Details label={c('trialDates')}><bdi>{values.trialPeriod}</bdi></Details>}
        {(!trials || values.endsAt !== values.trialEndsAt) && <Details label={c('endsAt')}><bdi>{values.endsAt}</bdi></Details>}
        {!trials && row.trialEndsAt && values.endsAt !== values.trialEndsAt && values.remaining &&
          <Details label={c('trialDates')}><bdi>{values.trialPeriod}</bdi></Details>}
        <Details label={c('renewalAt')}><bdi>{values.renewalAt}</bdi></Details>
      </dl>
    </td>
    <td role="cell" className={cell}>
      <p className="subscription-mobile-label" aria-hidden="true">{c('billing')}</p>
      <TableStatus status={row.paymentStatus} className="!whitespace-normal">{values.paymentStatus}</TableStatus>
      {(values.lastPayment || row.paymentMethod) && <dl className="mt-1 space-y-1">
        {values.lastPayment && <Details label={c('lastPayment')}><bdi>{values.lastPayment} · {values.lastPaymentAt}</bdi></Details>}
        {row.paymentMethod && <Details label={c('paymentMethod')}>{c(row.paymentMethod)}</Details>}
      </dl>}
    </td>
    <td role="cell" className={`${cell} admin-table-actions`}>
      <RowActionsMenu label={c('actions')} record={values.business} dir={lang === 'ar' ? 'rtl' : 'ltr'} items={items}
        note={providerManaged ? c('providerManaged') : undefined} />
    </td>
  </tr>;
}

export default function Subscribers({ data, c: translate, lang, trials, query, setQuery, onSearch, onAction }) {
  const c = key => listCopy[lang][key] || translate(key);
  const exportHeaders = ['business', 'customer', 'registeredAt', 'plan', 'status', ...(trials ? ['trialPeriod'] : []),
    'trialRemaining', 'endsAt', 'renewalAt', 'paymentStatus', 'lastPayment'];

  function getRowValues({ props: { row, values } }) {
    const owners = row.owners.map(owner => [owner.name, owner.email, owner.phone || c('noPhone'),
      owner.phone && !owner.phoneVerified && c('phoneUnverified'), owner.disabled && c('disabledOwner')].filter(Boolean).join(' · '));
    return [values.business, owners.join(' | '), values.registeredAt,
      [values.plan, row.paymentMethod && c(row.paymentMethod)].filter(Boolean).join(' · '),
      [values.status, values.access].filter(Boolean).join(' · '), ...(trials ? [values.trialPeriod] : []),
      [values.remaining, row.trialDaysRemaining != null && values.trialEndsAt !== dash && values.trialEndsAt].filter(Boolean).join(' · ') || dash,
      values.endsAt, values.renewalAt, values.paymentStatus, values.lastPayment ? `${values.lastPayment} · ${values.lastPaymentAt}` : dash];
  }

  return <div className="admin-table-container"><TableTools headers={exportHeaders} c={c} toolbarLayout="compactSearch" getRowValues={getRowValues}
    searchContent={<TableSearchForm id="subscriber-search" label={c('search')} submitLabel={c('search')}
      placeholder={c('searchPlaceholder')} maxLength={100} value={query} onChange={event => setQuery(event.target.value)} onSearch={onSearch} />}
    render={(rows, empty) => data && <Table tools={false} headers={['business', 'customer', 'subscription', 'schedule', 'billing', 'actions']}
      tableClassName="admin-responsive-table subscription-table" c={c} empty={empty}>{rows}</Table>}>
    {data?.items.map(row => <SubscriberRow key={row.id} values={rowValues(row, c, lang)} {...{ row, c, lang, trials, onAction }} />)}
  </TableTools></div>;
}
