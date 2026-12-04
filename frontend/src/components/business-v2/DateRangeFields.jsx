import { Field } from '../auth-v2/Fields';

export default function DateRangeFields({ id, from, to, onChange, c, required = false }) {
  const reversed = Boolean(from && to && from > to);
  return <>
    <Field id={id + '-from'} type="date" label={c('dateFrom')} wrapperClassName="min-w-0"
      value={from} max={to || undefined} required={required} onChange={event => onChange('from', event.target.value)} />
    <div className="min-w-0">
      <Field id={id + '-to'} type="date" label={c('dateTo')} value={to} min={from || undefined} required={required}
        aria-invalid={reversed} aria-describedby={reversed ? id + '-date-error' : undefined}
        onChange={event => onChange('to', event.target.value)} />
      {reversed && <p id={id + '-date-error'} role="alert" className="mt-1 text-sm text-red-700">{c('dateRangeOrder')}</p>}
    </div>
  </>;
}
