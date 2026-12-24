import { generatedSkuPrefix } from '../../lib/productSku';
import CustomizableTable from '../business-v2/CustomizableTable';
import {rowButtonClass,stack} from '../page-layout/tokens';
import TableStatus from '../page-layout/TableStatus';
import {PageLayout, PageSummaryBadge} from '../page-layout/PageLayout';
import {LoadingState} from '../page-layout/PageResults';
import {Info,Pencil,Plus,Trash2,Upload} from 'lucide-react';
import PageToolbar, { TableCsvButton } from '../page-layout/PageToolbar';
import CopyableCode from '@/components/CopyableCode';
import {downloadCsv} from '../completion-v2/Shared';
import { unitLabel } from '../catalogue-v2/units';
import ProductAssets from './ProductAssets';
import References from './References';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveSearch, useResource } from '../business-v2/useBusinessApi';
import {errorText} from '../business-v2/feedbackCopy';
import { Feedback, Modal, Pager, Select } from '../business-v2/UI';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '../ui/tabs';
import DeleteProduct from './DeleteProduct';
import DeletedProducts from './DeletedProducts';
import ProductForm from './ProductForm';
import ProductMovement from './ProductMovement';
import ProductImport from './ProductImport';
import ProductTableSearch from '../business-v2/ProductTableSearch';
const priceFormat = new Intl.NumberFormat('en', {useGrouping:false, minimumFractionDigits:2, maximumFractionDigits:4});

