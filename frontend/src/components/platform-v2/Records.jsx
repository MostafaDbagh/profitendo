import { displayTimestamp } from '../../lib/displayDate';
import TableStatus from '../page-layout/TableStatus';
import CopyableCode from '../CopyableCode';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { useRef, useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { useLiveSearch, useResource } from '../business-v2/useBusinessApi';
import { Feedback, Modal, Pager, Select, Table, TableSearchForm, buttonClass, primaryClass, panelClass } from '../business-v2/UI';
function ChangeStatus({ row, kind, api, c, lang, close, done, returnFocus }) {
  const [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const action = row.active ? kind === 'businesses' ? 'suspend' : 'disable' : 'reactivate';
  const hint = row.active ? kind === 'businesses' ? 'suspendHint' : 'disableHint' : kind === 'businesses' ? 'reactivateBusinessHint' : 'reactivateUserHint';
  async function save(event) { event.preventDefault(); setBusy(true); setError(''); try { await api(`/platform/${kind}/${row.id}/status`, { method: 'PATCH', body: { active: !row.active, revision: row.revision, reason: reason.trim() } }); done(true); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  return <Modal title={c(action)} description={c(hint)} {...{ busy, close, c, lang, returnFocus }}><p className="text-sm font-semibold text-slate-800 break-words">{row.name}{row.email && <span dir="ltr" className="block font-normal text-slate-500 break-all"><CopyableCode kind="email">{row.email}</CopyableCode></span>}</p><form onSubmit={save} className="space-y-4"><Feedback error={error} c={c} retry={error === 'REVISION_CONFLICT' ? () => done(false) : undefined} /><Field id="platform-reason" label={c('reason')} placeholder={c('reasonPlaceholder')} hint={c('reasonHint')} value={reason} onChange={e => setReason(e.target.value)} minLength={5} maxLength={500} required disabled={busy || error === 'REVISION_CONFLICT'} /><div className="flex flex-wrap justify-end gap-2"><button data-action="cancel" type="button" className={buttonClass} disabled={busy} onClick={close}>{c('cancel')}</button><button className={primaryClass} disabled={busy || reason.trim().length < 5 || error === 'REVISION_CONFLICT'}>{c(busy ? 'saving' : 'confirm')}</button></div></form></Modal>;
}
export function Records({ kind, api, c, lang }) {
  const [query, setQuery] = useState(''), [search, setSearch] = useState(''), [status, setStatus] = useState('all'), [page, setPage] = useState(1), [editing, setEditing] = useState(null), [notice, setNotice] = useState('');
  const trigger = useRef(null), isBusiness = kind === 'businesses';
  const { data, error, reload } = useResource(api, `/platform/${kind}?${new URLSearchParams({ page: String(page), q: search, status })}`);
  useLiveSearch(query,search,setSearch,setPage);
  return <PageLayout><PageHeader title={c(kind)}/>
    <div className="max-w-xs"><Select id="platform-status" label={c('status')} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="all">{c('all')}</option><option value="active">{c('active')}</option><option value="inactive">{c(isBusiness ? 'suspended' : 'disabled')}</option></Select></div>
    <Feedback error={error} notice={notice} c={c} retry={reload} />{!data && !error && <LoadingState className="text-sm text-slate-500">{c('loading')}</LoadingState>}
    <Table showRows={!!data} searchContent={<TableSearchForm id="platform-search" label={c('search')} submitLabel={c('search')}
      placeholder={c(isBusiness ? 'businessSearch' : 'userSearch')} type="search" value={query}
      onChange={e => setQuery(e.target.value)} maxLength={100} onSearch={() => { setSearch(query.trim()); setPage(1); }} />} headers={isBusiness ? ['business','members','status','actions'] : ['memberName','email','role','verified','status','actions']} c={c} empty={!data?.items.length}>{data?.items.map(row => {
      const status = row.active ? 'active' : isBusiness ? 'suspended' : 'disabled';
      return <tr key={row.id}>
      <td className="px-5 py-3 text-slate-800 font-semibold">{row.name}</td>{isBusiness ? <td className="px-5 py-3 text-slate-600">{row.memberCount}</td> : <><td className="px-5 py-3 text-slate-600"><span dir="ltr"><CopyableCode kind="email">{row.email}</CopyableCode></span></td><td className="px-5 py-3 whitespace-nowrap text-slate-600">{c(row.platformRole)}</td><td className="px-5 py-3 text-slate-600"><TableStatus status={row.verified ? 'verified' : 'unverified'}>{c(row.verified ? 'yes' : 'no')}</TableStatus></td></>}
      <td className="px-5 py-3"><TableStatus status={status}>{c(status)}</TableStatus></td>
      <td className="px-5 py-3">{row.platformRole === 'SUPER_ADMIN' ? <span className="text-xs text-slate-500 whitespace-nowrap">{c('protected')}</span> : <button className={`${buttonClass} whitespace-nowrap`} onClick={event => { trigger.current = event.currentTarget; setNotice(''); setEditing(row); }}>{c(row.active ? isBusiness ? 'suspend' : 'disable' : 'reactivate')}</button>}</td>
    </tr>;})}</Table>{data && <Pager data={data} setPage={setPage} c={c} />}
    {editing && <ChangeStatus row={editing} {...{ kind, api, c, lang }} returnFocus={trigger.current} close={() => setEditing(null)} done={saved => { setEditing(null); reload(); setNotice(saved ? 'saved' : ''); }} />}
  </PageLayout>;
}
export function Overview({ api, c }) {
  const { data, error, reload } = useResource(api, '/platform/overview');
  return <PageLayout><PageHeader title={c('overview')}/><Feedback error={error} c={c} retry={reload} />{!data && !error && <LoadingState>{c('loading')}</LoadingState>}{data && <dl className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">{[['businesses','businesses'],['suspendedBusinesses','suspendedBusinesses'],['users','customerAccounts'],['disabledUsers','disabledUsers']].map(([key,label]) => <div key={key} className={panelClass}><dt className="text-sm text-slate-500">{c(label)}</dt><dd className="text-2xl font-bold mt-2 text-slate-900 tabular">{data[key]}</dd></div>)}</dl>}</PageLayout>;
}
export function Audit({ api, c, lang }) {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource(api, `/platform/audit?page=${page}`);
  return <PageLayout><PageHeader title={c('audit')}/><Feedback error={error} c={c} retry={reload} />{!data && !error && <LoadingState>{c('loading')}</LoadingState>}{data && <><Table headers={['activity','target','reason','actor','date']} c={c} empty={!data.items.length}>{data.items.map(row => <tr key={row.id}><td className="px-5 py-3 text-slate-800">{c(row.action)}</td><td className="px-5 py-3 text-slate-600">{row.targetName || row.targetId}</td><td className="px-5 py-3 text-slate-600 min-w-48 max-w-md break-words">{row.reason}</td><td className="px-5 py-3 text-slate-600">{row.actorName || row.actorId}</td><td className="px-5 py-3 text-slate-600 whitespace-nowrap">{displayTimestamp(row.createdAt, lang === 'ar' ? 'ar' : 'en')}</td></tr>)}</Table><Pager data={data} setPage={setPage} c={c} /></>}</PageLayout>;
}
