import { useEffect, useState } from "react";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";
import { toast } from "sonner";
import api from "../../lib/api";
import { useLanguage } from "../../context/LanguageContext";
import { useAcctName } from "./JournalTab";
import StatementHeader, {useStatementMoney} from './StatementHeader';

const NON_CURRENT_CODES = new Set(["1500"]);
const Row = ({ label, amount, money }) => (
  <div className="flex items-center justify-between py-2 border-b border-slate-100 last:border-0">
    <span className="text-sm text-slate-600">{label}</span>
    <bdi className="text-sm tabular text-slate-700">{money(amount)}</bdi>
  </div>
);

function Section({ title, rows, total, testid, money }) {
  const { t } = useLanguage();
  return (
    <div className="rounded-xl border border-slate-200 p-5" data-testid={testid}>
      <p className="text-sm font-bold text-slate-800 mb-2">{title}</p>
      {rows.length === 0 ? <p className="text-xs text-slate-400 py-1">—</p> : rows.map((r) => <Row key={r.account_id} label={r.label} amount={r.amount} money={money} />)}
      <div className="flex items-center justify-between pt-3 mt-2 border-t border-slate-200">
        <span className="text-sm font-bold text-slate-800">{t("tbTotals")}</span>
        <bdi className="text-sm font-extrabold tabular text-slate-900">{money(total)}</bdi>
      </div>
    </div>
  );
}

export function BalanceSheetTab() {
  const { t } = useLanguage();
  const acctName = useAcctName();
  const money = useStatementMoney();
  const [data, setData] = useState(null);

  useEffect(() => {
    api.get("/ledger/balance-sheet").then(({ data }) => setData(data)).catch(() => toast.error(t("somethingWrong")));
  }, [t]);

  if (!data) return <div className="flex justify-center py-14"><Loader2 className="w-6 h-6 animate-spin text-emerald-500" /></div>;

  const named = (rows) => rows.map((r) => ({ ...r, label: acctName(r.code, r.name) }));
  const assets = named(data.assets);
  const currentAssets = assets.filter((r) => !NON_CURRENT_CODES.has(r.code) && parseInt(r.code, 10) < 1500);
  const nonCurrentAssets = assets.filter((r) => NON_CURRENT_CODES.has(r.code) || parseInt(r.code, 10) >= 1500);
  const currentTotal = Math.round(currentAssets.reduce((s, r) => s + r.amount, 0) * 100) / 100;
  const nonCurrentTotal = Math.round((data.total_assets - currentTotal) * 100) / 100;
  const equityRows = [...named(data.equity), { account_id: "earnings", label: t("bsCurrentEarnings"), amount: data.current_earnings }];
  const liabilities = named(data.liabilities);
  const equityTotal = Math.round((data.total_equity + data.current_earnings) * 100) / 100;
  const sectionRows = (label,rows,total) => [[label,money(total)],...rows.map(row=>[row.label,money(row.amount)])];
  const statusKey = data.balanced ? 'bsEquationOk' : 'bsEquationBad';
  const pdfRows = [
    ...sectionRows(t('bsCurrentAssets'),currentAssets,currentTotal),
    ...sectionRows(t('bsNonCurrentAssets'),nonCurrentAssets,nonCurrentTotal),
    [t('bsTotalAssets'),money(data.total_assets)],
    ...sectionRows(t('bsLiabilitiesSection'),liabilities,data.total_liabilities),
    ...sectionRows(t('bsEquitySection'),equityRows,equityTotal),
    [t('bsTotalLE'),money(data.total_liabilities_equity)],
  ];

  return (
    <div data-testid="balance-sheet-tab">
      <StatementHeader title={t('tabBalanceSheet')} headers={[t('colAccount'),t('colAmount')]} rows={pdfRows} note={t(statusKey)}/>
      <div className="grid lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <Section title={t("bsCurrentAssets")} rows={currentAssets} total={currentTotal} testid="bs-current-assets" money={money} />
          <Section title={t("bsNonCurrentAssets")} rows={nonCurrentAssets} total={nonCurrentTotal} testid="bs-non-current-assets" money={money} />
          <div className="rounded-xl bg-slate-900 text-white px-5 py-4 flex items-center justify-between" data-testid="bs-total-assets">
            <span className="font-bold">{t("bsTotalAssets")}</span>
            <bdi className="text-lg font-extrabold tabular">{money(data.total_assets)}</bdi>
          </div>
        </div>
        <div className="space-y-4">
          <Section title={t("bsLiabilitiesSection")} rows={liabilities} total={data.total_liabilities} testid="bs-liabilities" money={money} />
          <Section title={t("bsEquitySection")} rows={equityRows} total={equityTotal} testid="bs-equity" money={money} />
          <div className="rounded-xl bg-slate-900 text-white px-5 py-4 flex items-center justify-between" data-testid="bs-total-le">
            <span className="font-bold">{t("bsTotalLE")}</span>
            <bdi className="text-lg font-extrabold tabular">{money(data.total_liabilities_equity)}</bdi>
          </div>
        </div>
      </div>
      <div className={`mt-5 rounded-xl px-4 py-3 flex items-center justify-center gap-2 text-sm font-bold ${data.balanced ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"}`} data-testid="bs-equation">
        {data.balanced ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
        {t(statusKey)}
      </div>
    </div>
  );
}
