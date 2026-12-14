import { useEffect, useState } from "react";
import PlanCatalogue from "../billing-v2/PlanCatalogue";
import { Link } from "react-router-dom";
import { Check, ChevronDown, ShieldCheck, Lock, Users, BookOpenCheck, CreditCard, MessageCircle, Mail } from "lucide-react";
import { useLanguage } from "../../context/LanguageContext";
import { REGISTER_URL } from "./chrome";

const sectionCls = "max-w-6xl mx-auto px-5 py-16 sm:py-24";

function SectionTitle({ title, sub, testid, headingLevel: Heading = "h2" }) {
  return (
    <div className="text-center max-w-2xl mx-auto mb-12">
      <Heading className="text-3xl sm:text-4xl font-extrabold text-slate-100" data-testid={testid}>{title}</Heading>
      {sub && <p className="text-slate-400 mt-4 leading-relaxed">{sub}</p>}
    </div>
  );
}

export function Pricing({ headingLevel = "h2" }) {
  const { t,lang } = useLanguage();
  const [catalogue,setCatalogue]=useState(null),[failed,setFailed]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    fetch(`${process.env.REACT_APP_AUTH_API_URL || ''}/api/billing/public-plans`,{signal:controller.signal,credentials:'omit'})
      .then(response=>{if(!response.ok)throw new Error('Catalog unavailable');return response.json();})
      .then(result=>{if(!controller.signal.aborted)setCatalogue(result);})
      .catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[attempt]);
  return <section id="pricing" className="border-y border-slate-800/60 bg-slate-900/40" data-testid="lp-pricing">
    <div className={sectionCls}>
      <SectionTitle headingLevel={headingLevel} title={t("lpPriceTitle")} sub={t("lpPriceSub")} testid="lp-price-title" />
      {catalogue?.plans.length>0&&<PlanCatalogue plans={catalogue.plans} availability={catalogue.availability} lang={lang} dark
        heading={headingLevel==='h1'?'h2':'h3'} action={()=> <Link className="block rounded-xl bg-emerald-600 px-4 py-3 text-center text-sm font-bold text-white hover:bg-emerald-500" to={REGISTER_URL}>{t('lpStartFree')}</Link>}/>}
      {failed&&<button type="button" className="mx-auto block rounded-lg border border-slate-600 px-4 py-2 text-slate-100" onClick={()=>{setFailed(false);retry(n=>n+1);}}>
        {lang==='ar'?'إعادة تحميل الخطط':'Reload plans'}
      </button>}
      {!failed&&!catalogue&&<p role="status" className="text-center text-slate-300">{lang==='ar'?'جارٍ تحميل الخطط…':'Loading plans…'}</p>}
      {catalogue?.plans.length===0&&<p className="text-center text-slate-300">{lang==='ar'?'لم تُنشر خطط اشتراك بعد.':'No subscription plans are published yet.'}</p>}
    </div>
  </section>;
}

export function Security() {
  const { t } = useLanguage();
  const items = [
    ["lpSec1", Lock], ["lpSec2", Users], ["lpSec3", BookOpenCheck], ["lpSec4", Mail], ["lpSec5", CreditCard],
  ];
  return (
    <section className={sectionCls} data-testid="lp-security">
      <div className="flex items-center justify-center gap-3 mb-10">
        <ShieldCheck className="w-8 h-8 text-emerald-400" />
        <h2 className="text-3xl font-extrabold text-slate-100" data-testid="lp-sec-title">{t("lpSecTitle")}</h2>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        {items.map(([key, Icon], i) => (
          <div key={key} data-testid={`lp-sec-${i + 1}`} className="text-center bg-slate-900/60 border border-slate-800 rounded-2xl p-6">
            <Icon className="w-6 h-6 text-emerald-400 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-300 leading-relaxed">{t(key)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Faq() {
  const { t } = useLanguage();
  return (
    <section id="faq" className="border-y border-slate-800/60 bg-slate-900/40" data-testid="lp-faq">
      <div className={`${sectionCls} max-w-3xl`}>
        <SectionTitle title={t("lpFaqTitle")} testid="lp-faq-title" />
        <div className="space-y-3">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <details key={n} name="profitlens-faq" data-testid={`lp-faq-item-${n}`} className="bg-slate-950/60 border border-slate-800 rounded-xl overflow-hidden">
              <summary data-testid={`lp-faq-q-${n}`}
                className="w-full flex items-center justify-between gap-4 px-6 py-4 text-start font-bold text-slate-100 hover:bg-slate-800/40 transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600">
                {t(`lpFaq${n}Q`)}
                <ChevronDown aria-hidden="true" className="w-5 h-5 text-emerald-400 shrink-0 transition-transform duration-200" />
              </summary>
                <p id={`faq-answer-${n}`} className="px-6 pb-5 text-sm text-slate-400 leading-relaxed" data-testid={`lp-faq-a-${n}`}>{t(`lpFaq${n}A`)}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Support() {
  const { t } = useLanguage();
  return (
    <section className={sectionCls} data-testid="lp-support">
      <SectionTitle title={t("lpSupportTitle")} sub={t("lpSupportSub")} testid="lp-support-title" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 max-w-2xl mx-auto">
        <a href="https://wa.me/963985566918" target="_blank" rel="noreferrer" data-testid="lp-whatsapp-link"
          className="flex items-center gap-4 bg-slate-900/60 border border-slate-800 rounded-2xl p-6 hover:border-emerald-500/50 hover:-translate-y-1 transition-all">
          <span className="w-12 h-12 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
            <MessageCircle className="w-6 h-6 text-emerald-400" />
          </span>
          <span>
            <span className="block font-bold text-slate-100">{t("lpWhats")}</span>
            <span className="block text-sm text-slate-400 mt-0.5" dir="ltr">+963 985 566 918</span>
          </span>
        </a>
        <a href="mailto:profitlens.team@gmail.com" data-testid="lp-email-link"
          className="flex items-center gap-4 bg-slate-900/60 border border-slate-800 rounded-2xl p-6 hover:border-emerald-500/50 hover:-translate-y-1 transition-all">
          <span className="w-12 h-12 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
            <Mail className="w-6 h-6 text-sky-400" />
          </span>
          <span>
            <span className="block font-bold text-slate-100">{t("lpEmail")}</span>
            <span className="block text-sm text-slate-400 mt-0.5" dir="ltr">profitlens.team@gmail.com</span>
          </span>
        </a>
      </div>
    </section>
  );
}

export function FinalCta() {
  const { t, lang } = useLanguage();
  return (
    <section data-testid="lp-final">
      <div className="final-cta-layout">
        <div className="final-cta-copy">
          <h2 data-testid="lp-final-title">{t("lpFinalTitle")}</h2>
          <p data-testid="lp-final-sub">{t("lpFinalSub")}</p>
        </div>
        <div className="final-cta-action">
          <Link to={REGISTER_URL} data-testid="lp-final-cta" className="home-primary">
            {lang === 'ar' ? 'جرّب مجانًا لمدة 14 يومًا' : 'Try free for 14 days'}
          </Link>
          <p><Check size={15} aria-hidden="true"/>{lang === 'ar' ? 'بدون بطاقة بنكية' : 'No credit card required'}</p>
        </div>
      </div>
    </section>
  );
}
