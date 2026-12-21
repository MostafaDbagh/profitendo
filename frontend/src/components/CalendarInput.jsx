import { useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { displayDay } from '../lib/displayDate';

// Native date controls follow the device locale even in an Arabic document.
// Keep the native picker, keyboard editing, form value and validity checks.
export default function CalendarInput({value, defaultValue, onChange, ...props}) {
  const {lang} = useLanguage();
  const [local, setLocal] = useState(defaultValue);
  const [editing, setEditing] = useState(false);
  if (lang !== 'ar') return <input {...props} {...{value, defaultValue, onChange}}/>;
  const [date, time] = (value ?? local ?? '').split('T');
  return <span dir="ltr" className="relative block min-w-0">
    <input {...props} value={value} defaultValue={defaultValue} lang="en-GB" dir="rtl"
      className={`${props.className || ''} calendar-rtl ${editing ? '' : 'calendar-dmy'}`}
      onKeyDown={event => {
        if (event.key !== 'Tab') setEditing(true);
        props.onKeyDown?.(event);
      }}
      onBlur={event => { setEditing(false); props.onBlur?.(event); }}
      onChange={event => {
        if (value === undefined) setLocal(event.target.value);
        onChange?.(event);
      }}/>
    {!editing && <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-9 right-3 flex items-center justify-end text-sm tabular-nums">
      {displayDay(date, lang) || 'DD/MM/YYYY'}{time && ' ' + time}
    </span>}
  </span>;
}
