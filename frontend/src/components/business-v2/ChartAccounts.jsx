import LedgerStart from './LedgerStart';
import {mutedButtonClass} from '../page-layout/tokens';
import Books from './Books';
import AccountActivity, {emptyActivityLabel} from './AccountActivity';
import {formatQuantity} from '../../lib/quantity';
import {PartnerEquity} from './Partners';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {EmptyState, LoadingState} from '../page-layout/PageResults';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, Crown, Pencil, Plus, Power, Search, Trash2 } from 'lucide-react';
import { Field, inputClass } from '../auth-v2/Fields';
import { buttonClass, Feedback, Modal, primaryClass, Select } from './UI';
import { useResource } from './useBusinessApi';

const groups = ['assets','liabilities','equity','revenue','cost_of_sales','expenses'];
const defaultNature = group => ['assets','cost_of_sales','expenses'].includes(group) ? 'debit' : 'credit';
const copy = {
  en:{
    BOOKS_START_LOCKED:'The start date was already confirmed. Check the saved date below.',
    BOOKS_START_CHANGED:'A different start date was confirmed. Check the locked date below.',
    BOOKS_START_ACTIVITY:'A transaction precedes this date. Review the latest available date and choose an earlier day.',
    INVALID_PERIOD:'Choose a valid day up to today.',
    renameHint:'Edit the English name. Linked transactions will stay the same.',
    searchName:'Search by account name',
    extra:'Show refund and stock adjustment accounts',
    help:{assets:'What the shop owns',liabilities:'What the shop owes',equity:'Owner contributions and withdrawals',revenue:'Sales after returns and discounts',cost_of_sales:'Cost of goods sold and stock losses',expenses:'Day-to-day running costs'},
    title:'Chart of Accounts', intro:'Organize the accounts used by your business.',
    add:'Add account', edit:'Edit account', name:'Account name', code:'Account code', group:'Account group', nature:'Normal balance',
    assets:'Assets', liabilities:'Liabilities', equity:'Equity', revenue:'Revenue', cost_of_sales:'Cost of Sales', expenses:'Expenses',
    debit:'Debit', credit:'Credit', active:'Active', inactive:'Inactive', activate:'Activate', deactivate:'Deactivate',
    remove:'Delete account', deleteHint:'Remove this account from the chart?', empty:'No accounts yet. Add your first account to get started.', noMatches:'No matching accounts.',
    formHint:'Choose a group and enter the name used in your business.',
    ACCOUNT_CODE_EXISTS:'An account already uses this code.', ACCOUNT_LIMIT_REACHED:'The account limit has been reached.',
  },
  ar:{
    BOOKS_START_LOCKED:'سبق تثبيت تاريخ البداية. راجع التاريخ المحفوظ أدناه.',
    BOOKS_START_CHANGED:'تم تثبيت تاريخ بداية مختلف عن اختيارك. راجع التاريخ المثبّت أدناه.',
    BOOKS_START_ACTIVITY:'توجد حركة تسبق التاريخ المختار. راجع آخر تاريخ متاح واختر يوماً أسبق.',
    INVALID_PERIOD:'اختر تاريخاً صالحاً لا يتجاوز اليوم.',
    renameHint:'عدّل الاسم العربي. ستبقى القيود المرتبطة بالحساب كما هي.',
    searchName:'ابحث باسم الحساب',
    extra:'إظهار حسابَي المبالغ المستحقة للعملاء وفروقات المخزون',
    help:{assets:'ما يملكه المحل',liabilities:'المبالغ التي على المحل دفعها',equity:'ما يضعه المالك في المحل وما يسحبه',revenue:'المبيعات بعد المرتجعات والخصومات',cost_of_sales:'تكلفة البضاعة المباعة وخسائر المخزون',expenses:'تكاليف تشغيل المحل اليومية'},
    title:'دليل الحسابات', intro:'نظّم الهيكل المحاسبي لحسابات منشأتك.',
    add:'إضافة حساب', edit:'تعديل الحساب', name:'اسم الحساب', code:'رقم الحساب', group:'مجموعة الحساب', nature:'طبيعة الحساب',
    assets:'الأصول', liabilities:'الالتزامات', equity:'حقوق الملكية', revenue:'الإيرادات', cost_of_sales:'تكلفة المبيعات', expenses:'المصاريف',
    debit:'مدين', credit:'دائن', active:'نشط', inactive:'غير نشط', activate:'تفعيل', deactivate:'تعطيل',
    remove:'حذف الحساب', deleteHint:'هل تريد حذف هذا الحساب من الدليل؟', empty:'لا توجد حسابات بعد. أضف حسابك الأول للبدء.', noMatches:'لا توجد حسابات مطابقة.',
    formHint:'اختر مجموعة الحساب وأدخل الاسم المستخدم في منشأتك.',
    ACCOUNT_CODE_EXISTS:'هذا الرقم مستخدم لحساب آخر.', ACCOUNT_LIMIT_REACHED:'بلغت الحد المسموح للحسابات المخصصة.',
  },
};

