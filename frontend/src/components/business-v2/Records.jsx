import { displayTimestamp } from '../../lib/displayDate';
import TableStatus from '../page-layout/TableStatus';
import CopyableCode from '../CopyableCode';
import {PageHeader, PageLayout} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import { LocationChoices } from './MemberLocations';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { useRef, useState } from 'react';
import { Field } from '../auth-v2/Fields';
import { staffRoles } from './copy';
import { useResource } from './useBusinessApi';
import { Feedback, Modal, Pager, Select, Table, buttonClass, primaryClass, panelClass } from './UI';
export { default as Roles } from './Roles';
export function Invitations({ context, api, c, lang }) {
  const trigger = useRef(null);
  const [locationIds,setLocationIds]=useState([]);
  const [page, setPage] = useState(1), [password, setPassword] = useState(''), [name, setName] = useState(''), [email, setEmail] = useState(''), [role, setRole] = useState('CASHIER'), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [revoking, setRevoking] = useState(null);
 const draft=useLocalDraft('invitation',{name,email,role,locationIds},saved=>{setLocationIds(saved.locationIds||[]);setName(saved.name);setEmail(saved.email);setRole(saved.role);});
  const path = `/businesses/${context.business.id}/invitations`;
  const resource = useResource(api, `${path}?page=${page}`);
  const roles = useResource(api, `/businesses/${context.business.id}/roles`);
  async function send(event) { event.preventDefault(); setBusy(true); setError(''); setNotice(''); try { await api(path, { method: 'POST', body: { locationIds, ...(password ? { password } : {}), name:name.trim(), email, ...(staffRoles.includes(role) ? { role } : { customRoleId: role }) } }); draft.clear();setLocationIds([]);setPassword(''); setName(''); setEmail(''); setNotice('inviteSent'); setPage(1); resource.reload(); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  async function revoke() { setBusy(true); setError(''); setNotice(''); try { await api(`${path}/${revoking.id}/revoke`, { method: 'POST', body: {} }); setRevoking(null); setNotice('saved'); resource.reload(); } catch (e) { setError(e.message); } finally { setBusy(false); } }
  return <section className="space-y-5"><LocalDraftNotice {...{draft,lang,busy}}/><form onSubmit={send} className={`${panelClass} space-y-4`}><h2 className="text-lg font-bold text-slate-900">{c('sendInvite')}</h2><fieldset disabled={busy} className="grid sm:grid-cols-2 lg:grid-cols-2 gap-4"><Field id="invite-member-name" label={c('memberName')} placeholder={c('teamMemberNamePlaceholder')} required minLength={2} maxLength={100} autoComplete="name" value={name} onChange={e => setName(e.target.value)} /><Field id="team-email" label={c('inviteEmail')} placeholder={c('inviteEmailPlaceholder')} type="email" dir="ltr" maxLength={254} required value={email} onChange={e => setEmail(e.target.value)} /><Field id="invite-password" label={c('invitePassword')} hint={c('invitePasswordHint')} placeholder={c('invitePasswordPlaceholder')} type="password" autoComplete="new-password" dir="ltr" minLength={8} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} /><Select id="invite-role" label={c('role')} value={role} onChange={e => setRole(e.target.value)}>{staffRoles.map(r => <option key={r} value={r}>{c(r)}</option>)}{roles.data?.roles.filter(r => r.custom).map(r => <option key={r.role} value={r.role}>{r.name}</option>)}</Select>{context.permissions['locations.manage']&&<div className="sm:col-span-2"><LocationChoices {...{api,c}} businessId={context.business.id} selected={locationIds} onChange={(location,checked)=>setLocationIds(ids=>checked?[...ids,location.id]:ids.filter(id=>id!==location.id))}/></div>}{roles.data?.roles.find(r=>r.role===role)?.permissions?.['locations.all']&&<p className="sm:col-span-2 text-sm text-amber-700">{c('memberAllLocationsHint')}</p>}</fieldset><button className={primaryClass} disabled={busy}>{c(busy ? 'saving' : 'sendInvite')}</button></form>
    {!revoking && <Feedback error={error || resource.error} notice={notice} c={c} retry={resource.error ? resource.reload : undefined} />}
    {!resource.data && !resource.error && <LoadingState>{c('loading')}</LoadingState>}
    {resource.data && <><Table headers={['memberName','email','role','status','actions']} empty={!resource.data.items.length} c={c}>{resource.data.items.map(i => <tr key={i.id}><td className="px-5 py-3 text-slate-700">{i.name || '—'}</td><td className="px-5 py-3 text-slate-700"><span dir="ltr"><CopyableCode kind="email">{i.email}</CopyableCode></span></td><td className="px-5 py-3 whitespace-nowrap">{i.roleName || c(i.role)}</td><td className="px-5 py-3"><TableStatus status={i.status}>{c(i.status)}</TableStatus></td><td className="px-5 py-3">{i.status === 'pending' && <button data-action="cancel" className={`${buttonClass} whitespace-nowrap`} disabled={busy} onClick={event => { trigger.current = event.currentTarget; setError(''); setRevoking(i); }}>{c('revokeInvite')}</button>}</td></tr>)}</Table><Pager data={resource.data} setPage={setPage} c={c} /></>}
    {revoking && <Modal returnFocus={trigger.current} title={c('revokeQuestion')} description={c('revokeHint')} {...{ busy, c, lang }} close={() => { setRevoking(null); setError(''); }}><p dir="ltr" className="text-sm break-all"><CopyableCode kind="email">{revoking.email}</CopyableCode></p><Feedback error={error} c={c} /><div className="flex flex-wrap justify-end gap-2 rtl:flex-row-reverse"><button data-action="cancel" className={buttonClass} disabled={busy} onClick={() => setRevoking(null)}>{c('cancel')}</button><button data-action="cancel" className={primaryClass} disabled={busy} onClick={revoke}>{c('revokeInvite')}</button></div></Modal>}
  </section>;
}
export function Audit({ context, api, c, lang }) {
  const [page, setPage] = useState(1);
  const { data, error, reload } = useResource(api, `/businesses/${context.business.id}/audit?page=${page}`);
  return <PageLayout><PageHeader title={c('audit')}/><Feedback error={error} c={c} retry={reload} />{!data && !error && <LoadingState>{c('loading')}</LoadingState>}{data && <><Table headers={['activity','actor','date']} empty={!data.items.length} c={c}>{data.items.map(a => <tr key={a.id}><td className="px-5 py-3 text-slate-800">{c(a.action, 'activityFallback')}</td><td className="px-5 py-3 text-slate-600">{a.actorName || c('system')}</td><td className="px-5 py-3 text-slate-600 whitespace-nowrap">{displayTimestamp(a.createdAt, lang === 'ar' ? 'ar' : 'en', { timeZone: context.business.timezone })}</td></tr>)}</Table><Pager data={data} setPage={setPage} c={c} /></>}</PageLayout>;
}
