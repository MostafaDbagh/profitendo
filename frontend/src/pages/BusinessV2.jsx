import useLocationOptions from '../components/business-v2/useLocationOptions';
import {deferredScreen} from '../components/DeferredScreen';
import Brand from "../components/Brand";
import LanguageSelect from '../components/LanguageSelect';
import Customers from '../components/loyalty/Customers';
import {PageContainer, PageLayout} from '../components/page-layout/PageLayout';
import WorkspaceLoader from '../components/business-v2/WorkspaceLoader';
import RequestStatus from '../components/business-v2/RequestStatus';
import WorkspaceErrorBoundary from '../components/business-v2/WorkspaceErrorBoundary';

import { OwnerPinUnlock } from '../components/business-v2/OwnerPin';

import { cashierTabs } from '../components/business-v2/cashierTabs';
import * as Dialog from '@radix-ui/react-dialog';
import { DraftScope, DraftNotifications } from '../lib/localDraft';
import { UpgradeContext } from '../components/business-v2/UI';
import SubscriptionNotice from '../components/business-v2/SubscriptionNotice';
import {useTabScroll} from '../hooks/useTabScroll';
import TabPreferences from '../components/business-v2/TabPreferences';

import Adjustments from '../components/completion-v2/Adjustments';
import Payments from '../components/completion-v2/Payments';

import Sales from '../components/sales-v2/Sales';

import ProductMovementPage from '../components/catalogue-v2/ProductMovementPage';
import {canViewMovements} from '../components/catalogue-v2/ProductMovement';
import Inventory from '../components/operations-v2/Inventory';
import Suppliers from '../components/operations-v2/Suppliers';
import Purchases from '../components/operations-v2/Purchases';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Settings as SettingsIcon, Package, ShoppingBag, Boxes, Receipt, Building2, Users, ShieldCheck, LogOut, History, ArrowLeftRight, ShoppingCart, RotateCcw, ClipboardCheck, Wallet, BarChart3, BookOpen, Menu, X, TrendingUp, Handshake, Headset, Store, ChevronDown } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { Seo } from '../components/Seo';
import { businessCopy } from '../components/business-v2/copy';
import { useBusinessApi, useResource } from '../components/business-v2/useBusinessApi';
import { Feedback, buttonClass } from '../components/business-v2/UI';
import Subscription from '../components/billing-v2/Subscription';

import Locations from '../components/business-v2/Locations';
import Catalogue from '../components/catalogue-v2/Catalogue';

import { Audit, Roles } from '../components/business-v2/Records';
const Security = deferredScreen(() => import('../components/business-v2/Security'));
const GettingStarted = deferredScreen(() => import('../components/business-v2/GettingStarted'));
const ContactSupport = deferredScreen(() => import('../components/business-v2/ContactSupport'));
const Transfers = deferredScreen(() => import('../components/transfers-v2/Transfers'));
const Settings = deferredScreen(() => import('../components/business-v2/Settings'));
const Partners = deferredScreen(() => import('../components/business-v2/Partners'));
const ChartAccounts = deferredScreen(() => import('../components/business-v2/ChartAccounts'));
const Reports = deferredScreen(() => import('../components/completion-v2/Reports'));
const Team = deferredScreen(() => import('../components/business-v2/Team'));
const Dashboard = deferredScreen(() => import('../components/business-v2/Dashboard'));

const sections = [ ['dashboard',null,BarChart3], ['guidance',null,BookOpen], ['reports','reports.view',BarChart3], ['catalogue','catalogue.view',Package], ['sales','sales.view',ShoppingCart], ['customers','customers.view',Users], ['productMovement','inventory.view',History], ['purchases','purchasing.view',ShoppingBag], ['inventory','inventory.view',Boxes], ['returns','returns.view',RotateCcw], ['expenses','payments.view',Receipt], ['payments','payments.view',Wallet], ['counts','counts.view',ClipboardCheck], ['damage','damage.view',Package], ['transfers','transfers.view',ArrowLeftRight], ['suppliers','suppliers.view',Users], ['partners','business.edit',Handshake], ['accounts','business.edit',BookOpen], ['locations','locations.view',Building2], ['billing','billing.manage',ShieldCheck], ['team','team.view',Users], ['roles','roles.view',ShieldCheck], ['audit','audit.view',History], ['contactSupport',null,Headset], ['security',null,ShieldCheck], ['settings','business.view',SettingsIcon] ];
function WorkspaceFailure({ error, c }) {
  const navigate = useNavigate();
  return <Feedback workspace error={error} c={c}
    retry={() => navigate('/auth-v2', { replace: true, state: { workspaceLogin: true } })} />;
}

