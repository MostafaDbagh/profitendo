import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import CalendarInput from './CalendarInput';
import {LanguageProvider} from '../context/LanguageContext';

// The public landing route forces Arabic. Use the app route for both languages.
const previousPath = window.location.href;
beforeAll(()=>window.history.replaceState(null,'','/business-v2'));
afterAll(()=>window.history.replaceState(null,'',previousPath));

global.IS_REACT_ACT_ENVIRONMENT = true;

test.each(['date', 'datetime-local'])('Arabic %s keeps the picker opposite the date, including during editing', type => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const previous = localStorage.getItem('profitlens_lang');
  const render = (lang, value) => {
    localStorage.setItem('profitlens_lang',lang);
    act(() => root.render(<LanguageProvider key={lang}><CalendarInput type={type} dir="ltr" value={value} onChange={()=>{}}/></LanguageProvider>));
    return host.querySelector('input');
  };
  try {
    const input = render('ar','');
    expect(input.dir).toBe('rtl');
    expect(input.nextElementSibling.textContent).toBe('DD/MM/YYYY');
    const timed = type === 'datetime-local';
    const value = timed ? '2026-11-30T14:30' : '2026-11-30';
    render('ar',value);
    expect(input.value).toBe(value);
    expect(input.nextElementSibling.dir || input.parentElement.dir).toBe('ltr');
    expect(input.nextElementSibling.textContent).toBe(timed ? '30/11/2026 14:30' : '30/11/2026');
    expect(input.nextElementSibling.classList.contains('justify-end')).toBe(true);
    act(()=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})));
    expect(input.nextElementSibling).toBeNull();
    expect(input.classList.contains('calendar-rtl')).toBe(true);
    const english = render('en',value);
    expect(english.dir).toBe('ltr');
    expect(english.classList.contains('calendar-rtl')).toBe(false);
    expect(english.value).toBe(value);
  } finally {
    act(()=>root.unmount());
    if(previous===null)localStorage.removeItem('profitlens_lang');
    else localStorage.setItem('profitlens_lang',previous);
  }
});