const iconButton = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-40';

function Nature({ nature, text }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${nature === 'debit' ? 'bg-sky-50 text-sky-800' : 'bg-violet-50 text-violet-800'}`}>{text[nature]}</span>;
}

function AccountForm({ account, text, lang, c, busy, error, close, save, returnFocus }) {
  const [form,setForm] = useState(() => ({
    code:account?.code ?? '', name:account?.name ?? '',
    category:account?.category ?? 'assets', nature:account?.nature ?? 'debit', active:account?.active ?? true,
  }));
  const set = key => event => setForm(value => ({...value,[key]:event.target.value}));
  return <Modal {...{lang,c,busy,close,returnFocus}} title={account ? text.edit : text.add} description={account?.purpose?text.renameHint:text.formHint}>
    <form className="space-y-4" onSubmit={event => {event.preventDefault();save(form);}}>
      <Feedback {...{error,c}} />
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        {!account && <Field id="chart-code" label={text.code} value={form.code} onChange={set('code')} required dir="ltr" maxLength={20} pattern={'[A-Za-z0-9\\-]+'} />}
        <Field id="chart-name" wrapperClassName={!account ? undefined : 'sm:col-span-2'} label={text.name} value={form.name} onChange={set('name')} maxLength={120} required />
        {!account?.purpose&&<>
        <Select id="chart-group" label={text.group} value={form.category}
          onChange={event => setForm(value => ({...value,category:event.target.value,nature:defaultNature(event.target.value)}))}>
          {groups.map(group => <option key={group} value={group}>{text[group]}</option>)}
        </Select>
        <Select id="chart-nature" label={text.nature} value={form.nature} onChange={set('nature')}>
          {['debit','credit'].map(nature => <option key={nature} value={nature}>{text[nature]}</option>)}
        </Select>
        </>}
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2 rtl:justify-start">
        <button type="submit" className={`${primaryClass} order-last rtl:order-first`} disabled={busy}>{c(busy ? 'saving' : 'save')}</button>
        <button data-action="cancel" type="button" className={buttonClass} onClick={close} disabled={busy}>{c('cancel')}</button>
      </div>
    </form>
  </Modal>;
}

export default function ChartAccounts({ context, api, c, lang, onSection, visibleTabs }) {
  const text = copy[lang === 'ar' ? 'ar' : 'en'];
  const t = key => text[key] ?? c(key);
  const path = `/businesses/${context.business.id}/accounts`;
  const {data,error:loadError,reload} = useResource(api,path);
  const [search,setSearch] = useState(''), [dialog,setDialog] = useState(null), [busy,setBusy] = useState(false), [error,setError] = useState('');
  const trigger = useRef(null);
  const [view,setView]=useState('chart');
  const [ledger,setLedger]=useState(null);
  const [pendingStart,setPendingStart]=useState(null);
  useEffect(()=>{
    if (!pendingStart || !data?.startConfirmed) return;
    setPendingStart(null);
    if (data.start !== pendingStart) setError('BOOKS_START_CHANGED');
  },[data,pendingStart]);
  const activity=data?.activity;
  const access=context.subscriptionAccess;
  const needsUpgrade=key=>key!=='chart' && access?.active!==false &&
    (activity?.ledger ?? access?.features?.growth)===false;
  const upgradeHint=lang==='ar'?'يتطلب ترقية الخطة':'Plan upgrade required';
  const hasActivity=purpose=>activity?.counts[purpose]>0 ||
    activity?.records.some(row=>row.purpose===purpose) ||
    activity?.balances.some(row=>row.purpose===purpose);
  const ledgerOrigin=ledger?.trialFilters?'trial':'chart';
  function openLedger(account,currency,trialFilters){
    setLedger({filters:{...trialFilters,account,currency},trialFilters});
    setView('ledger');
  }
  function changeView(next){
    if(next==='chart' && view!=='chart')reload();
    if(next!=='trial')setLedger(null);
    setView(next);
  }
  const tabs=lang==='ar'
    ? {chart:'دليل الحسابات',journal:'اليومية',trial:'ميزان المراجعة',income:'قائمة الدخل',balance:'الميزانية العمومية',match:'مطابقة البنك والبطاقات',setup:'الأرصدة والإقفال'}
    : {chart:'Chart of accounts',journal:'Journal',trial:'Trial balance',income:'Profit and loss',balance:'Balance sheet',match:'Bank and card matching',setup:'Opening and closing'};
  const accounts=(data?.items??[]).map(row=>({...row,name:lang==='ar'&&row.nameAr?row.nameAr:row.name}));
  const [showExtra,setShowExtra]=useState(false);
  const query = search.trim().replace(/[٠-٩]/g,d=>String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).toLocaleLowerCase(lang);
  const matches=row=>[row.code,row.name].some(value=>value.toLocaleLowerCase(lang).includes(query));
  const sections=groups.map(group=>{
    const heading=accounts.find(row=>row.purpose==='group_'+group);
    const showAll=heading&&matches(heading);
    const children=accounts.filter(row=>row.category===group&&row!==heading
      && (showExtra||query||!['refund','variance'].includes(row.purpose)
        ||hasActivity(row.purpose))
      && (showAll||matches(row)));
    return {group,heading,children};
  }).filter(({children,heading})=>children.length||(heading&&matches(heading)));

  function open(event, type, account) {
    trigger.current = event.currentTarget;
    setError('');
    setDialog({type,account});
  }
  function close() {setDialog(null);setError('');}
  async function write(method, account, body) {
    if (busy) return;
    setBusy(true);setError('');
    try {
      await api(account ? `${path}/${encodeURIComponent(account.code)}` : path,{method,body});
      close();
      reload();
    } catch (failure) {setError(failure.message);}
    finally {setBusy(false);}
  }
  function save(form) {
    const account = dialog.account;
    const {code,...fields} = form;
    if(account?.purpose)return write('PATCH',account,{language:lang,name:fields.name,revision:account.revision});
    return account
      ? write('PATCH',account,{...fields,revision:account.revision})
      : write('POST',null,{...fields,code});
  }
  function toggle(account) {
    const {name,category,nature,active,revision} = account;
    return write('PATCH',account,{name,category,nature,active:!active,revision});
  }

  function editButton(account){
    return <button type="button" className={iconButton} disabled={busy} onClick={event=>open(event,'edit',account)} aria-label={`${text.edit} · ${account.name}`}><Pencil className="h-4 w-4" aria-hidden="true" /></button>;
  }

  return <PageLayout>
    <PageHeader title={lang==='ar'?'المحاسبة':'Accounting'} accessory={view==='chart'&&<button type="button" className={primaryClass} disabled={busy} onClick={event=>open(event,'edit')}>
        <Plus className="h-4 w-4" aria-hidden="true" />{text.add}
      </button>}/>
    <div className="sm:hidden"><Select id="accounting-view" label={lang==='ar'?'القسم':'Section'} value={view} onChange={e=>changeView(e.target.value)}>
      {view==='ledger'&&<option value="ledger">{lang==='ar'?'دفتر الأستاذ':'Account ledger'}</option>}
      {Object.entries(tabs).map(([key,label])=><option key={key} value={key}>{label}{needsUpgrade(key) && ' 👑'}</option>)}
    </Select></div>
    <nav className="hidden flex-wrap gap-2 sm:flex" aria-label={lang==='ar'?'المحاسبة':'Accounting'}>
      {Object.entries(tabs).map(([key,label])=>{
        const gated=needsUpgrade(key);
        return <button key={key} type="button" className={view===key?primaryClass:mutedButtonClass}
          aria-current={view===key?'page':undefined} onClick={()=>changeView(key)}
          title={gated?upgradeHint:undefined} aria-label={gated?`${label} · ${upgradeHint}`:undefined}>
          {label}
          {gated&&<Crown aria-hidden="true" className={view===key?'fill-amber-200 text-amber-200':'fill-amber-200 text-amber-700'}/>}
        </button>;
      })}
    </nav>
    {view==='ledger'&&<div><button type="button" className={buttonClass} onClick={()=>changeView(ledgerOrigin)}>{tabs[ledgerOrigin]}</button></div>}
    {view!=='chart' ? loadError?<Feedback error={loadError} c={t} retry={reload}/>:data&&<Books key={view} initialFilters={view==='ledger'?ledger?.filters:view==='trial'?ledger?.trialFilters:undefined} openLedger={openLedger} {...{context,api,c,lang,view,accounts}} title={view==='ledger'?(lang==='ar'?'دفتر الأستاذ':'Account ledger'):tabs[view]}/> : <>
    <div className="flex flex-wrap items-center justify-between gap-3">
    <div className="relative w-full sm:max-w-sm">
      <label htmlFor="chart-search" className="sr-only">{text.searchName}</label>
      <Search className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-slate-500" aria-hidden="true" />
      <input id="chart-search" type="search" className={`${inputClass} min-h-11 ps-9`} value={search} placeholder={text.searchName} onChange={event=>setSearch(event.target.value)} />
    </div>
    <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm text-slate-600"><input type="checkbox" className="size-4 shrink-0 accent-emerald-600" checked={showExtra} onChange={e=>setShowExtra(e.target.checked)}/>{text.extra}</label>
    </div>
    {!dialog && <Feedback error={error || (pendingStart ? 'SAVE_UNCONFIRMED' : '')}
      loadError={loadError} c={t} retry={loadError ? reload : undefined} />}
    {!data && !loadError && <LoadingState>{c('loading')}</LoadingState>}
    {data && !sections.length && <EmptyState icon={data.items.length ? Search : BookOpen} className="rounded-xl border border-slate-200 bg-white p-6">{data.items.length ? text.noMatches : text.empty}</EmptyState>}
    {activity?.ledger && <LedgerStart {...{data,api,lang}} business={context.business} c={t}
      refresh={(code,day)=>{
        setPendingStart(code==='SAVE_UNCONFIRMED' ? day : null);
        setError(code==='SAVE_UNCONFIRMED' ? '' : code);
        reload({discard:true});
      }} />}
    {data&&<div className="flex flex-wrap items-center justify-between gap-2">
    {!activity&&<p role="status" className="text-sm text-amber-800">{lang==='ar'?'بيانات الحركات غير متاحة حالياً.':'Activity is unavailable.'}</p>}
    {activity&&<p className="text-sm text-slate-600">
      {lang==='ar'?'جميع الفترات والمواقع، لكل عملة على حدة.':'All dates and locations, by currency.'}
      {' '}{activity.ledger?(lang==='ar'?'رصيد الدفتر مستقل عن الحركات. الموجب مدين والسالب دائن.':'Ledger balances are separate. Positive is debit, negative is credit.')
        :(lang==='ar'?'أرصدة دفتر الأستاذ متاحة في خطتي النمو والاحترافية.':'Ledger balances are available on Growth and Pro.')}
    </p>}
    <button type="button" className={buttonClass} onClick={reload}>{lang==='ar'?'تحديث البيانات':'Refresh data'}</button>
    </div>}
    <div className="grid items-start gap-4 xl:grid-cols-2">
      {sections.map(({group,heading,children})=>(
        <section key={group} aria-labelledby={`chart-group-${group}`} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-3 sm:px-4">
            <div className="min-w-0">
              <h3 id={`chart-group-${group}`} className="flex items-center gap-2 font-bold">
                <BookOpen className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
                <span className="min-w-0 break-words">{heading?.name??text[group]}</span>
              </h3>
              <p className="mt-1 text-xs text-slate-600">{text.help[group]}</p>
            </div>
            {heading&&editButton(heading)}
          </div>
          {group==='expenses'&&activity&&<div className="border-b border-slate-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <div className="flex flex-wrap justify-between gap-2 font-semibold">
              <span>{lang==='ar'?'صافي سجل المصروفات':'Net expense register total'}</span>
              {activity.records.filter(r=>r.purpose==='group_expenses').map(r=><bdi dir="ltr" key={r.currency}>{formatQuantity(r.amount)} {r.currency}</bdi>)}
              {!activity.records.some(r=>r.purpose==='group_expenses')&&<span>{c('empty')}</span>}
            </div>
            <p className="mt-1 text-xs">{lang==='ar'?'تشمل «مصروفات أخرى» الحركات غير المصنّفة. اضغط المبلغ لعرض التفاصيل.':'Other expenses includes uncategorized entries. Select a category amount for details.'}</p>
          </div>}
          <ul className="divide-y divide-slate-100">
            {children.map(account=><li key={account.code} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 sm:px-4">
              <div className="flex min-w-32 flex-1 items-baseline gap-2">
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3 break-words text-sm font-medium">{account.name}
                  {activity && account.purpose && !hasActivity(account.purpose) &&
                    <span className="rounded-full bg-yellow-50 px-1.5 py-0.5 text-xs font-normal text-yellow-900 sm:px-2"> ({emptyActivityLabel(account.purpose,lang)})</span>}
                </span>
              </div>
              <Nature nature={account.nature} text={text}/>
              {!account.active&&<span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">{text.inactive}</span>}
              <div className="flex items-center">
                {editButton(account)}
                {!account.purpose&&<>
                  <button type="button" className={iconButton} disabled={busy} onClick={()=>toggle(account)} aria-label={`${text[account.active?'deactivate':'activate']} · ${account.name}`}><Power className="size-4" aria-hidden="true" /></button>
                  <button type="button" className={iconButton} disabled={busy} onClick={event=>open(event,'delete',account)} aria-label={`${text.remove} · ${account.name}`}><Trash2 className="size-4" aria-hidden="true" /></button>
                </>}
              </div>
              <AccountActivity {...{account,activity,context,api,lang,c,openLedger,onSection,visibleTabs}}/>
            </li>)}
          </ul>
          {group==='equity' && <PartnerEquity key={context.business.id} {...{context,api,c,lang}}/>}
        </section>
      ))}
    </div>
    {dialog?.type==='edit' && <AccountForm account={dialog.account} {...{text,lang,busy,error,close,save}} c={t} returnFocus={trigger.current} />}
    {dialog?.type==='delete' && <Modal {...{lang,busy,close}} c={t} returnFocus={trigger.current} title={text.remove} description={text.deleteHint}>
      <p className="mb-3 text-sm font-semibold">{dialog.account.name}</p>
      <Feedback error={error} c={t} />
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button data-action="cancel" type="button" className={buttonClass} onClick={close} disabled={busy}>{c('cancel')}</button>
        <button type="button" className={`${buttonClass} !text-rose-700`} disabled={busy}
          onClick={()=>write('DELETE',dialog.account,{revision:dialog.account.revision})}>{text.remove}</button>
      </div>
    </Modal>}
    </>}
  </PageLayout>;
}
