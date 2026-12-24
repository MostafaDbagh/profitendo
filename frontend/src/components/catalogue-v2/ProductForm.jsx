import {numericInput} from '../../lib/numericInput';
import {OptionalFields} from '../business-v2/Disclosure';
import { formatQuantity } from '@/lib/quantity';
import { ChevronDown } from 'lucide-react';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '../ui/popover';
import { useLocalDraft, LocalDraftNotice } from '../../lib/localDraft';
import { useResource } from '../business-v2/useBusinessApi';
import { useRef, useState } from 'react';
import { Field, inputClass } from '../auth-v2/Fields';
import { Feedback, Modal, Select, buttonClass, primaryClass } from '../business-v2/UI';
import { builtinUnits, unitLabel } from './units';
import { decimalPattern, scale } from '../completion-v2/Shared';


export default function ProductForm({openingLocations, canEditCost=true, canDelete, product, cost, path, api, c, lang, close, done, returnFocus, initialName='', initialSku='', initialPurchasePrice='', initialUnit='PIECE', initialSellingPrice='', initialBarcodes='', draftScope='' }) {
  const [categoriesOpen,setCategoriesOpen]=useState(false);
  const references=useResource(api,`${path}/references`);
  const categories=references.data?.items.filter(r=>r.kind==='CATEGORY'&&r.active)||[];
  function prepareFields(values) {
    const fields = {...values, minimumStock:formatQuantity(values.minimumStock).replace(/^0$/, '')};
    if (product) {
      for (const key of ['sellingPrice', 'purchasePrice']) {
        // Only format prices from the saved product. Keep an unfinished draft edit verbatim.
        if (values[key] === product[key]) fields[key] = formatQuantity(values[key] ?? '');
      }
    }
    return fields;
  }
  const [form,setForm]=useState(()=>product ? {...prepareFields(product),barcodes:product.barcodes.join('\n')} : {name:initialName,sku:initialSku,unit:initialUnit,category:'',brand:'',description:'',purchasePrice:initialPurchasePrice,sellingPrice:initialSellingPrice,minimumStock:'',active:true,barcodes:initialBarcodes});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const ar=lang==='ar';
  const canOpen=!product&&openingLocations?.length>0;
  const openingQty=form.openingQty||'';
  const hasOpening=!product&&scale(openingQty)>0n;
  const openingPlace=openingLocations?.find(l=>l.id===form.openingLocation);
  const [confirmed,setConfirmed]=useState('');
  const confirmation=JSON.stringify([form.name,form.unit,form.purchasePrice,openingQty,form.openingLocation]);
  const blocked=hasOpening&&(!canOpen||!openingPlace||!form.active||confirmed!==confirmation);
  const units=references.data?.items.filter(r=>r.kind==='UNIT')||[];
  const customUnits=units.filter(r=>r.active || r.code===product?.unit);
  // Keep the actual selection visible while references load or a draft has an unavailable unit.
  const missingUnit=form.unit && !builtinUnits.includes(form.unit) && !customUnits.some(r=>r.code===form.unit);
  const pendingCreate=useRef(null);
  const submitting=useRef(false);
 const draft=useLocalDraft(`product:${product?.id||'new'}:${product?.revision||0}${draftScope?`:${draftScope}`:''}`,{form},saved=>{pendingCreate.current=saved.form.pendingCreate||null;setForm(prepareFields(saved.form));});
  const set=key=>e=>setForm(f=>({...f,[key]:e.target.value}));
  async function save(e){
    e.preventDefault();e.stopPropagation();if(submitting.current||blocked)return;submitting.current=true;setBusy(true);setError('');
    const body=Object.fromEntries(['name','category','brand','description','sellingPrice','minimumStock','active',...(cost&&canEditCost?['purchasePrice']:[])].map(k=>[k,form[k]]));
    body.minimumStock ||= '0';
    body.sellingPrice ||= '0';
    body.barcodes=form.barcodes.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
    if(product){
      body.revision=product.revision;
      if(form.unit!==product.unit)body.unit=form.unit;
    }else{
      if(form.sku.trim())body.sku=form.sku;
      body.unit=form.unit;
      if(hasOpening)body.openingStock={locationId:openingPlace.id,quantity:openingQty,confirm:true};
    }
    if (!product) {
      const fingerprint = JSON.stringify(body);
      if (pendingCreate.current?.fingerprint !== fingerprint) {
        pendingCreate.current = {fingerprint,clientKey:crypto.randomUUID()};
      }
      body.clientKey = pendingCreate.current.clientKey;
      const savedForm = {...form,pendingCreate:pendingCreate.current};
      setForm(savedForm);
      draft.checkpoint({form:savedForm});
    }
    try{
      const saved=await api(product?`${path}/${product.id}`:path,{method:product?'PATCH':'POST',body});
      draft.clear();
      done(true,saved);
    }catch(e){
      setError(e.message);
    }finally{submitting.current=false;setBusy(false);}
  }
  return <Modal title={c(product?'editProduct':'addProduct')} description={product ? undefined : canOpen?
    (ar?'أدخل الرصيد الافتتاحي للبضاعة الموجودة لديك فقط. سجّل المشتريات عبر الاستلام.':'Enter opening stock only for goods already on hand. Record purchases through receiving.'):
    ar?'بيانات المنتج فقط. أضف الكميات من استلام المخزون.':'Product details only. Add quantities through Receive stock.'} {...{close,returnFocus,c,lang,busy}}>
    <form onSubmit={save} className="space-y-4"><LocalDraftNotice {...{draft,lang,busy}}/><Feedback error={error} c={c} retry={error==='REVISION_CONFLICT'?()=>done(false):undefined}/>
      <fieldset disabled={busy||error==='REVISION_CONFLICT'} className="grid sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2"><Field id="product-name" label={c('productName')} placeholder={c('productNamePlaceholder')} value={form.name} onChange={set('name')} required minLength={2} maxLength={160}/></div>
        <div className={product&&cost?'min-w-0 sm:col-span-2':'min-w-0'}>
          <Select id="product-unit" label={product?c('unit'):`${c('unit')} (${lang==='ar'?'اختياري':'optional'})`}
            value={form.unit} onChange={set('unit')}>
            {builtinUnits.map(code=><option key={code} value={code}>{c(code)}</option>)}
            {customUnits.map(unit=><option key={unit.code} value={unit.code}>{unit.name}</option>)}
            {missingUnit&&<option value={form.unit}>{form.unit}</option>}
          </Select>
        </div>
        {['sellingPrice',...(cost?['purchasePrice']:[])].map(k=><Field key={k} id={`product-${k}`} label={c(k)} placeholder="0" value={form[k]} {...numericInput(value=>setForm(f=>({...f,[k]:value})),{keepEmpty:k==='purchasePrice'&&canEditCost})} dir="ltr" inputMode="decimal" readOnly={k==='purchasePrice'&&!canEditCost} required={k==='purchasePrice'&&canEditCost} pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?" />)}

        {(canOpen||hasOpening)&&<div className="grid gap-3 rounded-lg bg-slate-50 p-3 sm:col-span-2 sm:grid-cols-2">
          <Field id="product-opening" label={ar?'الرصيد الافتتاحي (اختياري)':'Opening quantity (optional)'}
            value={openingQty} {...numericInput(value=>setForm(f=>({...f,openingQty:value})),{keepEmpty:true})}
            dir="ltr" inputMode="decimal" pattern={decimalPattern} placeholder="0"/>
          {hasOpening&&canOpen&&<Select id="product-opening-location" label={ar?'موقع الرصيد':'Stock location'}
            value={openingPlace?.id||''} onChange={set('openingLocation')} required>
            <option value="">{ar?'اختر الموقع':'Choose location'}</option>
            {openingLocations.map(location=><option key={location.id} value={location.id}>{location.name}</option>)}
          </Select>}
          {hasOpening&&(!canOpen||!form.active?
            <p role="alert" className="text-sm text-red-700 sm:col-span-2">{ar?'تعذّر إضافة الرصيد. تحقق من تفعيل المنتج والصلاحيات والمواقع أو امسح الكمية.':'Opening stock unavailable. Check product status, permissions and locations or clear the quantity.'}</p>:
            openingPlace&&<label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-emerald-600" required
                checked={confirmed===confirmation} onChange={e=>setConfirmed(e.target.checked?confirmation:'')}/>
              <span>{ar?'أؤكد إضافة':'Confirm adding'} <bdi>{openingQty}</bdi> {unitLabel(form.unit,c)} {ar?'إلى':'to'} <bdi>{openingPlace.name}</bdi></span>
            </label>)}
        </div>}
        <OptionalFields className="sm:col-span-2" hasValue={Boolean(form.category||form.brand||form.description||form.barcodes||Number(form.minimumStock)||(!product&&form.sku))}><div className="grid gap-4 sm:grid-cols-2">{!product&&<Field id="product-sku" label={c('sku')} placeholder="MILK-001" dir="ltr" value={form.sku} onChange={set('sku')} minLength={2} maxLength={60}/>}
        <Popover open={categoriesOpen} onOpenChange={setCategoriesOpen}>
          <PopoverAnchor asChild>
            <div className="relative">
              <Field id="product-category" label={c('category')} placeholder={c('categoryPlaceholder')}
                value={form.category} onChange={set('category')} maxLength={80}
                className={inputClass.replace('px-3', 'ps-3 pe-11')}/>
              <PopoverTrigger asChild>
                <button type="button" disabled={!categories.length || busy || error==='REVISION_CONFLICT'} aria-label={lang==='ar'?'عرض الفئات':'Show categories'}
                  className="absolute bottom-1 end-1 flex h-8 w-9 items-center justify-center rounded-md text-slate-500 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50">
                  <ChevronDown aria-hidden="true" className="h-4 w-4"/>
                </button>
              </PopoverTrigger>
            </div>
          </PopoverAnchor>
          <PopoverContent dir={lang==='ar'?'rtl':'ltr'}
            className="max-h-56 w-[var(--radix-popover-anchor-width)] overflow-y-auto rounded-lg border-slate-200 bg-white p-1 text-start">
            {categories.map(r=>(
              <button key={r.id} type="button"
                className="block w-full rounded-md px-3 py-2 text-start text-sm text-slate-700 hover:bg-emerald-50 focus-visible:bg-emerald-50"
                onClick={()=>{setForm(current=>({...current,category:r.name}));setCategoriesOpen(false);}}>
                {r.name}
              </button>
            ))}
          </PopoverContent>
        </Popover>
        <Field id="product-brand" label={c('brand')} placeholder={c('brandPlaceholder')} value={form.brand} onChange={set('brand')} maxLength={80}/>
        <div className="sm:col-span-2"><label htmlFor="product-barcodes" className="block text-sm font-medium text-slate-700 mb-1.5">{c('barcodes')}</label><textarea id="product-barcodes" className={inputClass} dir="ltr" placeholder="001234567890" value={form.barcodes} onChange={set('barcodes')} rows={3} maxLength={2600} aria-describedby="barcode-hint"/><p id="barcode-hint" className="text-xs text-slate-500 mt-1">{c('barcodeHint')}</p></div>
        <div className="sm:col-span-2"><label htmlFor="product-description" className="text-sm font-medium text-slate-700 mb-1.5 block">{c('description')}</label><textarea id="product-description" className={`${inputClass} min-h-32 resize-y`} rows={4} placeholder={c('descriptionPlaceholder')} value={form.description} onChange={set('description')} maxLength={2000}/></div>
        <Field id="product-minimumStock" label={c('minimumStock')} placeholder="0" value={form.minimumStock} {...numericInput(value=>setForm(f=>({...f,minimumStock:value})), {selectAll:true})} dir="ltr" inputMode="decimal" pattern="(0|[1-9][0-9]{0,13})(\.[0-9]{1,4})?" />
        </div></OptionalFields>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-emerald-600 h-4 w-4" disabled={!!product && product.active && !canDelete} checked={form.active} onChange={e=>setForm(f=>({...f,active:e.target.checked}))}/>{c('active')}</label>
      </fieldset>
      <div className="flex flex-wrap justify-end gap-2 rtl:flex-row-reverse"><button data-action="cancel" type="button" className={buttonClass} disabled={busy} onClick={close}>{c('cancel')}</button><button className={primaryClass} disabled={busy||blocked||error==='REVISION_CONFLICT'}>{c(busy?'saving':'save')}</button></div>
    </form>
  </Modal>;
}
