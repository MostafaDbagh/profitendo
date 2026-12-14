import { Globe } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

export default function LanguageSelect({className='', persistToServer=false, testId='display-language'}) {
  const {lang,setLang} = useLanguage();
  const label = lang === 'ar' ? 'لغة العرض' : 'Display language';
  return <label className={`inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 focus-within:ring-2 focus-within:ring-emerald-500 ${className}`}>
    <Globe aria-hidden="true" className="h-4 w-4 shrink-0"/>
    <select data-testid={testId} aria-label={label} value={lang} onChange={event=>setLang(event.target.value,persistToServer)}
      className="min-h-11 bg-transparent text-inherit">
      <option lang="ar" value="ar">العربية</option>
      <option lang="en" value="en">English</option>
    </select>
  </label>;
}
