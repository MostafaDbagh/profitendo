import {LoadingState} from '../page-layout/PageResults';
import {useState} from 'react';
import {useResource} from '../business-v2/useBusinessApi';
import {Modal,Feedback,Pager,buttonClass} from '../business-v2/UI';
export {default as LocationChoice} from '../business-v2/LocationChips';
export function DocumentPicker({path,api,c,lang,close,onSelect,returnFocus}){const [page,setPage]=useState(1),{data,error,reload}=useResource(api,`${path}&page=${page}`);return <Modal {...{c,lang,close,returnFocus}} title={c('chooseSource')} description={c('chooseSourceHint')}><Feedback {...{c,error}} retry={reload}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}{data&&<><ul className="divide-y divide-slate-100">{data.items.map(r=><li key={r.id}><button className="w-full text-start p-3 hover:bg-emerald-50 rounded-lg break-words focus-visible:ring-2 focus-visible:ring-emerald-500" onClick={()=>onSelect(r)}><bdi className="font-semibold">{r.reference}</bdi><span className="block text-sm text-slate-500">{r.locationName} · {r.supplierName||r.customerName||r.actorName} · {c(r.invoiceStatus||r.status)}</span></button></li>)}</ul>{!data.items.length&&<p>{c('empty')}</p>}<Pager {...{data,setPage,c}}/></>}</Modal>;}
export const decimalPattern='(0|[1-9][0-9]{0,13})(\\.[0-9]{1,4})?';
export function scale(v){if(!/^-?(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(String(v)))return null;const neg=String(v).startsWith('-'),[a,b='']=String(v).replace('-','').split('.');return (BigInt(a)*10000n+BigInt(b.padEnd(4,'0')))*(neg?-1n:1n);}
export function format(n){const v=n<0n?-n:n;return `${n<0n?'-':''}${v/10000n}.${String(v%10000n).padStart(4,'0')}`;}
export function downloadCsv(data){const url=URL.createObjectURL(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=data.filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
