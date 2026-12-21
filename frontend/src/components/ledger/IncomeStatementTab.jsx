import CalendarInput from '../CalendarInput';
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import api from "../../lib/api";
import { useLanguage } from "../../context/LanguageContext";
import { useAcctName } from "./JournalTab";
import StatementHeader, {useStatementMoney} from './StatementHeader';

const inputCls = "px-3 py-2.5 rounded-lg border border-slate-200 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 transition-colors bg-white";

const Row = ({ label, amount, muted, money }) => (
  <div className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0">
    <span className={`text-sm ${muted ? "text-slate-400 ps-4" : "text-slate-600"}`}>{label}</span>
    <bdi className="text-sm tabular text-slate-700">{money(amount)}</bdi>
  </div>
);

const Total = ({ label, amount, tone, money }) => (
  <div className={`flex items-center justify-between rounded-xl px-4 py-3 mt-2 ${tone === "net" ? (amount >= 0 ? "bg-emerald-50" : "bg-rose-50") : "bg-slate-50"}`}>
    <span className={`text-sm font-bold ${tone === "net" ? (amount >= 0 ? "text-emerald-800" : "text-rose-700") : "text-slate-800"}`}>{label}</span>
    <bdi className={`text-base font-extrabold tabular ${tone === "net" ? (amount >= 0 ? "text-emerald-700" : "text-rose-600") : "text-slate-900"}`}>{money(amount)}</bdi>
  </div>
);

export function IncomeStatementTab() {
  const { t } = useLanguage();
  const acctName = useAcctName();
  const money = useStatementMoney();
  const [data, setData] = useState(null);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const reversed = Boolean(fromDate && toDate && fromDate > toDate);
  useEffect(() => {
    setData(null);
    if (reversed) return;
    const controller = new AbortController();
    const params = {};
    if (fromDate) params.from_date = fromDate;
    if (toDate) params.to_date = toDate;
    api.get("/ledger/income-statement", { params, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setData({fromDate,toDate,value:data}); })
      .catch(() => { if (!controller.signal.aborted) toast.error(t("somethingWrong")); });
    return () => controller.abort();
  }, [fromDate, toDate, reversed, t]);

  const report = data?.fromDate===fromDate && data?.toDate===toDate ? data.value : null;
  const accountRows = rows => rows.map(row => [acctName(row.code,row.name),money(row.amount)]);
  const pdfRows = report && [
    ...accountRows(report.revenue),[t('isRevenueSection'),money(report.revenue_total)],
    [t('isLessCogs'),''],...accountRows(report.cost_of_sales),[t('isGrossProfit'),money(report.gross_profit)],
    ...accountRows(report.expenses),[t('isLessExpenses'),money(report.expenses_total)],[t('isNetIncome'),money(report.net_income)],
  ];
  return (
    <div data-testid="income-statement-tab">
      <StatementHeader title={t('tabIncome')} from={fromDate} to={toDate} headers={[t('colAccount'),t('colAmount')]} rows={pdfRows}/>
      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="flex items-center gap-2">
          <label htmlFor="is-from-date" className="text-xs text-slate-500 whitespace-nowrap">{t("fromDate")}</label>
          <CalendarInput id="is-from-date" data-testid="is-from-date" type="date" max={toDate || undefined} value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={`${inputCls} tabular`} />
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="is-to-date" className="text-xs text-slate-500 whitespace-nowrap">{t("toDate")}</label>
          <CalendarInput id="is-to-date" data-testid="is-to-date" type="date" min={fromDate || undefined} value={toDate} aria-invalid={reversed} aria-describedby={reversed ? "is-range-error" : undefined} onChange={(e) => setToDate(e.target.value)} className={`${inputCls} tabular`} />
        </div>
      </div>

      {reversed && <p id="is-range-error" role="alert" className="text-sm text-red-700">{t("dateRangeOrder")}</p>}
      {!report && !reversed && <div className="flex justify-center py-14"><Loader2 className="w-6 h-6 animate-spin text-emerald-500" /></div>}
      {report && !reversed && <div className="max-w-2xl">
        <p className="text-sm font-bold text-slate-800 mb-1">{t("isRevenueSection")}</p>
        {report.revenue.map((r) => <Row key={r.account_id} label={acctName(r.code, r.name)} amount={r.amount} money={money} muted />)}
        <Row label={t("isRevenueSection")} amount={report.revenue_total} money={money} />
        <p className="text-sm font-bold text-slate-800 mt-4 mb-1">{t("isLessCogs")}</p>
        {report.cost_of_sales.map((r) => <Row key={r.account_id} label={acctName(r.code, r.name)} amount={r.amount} money={money} muted />)}
        <div data-testid="is-gross-profit"><Total label={t("isGrossProfit")} amount={report.gross_profit} money={money} /></div>
        <p className="text-sm font-bold text-slate-800 mt-4 mb-1">{t("isLessExpenses")}</p>
        {report.expenses.map((r) => <Row key={r.account_id} label={acctName(r.code, r.name)} amount={r.amount} money={money} muted />)}
        <Row label={t("isLessExpenses")} amount={report.expenses_total} money={money} />
        <div data-testid="is-net-income"><Total label={t("isNetIncome")} amount={report.net_income} money={money} tone="net" /></div>
      </div>}
    </div>
  );
}
