import TimezoneField from './TimezoneField';
import Program from '../loyalty/Program';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import Disclosure, {OptionalFields} from './Disclosure';
import { OwnerPinUnlock } from './OwnerPin';
import BusinessBackup from './BusinessBackup';
import DangerZone from './DangerZone';
import Select from './SettingsSelect';
import { useLanguage } from '../../context/LanguageContext';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import FifoSettings from './FifoSettings';
import { useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { Switch } from '../ui/switch';
import { Feedback, panelClass, primaryClass } from './UI';
const countryCurrencies = {SY:'SYP',AE:'AED',SA:'SAR',QA:'QAR',OM:'OMR',JO:'JOD',LB:'LBP',IQ:'IQD',KW:'KWD',BH:'BHD',EG:'EGP',YE:'YER',TR:'TRY',US:'USD',GB:'GBP',DE:'EUR',FR:'EUR',ES:'EUR',IT:'EUR',NL:'EUR',AT:'EUR',BE:'EUR',IE:'EUR',PT:'EUR',GR:'EUR',FI:'EUR',CY:'EUR'};
const countries = Object.keys(countryCurrencies);
const regionalTimezones = {SY:'Asia/Damascus',AE:'Asia/Dubai',LB:'Asia/Beirut',JO:'Asia/Amman',SA:'Asia/Riyadh',QA:'Asia/Qatar',OM:'Asia/Muscat'};
const currencies = ['USD','EUR','GBP','SAR','AED','EGP','SYP','JOD','IQD','LBP','KWD','QAR','BHD','OMR','YER','TRY'];
export default function Settings({ context, api, c, reload, onName, lang, initialSetup = false, onSetupComplete, pinLocked, onPinStatus }) {
  const { business, permissions } = context;
  const { setLang } = useLanguage();
  const [form, setForm] = useState(business), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
 const draft=useLocalDraft(`business-settings:${business.revision}`,{form},saved=>{setForm(saved.form);});
  const locked = Boolean(business.currencyLocked || business.currencyLockedAt || business.booksClosedThrough || business.fifoStartedAt || form.fifoStartedAt);
  // Only advance the form for our own change. An intervening settings edit
  // must still be detected when the owner saves the rest of the form.
  const onActivated = ({activeSince, revision}, currency) => setForm(current => ({
    ...current, fifoStartedAt:activeSince, baseCurrency:currency,
    revision:revision === current.revision + 1 ? revision : current.revision,
  }));
  const editable = permissions['business.edit'];
  const timezoneLocked=Boolean(business.timezoneLocked);
  const reportingLocked=Boolean(business.booksClosedThrough);
  const zoneKey=timezoneLocked?'reportingTimezone':'timezone';
  const suggestedZone=initialSetup && business.timezone==='UTC'
    ? regionalTimezones[form.countryCode] || Intl.DateTimeFormat().resolvedOptions().timeZone : null;
  const selectedZone=reportingLocked ? business.reportingTimezone || business.timezone || 'UTC'
    : form.selectedZone || suggestedZone || form.reportingTimezone || form.timezone || 'UTC';
  const syria = form.countryCode === 'SY';
  const countryNames = new Intl.DisplayNames([lang === 'ar' ? 'ar' : 'en'], {type:'region'});
  const changeCountry = event => {
    const countryCode = event.target.value || null;
    setForm(f => ({...f, countryCode, ...(countryCode === 'SY' ? {salesTaxRate:'0'} : {}), ...(!locked && countryCode && (initialSetup || !['USD',countryCurrencies[countryCode]].includes(f.baseCurrency)) ? {baseCurrency:countryCurrencies[countryCode]} : {})}));
  };
  const set = key => event => setForm(f => ({ ...f, [key]: event.target.value }));
  const save = async event => {
    event.preventDefault();
    if (initialSetup && !form.countryCode) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const { revision, name, baseCurrency, dateFormat, numberFormat, salesTaxRate, countryCode } = form;
      const body = { revision, name, baseCurrency, dateFormat, numberFormat, salesTaxRate: syria ? '0' : salesTaxRate, countryCode: countryCode ?? null, allowCashierPriceChanges: form.allowCashierPriceChanges, ...(form.actionLabels && {actionLabels:form.actionLabels}) };
      if(!reportingLocked && selectedZone!==(business.reportingTimezone||business.timezone)){
        body[zoneKey]=timezoneLocked && selectedZone===business.timezone ? null : selectedZone;
        if(!timezoneLocked && business.reportingTimezone)body.reportingTimezone=null;
      }
      const updated = await api(`/businesses/${business.id}`, { method: 'PATCH', body });
      setForm(updated); onName(updated.name); draft.clear();setNotice('saved');
      if (initialSetup) onSetupComplete();
      else if (zoneKey in body || form.actionLabels !== business.actionLabels || updated.allowCashierPriceChanges !== business.allowCashierPriceChanges) reload();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return <PageLayout as="div"><form className={`${panelClass} space-y-5 max-w-3xl`} onSubmit={save}>
    <PageHeader title={initialSetup ? (lang === 'ar' ? 'أكمل إعداد نشاطك التجاري' : 'Set up your business') : c('settings')}/>
    {initialSetup && <p className="text-sm leading-relaxed text-slate-600">{lang === 'ar' ? 'اختر الدولة والعملة لتسجيل معاملاتك. بعد الحفظ، سنساعدك على إضافة متجرك ومنتجاتك وأول عملية بيع.' : 'Choose your country and currency for your records. Then we’ll help you add your shop, products and first sale.'}</p>}
    <div className="max-w-sm"><Select id="settings-language" label={lang === 'ar' ? 'لغة العرض' : 'Display language'} value={lang} onChange={event => setLang(event.target.value, false)}><option value="ar">العربية</option><option value="en">English</option></Select><p className="text-xs text-slate-500 mt-1.5">{lang === 'ar' ? 'تُطبّق فوراً وتُحفظ في هذا المتصفح.' : 'Applies immediately and is saved in this browser.'}</p></div>
    {!editable && <p className="text-sm text-slate-500">{c('readOnly')}</p>}
    <LocalDraftNotice {...{draft,lang,busy}}/><Feedback error={error} notice={notice} c={c} retry={reload} />
    <fieldset disabled={!editable || busy || error === 'REVISION_CONFLICT'} className="grid sm:grid-cols-2 gap-5 disabled:opacity-75">
      <div className="sm:col-span-2"><Field id="business-name" label={c('business')} placeholder={c('businessPlaceholder')} value={form.name} onChange={set('name')} minLength={2} maxLength={120} required /></div>
      <div className="sm:col-span-2"><Select id="business-country" label={c('country')} value={form.countryCode ?? ''} onChange={changeCountry}><option value="">{c('chooseCountry')}</option>{countries.filter(code=>!locked || business.baseCurrency==='USD' || countryCurrencies[code]===business.baseCurrency).map(code=><option key={code} value={code}>{countryNames.of(code)}</option>)}</Select></div>
      <div><Select id="business-currency" disabled={locked} label={c('currency')} value={form.baseCurrency} onChange={set('baseCurrency')}>{(form.countryCode ? [...new Set([countryCurrencies[form.countryCode],'USD'])] : currencies).map(v => <option key={v}>{v}</option>)}</Select><p className="text-xs text-slate-500 mt-1.5">{c(locked ? 'CURRENCY_LOCKED' : 'currencyHint')}</p></div>
      {syria ? <div className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-800" role="status">{c('syriaTaxDisabled')}</div> : <div><Field id="business-tax" label={c('salesTaxRate')} type="number" dir="ltr" min="0" max="100" step="0.0001" value={form.salesTaxRate ?? '0'} onChange={set('salesTaxRate')} required aria-describedby="business-tax-hint" /><p id="business-tax-hint" className="text-xs text-slate-500 mt-1.5">{c('salesTaxHint')}</p></div>}
      <div className="sm:col-span-2">
        <TimezoneField value={selectedZone} {...{lang,c}} disabled={!editable||busy||reportingLocked}
          onChange={selectedZone=>{setForm(current=>({...current,selectedZone}));setNotice('');}}/>
        {reportingLocked && <p role="note" className="mt-1.5 text-sm text-amber-800">
          {lang==='ar'?'توقيت التقارير ثابت لوجود فترات محاسبية مقفلة.':'The reporting timezone is locked while accounting periods are closed.'}
        </p>}
        <p className="mt-1.5 text-xs leading-5 text-slate-600">
          {lang==='ar'?'تاريخ اليوم للمبيعات ولوحة المتابعة والتقارير':'Today for sales, dashboard and reports'}{' '}
          <bdi dir="ltr">{new Intl.DateTimeFormat('en-GB',{timeZone:selectedZone}).format(new Date())}</bdi>
          {timezoneLocked&&<> · {lang==='ar'?'يبقى توقيت دفتر الأستاذ وإقفال الصندوق ثابتًا لحماية السجلات السابقة':'Ledger and cash closing stay on the original clock to preserve past records'} <bdi>{business.timezone}</bdi></>}
        </p>
      </div>
      {initialSetup?<div className="sm:col-span-2"><OptionalFields>      <Select id="business-date" label={c('dateFormat')} disabled={lang==='ar'} value={lang==='ar'?'dmy':form.dateFormat} onChange={set('dateFormat')}>{[['dmy','31/12/2026'],['mdy','12/31/2026'],['ymd','2026-12-31']].map(([v,text]) => <option key={v} value={v}>{text}</option>)}</Select>
      <Select id="business-number" label={c('numberFormat')} value={form.numberFormat} onChange={set('numberFormat')}>{[['western','1,234.56'],['european','1.234,56'],['arabic','١٬٢٣٤٫٥٦']].map(([v,text]) => <option key={v} value={v}>{text}</option>)}</Select></OptionalFields></div>:<>      <Select id="business-date" label={c('dateFormat')} disabled={lang==='ar'} value={lang==='ar'?'dmy':form.dateFormat} onChange={set('dateFormat')}>{[['dmy','31/12/2026'],['mdy','12/31/2026'],['ymd','2026-12-31']].map(([v,text]) => <option key={v} value={v}>{text}</option>)}</Select>
      <Select id="business-number" label={c('numberFormat')} value={form.numberFormat} onChange={set('numberFormat')}>{[['western','1,234.56'],['european','1.234,56'],['arabic','١٬٢٣٤٫٥٦']].map(([v,text]) => <option key={v} value={v}>{text}</option>)}</Select></>}

      {!initialSetup && editable && <div className="sm:col-span-2 flex items-center justify-between gap-4 rounded-xl border border-slate-200 p-4">
        <div><label htmlFor="cashier-price-changes" className="cursor-pointer text-sm font-semibold text-slate-800">{lang==='ar'?'السماح للكاشير بتعديل سعر البيع':'Allow cashiers to change sale prices'}</label>
          <p id="cashier-price-hint" className="mt-1 text-xs text-slate-600">{lang==='ar'?'عند التفعيل، يستطيع الكاشير اختيار سعر خاص للصنف داخل سلة البيع. عند الإيقاف، يُستخدم سعر المنتج المسجّل.':'When enabled, cashiers can set a price per item in the sale basket. When off, the basket uses catalogue prices.'}</p></div>
        <Switch id="cashier-price-changes" dir="ltr" aria-describedby="cashier-price-hint" checked={!!form.allowCashierPriceChanges}
          onCheckedChange={checked=>{setForm(current=>({...current,allowCashierPriceChanges:checked}));setNotice('');}}
          className="data-[state=checked]:bg-emerald-700 data-[state=unchecked]:bg-slate-400"/>
      </div>}
      {!initialSetup && <Disclosure className="sm:col-span-2" title={lang==='ar'?'تسميات الأزرار':'Button labels'}>
        <p className="text-xs text-slate-600">{lang==='ar'?'عدّل التسميات العربية لهذا النشاط. اترك الحقل فارغًا لاستخدام التسمية الأصلية.':'Edit the English labels for this business. Leave a field blank to use its default.'}</p>
        {['addProduct','newSale'].map(key=>{
          const label=key==='addProduct'?(lang==='ar'?'إضافة منتج':'Add product'):(lang==='ar'?'بيع جديد':'New sale');
          return <Field key={key} id={`label-${key}`} label={label} placeholder={label} maxLength={48}
            value={form.actionLabels?.[lang]?.[key]??''} onChange={event=>{
              const value=event.target.value;
              setForm(current=>({...current,actionLabels:{...current.actionLabels,[lang]:{...current.actionLabels?.[lang],[key]:value}}}));
            }}/>;
        })}
      </Disclosure>}
    </fieldset>
    {editable && <button className={primaryClass} disabled={busy || error === 'REVISION_CONFLICT' || (initialSetup && !form.countryCode)}>{busy ? c('saving') : initialSetup ? (lang === 'ar' ? 'بدء العمل' : 'Get started') : c('save')}</button>}
  </form>
  {!initialSetup&&editable&&!pinLocked&&<Program {...{context,api,c,lang,reload}}/>}
  {!initialSetup && !pinLocked && permissions['migration.manage'] &&
    <Disclosure title={lang==='ar'?'إعدادات المحاسبة':'Accounting settings'} className="max-w-3xl">
      <FifoSettings {...{context,api,c,lang,onActivated}} activeSince={form.fifoStartedAt}/>
    </Disclosure>}
  {!initialSetup && editable && context.role === 'OWNER' && <>
      {pinLocked ? <OwnerPinUnlock {...{context,api,c,lang,onPinStatus}} /> :
        <><BusinessBackup {...{context,api,c,lang}}/><DangerZone {...{context,api,c,lang,reload}}/></>}
    </>}</PageLayout>;
}
