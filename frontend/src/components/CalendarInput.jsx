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
  const rtl = props.dir === 'rtl';
  const [date, time] = (value ?? local ?? '').split('T');
  return <span dir="ltr" className="relative block min-w-0">
    <input {...props} value={value} defaultValue={defaultValue} lang="en-GB" dir={rtl ? 'rtl' : 'ltr'}
      className={`${props.className || ''} ${editing ? '' : 'calendar-dmy'}`}
      onKeyDown={event => {
        if (event.key !== 'Tab') setEditing(true);
        props.onKeyDown?.(event);
      }}
      onBlur={event => { setEditing(false); props.onBlur?.(event); }}
      onChange={event => {
        if (value === undefined) setLocal(event.target.value);
        onChange?.(event);
      }}/>
    {!editing && <span aria-hidden="true" className={`pointer-events-none absolute inset-y-0 flex items-center text-sm tabular-nums ${rtl ? 'left-9 right-3 justify-end' : 'left-3 right-9'}`}>
      {displayDay(date, lang) || 'DD/MM/YYYY'}{time && ' ' + time}
    </span>}
  </span>;
}
