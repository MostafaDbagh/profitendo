import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

const languages = { ar: 'العربية', en: 'English' };

export default function LanguageSelect({className='', persistToServer=false, testId='display-language'}) {
  const {lang,setLang} = useLanguage();
  const label = lang === 'ar' ? 'لغة العرض' : 'Display language';
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  return <Menu.Root dir={dir}>
    <Menu.Trigger type="button" data-testid={testId} aria-label={`${label} — ${languages[lang]}`}
      className={`group inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 data-[state=open]:border-emerald-400 data-[state=open]:text-emerald-800 ${className}`}>
      <Globe aria-hidden="true" className="size-4 shrink-0"/>
      {languages[lang]}
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 motion-safe:transition-transform group-data-[state=open]:rotate-180"/>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content aria-label={label} align="start" sideOffset={8} collisionPadding={12}
        className="z-[100] w-40 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg shadow-slate-900/10 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150">
        <Menu.RadioGroup value={lang} onValueChange={value=>{if(value!==lang)setLang(value,persistToServer);}}>
          {Object.entries(languages).map(([code,name])=>
            <Menu.RadioItem key={code} value={code}
              className="flex min-h-11 cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-3 text-sm font-medium text-slate-700 outline-none data-[highlighted]:bg-slate-100 data-[state=checked]:bg-emerald-50 data-[state=checked]:text-emerald-800 data-[highlighted]:data-[state=checked]:bg-emerald-100">
              <span lang={code} dir="auto">{name}</span>
              <Menu.ItemIndicator><Check aria-hidden="true" className="size-4"/></Menu.ItemIndicator>
            </Menu.RadioItem>
          )}
        </Menu.RadioGroup>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>;
}
