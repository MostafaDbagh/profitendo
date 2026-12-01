import {lazy, Suspense} from 'react';
import {useLanguage} from '../context/LanguageContext';
import {LoadingState} from './page-layout/PageResults';
import {buttonClass} from './page-layout/tokens';

function ReloadScreen() {
  const {lang} = useLanguage();
  return <div role="alert" className="space-y-3 p-4">
    <p>{lang === 'ar' ? 'تعذّر تحميل الشاشة.' : 'This screen could not be loaded.'}</p>
    <button className={buttonClass} onClick={() => window.location.reload()}>
      {lang === 'ar' ? 'إعادة تحميل الصفحة' : 'Reload page'}
    </button>
  </div>;
}

export function deferredScreen(load) {
  const Screen = lazy(() => load().catch(() => ({default: ReloadScreen})));
  return function DeferredScreen(props) {
    const {t} = useLanguage();
    return <Suspense fallback={<LoadingState className="p-4">{t('loading')}</LoadingState>}>
      <Screen {...props}/>
    </Suspense>;
  };
}
