export default function CashVarianceNote({ amount, lang, format }) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value === 0) return null;
  const label = lang === 'ar'
    ? (value > 0 ? 'يشمل عجز الصندوق' : 'خُصم فائض الصندوق')
    : (value > 0 ? 'Cash shortage included' : 'Cash surplus deducted');
  return <span className="mt-1 block text-sm font-normal text-slate-600">
    {label} · <bdi>{format(String(amount).replace(/^-/, ''))}</bdi>
  </span>;
}
