import {createContext, useContext, useEffect, useRef} from 'react';
import {errorText} from '../business-v2/feedbackCopy';
import {CircleAlert, Crown, ChevronLeft, ChevronRight, Inbox, Loader2, RotateCcw} from 'lucide-react';
import {useLanguage} from '../../context/LanguageContext';
import {buttonClass, primaryClass, rowGap} from './tokens';

export function LoadingState({children, className='', ...props}) {
  return <p role="status" {...props} className={`flex items-center ${rowGap} text-sm text-slate-600 ${className}`}>
    <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-700 motion-safe:animate-spin"/>
    {children}
  </p>;
}

export function EmptyState({children, icon:Icon=Inbox, actions, className='', ...props}) {
  return <div className={`space-y-2 text-center text-sm text-slate-600 ${className}`} {...props}>
    <Icon aria-hidden="true" className="mx-auto h-6 w-6 text-slate-400"/>
    <p>{children}</p>
    {actions}
  </div>;
}

/** @param {{data: {page: number, pageSize: number, total: number}, setPage: (page: number) => void, c: (key: string) => string, summary?: import('react').ReactNode}} props */
export function Pager({data, setPage, c, summary}) {
  const {lang}=useLanguage();
  const Previous=lang==='ar'?ChevronRight:ChevronLeft;
  const Next=lang==='ar'?ChevronLeft:ChevronRight;
  return <div className={`flex flex-wrap items-center justify-between ${rowGap} text-sm text-slate-600`}>
    {summary ?? <span>{c('page')} <bdi>{data.page}</bdi> · {c('total')} <bdi>{data.total}</bdi></span>}
    <div className={`flex max-w-full flex-wrap ${rowGap}`}>
      <button type="button" className={buttonClass} disabled={data.page<=1} onClick={()=>setPage(data.page-1)}>
        <Previous aria-hidden="true"/>{c('previous')}
      </button>
      <button type="button" className={buttonClass} disabled={data.page*data.pageSize>=data.total} onClick={()=>setPage(data.page+1)}>
        {c('next')}<Next aria-hidden="true"/>
      </button>
    </div>
  </div>;
}

export const UpgradeContext = createContext(null);
export function Feedback({ error: actionError, loadError, notice, c, retry, workspace = false }) {
  const error = loadError || actionError;
  // A failed status check must not hide an uncertain write. Only the read can be retried.
  const uncertainSave = !!loadError && actionError === 'SAVE_UNCONFIRMED';
  const ref = useRef(null);
  const upgrade = useContext(UpgradeContext);
  const language=useLanguage();
  const limited = ['MEMBER_LIMIT_REACHED', 'LOCATION_LIMIT_REACHED'].includes(error);
  const needsPlan = !!upgrade && !workspace && (error === 'PLAN_FEATURE_REQUIRED' || (error === 'SUBSCRIPTION_REQUIRED' && !!retry));
  const canRetry = retry && !limited && !needsPlan && error !== 'SAVE_UNCONFIRMED';
  const lang=upgrade?.lang||language?.lang||'en';
  const ar = lang === 'ar';
  useEffect(() => { if (error || notice) ref.current?.focus(); }, [error, notice, uncertainSave]);
  if (!error && !notice) return null;
  if (!error) return <div ref={ref} tabIndex={-1} role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{c(notice)}</div>;
  return <div ref={ref} tabIndex={-1} role="alert" dir={ar ? 'rtl' : 'ltr'}
    className={workspace
      ? 'w-full max-w-md rounded-2xl border border-slate-200 bg-white px-6 py-8 text-center shadow-sm sm:p-10'
      : 'flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 text-start'}>
    <span className={`inline-flex shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700 ${workspace ? 'mb-5 h-12 w-12' : 'h-8 w-8'}`}>
      <CircleAlert aria-hidden="true" className="h-5 w-5" />
    </span>
    <div className="min-w-0">
      {workspace && <h2 className="mb-2 text-xl font-bold text-slate-900">{ar ? 'تعذّر فتح مساحة العمل' : 'Couldn’t open your workspace'}</h2>}
      {uncertainSave && <p className="mb-2 text-sm font-semibold leading-relaxed text-slate-900">{errorText(actionError,c,lang)}</p>}
      <p className="text-sm leading-relaxed text-slate-700">{errorText(error,c,lang)}</p>
    {limited && upgrade && <div className="mt-3 space-y-3"><p>{upgrade.canUpgrade ? (ar ? 'قم بترقية خطتك لإضافة المزيد.' : 'Upgrade your plan to add more.') : (ar ? 'تواصل مع مالك النشاط لترقية الخطة وإضافة المزيد.' : 'Contact your business owner to upgrade the plan and add more.')}</p>{upgrade.canUpgrade && <button type="button" className={primaryClass} onClick={upgrade.onUpgrade}><Crown aria-hidden="true" className="text-amber-200"/>{ar ? 'ترقية الخطة' : 'Upgrade plan'}</button>}</div>}
    {needsPlan && (upgrade.canUpgrade
      ? <button type="button" className={`mt-3 ${primaryClass}`} onClick={upgrade.onUpgrade}>
          {error === 'PLAN_FEATURE_REQUIRED' && <Crown aria-hidden="true" className="text-amber-200"/>}
          {error === 'PLAN_FEATURE_REQUIRED' ? (ar ? 'ترقية' : 'Upgrade') : (ar ? 'الاشتراك' : 'Subscription')}
        </button>
      : <p className="mt-3 text-sm">{ar ? 'تواصل مع مالك النشاط لإدارة الاشتراك.' : 'Contact the business owner to manage the subscription.'}</p>)}
    {workspace && canRetry && <p className="mt-2 text-sm text-slate-600">{ar ? 'ستنتقل إلى شاشة تسجيل الدخول لإعادة المحاولة.' : 'Try again opens the sign-in screen.'}</p>}
    {canRetry && <button type="button" className={workspace ? `mt-5 ${primaryClass}` : `mt-3 ${buttonClass}`} onClick={retry}><RotateCcw aria-hidden="true" />{c(uncertainSave || error === 'REVISION_CONFLICT' ? 'reload' : 'retry')}</button>}
    </div>
  </div>;
}