function BusinessWorkspace({ businessId, api, c, lang, onName, onLocations, locationId, businessControls, desktopHeader }) {
  const { data: loadedContext, error, reload } = useResource(api, `/businesses/${businessId}`);
  const locationsPath = loadedContext?.permissions['locations.view'] ? `/businesses/${businessId}/locations?state=all` : null;
  const locations = useLocationOptions(api, locationsPath);
  const {items:locationList, reload: refreshShops} = locations;
  const activeLocation = locationList.find(item => item.id === locationId)
    ?? locationList.find(item => !item.archivedAt && item.kind === 'SHOP')
    ?? locationList.find(item => !item.archivedAt) ?? locationList[0] ?? null;
  useEffect(() => {
    onLocations({businessId, items:locationList, activeLocation});
  }, [businessId, locationList, activeLocation, onLocations]);
  const [pinOverride, setPinStatus] = useState(null);
  const [, refreshPinExpiry] = useState(0);
  const ownerPin = pinOverride ?? loadedContext?.ownerPin;
  const pinLocked = Boolean(ownerPin?.enabled && (!ownerPin.unlockedUntil || Date.parse(ownerPin.unlockedUntil) <= Date.now()));
  useEffect(() => {
    const remaining = Date.parse(ownerPin?.unlockedUntil) - Date.now();
    if (remaining > 0) {
      const timer = setTimeout(() => refreshPinExpiry(value => value + 1), remaining + 50);
      return () => clearTimeout(timer);
    }
  }, [ownerPin?.unlockedUntil]);
  const context = loadedContext && {...loadedContext, ownerPin, activeLocation, locationOptions:locationsPath?locations:{...locations,loading:false}};
  const [params,setParams]=useSearchParams();
  const navigate=useNavigate();
  const [loggingOut,setLoggingOut]=useState(false),[logoutError,setLogoutError]=useState('');
  async function logout(){if(loggingOut)return;setLoggingOut(true);setLogoutError('');try{await api('/auth/logout',{method:'POST',body:{}});navigate('/auth-v2',{replace:true});}catch(e){setLogoutError(e.message);}finally{setLoggingOut(false);}}
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const closeOnDesktop = event => { if (event.matches) setMenuOpen(false); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  const [savedPreferences,setSavedPreferences]=useState(null);
  const section=params.get('tab')||'dashboard';
  function setSection(tab,action){
    api.feedback?.dismiss();
    setMenuOpen(false);
    setParams(action ? {tab, action} : {tab});
    requestScroll();
  }
  const {contentRef,requestScroll}=useTabScroll(section);
  const businessName = loadedContext?.business.name;
  useEffect(() => { if (businessName) onName(businessName); }, [businessName, onName]);
  if (!context) return <>{desktopHeader}<div className="grid flex-1 place-items-center overflow-y-auto p-5"><WorkspaceFailure error={error} c={c} />{!error && <WorkspaceLoader label={c('loading')} />}</div></>;
  if (context.business.initialSetupPending && context.role === 'OWNER' && context.permissions['business.edit']) {
    return <DraftScope.Provider value={{...context, lang}}>
      {desktopHeader}
      <PageContainer dir={lang === 'ar' ? 'rtl' : 'ltr'} className="!max-w-xl lg:min-h-0 lg:overflow-y-auto">
        <div className="mb-6 flex items-center justify-center gap-3 text-xl font-bold">
          <span className="rounded-xl bg-emerald-600 p-2.5 text-white"><TrendingUp className="h-6 w-6" aria-hidden="true" /></span>
          <span dir="ltr">ProfitLens</span>
        </div>
        <Settings key={context.business.revision} {...{context, api, c, reload, onName, lang}} initialSetup
          onSetupComplete={() => { setSection('guidance'); reload(); }} />
        <div className="mt-4 flex justify-center">
          <button type="button" className={buttonClass} onClick={logout} disabled={loggingOut}>{c('logout')}</button>
        </div>
        <Feedback error={logoutError} c={c} />
      </PageContainer>
    </DraftScope.Provider>;
  }
  const tabOrder = [...(savedPreferences?.tabOrder ?? context.tabOrder ?? [])];
  const showMovement = canViewMovements(context);
  // A previously customized sidebar should get the same initial placement.
  if (showMovement && tabOrder.includes('customers') && !tabOrder.includes('productMovement'))
    tabOrder.splice(tabOrder.indexOf('customers') + 1, 0, 'productMovement');
  const orderedSections = [...sections].sort((a,b) => {const rank = key => tabOrder.includes(key) ? tabOrder.indexOf(key) : key==='damage'&&tabOrder.includes('counts') ? tabOrder.indexOf('counts')+0.5 : tabOrder.length + sections.findIndex(([id])=>id===key);const bottom = ['contactSupport','security','settings'];if(bottom.includes(a[0])||bottom.includes(b[0]))return (bottom.includes(a[0])?100+bottom.indexOf(a[0]):0)-(bottom.includes(b[0])?100+bottom.indexOf(b[0]):0);return rank(a[0])-rank(b[0]);});
  const availableTabs = orderedSections.filter(([key, permission]) => (key !== 'productMovement' || showMovement) && (!['partners','accounts'].includes(key) || context.role === 'OWNER') && (!permission || context.permissions[permission]));
  const hiddenTabs = savedPreferences?.hiddenTabs ?? context.hiddenTabs ?? [];
  const ownerAsCashier = context.role === 'OWNER' && (savedPreferences?.ownerAsCashier ?? context.ownerAsCashier ?? false);
  const visible = availableTabs.filter(([key]) => ['dashboard','guidance','billing','contactSupport','security','settings'].includes(key) || (ownerAsCashier && cashierTabs.includes(key)) || !hiddenTabs.includes(key));
  const current = visible.some(([key]) => key === section) ? section : 'dashboard';
  const initialAction = current === section ? params.get('action') : null;
  // Sales history spans shops. Resolving the default shop must not restart
  // that request. An explicit shop switch still resets the checkout screen.
  const locationKey = current === 'inventory' ? activeLocation?.id : current === 'sales' ? locationId : '';
  const Component = { dashboard:Dashboard,guidance:GettingStarted,contactSupport:ContactSupport,security:Security, reports:Reports, returns:Adjustments, counts:Adjustments, damage:Adjustments, payments:Payments, expenses:Payments, sales:Sales, customers:Customers, productMovement:ProductMovementPage, transfers:Transfers, inventory:Inventory, suppliers:Suppliers, partners:Partners, accounts:ChartAccounts, purchases:Purchases, catalogue: Catalogue, locations: Locations, billing: Subscription, settings: Settings, team: Team, roles: Roles, audit: Audit }[current];
  const ar = lang === 'ar';
  const direction = ar ? 'rtl' : 'ltr';
  const menuLabel = ar ? 'قائمة التنقل' : 'Navigation menu';
  const iconButton = 'inline-flex h-11 w-11 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-emerald-500';
  const items = visible.map(([key, , Icon]) => (
    <button key={key} type="button" aria-current={current === key ? 'page' : undefined} onClick={() => setSection(key)}
      className={`flex min-h-11 w-full items-center gap-3 rounded-xl border px-3 py-2 text-start text-sm font-medium focus-visible:ring-2 focus-visible:ring-emerald-500 ${current === key ? 'border-emerald-100 bg-emerald-50 text-emerald-700' : 'border-transparent text-slate-600 hover:bg-slate-50'}`}>
      <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span>{ar && key === 'accounts' ? 'دليل المحاسبة' : c(key)}</span>
    </button>
  ));
  const logoutButton = (
    <button type="button" disabled={loggingOut} onClick={logout}
      className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-100 px-3 text-sm font-medium text-red-700 hover:bg-red-50 focus-visible:ring-2 focus-visible:ring-red-500 disabled:opacity-50">
      <LogOut className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />{c('logout')}
    </button>
  );

  return <DraftScope.Provider value={{...context,lang}}><UpgradeContext.Provider value={{canUpgrade:!!context.permissions['billing.manage'],onUpgrade:()=>setSection('billing'),lang}}>
    <div dir={direction} className="min-w-0 lg:flex lg:min-h-0 lg:flex-1">
      <Dialog.Root open={menuOpen} onOpenChange={open=>{
        if(open)api.feedback?.dismiss();
        setMenuOpen(open);
      }}>
        <header className="sticky top-0 z-30 grid grid-cols-[44px_minmax(0,1fr)_44px] items-center border-b border-slate-200 bg-white px-3 py-1.5 lg:hidden">
          <Dialog.Trigger asChild>
            <button type="button" className={iconButton} aria-label={menuLabel}><Menu className="h-5 w-5" aria-hidden="true" /></button>
          </Dialog.Trigger>
          <div className="justify-self-center"><Brand /></div>
          <button type="button" disabled={loggingOut} onClick={logout} className={iconButton} aria-label={c('logout')}>
            <LogOut className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
          </button>
        </header>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40 lg:hidden" />
          <Dialog.Content dir={direction} aria-describedby={undefined}
            className={`fixed inset-y-0 start-0 z-50 flex w-[min(82vw,20rem)] flex-col bg-white shadow-xl lg:hidden motion-safe:animate-in ${ar ? 'motion-safe:slide-in-from-right' : 'motion-safe:slide-in-from-left'}`}>
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4 py-2">
              <Dialog.Title className="font-bold text-emerald-800">ProfitLens <span className="sr-only">{menuLabel}</span></Dialog.Title>
              <Dialog.Close asChild><button type="button" className={iconButton} aria-label={ar ? 'إغلاق القائمة' : 'Close menu'}><X className="h-5 w-5" aria-hidden="true" /></button></Dialog.Close>
            </div>
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3">{businessControls('mobile')}</div>
            <nav aria-label={menuLabel} className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-3 [scrollbar-gutter:stable]">{items}</nav>
            <div className="shrink-0 border-t border-slate-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{logoutButton}<Feedback error={logoutError} c={c} /></div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {logoutError && <div className="px-3 lg:hidden"><Feedback error={logoutError} c={c} /></div>}
      <aside className="hidden w-64 shrink-0 flex-col gap-8 overflow-y-auto overscroll-contain border-e border-slate-200 bg-white p-4 lg:flex xl:w-72 xl:p-6">
        <Brand />
        <nav aria-label={menuLabel} className="flex flex-col gap-2">
          {items}{logoutButton}<Feedback error={logoutError} c={c} />
        </nav>
      </aside>
      <div className="min-w-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
        {desktopHeader}
    <PageContainer ref={contentRef} tabIndex={-1} className="flex-1 outline-none lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain"><PageLayout as="div"><SubscriptionNotice {...{context,api,lang}} section={current} onSection={setSection}/>{initialAction==='setup'&&<button type="button" className={buttonClass} onClick={()=>setSection('guidance')}>{lang==='ar'?'العودة إلى خطوات البداية':'Back to setup steps'}</button>}{pinLocked && ['payments','expenses','partners','accounts'].includes(current)
      ? <OwnerPinUnlock {...{context,api,c,lang}} onPinStatus={setPinStatus} />
      : <Component onLocationsChanged={refreshShops} pinLocked={pinLocked} onPinStatus={setPinStatus} visibleTabs={visible.map(([key])=>key)} onSection={setSection} mode={current} initialAction={initialAction} key={`${current}-${locationKey ?? ''}-${context.business.revision}-${initialAction ?? ''}`} {...{ context, api, c, lang, reload, onName }} />}{current==='settings'&&<TabPreferences {...{context,api,c,lang,hiddenTabs,tabOrder,ownerAsCashier}} availableTabs={availableTabs.filter(([key])=>!['guidance','contactSupport'].includes(key))} onTabsSaved={setSavedPreferences}/>}</PageLayout></PageContainer>
      </div>
  </div></UpgradeContext.Provider></DraftScope.Provider>;
}
export default function BusinessV2() {
  const [params]=useSearchParams();
  const { lang } = useLanguage(), navigate = useNavigate(), api = useBusinessApi();
  const c = (key, fallback = 'failed') => businessCopy[lang]?.[key] || businessCopy.en[key] || businessCopy[lang]?.[fallback] || businessCopy.en[fallback];
  const [businesses, setBusinesses] = useState(null), [selected, setSelected] = useState(''), [error, setError] = useState('');
  const [headerLocations, setHeaderLocations] = useState(null);
  const [locationIds,setLocationIds] = useState({});
  const onName = useCallback(name => setBusinesses(rows => rows?.map(b => b.id === selected ? { ...b, name } : b)), [selected]);
  useEffect(() => {
    const controller = new AbortController(); setError(''); setBusinesses(null);
    (async () => {
      // Both GETs check the session on the server. Wait for both checks
      // before rendering anything or allowing writes that need the CSRF token.
      const [session,rows] = await Promise.all([
        api('/auth/me', { signal: controller.signal }),
        api('/businesses', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      if (session.stage !== 'authenticated') { navigate('/auth-v2', { replace: true }); return; }
      setBusinesses(rows);
      setSelected(old => rows.some(b => b.id === old) ? old : rows[0]?.id || '');
    })().catch(e => {
      if (controller.signal.aborted) return;
      controller.abort();
      setError(e.message);
    });
    return () => controller.abort();
  }, [api, navigate]);
  const hasBusiness = businesses?.some(business => business.id === selected);
  const header = headerLocations?.businessId === selected ? headerLocations : null;
  const activeName = header?.activeLocation?.name ?? businesses?.find(b => b.id === selected)?.name;
  const storeCaption = lang === 'ar' ? 'أنت تستخدم هذا المتجر' : "You’re using this store";
  const businessControls = surface => <>
        <LanguageSelect className="shrink-0"/>
        {businesses?.length > 0 && <label className="relative inline-flex min-h-12 min-w-0 max-w-full items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-emerald-800 hover:bg-emerald-100 focus-within:ring-2 focus-within:ring-emerald-500">
          <span aria-hidden="true" className="flex min-w-0 max-w-48 flex-col items-start" dir="ltr">
            <span lang={lang} dir="auto" className="text-[11px] leading-4">{storeCaption}</span>
            <bdi className="max-w-full truncate text-base font-semibold leading-5">{activeName}</bdi>
          </span>
          <Store aria-hidden="true" className="h-6 w-6 shrink-0" />
          <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0" />
          <select id={surface === 'desktop' ? 'active-business' : 'active-business-mobile'} aria-label={c('chooseLocation')} value={header?.activeLocation ? 'location:'+header.activeLocation.id : selected} onChange={e=>{
            const value=e.target.value;
            if(value.startsWith('location:'))setLocationIds(old=>({...old,[selected]:value.slice(9)}));
            else setSelected(value);
          }} className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
            {businesses.map(b => b.id===selected && header?.items.length
              ? <optgroup key={b.id} label={b.name}>{header.items.map(item=><option key={item.id} value={'location:'+item.id}>{item.name}{item.archivedAt && ` (${c('archived')})`}</option>)}</optgroup>
              : <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>}
        {businesses?.length===0&&<Link className={buttonClass} to="/business-v2?tab=security">{c('security')}</Link>}
  </>;
  const desktopHeader = <header dir="ltr" className={`items-center justify-between gap-3 shrink-0 border-b border-slate-200 bg-white px-4 py-3 lg:px-8 ${hasBusiness ? 'hidden lg:flex' : 'flex'}`}>
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
        {businessControls('desktop')}
      </div>
      {!hasBusiness && <Brand />}
    </header>;
  return <div className={`flex min-h-dvh flex-col text-slate-900 ${params.get('tab')==='billing'?'bg-white':'bg-slate-50'} ${hasBusiness ? 'lg:flex lg:h-dvh lg:min-h-0 lg:flex-col lg:overflow-hidden print:!block print:!h-auto print:!overflow-visible' : ''}`}>
    <Seo title={`${c('title')} | ProfitLens`} path="/business-v2" noindex />
    {!hasBusiness && desktopHeader}
    <h1 className="sr-only">{c('title')}</h1>
    <RequestStatus {...{api,lang}} businessId={selected}/>
    {error && <main className="grid flex-1 place-items-center p-5"><WorkspaceFailure error={error} c={c} /></main>}
    {!businesses && !error && <WorkspaceLoader label={c('loading')} />}
    {businesses?.length === 0 && params.get('tab')==='security'&&<PageContainer><Security {...{api,lang}}/></PageContainer>}
    {businesses?.length === 0 && params.get('tab')!=='security' && <div className="px-4 md:px-8 space-y-4"><p className="text-sm text-slate-500">{c('noBusiness')}</p><Link className={buttonClass} to="/billing-v2">{lang==='ar'?'الفوترة وإلغاء الاشتراك':'Billing and cancellation'}</Link><Link className={`${buttonClass} ms-2`} to="/contact">{lang==='ar'?'تواصل معنا':'Contact Us'}</Link></div>}
    {hasBusiness && <WorkspaceErrorBoundary key={selected} lang={lang}><DraftNotifications><BusinessWorkspace key={selected} businessId={selected} {...{ api, c, lang, businessControls, desktopHeader }} locationId={locationIds[selected]} onLocations={setHeaderLocations} onName={onName} /></DraftNotifications></WorkspaceErrorBoundary>}
  </div>;
}
