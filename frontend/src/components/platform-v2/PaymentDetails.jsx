import { useRef, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { inputClass } from '../auth-v2/Fields';
import { Feedback, Modal, buttonClass, primaryClass } from '../business-v2/UI';

const examples = {
  SHAM_CASH: ['Wallet number and recipient name', 'رقم المحفظة واسم المستلم'],
  BANK_TRANSFER: ['Bank, beneficiary, account number or IBAN', 'اسم البنك والمستفيد ورقم الحساب أو الآيبان'],
  PAYPAL: ['PayPal email or PayPal.Me address', 'بريد PayPal أو عنوان PayPal.Me'],
  CASH: ['Collection address, contact and hours', 'عنوان الاستلام وبيانات التواصل وساعات العمل'],
};

export default function PaymentDetails({ details, preview, api, c, lang, reload }) {
  const ar = lang === 'ar';
  const title = ar ? 'بيانات طرق الدفع' : 'Payment method details';
  const trigger = useRef(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  function close() {
    setForm(null);
    setError('');
  }
  async function save(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/billing/payment-details', { method: 'PATCH', body: form });
      close();
      setSaved(true);
      reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button type="button" className={buttonClass} ref={trigger} disabled={!details}
      onClick={() => { setSaved(false); setForm(details); }}>
      <Settings2 aria-hidden="true" size={16}/>{title}
    </button>
    {saved && <span role="status" className="text-sm text-emerald-700">{ar ? 'تم حفظ بيانات الدفع.' : 'Payment details saved.'}</span>}
    {form && <Modal {...{title, busy, c, lang, close}} returnFocus={trigger.current}
      description={ar
        ? 'تظهر هذه البيانات لأصحاب الأنشطة عند اختيار طريقة الدفع، إلا إذا أرسلت تعليمات خاصة للطلب. اترك الحقل فارغًا لتعطيل الطريقة. لا تدخل كلمات مرور أو رموز سرية.'
        : 'Business owners see these details when they select a method. Instructions for a specific request take priority. Leave a field blank to disable that method. Never enter passwords or secret codes.'}>
      <form onSubmit={save} className="space-y-4">
        {preview && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          {ar ? 'تظهر أمثلة تجريبية حتى أول حفظ. أدخل بيانات الدفع الحقيقية للطرق التي تريد تفعيلها. لن تُحفظ الأمثلة.' : 'Customers see examples until your first save. Enter real details for each method you want to enable. Examples will not be saved.'}
        </p>}
        <fieldset disabled={busy || error==='REVISION_CONFLICT'} className="min-w-0 space-y-3">
          {Object.entries(examples).map(([key, example]) => <div key={key}>
            <label className="mb-1 block text-sm font-semibold" htmlFor={'details-'+key}>{c(key)}</label>
            <textarea id={'details-'+key} className={inputClass+' block resize-y text-sm'} rows={key==='BANK_TRANSFER'?3:2}
              dir="auto" maxLength={1000} placeholder={preview?.[key] || example[ar?1:0]} value={form[key]}
              onChange={event=>setForm({...form,[key]:event.target.value})}/>
          </div>)}
        </fieldset>
        <Feedback error={error} c={c} retry={error==='REVISION_CONFLICT'?()=>{close();reload();}:undefined}/>
        <div className="flex flex-wrap justify-end gap-2">
          <button className={buttonClass} type="button" disabled={busy} onClick={close}>{c('cancel')}</button>
          <button className={primaryClass} disabled={busy || error==='REVISION_CONFLICT'}>{c('save')}</button>
        </div>
      </form>
    </Modal>}
  </>;
}
