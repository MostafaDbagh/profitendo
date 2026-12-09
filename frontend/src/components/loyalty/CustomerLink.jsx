import {useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {Feedback,buttonClass} from '../business-v2/UI';
import Card from './Card';

export default function CustomerLink({api,path,c,lang,linked,onLink,phone,setPhone,name,setName,locationId,onPendingChange}){
 const ar=lang==='ar';
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function attachCustomer(){
  setBusy(true);onPendingChange(true);setError('');
  try{
   const result=await api(path+'/customers',{method:'POST',body:{phone,...(name.trim()?{name:name.trim()}:{})}});
   onLink(result.customer);
  }catch(e){setError(e.message);}finally{setBusy(false);onPendingChange(false);}
 }
 return <div className="space-y-2">
  <Feedback {...{c,error}}/>
  {linked?<>{name!==phone&&<><strong>{name}</strong> · </>}<bdi>{phone}</bdi>
   <Card {...{api,path,c,lang,locationId}} id={linked}/>
   <button type="button" className={buttonClass} onClick={()=>onLink(null)}>{ar?'تغيير العميل أو إلغاء الربط':'Change or unlink customer'}</button>
  </>:<>
   <div className="grid grid-cols-2 items-end gap-3">
    <Field id="sale-customer-phone" dir="ltr" autoComplete="tel" placeholder="0912345678" label={ar?'رقم هاتف العميل':'Customer phone'}
      labelAction={<button type="button" disabled={busy||!phone.trim()} onClick={attachCustomer}
      className="min-h-6 rounded px-1 text-sm font-semibold text-emerald-700 underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-60">{ar?'استخدام الرقم':'Use phone number'}</button>}
      value={phone} disabled={busy} maxLength={40} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(phone.trim()&&!busy)attachCustomer();}}} onChange={e=>{setPhone(e.target.value);setError('');}}/>
    <Field id="sale-customer" label={c('saleCustomer')} value={name} onChange={e=>setName(e.target.value)} disabled={busy} maxLength={150}/>
   </div>
  </>}
 </div>;
}
