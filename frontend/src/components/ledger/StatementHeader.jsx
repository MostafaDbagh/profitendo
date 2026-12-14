import {FileText} from 'lucide-react';
import {PageActions} from '../page-layout/PageLayout';
import {useAuth} from '../../context/AuthContext';
import {useLanguage} from '../../context/LanguageContext';
import {formatMoneyAmount} from '../../lib/currencyFormat';
import {NUMBER_LOCALES} from '../../lib/locale';
import {printReport} from '../../lib/printReport';
import {completionCopy} from '../completion-v2/copy';

export function useStatementMoney() {
  const business = useAuth()?.user?.business;
  return amount => formatMoneyAmount(amount,business?.base_currency??'USD',NUMBER_LOCALES[business?.number_format]);
}

export default function StatementHeader({title, from, to, headers, rows, note}) {
  const {lang,t} = useLanguage();
  const business = useAuth()?.user?.business;
  const c = completionCopy[lang];
  const period = [from && `${t('fromDate')} ⁦${from}⁩`, to && `${t('toDate')} ⁦${to}⁩`].filter(Boolean).join(' · ')
    || (lang==='ar'?'جميع القيود المرحّلة':'All posted entries');
  return <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
    <p className="text-sm text-slate-600">{c.reportPeriod} <span className="font-semibold text-slate-900">{period}</span></p>
    <PageActions items={[{id:'pdf',icon:FileText,label:c.exportPdf,disabled:!rows,onClick:()=>printReport({
      lang,title,business:business?.name,details:[`${c.reportPeriod} ${period}`],headers,rows,note,empty:c.noReportRows,
    })}]}/>
  </div>;
}
