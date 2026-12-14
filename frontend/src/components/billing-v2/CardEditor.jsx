import { useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Field } from '../auth-v2/Fields';
import { Feedback, Modal, primaryClass } from '../business-v2/UI';
import { mutedButtonClass } from '../page-layout/tokens';
import { cardNotes, cardRows } from './PlanCatalogue';
import { planName } from './copy';

export default function CardEditor({ plan, api, c, lang, close, done, reload, returnFocus }) {
  const [rows, setRows] = useState(() => cardNotes(plan).map((row, id) => ({ ...row, id })));
  const next = useRef(rows.length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function update(values) {
    setRows(values);
    if (error !== 'REVISION_CONFLICT') setError('');
  }
  async function submit(event) {
    event.preventDefault();
    const features = rows.map(({ en, ar, summary }) => ({
      en: en.trim(),
      ar: ar.trim(),
      ...(summary && { summary: true }),
    }));
    if (
      cardNotes({cardFeatures:features}).length !== features.length ||
      ['en', 'ar'].some(
        (key) =>
          features.some((row) => !row[key]) ||
          new Set(features.map((row) => row[key].toLowerCase())).size !== features.length,
      )
    ) {
      setError('invalidFeatures');
      return;
    }
    setBusy(true);
    try {
      await api(`/billing/plans/${plan.id}/features`, {
        method: 'PATCH',
        body: { revision: plan.revision, cardRevision: plan.cardRevision ?? 0, features },
      });
      done();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  return (
    <Modal wide
      {...{ lang, c, returnFocus, busy, close }}
      title={c('editFeatures') + ' · ' + planName(plan, lang)}
      description={[plan.tier && c('sharedCard'), c('cardHint')].filter(Boolean).join(' ')}
    >
      <form className="space-y-4" onSubmit={submit}>
        <section className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
          <h3 className="font-semibold">{c('includedAccess')}</h3>
          <ul className="mt-2 list-inside list-disc space-y-1 text-slate-700">
            {cardRows(plan).map(row => <li key={row.en}>{row[lang]}</li>)}
          </ul>
        </section>
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          {rows.map((row, index) => (
            <div key={row.id} className="flex items-end gap-2 border-b border-slate-100 pb-3">
              <div className="grid min-w-0 flex-1 gap-2 md:grid-cols-2">
                {row.summary && (
                  <span className="text-xs font-semibold text-slate-600 md:col-span-2">{c('cardSummary')}</span>
                )}
                {['en', 'ar'].map((key) => (
                  <Field
                    key={key}
                    id={`feature-${row.id}-${key}`}
                    label={c(key === 'en' ? 'featureEn' : 'featureAr') + ' ' + (index + 1)}
                    dir={key === 'ar' ? 'rtl' : 'ltr'}
                    lang={key}
                    required
                    maxLength={160}
                    value={row[key]}
                    onChange={(event) =>
                      update(rows.map((item) => (item.id === row.id ? { ...item, [key]: event.target.value } : item)))
                    }
                  />
                ))}
              </div>
              <button
                type="button"
                className={mutedButtonClass + ' text-red-700'}
                aria-label={c('removeFeature') + ' ' + (index + 1)}
                onClick={() => update(rows.filter((item) => item.id !== row.id))}
              >
                <Trash2 aria-hidden="true" className="size-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className={mutedButtonClass}
            disabled={rows.length >= 30}
            onClick={() => {
              const id = next.current++;
              update([...rows, { id, en: '', ar: '' }]);
              requestAnimationFrame(() => document.getElementById(`feature-${id}-${lang}`)?.focus());
            }}
          >
            <Plus aria-hidden="true" className="size-4" />
            {c('addFeature')}
          </button>
        </fieldset>
        <Feedback
          error={error}
          c={c}
          retry={
            error === 'REVISION_CONFLICT'
              ? () => {
                  close();
                  reload();
                }
              : undefined
          }
        />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={mutedButtonClass} disabled={busy} onClick={close}>
            {c('cancel')}
          </button>
          <button className={primaryClass} disabled={busy || error === 'REVISION_CONFLICT'}>
            {c('saveFeatures')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
