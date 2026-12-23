import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, FileCheck2, X } from 'lucide-react';

export const DraftScope = createContext(null);
export const DRAFT_NOTICE_DURATION = 5000;
const DraftNoticeTarget = createContext(null);
const prefix = 'profitendo:entry:v1:';

// Only explicitly selected business fields belong here. Never store credentials,
// confirmation flags, File objects, or a pending financial action.
export function useLocalDraft(name, values, restore, isEmpty, defaults) {
  const scope = useContext(DraftScope);
  const key = name && scope?.membershipId ? prefix + JSON.stringify([scope.business.id, scope.membershipId, scope.permissions, name]) : null;
  const serialized = useMemo(() => JSON.stringify(values), [values]);
  const latest = useRef({values, restore});
  latest.current = {values, restore, defaults};
  const state = useRef(null);
  const [status, setStatus] = useState('idle');
  const [restored, setRestored] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);

  useLayoutEffect(() => {
    const initial = JSON.stringify(latest.current.values);
    state.current = {key, initial, last: initial, stored: null, skip: true, blocked: false};
    setRestored(false);
    setStatus('idle');
    if (!key) return;
    try {
      const raw = localStorage.getItem(key);
      state.current.stored = raw;
      if (raw) {
        const entry = JSON.parse(raw);
        // Callers can supply defaults for fields added after a draft was saved.
        if (latest.current.defaults && entry.values && typeof entry.values === 'object') {
          entry.values = {...latest.current.defaults, ...entry.values};
        }
        if (entry.version !== 1 || !entry.values || typeof entry.values !== 'object' ||
            Object.keys(latest.current.values).some(field => !(field in entry.values))) throw new Error('Invalid draft');
        if (isEmpty?.(entry.values)) return;
        latest.current.restore(entry.values);
        state.current.last = JSON.stringify(entry.values);
        setRestored(true);
        setStatus('saved');
      }
    } catch { state.current.blocked = true; setStatus('error'); }
  }, [key, isEmpty]);

  useLayoutEffect(() => {
    const current = state.current;
    if (!key || current.key !== key) return;
    if (current.skip) { current.skip = false; return; }
    if (current.blocked || serialized === current.last || isEmpty?.(latest.current.values)) return;
    try {
      // A second tab must not silently replace another tab's work.
      if (localStorage.getItem(key) !== current.stored) {
        current.blocked = true; setStatus('conflict'); return;
      }
      const raw = JSON.stringify({version: 1, updatedAt: new Date().toISOString(), values: latest.current.values});
      localStorage.setItem(key, raw);
      current.stored = raw;
      current.last = serialized;
      setStatus('saved');
    } catch { setStatus('error'); }
  }, [key, serialized, isEmpty]);

  useEffect(() => {
    const network = () => setOnline(navigator.onLine);
    const leave = e => {
      if (status === 'error' || status === 'conflict') { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('online', network);
    window.addEventListener('offline', network);
    window.addEventListener('beforeunload', leave);
    return () => {
      window.removeEventListener('online', network);
      window.removeEventListener('offline', network);
      window.removeEventListener('beforeunload', leave);
    };
  }, [status]);

  function checkpoint(extra) {
    const current = state.current;
    if (!key || current.blocked) return;
    try {
      if (localStorage.getItem(key) !== current.stored) { current.blocked = true; setStatus('conflict'); return; }
      const values = {...latest.current.values, ...extra};
      const raw = JSON.stringify({version: 1, updatedAt: new Date().toISOString(), values});
      localStorage.setItem(key, raw);
      current.stored = raw; current.last = JSON.stringify(values);
    } catch { setStatus('error'); }
  }
  function clear() {
    try {
      if (key && localStorage.getItem(key) === state.current.stored) localStorage.removeItem(key);
      state.current.stored = null;
      state.current.last = JSON.stringify(latest.current.values);
      setStatus('idle'); setRestored(false);
    } catch { setStatus('error'); }
  }
  // Call reset only after any caller-specific confirmation and server cleanup.
  function reset() {
    try {
      if (key) localStorage.removeItem(key);
      state.current.stored = null; state.current.blocked = false;
      const initial = JSON.parse(state.current.initial);
      if ('clientKey' in initial) initial.clientKey = crypto.randomUUID();
      if ('fingerprint' in initial) initial.fingerprint = '';
      state.current.last = JSON.stringify(initial);
      latest.current.restore(initial);
      setStatus('idle'); setRestored(false);
    } catch { setStatus('error'); }
  }
  function discard() {
    if (!window.confirm(scope.lang === 'ar' ? 'حذف هذه المسودة وإعادة الحقول إلى البداية؟' : 'Discard this draft and reset the fields?')) return;
    reset();
  }
  return {key, status, restored, online, clear, discard, reset, checkpoint};
}

// Keep actions for modal drafts inside the dialog's focus and pointer boundary.
export function DraftNotifications({children, dialog = false}) {
  const [target, setTarget] = useState(null);
  const placement = dialog
    ? 'min-w-0'
    : 'fixed inset-x-4 bottom-4 z-40 mx-auto max-w-md sm:bottom-6';
  return <DraftNoticeTarget.Provider value={target}>
    {children}
    <div ref={setTarget} className={`pointer-events-none flex flex-col gap-2 empty:hidden print:hidden ${placement}`} />
  </DraftNoticeTarget.Provider>;
}

export function LocalDraftNotice({draft, lang, busy, showDiscard = true, inlineSaved = false}) {
  const target = useContext(DraftNoticeTarget);
  if (!target || (draft.status === 'idle' && !draft.restored && draft.online)) return null;
  // Form edits recreate the draft object. Restart the timer only for a new notice.
  const eventKey = JSON.stringify([draft.key, draft.status, draft.restored, draft.online]);
  // In the sales basket, keep routine saves clear of the payment controls.
  // Restoration, connectivity and storage warnings still use the visible overlay.
  if (inlineSaved && draft.status === 'saved' && !draft.restored && draft.online) {
    return <DraftToast key={eventKey} {...{draft, lang, busy, showDiscard}} inline/>;
  }
  return createPortal(<DraftToast {...{draft, lang, busy, showDiscard}} />, target, eventKey);
}

function DraftToast({draft, lang, busy, showDiscard, inline}) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(false), DRAFT_NOTICE_DURATION);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  const ar = lang === 'ar';
  const problem = ['error', 'conflict'].includes(draft.status);
  const text = problem
    ? (ar ? 'تعذّر حفظ المسودة على هذا الجهاز. قد تكون مساحة التخزين ممتلئة أو المسودة مفتوحة في تبويب آخر. لا تغلق الصفحة قبل حفظ عملك.' : 'Draft could not be saved on this device. Storage may be unavailable or another tab may have changed it. Keep this page open until you save your work.')
    : draft.restored
      ? (ar ? 'تمت استعادة عملك غير المكتمل. راجعه قبل الإرسال.' : 'Your unfinished work was restored. Review it before submitting.')
      : draft.status === 'saved'
        ? (ar ? 'تم حفظ المسودة على هذا الجهاز.' : 'Draft saved on this device.')
        : (ar ? 'لم تُرسل البيانات بعد.' : 'Changes have not been submitted.');
  const warning = problem || !draft.online;
  const Icon = warning ? CircleAlert : FileCheck2;
  return <div dir={ar ? 'rtl' : 'ltr'} data-testid="local-draft-notice"
    className={inline ? 'flex items-start gap-2 text-start text-xs text-slate-600 print:hidden'
      : `pointer-events-auto flex shrink-0 items-start gap-3 rounded-xl border bg-white px-4 py-3 text-start text-sm text-slate-800 shadow-lg ${warning ? 'border-amber-200' : 'border-emerald-200'}`}>
    <Icon aria-hidden="true" className={`mt-1 h-5 w-5 shrink-0 ${warning ? 'text-amber-700' : 'text-emerald-700'}`}/>
    <div className={`min-w-0 flex-1 ${inline ? 'flex min-h-8 flex-wrap items-center gap-x-3' : ''}`}>
      <p role={problem ? 'alert' : 'status'} className="leading-relaxed">{text}{!draft.online && <> {ar ? 'أنت غير متصل؛ الإرسال يحتاج إلى الإنترنت.' : 'You are offline; submitting requires internet.'}</>}</p>
      {showDiscard && draft.status !== 'idle' && <button type="button" disabled={busy} className="mt-1 min-h-8 rounded text-xs font-medium text-slate-600 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-600" onClick={draft.discard}>{ar ? 'حذف المسودة' : 'Discard draft'}</button>}
    </div>
    <button type="button" aria-label={ar ? 'إغلاق الإشعار' : 'Dismiss notification'} onClick={()=>setVisible(false)}
      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-emerald-600"><X aria-hidden="true" className="h-4 w-4"/></button>
  </div>;
}
