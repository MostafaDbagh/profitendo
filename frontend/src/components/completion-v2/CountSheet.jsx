import {useState} from 'react';
import {Field} from '../auth-v2/Fields';
import {Feedback, LoadingState, Pager, TableSearchForm} from '../business-v2/UI';
import {useResource} from '../business-v2/useBusinessApi';
import {unitLabel} from '../catalogue-v2/units';
import {numericInput} from '../../lib/numericInput';
import {generatedSkuPrefix} from '../../lib/productSku';
import {formatQuantity} from '../../lib/quantity';
import {decimalPattern} from './Shared';

const validQuantity = new RegExp('^'+decimalPattern+'$');
export const validCount = rows => rows.length>0 && rows.length<=100 && rows.every(row=>validQuantity.test(row.quantity));

export default function CountSheet({api,root,location,c,lang,rows,setRows,busy}) {
  const ar=lang==='ar';
  const [page,setPage]=useState(1);
  const [text,setText]=useState('');
  const [search,setSearch]=useState('');
  const [review,setReview]=useState(false);
  const query=new URLSearchParams({locationId:location.id,page,search});
  const {data,error,reload}=useResource(api,review?null:root+'/workflows/count-products?'+query);
  const entered=new Map(rows.map(row=>[row.productId,row]));
  const products=review?rows:data?.items;
  function update(product,quantity) {
    // Keep the original snapshot across page changes so a stock movement still invalidates the count.
    setRows(previous=>{
      const match=row=>row.productId===product.productId;
      if(quantity==='')return previous.filter(row=>!match(row));
      if(previous.some(match))return previous.map(row=>match(row)?{...row,quantity}:row);
      return [...previous,{...product,quantity,condition:'RESTOCK'}];
    });
  }
  return <div className="space-y-3">
    {!review&&<TableSearchForm id="count-search" label={c('search')} placeholder={c('productSearchPlaceholder')}
      disabled={busy} value={text} maxLength={160} onChange={event=>setText(event.target.value)}
      submitLabel={c('search')} onSearch={()=>{setSearch(text.trim());setPage(1);}}/>}
    <label className="flex items-center gap-2 text-sm font-medium">
      <input type="checkbox" className="accent-emerald-600" checked={review} disabled={busy}
        onChange={event=>setReview(event.target.checked)}/>
      {ar?'عرض الكميات المدخلة فقط':'Show entered quantities only'} <bdi>{rows.length} / 100</bdi>
    </label>
    {rows.length>=100&&<p role="status">{ar?'احفظ المسودة ثم ابدأ جرداً جديداً لباقي المنتجات.':'Save this draft and start another count for the remaining products.'}</p>}
    <Feedback {...{error,c}} retry={reload}/>
    {!products&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {products?.length===0&&<p className="text-sm text-slate-600">{c('empty')}</p>}
    <div className="divide-y divide-slate-100">
      {products?.map(product=>{
        const saved=entered.get(product.productId);
        const {productId,name,sku,unit,expected}=saved||product;
        const displaySku=generatedSkuPrefix(sku)?'':sku;
        const invalid=saved&&!validQuantity.test(saved.quantity);
        return <div key={productId} className="grid items-center gap-2 py-3 sm:grid-cols-[1fr_12rem]">
          <div className="min-w-0 break-words text-sm">
            <strong><bdi>{name}</bdi></strong> {displaySku&&<bdi className="text-slate-500">{displaySku}</bdi>}
            <p className="text-slate-600">{c('countExpected')} · <bdi>{formatQuantity(expected)}</bdi> {unitLabel(unit,c)}</p>
          </div>
          <Field id={'count-'+productId} label={c('countedQuantity')} aria-label={[c('countedQuantity'),name,displaySku].filter(Boolean).join(' ')}
            value={saved?.quantity??''} disabled={busy||(!saved&&rows.length>=100)} inputMode="decimal" data-localized-decimal="" dir="ltr"
            autoComplete="off" pattern={decimalPattern} aria-invalid={!!invalid}
            hint={invalid?(ar?'أدخل كمية غير سالبة بأربع منازل عشرية كحد أقصى.':'Enter a non-negative quantity with up to four decimal places.'):undefined}
            {...numericInput(value=>update(product,value),{selectAll:true,keepEmpty:true})}/>
        </div>;
      })}
    </div>
    {!review&&data&&data.total>data.pageSize&&<Pager {...{data,setPage,c}}/>}
  </div>;
}
