import {useRef, useState} from 'react';
import {Trash2} from 'lucide-react';
import {formatQuantity} from '../../lib/quantity';
import {Feedback, Modal, buttonClass} from '../business-v2/UI';
import {mutedButtonClass} from '../page-layout/tokens';
import CopyableCode from '../CopyableCode';
import {unitLabel} from './units';

export default function DeleteProduct({product, path, api, lang, c, returnFocus, close, done, reload}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const submitting=useRef(false);
  const ar=lang==='ar';
  const stale=['REVISION_CONFLICT','PRODUCT_NOT_FOUND','SAVE_UNCONFIRMED'].includes(error);
  async function remove(){
    if(submitting.current||stale)return;
    submitting.current=true;
    setBusy(true);
    setError('');
    try{
      await api(`${path}/${product.id}`,{method:'DELETE',body:{
        confirm:true, revision:product.revision, onHand:product.onHand,
      }});
      done();
    }catch(e){
      setError(e.message);
      setBusy(false);
      submitting.current=false;
    }
  }
  return <Modal title={ar?'حذف المنتج؟':'Delete product?'} {...{busy,c,lang,returnFocus,close}}
    description={ar?'سيُحذف هذا المنتج ورصيده من جميع المتاجر والمستودعات. لا يمكن التراجع عن الحذف.':
      'This will remove the product and its stock from all shops and warehouses. This cannot be undone.'}>
    <div className="min-w-0 space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
      <p className="break-words font-semibold text-slate-900"><bdi>{product.name}</bdi></p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-slate-600">
        {product.category&&<bdi className="min-w-0 break-words">{product.category}</bdi>}
        <CopyableCode hideWhenEmpty>{product.sku}</CopyableCode>
      </div>
      <p className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
        <span>{ar?'الكمية التي ستُحذف':'Stock to remove'} ({unitLabel(product.unit,c)})</span>
        <strong className="tabular-nums text-red-700"><bdi dir="ltr">{formatQuantity(product.onHand)}</bdi></strong>
      </p>
    </div>
    <p className="text-sm leading-relaxed text-slate-600">{Number(product.onHand)>0&&
      (ar?'ستُخصم قيمة المخزون المحذوف من الربح. ':'The value of the removed stock will reduce profit. ')}{ar?
      'تبقى الفواتير السابقة محفوظة. سيظهر المنتج في «المنتجات المحذوفة» ويبقى اسمه محجوزًا.':
      'Past invoices will stay intact. The product will appear in Deleted products and its name will remain reserved.'}</p>
    <Feedback error={error} c={c}/>
    <div className="flex flex-wrap justify-end gap-2 rtl:justify-start">
      <button type="button" className={mutedButtonClass} disabled={busy} onClick={close}>{c('cancel')}</button>
      {stale?<button type="button" className={buttonClass} onClick={()=>{close();reload();}}>{c('reload')}</button>:
        <button type="button" className={`${buttonClass} !bg-red-700 hover:!bg-red-800`}
          disabled={busy} aria-busy={busy} onClick={remove}>
          <Trash2 aria-hidden="true"/>{busy?(ar?'جارٍ الحذف…':'Deleting…'):(ar?'حذف المنتج':'Delete product')}
        </button>}
    </div>
  </Modal>;
}
