import { numericInput } from '../../lib/numericInput';
import TableStatus from '../page-layout/TableStatus';
import {useId,useMemo,useRef,useState} from 'react';
import {CheckCircle2,ChevronDown,Copy,Download,Loader2,Undo2,Upload,XCircle} from 'lucide-react';
import {Modal,buttonClass,primaryClass} from '../business-v2/UI';
import {inputClass} from '../auth-v2/Fields';
import {useLocalDraft} from '../../lib/localDraft';
import {formatQuantity} from '../../lib/quantity';
import ReceiptTableScroll from './ReceiptTableScroll';
import ProductSearch from './ProductSearch';
import ProductForm from '../catalogue-v2/ProductForm';
import {readReceiptWorkbook} from './readReceiptWorkbook';
import {downloadReceiptTemplate} from './downloadReceiptTemplate';
import {importFields,fieldLabels,detectMapping,readCsvGrid,mappedRows,receiptBatches,inspectRows,classifyMatches,canApply,readyLines,unitCode,decimal} from './receiptImport';
// Reset rotates the import key even when no file remains to review.
const emptyImport = values => values.sheets?.length === 0 && values.rows?.length === 0;
const maxImportBytes = 50_000_000;
const messages={
 TEMPLATE:['تعذّر تنزيل قالب Excel. أعد المحاولة.','Could not download the Excel template. Try again.'],
 IMPORT_LOCATION:['اختر متجر الاستلام قبل تأكيد الاستيراد.','Select a receiving location before confirming the import.'],
 IMPORT_UNCONFIRMED:['لم يتأكد تحديث المخزون. أعد المحاولة.','Stock update could not be confirmed. Retry.'],
 FILE_SIZE:['يتجاوز حجم الملف الحد الأقصى المسموح به (٥٠ ميغابايت).','This file exceeds the 50 MB limit.'],
 CREATE_DETAILS:['أدخل اسم المنتج وتكلفة الوحدة أولاً، أو استخدم إضافة المنتج.','Enter the product name and unit cost first, or use Add product.'],
 CREATE_FAILED:['تعذرت إضافة المنتج. راجع بيانات السطر وأعد المحاولة.','Could not add the product. Check the row and retry.'],
 PRODUCT_NAME_EXISTS:['اسم المنتج مستخدم بالفعل. اختر المنتج الموجود أو عدّل الاسم.','This name is already in use. Select the existing product or change the name.'],
 PRODUCT_INACTIVE:['المنتج المطابق غير نشط.','The matching product is inactive.'],
 MISSING:['هذا المنتج غير موجود في قائمة منتجاتك النشطة. أضفه أولاً.','This item is not in your active product list. Add it first.'],
 AMBIGUOUS:['يوجد أكثر من تطابق. اختر المنتج الصحيح.','Multiple matches. Select the correct product.'],
 QUANTITY:['أدخل كمية موجبة حتى ٤ منازل عشرية.','Enter a positive quantity with up to 4 decimal places.'],
 COST:['تحقق من تكلفة الوحدة وسعر البيع.','Check unit cost and selling price.'],
 IDENTIFIER:['أدخل رمز الصنف أو الباركود أو الاسم.','Enter SKU, barcode or name.'],
 UNIT:['الوحدة لا تطابق الوحدة الأساسية للمنتج. صححها والكمية.','Unit differs from the product base unit. Correct the unit and quantity.'],
 DUPLICATE:['منتج مكرر في الملف. عدّل السطر أو استبعده.','Duplicate product in file. Edit or exclude this row.'],
 CONFLICT:['المنتج موجود في المسودة بكمية أو تكلفة مختلفة.','Product already exists in the draft with different quantity or cost.'],
 LOOKUP:['تعذر التحقق. أعد المحاولة.','Could not verify. Retry.'],
 READY:['جاهز','Ready'],EXISTS:['موجود في المسودة — لن يتكرر','Already in draft — will not duplicate'],SKIPPED:['مستبعد','Excluded'],
 MAPPING:['اختر عمود الكمية ومعرّف المنتج، ولا تربط نفس الحقل مرتين.','Map quantity and a product identifier; map each field only once.'],
 CSV:['تعذّرت قراءة ملف CSV. تحقق من الفواصل وعلامات الاقتباس.','Could not read the CSV. Check the delimiters and quotation marks.'],
 WORKBOOK:['تعذر قراءة Excel. استخدم XLSX دون خلايا مدمجة.','Could not read Excel. Use XLSX without merged cells.'],
 FORMULA:['حوّل الصيغ والروابط والتواريخ إلى قيم نصية أو رقمية قبل الاستيراد.','Convert formulas, links and dates to plain text or numbers before importing.']
};
const exclusionReasons={
 DUPLICATE:['منتج مكرر في الملف','Duplicate product in file'],
 MISSING:['المنتج غير موجود في دليل المنتجات النشطة','Product missing from the active catalogue'],
 AMBIGUOUS:['أكثر من منتج مطابق','Multiple matching products'],
 QUANTITY:['كمية غير صالحة','Invalid quantity'],
 COST:['تكلفة الوحدة أو سعر البيع غير صالح','Invalid unit cost or selling price'],
 UNIT:['الوحدة تختلف عن وحدة المنتج','Unit differs from the product unit'],
 IDENTIFIER:['معرّف المنتج مفقود','Missing product identifier'],
 CONFLICT:['اختلاف الكمية أو التكلفة عن المسودة','Quantity or cost differs from the draft'],
 LOOKUP:['تعذّر التحقق من المنتج','Product lookup failed'],
 MANUAL:['استبعاد يدوي','Manually excluded']
};
const groupTones={
 ready:'bg-emerald-50 text-emerald-800',
 duplicates:'bg-amber-50 text-amber-800',
 issues:'bg-red-50 text-red-800'
};
export default function ReceiptCsv({api,root,lang,cost,lines,onImport,postStock,disabled,onBusy,context,c,paymentField,missingSupplier,renderToolbar}){
 const ar=lang==='ar',file=useRef(null),trigger=useRef(null),lock=useRef(false);
 const pendingAdds=useRef(new Set()),addQueue=useRef(Promise.resolve());
 const [adding,setAdding]=useState(new Set());
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [sheets,setSheets]=useState([]),[sheet,setSheet]=useState(0),[mapping,setMapping]=useState([]),[verifiedRows,setRows]=useState([]),[active,setActive]=useState(null),[creating,setCreating]=useState(false);
 const [progress,setProgress]=useState(null);
 const [preview,setPreview]=useState(null);
 const rows=preview?.rows??verifiedRows;
 const [selectedGroup,setSelectedGroup]=useState(null);
 const [editing,setEditing]=useState(null);
 const editorId=useId();
 const classifiedRows=preview ? preview.matches??[] : verifiedRows;
 const groups={issues:[],duplicates:[],ready:[]};
 classifiedRows.forEach((row,index)=>{
  if(row.skip)return;
  const key=['READY','EXISTS'].includes(row.status)?'ready':row.status==='DUPLICATE'?'duplicates':'issues';
  groups[key].push(index);
 });
 const excluded=classifiedRows.filter(row=>row.skip);
 const missing=groups.issues.filter(index=>classifiedRows[index].status==='MISSING');
 const group=groups[selectedGroup]?.length?selectedGroup:Object.keys(groups).find(key=>groups[key].length);
 const previewIndices=useMemo(()=>Array.from({length:rows.length},(_,i)=>i),[rows.length]);
 const reviewIndices=preview?previewIndices:(groups[group]||[]);
 const duplicateGroup=group==='duplicates';
 const showBulkExclude=!preview&&(duplicateGroup||(group==='issues'&&reviewIndices.length>1));
 const labels=ar?{issues:'تحتاج إلى مراجعة',ready:'جاهزة',duplicates:'مكررة'}:{issues:'Needs review',ready:'Ready',duplicates:'Duplicates'};
 const [mode,setMode]=useState('skip');
 const canUpdate=Boolean(context?.permissions['catalogue.edit']);
 const [importKey,setImportKey]=useState(()=>crypto.randomUUID());
 const [completed,setCompleted]=useState(null);
 const [hasHeaders,setHasHeaders]=useState(true);
 const draftValues=useMemo(()=>({sheets,sheet,mapping,rows:verifiedRows,hasHeaders,mode,importKey}),[sheets,sheet,mapping,verifiedRows,hasHeaders,mode,importKey]);
 const draft=useLocalDraft('receipt-import-review',draftValues,saved=>{if(saved.importKey)setImportKey(saved.importKey);setMode(saved.mode||'skip');setHasHeaders(saved.hasHeaders??true);setSheets(saved.sheets);setSheet(saved.sheet);setMapping(saved.mapping);setRows(saved.rows);},emptyImport);
 const text=key=>(messages[key]||messages.LOOKUP)[ar?0:1];
 const fields=importFields.filter(key=>cost||!['unitCost','sellingPrice'].includes(key));
 const reviewFields=fields.filter(key=>!['invoice','supplier'].includes(key));
 const label=key=>fieldLabels[ar?'ar':'en'][importFields.indexOf(key)];
 const canCreate=Boolean(cost&&context?.permissions['catalogue.create']&&context?.permissions['catalogue.cost']);
 async function run(action, fallbackError){
  if(disabled||lock.current)return;lock.current=true;setBusy(true);onBusy(true);setError('');setNotice('');
  try{await action();}catch(e){setError(text(fallbackError||e.message));}finally{lock.current=false;setBusy(false);onBusy(false);}
 }
 function reset(){setEditing(null);setSelectedGroup(null);setImportKey(crypto.randomUUID());setMode('skip');setSheets([]);setRows([]);setMapping([]);setActive(null);setCreating(false);setError('');setNotice('');draft.clear();}
 async function upload(event){
  const selected=event.target.files?.[0];event.target.value='';if(!selected)return;
  await run(async()=>{
   if(selected.size > maxImportBytes)throw Error('FILE_SIZE');
   let incoming;
   if(/\.xlsx$/i.test(selected.name||'')){
    incoming=await readReceiptWorkbook(await selected.arrayBuffer());
   }else{
    const grid=selected.size>=1024*1024&&typeof Worker!=='undefined'
     ?await (await import('./receiptCsvClient')).parseCsvFile(selected)
     :readCsvGrid(await selected.text());
    incoming=[{name:'CSV',grid}];
   }
   const detected=detectMapping(incoming[0].grid[0]);
   setHasHeaders(incoming[0].grid.length>1&&detected.some(Boolean));setSheets(incoming);setSheet(0);setMapping(detected.map(key=>fields.includes(key)?key:''));setRows([]);setActive(null);setCreating(false);
  });
 }
 async function review(){
  await run(async()=>{
   const total=sheets[sheet].grid.length-(hasHeaders?1:0);
   try{
    // For very large sheets, paint the busy state before mapping every row.
    if(total>2000){
     setPreview({checked:0,total});
     await new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
    }
    const next=mappedRows(sheets[sheet].grid,mapping,cost,hasHeaders);
    setPreview({checked:0,total,rows:next});
    let lastUpdate=0;
    const report=checked=>{
     const now=performance.now();
     if(now-lastUpdate>=200){setPreview(previous=>({...previous,checked,total}));lastUpdate=now;}
    };
    const showMatches=(matches,checked)=>setPreview({checked,total,rows:next,matches});
    setRows(await inspectRows(next,api,root,lines,cost,report,showMatches));
   }finally{setPreview(null);}
  });
 }
 function excludeRows(indices){
  const excludedIndices=new Set(indices);
  if(excludedIndices.has(active))setActive(null);
  if(excludedIndices.has(editing))setEditing(null);
  setRows(previous=>classifyMatches(previous.map((row,i)=>excludedIndices.has(i)
   ? {...row,skip:true,beforeExclusion:row.status,excludedReason:exclusionReasons[row.status]?row.status:'MANUAL',status:'SKIPPED'}
   : row),lines,cost));
 }
 function undoExclusions(){
  setRows(previous=>classifyMatches(previous.map(row=>row.skip?
   {...row,skip:false,excludedReason:null,status:row.beforeExclusion??null}:row),lines,cost));
  setSelectedGroup('issues');
 }
 function edit(index,key,value){setSelectedGroup('issues');setRows(previous=>previous.map((row,i)=>i===index?{...row,[key]:value,status:null,...(['sku','barcode','name'].includes(key)?{product:null}:{})}:row));}
 async function verifyRows(){
  setProgress({checked:0});
  let lastUpdate=performance.now();
  const checked=await inspectRows(rows,api,root,lines,cost,count=>{
   const now=performance.now();
   if(now-lastUpdate>=250){setProgress({checked:count});lastUpdate=now;}
  });
  setRows(checked);
  return checked;
 }
 async function check(){
  await run(async()=>{
   try{await verifyRows();setSelectedGroup(null);}
   finally{setProgress(null);}
  });
 }
 function changesFor(row){
  if(!canUpdate||mode!=='update'||row.skip||!['READY','EXISTS'].includes(row.status))return null;
  const sku=sheets[sheet]?.grid[row.sourceRow-1]?.[mapping.indexOf('sku')];
  const product=row.product;
  if(!sku||String(sku).trim().toUpperCase()!==product?.sku?.toUpperCase())return null;
  const changes={};
  if(mapping.includes('name')&&row.name?.trim()&&row.name.trim()!==product.name)changes.name=row.name.trim();
  if(cost&&context.permissions['catalogue.cost']){
   for(const [column,key] of [['unitCost','purchasePrice'],['sellingPrice','sellingPrice']]){
    const value=decimal(row[column]);
    const canonical=v=>String(v).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
    if(mapping.includes(column)&&value&&canonical(value)!==canonical(product[key]))changes[key]=value;
   }
  }
  if(mapping.includes('barcode')&&row.barcode&&Array.isArray(product.barcodes)&&!product.barcodes.includes(row.barcode))changes.barcodes=[...product.barcodes,row.barcode];
  return Object.keys(changes).length?changes:null;
 }
 async function updateRow(index){
  const row=rows[index],changes=changesFor(row);
  if(!changes)return;
  await run(async()=>{
   try{
    const product=await api(`${root}/products/${row.product.id}`,{method:'PATCH',body:{...changes,revision:row.product.revision}});
    setRows(previous=>previous.map((item,i)=>i===index?{...item,product}:item));
    setNotice(ar?'تم تحديث المنتج.':'Product updated.');
   }catch(e){setError(c?.(e.message)||e.message);}
  });
 }
 function canConfirm(items){
  return canApply(items);
 }
 async function confirmImport(){
  if(pendingAdds.current.size)return;
  await run(async()=>{
   try{
    const checked=postStock&&!draft.restored?classifyMatches(rows,lines,cost):await verifyRows();
    if(!canConfirm(checked)){setRows(checked);setSelectedGroup('issues');return;}
    const items=readyLines(checked);
    if(postStock){
     const included=checked.filter(row=>!row.skip).map(row=>({productId:row.product.id,unit:row.product.unit,quantity:row.quantity,unitCost:row.unitCost}));
     setProgress({posting:true});
     try{await postStock(included,importKey);}catch(e){
      if(['PRODUCT_NOT_FOUND','PRODUCT_INACTIVE'].includes(e.message)){await verifyRows();setSelectedGroup('issues');}
      setError(messages[e.message]?text(e.message):(c?.(e.message)||e.message));return;
     }
    }else if(items.length)onImport(items);
    reset();
    if(postStock)setNotice(ar?'تم الاستيراد وتحديث كميات المنتجات.':'Import complete. Product stock updated.');
    else setCompleted(checked.filter(row=>!row.skip));
   }finally{setProgress(null);}
  });
 }
 function applyProductMatch(index,verified){
  setRows(previous=>classifyMatches(previous.map((row,i)=>i===index?verified:row),lines,cost));
 }
 async function receiveCreated(row,product,index){
  const linked={...row,createdProductId:product.id,product,sku:product.sku,name:product.name};
  const [verified]=await inspectRows([linked],api,root,lines,cost);
  applyProductMatch(index,verified);
 }
 async function autoAdd(index){
  const source=rows[index];
  if(disabled||lock.current||pendingAdds.current.has(index)||!canCreate||source?.status!=='MISSING'||source.skip)return;
  pendingAdds.current.add(index);
  setAdding(new Set(pendingAdds.current));
  setError('');setNotice('');
  const task=addQueue.current.then(async()=>{
   const [row]=await inspectRows([source],api,root,lines,cost);
   if(row.status!=='MISSING'){applyProductMatch(index,row);return;}
   if(!row.name?.trim()||row.name.trim().length<2||!decimal(row.unitCost))throw Error('CREATE_DETAILS');
   let product;
   try{
    product=await api(`${root}/products`,{method:'POST',body:{
     name:row.name.trim(),...(row.sku?.trim()?{sku:row.sku.trim()}:{}),
     unit:unitCode(row.unit?.trim()),purchasePrice:decimal(row.unitCost),
     sellingPrice:decimal(row.sellingPrice)||'0',barcodes:row.barcode?.trim()?[row.barcode.trim()]:[],
     minimumStock:'0',active:true,
    }});
   }catch(e){setError(c?.(e.message)&&c(e.message)!==e.message?c(e.message):text('CREATE_FAILED'));return;}
   await receiveCreated(row,product,index);
  });
  addQueue.current=task.catch(()=>{});
  try{await task;}catch(e){setError(text(e.message));}finally{
   pendingAdds.current.delete(index);
   setAdding(new Set(pendingAdds.current));
  }
 }
 async function addAllMissing(){
  if(!canCreate||pendingAdds.current.size||!missing.length)return;
  await run(async()=>{
   const total=missing.length;
   try{
    const entries=[],invalid=new Set();
    for(const index of missing){
     const {name='',sku,barcode,unit,unitCost,sellingPrice}=rows[index];
     const item={name,...(sku?{sku}:{}),...(barcode?{barcode}:{}),unit:unitCode(unit),purchasePrice:decimal(unitCost),sellingPrice:decimal(sellingPrice)||'0'};
     if(name.length>160||sku?.length>60||barcode?.length>128||item.unit.length>32)invalid.add(index);
     else entries.push({index,item});
    }
    if(invalid.size)setRows(previous=>previous.map((row,index)=>invalid.has(index)?{...row,status:'CREATE_DETAILS'}:row));
    let checked=invalid.size;
    for(const batch of receiptBatches(entries,100,entry=>entry.item)){
     setProgress({adding:true,checked,total});
     const items=batch.map(entry=>entry.item),indices=batch.map(entry=>entry.index);
     const {results}=await api(`${root}/products/receipt-items`,{method:'POST',body:{items}});
     if(!Array.isArray(results)||results.length!==items.length)throw Error('CREATE_FAILED');
     checked+=batch.length;
     const byIndex=new Map(indices.map((index,i)=>[index,results[i]]));
     setRows(previous=>classifyMatches(previous.map((row,index)=>{
      const match=byIndex.get(index);
      if(!match)return row;
      const product=match.product;
      if(!product)return {...row,status:match.error||'CREATE_FAILED'};
      return {...row,product,sku:product.sku,name:product.name,...(match.created?{createdProductId:product.id}:{}),
       status:row.unit&&unitCode(row.unit)!==product.unit?'UNIT':'MATCHED'};
     }),lines,cost));
    }
   }catch(e){setError(messages[e.message]?text(e.message):(c?.(e.message)&&c(e.message)!==e.message?c(e.message):text('CREATE_FAILED')));}
   finally{setProgress(null);}
  });
 }
 function match(product){if(product.active===false)return;setRows(previous=>previous.map((row,i)=>i===active?{...row,product,sku:product.sku,name:product.name,status:null}:row));setActive(null);}
 const current=active==null?null:rows[active];
 const importWarning=['error','conflict'].includes(draft.status)
  ? <p role="alert" className="text-sm text-amber-800">{ar?'تعذّر حفظ مسودة الاستيراد. احتفظ بالملف الأصلي.':'Could not save the import draft. Keep the original file.'}</p>
  : null;
 const feedback=<> {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}{notice&&<p role="status" className="text-sm text-emerald-700">{notice}</p>}</>;
 const importButtons=<><button ref={trigger} type="button" className={renderToolbar?primaryClass:buttonClass} disabled={disabled||busy} onClick={()=>file.current.click()}>
  <Upload className="h-4 w-4" aria-hidden="true"/>
  {busy?(ar?'جارٍ التحقق…':'Checking…'):<span>{ar?'استيراد ':'Import '}<bdi dir="ltr">{renderToolbar?'Excel / CSV':'CSV / Excel'}</bdi></span>}
 </button>
 <button type="button" className={`${buttonClass} !border-slate-300 !bg-white !text-slate-700 hover:!bg-slate-50`}
  disabled={disabled||busy} onClick={()=>run(()=>downloadReceiptTemplate(lang,fields),'TEMPLATE')}>
  <Download aria-hidden="true"/>{c('downloadImportTemplate')}
 </button></>;
 return <div className="space-y-3">
  {renderToolbar?renderToolbar(importButtons):<div className="flex flex-wrap gap-2">{importButtons}</div>}
  <input ref={file} type="file" accept=".csv,.tsv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" aria-label={ar?'استيراد ملف':'Import file'} onChange={upload} disabled={disabled||busy}/>
  {!sheets.length&&<>{importWarning}{feedback}</>}
  {!!sheets.length&&!creating&&<Modal wide {...{lang,c}} busy={busy||adding.size>0} returnFocus={trigger.current} close={reset} title={ar?'مراجعة الاستيراد':'Import review'} description={progress&&(ar?'يرجى إبقاء هذه النافذة مفتوحة حتى تكتمل العملية.':'Keep this window open until this step finishes.')}>
   {importWarning}
   {draft.restored&&<p role="status" className="text-sm text-emerald-800">{ar?'تمت استعادة مسودة الاستيراد. راجع الأصناف قبل التأكيد.':'Import draft restored. Review the items before confirming.'}</p>}
   {progress?<div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
    <p role="status" className="flex items-center gap-2 font-semibold"><Loader2 aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin"/>
     {progress.posting?(ar?'جارٍ تحديث كميات المخزون…':'Updating inventory quantities…'):progress.adding?(ar?'جارٍ إضافة المنتجات المفقودة…':'Adding missing products…'):(ar?'جارٍ التحقق من الأصناف…':'Verifying items…')}
    </p>
    {!progress.posting&&<><p className="text-sm tabular-nums">{ar?`${progress.adding?'تمت معالجة':'تم التحقق من'} ${progress.checked.toLocaleString(lang)} من أصل ${(progress.total??rows.length).toLocaleString(lang)}`:`${progress.checked.toLocaleString(lang)} of ${(progress.total??rows.length).toLocaleString(lang)} rows ${progress.adding?'processed':'checked'}`}</p>
     <progress className="purchase-preview-progress" aria-label={ar?'تقدّم المعالجة':'Processing progress'} value={progress.checked} max={progress.total??rows.length}/></>}
   </div>:
   <div className="min-w-0 space-y-4">
   <fieldset disabled={busy||disabled} className="space-y-2">
    <legend className="text-sm font-semibold">{ar?'بيانات دليل المنتجات':'Catalogue details'}</legend>
    <div className="grid gap-2 sm:grid-cols-2">{[['skip',ar?'الاحتفاظ ببيانات المنتجات الحالية':'Keep existing product details'],['update',ar?'تحديث المنتجات الموجودة حسب SKU':'Update existing products by SKU']].map(([value,title])=>{
     const selected=(canUpdate?mode:'skip')===value;
     return <label key={value} className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${selected?'border-emerald-500 bg-emerald-50':'border-slate-200'}`}>
      <input type="radio" name="receipt-duplicate-mode" checked={selected} disabled={value==='update'&&!canUpdate} onChange={()=>setMode(value)} className="accent-emerald-600"/>{title}
     </label>;
    })}</div>
   </fieldset>
   {feedback}
   {!rows.length&&<>
    {sheets.length>1&&<label className="block text-sm">{ar?'ورقة Excel':'Worksheet'}<select className={inputClass} value={sheet} disabled={busy||disabled} onChange={e=>{const i=Number(e.target.value);setHasHeaders(sheets[i].grid.length>1 && detectMapping(sheets[i].grid[0]).some(Boolean));setSheet(i);setMapping(detectMapping(sheets[i].grid[0]).map(key=>fields.includes(key)?key:''));}}>{sheets.map((item,i)=><option key={i} value={i}>{item.name}</option>)}</select></label>}
    <h3 className="font-semibold">{ar?'مطابقة الأعمدة':'Map columns'}</h3>
    <p className="text-sm text-slate-500">{ar?'الأعمدة غير المعروفة تُتجاهل تلقائياً. يمكنك ربطها بحقل مدعوم.':'Unrecognized columns are ignored automatically. You can map them to a supported field.'}</p>
    <div className="grid max-h-80 gap-3 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">{sheets[sheet].grid[0].map((header,i)=><label key={i} className="min-w-0 text-sm"><span className="block truncate" title={header}>{header||`${ar?'عمود':'Column'} ${i+1}`}</span><select aria-label={`${ar?'ربط العمود':'Map column'} ${i+1}`} className={inputClass} value={mapping[i]} disabled={busy||disabled} onChange={e=>setMapping(old=>old.map((key,n)=>n===i?e.target.value:key))}><option value="">{ar?'تجاهل':'Ignore'}</option>{fields.map(key=><option key={key} value={key}>{label(key)}</option>)}</select></label>)}</div>
    {(mapping.includes('invoice')||mapping.includes('supplier'))&&<p className="text-xs text-slate-600">{ar?'تظهر بيانات المورد والفاتورة من الملف للمراجعة. يُحفظ الاستلام ببيانات المستند المحددة في نموذج الشراء.':'Invoice and supplier columns are shown for review. The receipt uses the document details in the purchase form.'}</p>}

   </>}
    {preview && <div className="rounded-xl border border-emerald-200 bg-white p-4 text-sm text-emerald-900">
     <div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="font-semibold">{ar?'جارٍ التحقق من الأصناف في دليل المنتجات':'Checking items against your product catalogue'}</p>
     <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold tabular text-emerald-800">{ar ? `${preview.checked.toLocaleString(lang)} من ${preview.total.toLocaleString(lang)}` : `${preview.checked.toLocaleString(lang)} of ${preview.total.toLocaleString(lang)}`}</span></div>
     <progress aria-label={ar?'تقدّم المعاينة':'Preview progress'} className="purchase-preview-progress" value={preview.checked} max={preview.total||1} />
    </div>}
   {!!rows.length&&<>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
     <h3 className="text-sm font-semibold text-slate-900">{ar?'مراجعة الأصناف':'Review items'} ({rows.length.toLocaleString(lang)})</h3>
     <div role="group" aria-label={ar?'تصفية أصناف الملف':'Filter import rows'} aria-live={preview?'off':'polite'} aria-atomic="true" className="order-last flex basis-full flex-wrap items-center gap-2 sm:order-none sm:basis-auto">
      {['ready','duplicates','issues'].map(key=>{
       return <button key={key} type="button" aria-pressed={!preview&&key===group} disabled={Boolean(preview)||!groups[key].length}
        className={`rounded-full px-3 py-1.5 text-xs font-semibold tabular-nums aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-current focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-2 ${groupTones[key]}`}
        onClick={()=>{setSelectedGroup(key);setEditing(null);setActive(null);}}>{labels[key]} ({groups[key].length.toLocaleString(lang)})</button>;
      })}
     </div>
     {showBulkExclude&&<button type="button" disabled={disabled||busy||adding.size>0} onClick={()=>excludeRows(reviewIndices)}
      className={`ms-auto inline-flex min-h-8 items-center whitespace-nowrap rounded-md px-2.5 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-50 ${duplicateGroup
       ? `${groupTones.duplicates} border border-current hover:bg-amber-100 focus-visible:ring-amber-800`
       : 'text-red-700 underline decoration-red-300 underline-offset-4 hover:bg-red-50 focus-visible:ring-red-600'}`}>
      {duplicateGroup?(ar?'استبعاد العناصر المكررة':'Exclude duplicate items'):(ar?'استبعاد صفوف المراجعة':'Exclude rows needing review')} ({reviewIndices.length.toLocaleString(lang)})
     </button>}
    </div>
    {excluded.length>0&&<section className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white text-sm">
     <div className="flex items-center justify-between gap-1 border-b border-slate-200 bg-slate-50 px-2 py-1 sm:px-3">
      <h4 role="status" className="whitespace-nowrap text-xs font-semibold text-slate-800 sm:text-sm">{ar?'الأصناف المستبعدة':'Excluded items'} <span className="text-slate-600 tabular-nums">({excluded.length.toLocaleString(lang)})</span></h4>
     <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 focus-visible:outline-emerald-600 disabled:opacity-50" disabled={busy||disabled||adding.size>0} onClick={undoExclusions}><Undo2 aria-hidden="true" className="h-3.5 w-3.5 rtl:-scale-x-100"/>{ar?'تراجع عن الاستبعاد':'Undo exclusions'}</button>
     </div>
     <ul aria-label={ar?'الأصناف المستبعدة':'Excluded items'} tabIndex={0} className="max-h-24 snap-y snap-mandatory overflow-auto overscroll-contain focus-visible:outline-emerald-600">
      {excluded.map(row=><li key={row.sourceRow} className="flex h-12 w-max min-w-full snap-start items-center whitespace-nowrap border-b border-slate-100 px-3 text-xs last:border-0 sm:text-sm">
       <span className="font-semibold text-slate-900">{row.name||row.product?.name||row.sku||row.barcode||(ar?'صنف غير محدد':'Unidentified item')}</span>
       <span className="ms-2 text-slate-600"> · {ar?'السطر':'Row'} {row.sourceRow.toLocaleString(lang)} · {(exclusionReasons[row.excludedReason]||exclusionReasons.MANUAL)[ar?0:1]}</span>
      </li>)}
     </ul>
    </section>}
    {!preview&&group==='issues'&&canCreate&&missing.length>1&&<button type="button" className={buttonClass} disabled={busy||disabled||adding.size>0} onClick={addAllMissing}>{ar?'إضافة كل المنتجات غير الموجودة':'Auto-add all missing products'} ({missing.length.toLocaleString(lang)})</button>}
    <ReceiptTableScroll ar={ar} indices={reviewIndices} filter={preview?'preview':group} editing={editing}
     headings={[ar?'صف':'Row',label('invoice'),label('supplier'),ar?'المنتج / SKU':'Product / SKU',label('quantity'),ar?'الحالة':'Status',ar?'الإجراءات':'Actions']}>
     {(index,rowNumber)=>{
      const row=preview?.matches?.[index]??rows[index],rowBusy=busy||adding.has(index)||disabled;
      const pending=Boolean(preview&&!row.status);
      const duplicate=row.status==='DUPLICATE';
      const problem=!['READY','EXISTS'].includes(row.status);
      const BadgeIcon=pending?Loader2:duplicate?Copy:problem?XCircle:CheckCircle2;
      const badgeStatus=pending?'MATCHING':duplicate?'DUPLICATE':problem?'INVALID':'READY';
      const added=row.createdProductId&&row.createdProductId===row.product?.id&&!problem;
      const sourceSku=sheets[sheet]?.grid[row.sourceRow-1]?.[mapping.indexOf('sku')]&&row.sku;
      const title=row.name||row.product?.name||sourceSku||row.barcode||'—';
      const status=pending?(ar?'قيد المطابقة':'Matching'):added?(ar?'تمت اضافة المنتج بنجاح':'Product added successfully'):
       row.status?text(row.status):(ar?'أعد التحقق بعد التعديل':'Recheck after editing');
      const pill=problem&&exclusionReasons[row.status]?exclusionReasons[row.status][ar?0:1]:status;
      const expanded=editing===index;
      const editLabel=expanded?(ar?'إخفاء التفاصيل':'Hide details'):(ar?'تعديل الصنف':'Edit item');
      return <><tr aria-rowindex={rowNumber} aria-busy={pending||adding.has(index)} data-import-row={row.sourceRow} className="border-t border-slate-200">
       <td className="px-3 py-2"><label className="flex items-center gap-2 tabular-nums"><input type="checkbox" checked disabled={rowBusy} onChange={()=>excludeRows([index])} aria-label={`${ar?'تضمين السطر':'Include row'} ${row.sourceRow}`}/>{row.sourceRow}</label></td>
       <td className="px-3 py-2"><bdi>{row.invoice||'—'}</bdi></td><td className="px-3 py-2"><bdi>{row.supplier||'—'}</bdi></td>
       <td className="min-w-36 px-3 py-2 font-medium"><bdi>{title}</bdi>{sourceSku&&sourceSku!==title&&<bdi dir="ltr" className="block text-xs text-slate-500">{sourceSku}</bdi>}</td>
       <td className="px-3 py-2 tabular-nums"><bdi>{row.quantity||'—'}</bdi></td>
       <td className="px-3 py-2"><div className="flex items-center gap-2 whitespace-nowrap">
        <TableStatus status={badgeStatus} title={status}>
         <BadgeIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0"/>{pill}</TableStatus>
        <button type="button" disabled={rowBusy} className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50" aria-label={`${ar?'استبعاد السطر':'Exclude row'} ${row.sourceRow}`} onClick={()=>excludeRows([index])}>{ar?'استبعاد':'Exclude'}</button>
       </div></td>
       <td className="px-3 py-2"><div className="flex items-center gap-3 whitespace-nowrap text-xs font-semibold text-emerald-800">
        <button type="button" disabled={rowBusy} aria-expanded={expanded} aria-controls={expanded?editorId:undefined}
         aria-label={`${editLabel}${ar?'، السطر':', row'} ${row.sourceRow}`} onClick={()=>setEditing(expanded?null:index)}
         className="inline-flex min-h-8 min-w-28 shrink-0 items-center justify-center gap-1.5 rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-emerald-800 hover:bg-emerald-50 aria-expanded:bg-emerald-50 focus-visible:ring-2 focus-visible:ring-emerald-700 focus-visible:ring-offset-1 disabled:opacity-50">
         {editLabel}<ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 ${expanded?'rotate-180':''}`}/>
        </button>
        {changesFor(row)&&<button type="button" disabled={rowBusy} onClick={()=>updateRow(index)}>{ar?'تحديث المنتج':'Update product'}</button>}
        {['MISSING','AMBIGUOUS'].includes(row.status)&&(canCreate&&row.status==='MISSING'?<>
         <button type="button" disabled={rowBusy} onClick={()=>autoAdd(index)}>{adding.has(index)&&<Loader2 aria-hidden="true" className="inline h-3 w-3 motion-safe:animate-spin"/>}{ar?'إضافة تلقائية':'Auto-add'}</button>
         <button type="button" disabled={rowBusy} onClick={()=>{setActive(index);setCreating(true);}}>{ar?'إضافة المنتج':'Add product'}</button>
        </>:<button type="button" disabled={rowBusy} onClick={()=>setActive(index)}>{ar?'اختيار منتج':'Choose product'}</button>)}
       </div></td>
      </tr>{expanded&&<tr aria-rowindex={rowNumber+1} id={editorId}><td colSpan={7} className="bg-slate-50 p-3">
       <div className="grid grid-cols-3 gap-2">{reviewFields.map(key=><label key={key} className="text-xs">{label(key)}
        <input aria-label={`${label(key)} ${row.sourceRow}`} className={inputClass} value={row[key]||''} disabled={rowBusy} maxLength={key==='name'?160:128}
         {...(['quantity','unitCost','sellingPrice'].includes(key)
           ? {inputMode:'decimal',...numericInput(value=>edit(index,key,value), {keepEmpty:key!=='quantity'})}
           : {onChange:e=>edit(index,key,e.target.value)})}/></label>)}</div>
       <p className="mt-2 text-xs text-slate-600">{status}</p>
      </td></tr>}</>;
     }}</ReceiptTableScroll>
    {current&&!creating&&<div className="space-y-2 rounded-lg border border-slate-200 p-3"><p>{ar?'مطابقة السطر':'Match row'} {current.sourceRow}</p><ProductSearch {...{api,root,c,lang}} disabled={disabled||busy} onSelect={match}/><button type="button" className={buttonClass} onClick={()=>setActive(null)}>{ar?'إغلاق المطابقة':'Close matching'}</button></div>}

   </>}
   {postStock&&!busy&&canConfirm(rows)&&paymentField}
   <div className="flex items-center gap-2">
    {!rows.length&&<button type="button" className={primaryClass} disabled={busy||disabled} onClick={review} aria-busy={Boolean(preview)}>{preview && <Loader2 aria-hidden="true" className="motion-safe:animate-spin" />}{preview ? (ar?'جارٍ مطابقة الأصناف…':'Matching items…') : (ar?'معاينة الأصناف':'Preview items')}</button>}
    {!preview&&canConfirm(rows)&&<button type="button" className={primaryClass} disabled={busy||disabled||adding.size>0||(postStock&&missingSupplier)} onClick={confirmImport}>{postStock?(ar?'تأكيد الاستيراد وإضافة المخزون':'Confirm import and receive stock'):(ar?'تأكيد الاستيراد':'Confirm import')}</button>}
    {!preview&&(groups.issues.length>0||groups.duplicates.length>0)&&<button type="button" className={buttonClass} disabled={busy||disabled||adding.size>0} onClick={check}>{ar?'إعادة التحقق':'Recheck rows'}</button>}
    <button data-action="cancel" type="button" className={buttonClass} disabled={busy||disabled||adding.size>0} onClick={reset}>{ar?'إلغاء الاستيراد':'Cancel import'}</button>
   </div>
   </div>}
  </Modal>}
  {completed&&<Modal {...{c,lang}} returnFocus={trigger.current} close={()=>setCompleted(null)} title={ar?'تم الاستيراد بنجاح':'Import complete'} description={ar?'الكميات التالية في مسودة الاستلام. تُضاف إلى المخزون عند تأكيد الاستلام.':'These quantities are in the receipt draft. Confirm receipt to add them to stock.'}>
   <ul className="max-h-64 divide-y divide-slate-200 overflow-y-auto">{completed.map(row=><li key={row.sourceRow} className="flex justify-between gap-4 py-2 text-sm"><span>{row.product.name}</span><bdi className="font-semibold tabular-nums">{formatQuantity(row.quantity)} {c(row.product.unit)}</bdi></li>)}</ul>
   <button type="button" className={primaryClass} onClick={()=>setCompleted(null)}>{ar?'تم':'Done'}</button>
  </Modal>}
  {creating&&current&&<ProductForm {...{api,c,lang}} cost path={`${root}/products`} initialName={current.name||''} initialSku={current.sku||''} initialPurchasePrice={decimal(current.unitCost)} initialSellingPrice={decimal(current.sellingPrice)} initialBarcodes={current.barcode||''} initialUnit={unitCode(current.unit)} draftScope={`receipt-import:${current.sku||current.name||current.sourceRow}`} close={()=>{setCreating(false);setActive(null);}} done={(saved,product)=>{setCreating(false);if(saved&&product)run(()=>receiveCreated(current,product,active));setActive(null);}}/>}
 </div>;
}