export default function Catalogue({context,api,c,lang,pinLocked,reload:refreshContext,initialAction}){
  const path=`/businesses/${context.business.id}/products`,cost=context.permissions['catalogue.cost'],manage=context.permissions['catalogue.edit'],create=context.permissions['catalogue.create'];
  const [tab,setTab]=useState('current');
  const [deleting,setDeleting]=useState(null);
  const [page,setPage]=useState(1),[state,setState]=useState('active'),[search,setSearch]=useState(''),[query,setQuery]=useState(''),[edit,setEdit]=useState(() => ['new','setup'].includes(initialAction) && create && cost ? {product:null} : null),[importing,setImporting]=useState(false),[notice,setNotice]=useState('');
  const [filter,setFilter]=useState('all'),[exporting,setExporting]=useState(false),[exportError,setExportError]=useState('');
  const [selectedIds,setSelectedIds]=useState(()=>new Set());
  const exportRequest=useRef(null);
  useEffect(()=>()=>exportRequest.current?.abort(),[]);
  const stock=context.permissions['inventory.view']&&context.permissions['locations.view'],sales=context.permissions['sales.view']&&context.permissions['locations.view'];
  const canOpenStock=!pinLocked&&context.permissions['migration.manage']&&context.subscriptionAccess?.active&&context.subscriptionAccess.features?.growth;
  const openingLocations=canOpenStock?context.locationOptions?.items?.filter(l=>!l.archivedAt):undefined;
  const canDelete=stock&&context.permissions['catalogue.delete']&&context.permissions['locations.all'];
  const numberFormat=useMemo(()=>new Intl.NumberFormat(lang==='ar'?'ar-u-nu-latn':'en',{maximumFractionDigits:4}),[lang]);
  const quantity=value=>numberFormat.format(Number(value??0));
  const insightsPath=`${path}/insights?page=${page}&state=${state}&search=${encodeURIComponent(query)}&filter=${filter}`;
  useLiveSearch(search,query,setQuery,setPage);
  async function exportRows(){
    if(exportRequest.current)return;
    const request=new AbortController(),signal=request.signal;
    exportRequest.current=request;
    setExporting(true);setExportError('');
    try{
      const language=lang==='ar'?'ar':'en';
      const file=selectedIds.size
        ? await api(`${path}/insights/export`,{method:'POST',body:{productIds:[...selectedIds],lang:language},signal})
        : await api(`${insightsPath}&export=true&lang=${language}`,{signal});
      if(!signal.aborted)downloadCsv(file);
    }catch(e){if(!signal.aborted)setExportError(e.message);}
    finally{exportRequest.current=null;if(!signal.aborted)setExporting(false);}
  }
  const [assets,setAssets]=useState(null),[references,setReferences]=useState(false);
  const [stockProduct,setStockProduct]=useState(null);
  const trigger=useRef(null);
  const [submittedCode,setSubmittedCode]=useState('');
  const lookup=useResource(api,submittedCode ? `${path}/barcode?value=${encodeURIComponent(submittedCode)}` : null);
  const found=lookup.data?.product;
  const lookingUp=Boolean(submittedCode&&!lookup.data&&!lookup.error);
  const lookupError=lookup.error==='PRODUCT_NOT_FOUND'?'':lookup.error;
  const {data,error,reload}=useResource(api,tab==='current'?insightsPath:null);
  const pageIds=data?.items.map(product=>product.id)??[];
  const pageSelectedCount=pageIds.filter(id=>selectedIds.has(id)).length;
  function selectProducts(ids,checked){
    setExportError('');
    setSelectedIds(previous=>{
      const next=new Set(previous);
      for(const id of ids){if(checked)next.add(id);else next.delete(id);}
      return next;
    });
  }
  const ar=lang==='ar';
  const selectedLabel=ar?'تصدير المحدد':'Export selected';
  const checkboxClass='h-4 w-4 shrink-0 accent-emerald-600 focus-visible:ring-2 focus-visible:ring-emerald-500';
  function renderHeader(key,label){
    if(key!=='productName')return label;
    const selectPage=ar?'تحديد منتجات هذه الصفحة':'Select products on this page';
    return <label className="inline-flex items-center gap-2.5" title={selectPage}>
      <input type="checkbox" className={checkboxClass} aria-label={selectPage} disabled={!pageIds.length||exporting}
        checked={pageIds.length>0&&pageSelectedCount===pageIds.length}
        ref={input=>{if(input)input.indeterminate=pageSelectedCount>0&&pageSelectedCount<pageIds.length;}}
        onChange={event=>selectProducts(pageIds,event.target.checked)}/>{label}
    </label>;
  }
  const currentResults=query===search.trim()?data:null;
  const checkAllProducts=Boolean(!found&&!lookingUp&&query&&currentResults?.items.length===0&&(state!=='all'||filter!=='all'));
  const allProducts=useResource(api,checkAllProducts?`${path}?state=all&page=1&search=${encodeURIComponent(query)}`:null);
  const suggestions=checkAllProducts?allProducts.data:currentResults;
  function open(e,product){trigger.current=e.currentTarget;setNotice('');setEdit({product});}
  function applySearch(term){
    setSearch(term);
    setQuery(term);
    setPage(1);
  }
  function changeSearch(value){
    setSubmittedCode('');
    setSearch(value);
  }
  function submitSearch(term,input){
    applySearch(term);
    // The exact-lookup endpoint accepts printable ASCII codes, including punctuation and leading zeros.
    const code=/^[!-~]{1,128}$/.test(term)?term:'';
    setSubmittedCode(code);
    if(code){
      if(code===submittedCode)lookup.reload();
      input.focus();
      input.select();
    }
  }
  function selectSuggestion(product){
    setSubmittedCode('');
    if(checkAllProducts){
      setState('all');
      setFilter('all');
    }
    applySearch(product.sku||product.name);
  }
  function addFromSearch(name,input){
    trigger.current=input;
    setNotice('');
    setEdit({product:null,name});
  }
  function finishProduct(saved=true){
    const created=saved&&!edit.product;
    setEdit(null);
    setSubmittedCode('');
    reload();
    setNotice(saved?'saved':'');
    if(created)refreshContext();
  }
  function finishDelete(){
    selectProducts([deleting.id],false);
    setDeleting(null);
    setSubmittedCode('');
    setNotice('productDeleted');
    if(page>1&&data?.items.length===1)setPage(page-1);
    else reload();
  }
  function changeTab(value){
    setTab(value);
    setNotice('');
    setSubmittedCode('');
    setSelectedIds(new Set());
    setExportError('');
  }
  const savedLabels=context.business.actionLabels?.[lang] ?? {};
  const defaults={
    catalogue:c('catalogue'), importProducts:c('importProducts'), search:c('search'),
    previous:c('previous'), next:c('next'), editProduct:c('editProduct'),
    references:lang==='ar'?'الفئات والوحدات':'Categories & units',
    scanner:lang==='ar'?'ابحث عن منتج أو امسح الباركود':'Search products or scan a barcode',
    options:lang==='ar'?'خيارات بحث إضافية':'More options',
    exportCsv:lang==='ar'?'تصدير كل النتائج CSV':'Export all results CSV',
    assets:lang==='ar'?'التفاصيل والصور':'Details & photos',
  };
  const extraFields=Object.entries(defaults).map(([key,label])=>({key:'catalogue_'+key,label}));
  const displayLabel=key=>savedLabels['catalogue_'+key] || defaults[key];
  const addLabel=savedLabels.addProduct || c('addProduct');
  const actions=[
    {id:'add',label:addLabel,icon:Plus,variant:'primary',visible:!!(create&&cost),onClick:event=>open(event,null)},
    {id:'import',label:displayLabel('importProducts'),icon:Upload,visible:!!(create&&cost),onClick:event=>{trigger.current=event.currentTarget;setImporting(true);}},
    {id:'references',label:displayLabel('references'),variant:'muted',
     visible:!!context.permissions['catalogue.manage'],onClick:event=>{trigger.current=event.currentTarget;setReferences(true);}},
  ];
  const currency=data?.currency ?? context.business.baseCurrency;
  const tabClass='min-h-9 min-w-0 whitespace-normal px-2 text-center text-slate-600 data-[state=active]:bg-white data-[state=active]:text-emerald-800 sm:px-4';
  return <Tabs dir={ar?'rtl':'ltr'} value={tab} onValueChange={changeTab} className="min-w-0">
    <PageLayout title={displayLabel('catalogue')}
    titleMeta={currency && <PageSummaryBadge>
      <span>{c('pricesCurrency')}:</span> <bdi dir="ltr" className="font-semibold">{currency}</bdi>
    </PageSummaryBadge>}
    actions={tab==='current'?actions:[]} pagination={tab==='current'&&data&&<Pager {...{data,setPage}} c={key=>defaults[key]?displayLabel(key):c(key)}/>}
    toolbar={<TabsList aria-label={displayLabel('catalogue')} className="h-auto max-w-full border border-slate-200 bg-slate-100">
      <TabsTrigger value="current" className={tabClass}>{ar?'المنتجات الحالية':'Current products'}</TabsTrigger>
      <TabsTrigger value="deleted" className={tabClass}>{ar?'المنتجات المحذوفة':'Deleted products'}</TabsTrigger>
    </TabsList>}>
    <TabsContent value="deleted" className={stack}>
      <DeletedProducts {...{path,api,lang,c,context,pinLocked}} timezone={context.business.timezone}/>
    </TabsContent>
    <TabsContent value="current" className={stack}>
    <PageToolbar layout="wideSearch" optionsOverride={savedLabels.catalogue_options}
      search={<ProductTableSearch id="catalogue-search" {...{c,lang}} inputLabel={displayLabel('scanner')}
        searchLabel={savedLabels.catalogue_search || savedLabels.catalogue_findProduct || c('search')} addLabel={addLabel}
        value={search} onChange={changeSearch} onSearch={submitSearch}
        results={lookingUp||found?null:suggestions}
        feedback={lookingUp ? <LoadingState className="p-2">{c('loading')}</LoadingState> :
          found ? <p role="status" className="p-2 text-sm text-emerald-700">{c('productFound')}: <bdi>{found.name}</bdi>{found.sku && !generatedSkuPrefix(found.sku) && <> · <CopyableCode>{found.sku}</CopyableCode></>}</p> :
          lookupError ? <p role="alert" className="p-2 text-sm text-red-700">{errorText(lookupError,c,lang)}</p> : null}
        failed={query===search.trim()&&Boolean(error||allProducts.error)}
        onSelect={selectSuggestion} onAdd={create&&cost?addFromSearch:undefined}/>}
      filtersActive={state!=='active'||filter!=='all'}
      filters={<div className="flex flex-wrap items-end gap-3">
        <Select id="catalogue-state" label={c('status')} value={state} onChange={event=>{setState(event.target.value);setPage(1);}}>
          {['active','inactive','all'].map(value=><option key={value} value={value}>{c(value)}</option>)}
        </Select>
        <Select id="catalogue-filter" label={lang==='ar'?'عرض المنتجات':'Product view'} value={filter}
          onChange={event=>{setFilter(event.target.value);setPage(1);}}>
          <option value="all">{c('all')}</option>
          {sales&&<option value="top">{lang==='ar'?'أكثر 10 منتجات مبيعاً':'Top 10 best sellers'}</option>}
          {stock&&<option value="low">{lang==='ar'?'مخزون منخفض':'Low stock'}</option>}
        </Select>
      </div>}
      exportAction={<TableCsvButton label={selectedIds.size?`${selectedLabel} CSV (${selectedIds.size})`:displayLabel('exportCsv')}
        compactLabel={selectedIds.size?`${selectedLabel} (${selectedIds.size})`:savedLabels.catalogue_exportCsv}
        disabled={exporting||(!selectedIds.size&&!data)} onClick={exportRows}/>}
    />
    <Feedback error={error||exportError} notice={notice} c={c} retry={error ? reload : exportRows}/>{!data&&!error&&<LoadingState>{c('loading')}</LoadingState>}
    {selectedIds.size>0&&<button type="button" className={rowButtonClass} disabled={exporting}
      onClick={()=>{setExportError('');setSelectedIds(new Set());}}>{ar?'إلغاء التحديد':'Clear selection'}</button>}
    {data&&<div>
      <CustomizableTable tableName="catalogue" renderHeader={renderHeader} extraFields={extraFields} actionKey="addProduct" {...{context,api,lang}} reload={refreshContext} compact numericHeaders={['productUnitsSold','productAvailableTotal','sellingPrice','purchasePrice','productSaleCount']} tools={false} tableClassName="min-w-[1100px] [&_td]:align-middle [&_td]:whitespace-nowrap" headers={['productName','category',...(sales?['productUnitsSold']:[]),...(stock?['productAvailableTotal']:[]),'sku','barcodeColumn','unit','sellingPrice',...(cost?['purchasePrice']:[]),...(sales?['productSaleCount']:[]),'status',...(manage||canDelete?['actions']:[])]} empty={!data.items.length} c={c}>{data.items.map(p=><tr key={p.id}><td className="px-5 py-3 font-semibold min-w-48">
        <label className="inline-flex cursor-pointer items-center gap-2.5">
          <input type="checkbox" className={checkboxClass} checked={selectedIds.has(p.id)} disabled={exporting}
            aria-label={`${ar?'تحديد':'Select'} ${p.name}`} onChange={event=>selectProducts([p.id],event.target.checked)}/>
          <bdi>{p.name}</bdi>
        </label>
        <ProductMovement product={p} {...{context,api,c,lang,pinLocked}}/>
      </td><td className="px-5 py-3">{p.category?.trim() || '-'}</td>{sales&&<td className="px-5 py-3 font-semibold tabular text-end"><bdi>{quantity(p.unitsSold)}</bdi></td>}{stock&&<td className="px-5 py-3">
      <div className="flex items-center justify-end gap-1 text-sm text-slate-700">
        <bdi className="font-semibold tabular">{quantity(p.available)}</bdi>
        <button type="button" className="inline-flex h-8 w-8 items-center justify-center rounded-md text-emerald-700 hover:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-500"
          aria-label={`${lang==='ar'?'تفاصيل المخزون':'Stock details'}: ${p.name}`}
          onClick={e=>{trigger.current=e.currentTarget;setStockProduct(p);}}>
          <Info aria-hidden="true" className="h-4 w-4"/>
        </button>
      </div>
    </td>}<td className="px-5 py-3 whitespace-nowrap"><CopyableCode>{p.sku}</CopyableCode></td><td className="px-5 py-3 whitespace-nowrap">{p.barcodes?.length?<div><CopyableCode kind="barcode">{p.barcodes[0]}</CopyableCode>{p.barcodes.length>1&&<details className="mt-1"><summary className="cursor-pointer text-xs text-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500">{lang==='ar'?`عرض ${p.barcodes.length-1} باركود إضافي`:`Show ${p.barcodes.length-1} more barcodes`}</summary><div className="mt-1 space-y-1">{p.barcodes.slice(1).map(barcode=><div key={barcode}><CopyableCode kind="barcode">{barcode}</CopyableCode></div>)}</div></details>}</div>:<span className="text-slate-400">—</span>}</td><td className="px-5 py-3">{unitLabel(p.unit,c)}</td>{['sellingPrice',...(cost?['purchasePrice']:[])].map(k=><td key={k} className="px-5 py-3 tabular text-end"><bdi dir="ltr">{p[k] == null ? '—' : priceFormat.format(p[k])}</bdi></td>)}{sales&&<td className="px-5 py-3 tabular text-end"><bdi>{quantity(p.saleCount)}</bdi></td>}<td className="px-5 py-3"><TableStatus status={p.active?'active':'inactive'}>{c(p.active?'active':'inactive')}</TableStatus></td>
      {(manage||canDelete)&&<td className="px-5 py-3"><div className="flex items-center gap-2 whitespace-nowrap">
        {manage&&<>
          <button type="button" className={rowButtonClass} aria-label={`${displayLabel('editProduct')}: ${p.name}`} onClick={e=>open(e,p)}>
            <Pencil aria-hidden="true"/>{displayLabel('editProduct')}
          </button>
          <button type="button" className={rowButtonClass} onClick={e=>{trigger.current=e.currentTarget;setAssets(p);}}>{displayLabel('assets')}</button>
        </>}
        {canDelete&&(context.permissions['counts.approve']||Number(p.onHand)===0)&&
          <button type="button" className={`${rowButtonClass} !text-red-700 hover:!bg-red-50`}
            aria-label={`${ar?'حذف المنتج':'Delete product'}: ${p.name}`} disabled={exporting}
            onClick={e=>{trigger.current=e.currentTarget;setNotice('');setDeleting(p);}}>
            <Trash2 aria-hidden="true"/>{ar?'حذف':'Delete'}
          </button>}
      </div></td>}
    </tr>)}</CustomizableTable>
    </div>}
    {deleting&&<DeleteProduct {...{path,api,c,lang,reload}} product={deleting} returnFocus={trigger.current}
      close={()=>setDeleting(null)} done={finishDelete}/>}
    {stock&&stockProduct&&<Modal title={stockProduct.name} description={lang==='ar'?'المخزون المتاح حسب الموقع':'Available stock by location'}
      {...{c,lang}} returnFocus={trigger.current} close={()=>setStockProduct(null)}>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-3 text-sm">
        <span>{c('productAvailable')}: <bdi className="font-semibold">{quantity(stockProduct.available)}</bdi> {unitLabel(stockProduct.unit,c)}</span>
        <CopyableCode hideWhenEmpty>{stockProduct.sku}</CopyableCode>
      </div>
      {!!stockProduct.stockByLocation?.length&&<ul className="mt-1 space-y-1">
        {stockProduct.stockByLocation.map(location=>(
          <li key={location.id} className={`flex items-center justify-between gap-3 rounded-md px-3 py-2 text-sm ${location.lowStock?'bg-red-50 text-red-800':stockProduct.active?'bg-emerald-50 text-emerald-800':'bg-slate-50 text-slate-600'}`}>
            <span className="min-w-0 break-words text-start"><bdi>{location.name}</bdi></span>
            <bdi className="font-semibold tabular-nums">{quantity(location.available)}</bdi>
            {location.lowStock&&<span className="sr-only">{lang==='ar'?'مخزون منخفض':'Low stock'}</span>}
          </li>
        ))}
      </ul>}
      {!stockProduct.stockByLocation?.length&&<p className="mt-1 text-xs text-slate-500">{lang==='ar'?'لا تتوفر تفاصيل المواقع':'No location details available'}</p>}
    </Modal>}
    {references&&<References canDelete={context.permissions['catalogue.delete']} {...{path,api,c,lang}} returnFocus={trigger.current} close={()=>setReferences(false)}/>}
    {assets&&<ProductAssets title={displayLabel('assets')} product={assets} {...{path,api,c,lang}} returnFocus={trigger.current} close={()=>{setAssets(null);reload();}}/>}
    {importing&&<ProductImport businessId={context.business.id} {...{api,c,lang}} returnFocus={trigger.current} close={()=>{setImporting(false);reload();}} done={()=>{setImporting(false);refreshContext();}}/>}
    {edit&&<ProductForm openingLocations={openingLocations} canEditCost={!edit.product||Boolean(!pinLocked&&context.permissions['locations.all']&&context.permissions['inventory.revalue'])} canDelete={context.permissions['catalogue.delete']} product={edit.product} initialName={edit.name} {...{cost,path,api,c,lang}} returnFocus={trigger.current} close={()=>setEdit(null)} done={finishProduct}/>}
    </TabsContent>
  </PageLayout></Tabs>;
}
