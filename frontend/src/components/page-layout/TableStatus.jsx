const green = 'border-emerald-200 bg-emerald-50 text-emerald-800';
const red = 'border-red-200 bg-red-100 text-red-800';
const gray = 'border-slate-200 bg-slate-100 text-slate-600';
const amber = 'border-amber-200 bg-amber-50 text-amber-800';
const blue = 'border-sky-200 bg-sky-50 text-sky-800';

const tones = {
  CANCELLED: red, FULLY_RETURNED: red, CANCELLED_PAID: red, DELETED: red, REVOKED: red, REVERSED: red,
  REJECTED: red, FAILED: red, OUT: red, SUSPENDED: red,
  INVALID: 'border-red-200 bg-red-50 text-red-700',
  COMPLETED: green, CONFIRMED: green, RECEIVED: green, POSTED: green,
  SUCCESS: green, RESOLVED: green, ACCEPTED: green, APPROVED: green,
  PAYMENT_RECEIVED: green, REACTIVATED: green, ACTIVE: green, VERIFIED: green,
  OK: green, READY: green,
  DRAFT: gray,
  OPEN: blue, IN_TRANSIT: blue, IN_PROGRESS: blue, UPDATE: blue,
  PARTIAL: amber, PARTIALLY_RETURNED: amber, PENDING: amber, REVIEW: amber, PAYMENT_REVIEW: amber,
  AWAITING_PAYMENT: amber, AWAITING_ACTIVATION: amber, CANCEL_SCHEDULED: amber,
  LOW: amber, DUPLICATE: amber,
};

export default function TableStatus({status, children, className = '', ...props}) {
  const tone = tones[status?.toUpperCase()] || gray;
  return <span {...props} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tone} ${className}`}>
    {children}
  </span>;
}

const documentLabels = {confirmed: 'statusConfirmed', cancelled: 'statusCancelled', draft: 'statusDraft'};
export function LegacyDocumentStatus({status, t, className}) {
  if (!status) return null;
  const label = documentLabels[status.toLowerCase()];
  return <TableStatus status={status} className={className}>{label ? t(label) : status}</TableStatus>;
}
