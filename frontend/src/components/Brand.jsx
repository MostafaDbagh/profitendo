import { TrendingUp } from "lucide-react";
import { useLanguage } from "../context/LanguageContext";

export default function Brand() {
  const { t, dir } = useLanguage();
  return (
    <div dir={dir} className="flex items-center gap-3 text-start" data-testid="brand-logo">
      <div className="w-10 h-10 shrink-0 rounded-xl bg-emerald-500 flex items-center justify-center shadow-sm">
        <TrendingUp aria-hidden="true" className="w-5 h-5 text-white" />
      </div>
      <div>
        <p className="font-bold text-lg leading-tight text-slate-900">{t("appName")}</p>
        <p className="text-xs text-slate-500">{t("tagline")}</p>
      </div>
    </div>
  );
}
