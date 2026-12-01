export const importFields=['sku','barcode','name','unit','quantity','unitCost','sellingPrice','invoice','supplier'];
export const fieldLabels={ar:['رمز الصنف','الباركود','اسم المنتج','الوحدة الأساسية','الكمية','تكلفة الوحدة','سعر البيع','رقم الفاتورة','المورد'],en:['SKU','Barcode','Product name','Base unit','Quantity','Unit cost','Selling price','Invoice number','Supplier']};
const normalize=value=>String(value??'').normalize('NFKC').replace(/[\u200e\u200f\u061c\ufeff\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآ]/g,'ا').trim().toLowerCase().replace(/[\s_\-/]+/g,'');
const aliases={invoice:['invoice','invoice number','invoice no','رقم الفاتورة','رقم فاتورة المورد'],supplier:['supplier','supplier name','vendor','المورد','اسم المورد'],sku:['sku','code','item code','product code','رمز الصنف','رمز المنتج','كود الصنف'],barcode:['barcode','باركود','الباركود'],name:['name','product','product name','item name','اسم المنتج','اسم الصنف','الصنف'],unit:['unit','uom','base unit','الوحدة','الوحدة الأساسية','وحدة القياس'],quantity:['quantity','qty','الكمية','كمية'],unitCost:['unit_cost','unit cost','cost','purchase price','تكلفة الوحدة','تكلفة الشراء','سعر الشراء','التكلفة'],sellingPrice:['selling price','sale price','سعر البيع']};
const headerFields=new Map(importFields.flatMap(key=>aliases[key].map(alias=>[normalize(alias),key])));
export const detectMapping=headers=>headers.map(header=>headerFields.get(normalize(header))||'');
export function readCsvGrid(text){
 const source=text.replace(/^\uFEFF/,'');
 const endOfLine=source.search(/[\r\n]/);
 const first=endOfLine===-1?source:source.slice(0,endOfLine);let quoted=false;const counts={',':0,';':0,'\t':0};
 for(let i=0;i<first.length;i++){if(first[i]==='"')quoted=!quoted;else if(!quoted&&first[i] in counts)counts[first[i]]++;}
 const delimiter=Object.keys(counts).sort((a,b)=>counts[b]-counts[a])[0];
 const boundary=new RegExp('["\r\n'+delimiter+']','g');
 const rows=[];let row=[],start=0;
 while(start<=source.length){
  let end,cell;
  if(source[start]==='"'){
   let quote=source.indexOf('"',start+1),escaped=false;
   while(quote!==-1&&source[quote+1]==='"'){
    escaped=true;quote=source.indexOf('"',quote+2);
   }
   if(quote===-1)throw Error('CSV');
   cell=source.slice(start+1,quote);
   if(escaped)cell=cell.replace(/""/g,'"');
   end=quote+1;
   if(end<source.length&&source[end]!==delimiter&&source[end]!=='\r'&&source[end]!=='\n')throw Error('CSV');
  }else{
   boundary.lastIndex=start;
   end=boundary.test(source)?boundary.lastIndex-1:source.length;
   if(source[end]==='"')throw Error('CSV');
   cell=source.slice(start,end);
  }
  row.push(cell);
  if(source[end]!==delimiter){
   if(row.some(value=>value.trim()))rows.push(row);
   row=[];
  }
  start=end+(source[end]==='\r'&&source[end+1]==='\n'?2:1);
 }
 if(!rows.length)throw Error('CSV');
 // Include columns first encountered in a later, wider row in the mapping UI.
 const width=rows.reduce((max,row)=>Math.max(max,row.length),0);
 while(rows[0].length<width)rows[0].push('');
 return rows;
}
export function mappedRows(grid,mapping,cost,hasHeaders=true){
 const keys=mapping.filter(Boolean);
 if(new Set(keys).size!==keys.length||!keys.includes('quantity')||!keys.some(k=>['sku','barcode','name'].includes(k))||(!cost&&keys.some(k=>['unitCost','sellingPrice'].includes(k))))throw Error('MAPPING');
 const columns=mapping.map((key,index)=>({key,index})).filter(column=>column.key);
 return grid.slice(hasHeaders?1:0).map((values,index)=>{
  const row={sourceRow:index+(hasHeaders?2:1),skip:false};
  for(const column of columns)row[column.key]=String(values[column.index]??'').trim();
  return row;
 });
}
export function decimal(value){return String(value??'').trim().replace(/[٠-٩۰-۹]/g,c=>String(c.charCodeAt(0)-(c<='٩'?0x660:0x6f0))).replace(/٫/g,'.');}
export function rowIssue(row,cost){
 if(!row.sku?.trim()&&!row.barcode?.trim()&&!row.name?.trim())return 'IDENTIFIER';
 if(!/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(decimal(row.quantity))||Number(decimal(row.quantity))<=0)return 'QUANTITY';
 if(cost&&['unitCost','sellingPrice'].some(key=>row[key]&&!/^(0|[1-9]\d{0,13})(\.\d{1,4})?$/.test(decimal(row[key]))))return 'COST';
 return '';
}
export const unitCode=value=>({قطعة:'PIECE',علبة:'BOX',كرتون:'CARTON',كيلوغرام:'KG',غرام:'GRAM',لتر:'LITRE',متر:'METRE'})[value]||String(value||'PIECE').toUpperCase();
const same=(a,b)=>decimal(a).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')===decimal(b).replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
export async function matchRow(row,api,root){
 const linkedId=row.product?.id||row.product?.product?.id;
 if(linkedId){const {product}=await api(`${root}/products/${linkedId}`);return product;}
 // Strong identifiers take precedence; never silently fall back to a similar name.
 if(row.sku||row.barcode){
  const value=row.sku||row.barcode;
  try{const {product}=await api(`${root}/products/barcode?value=${encodeURIComponent(value)}`);
   if(!row.sku||product.sku?.toUpperCase()===row.sku.toUpperCase())return product;
  }catch(error){if(error.message==='PRODUCT_NOT_FOUND'||error.message==='PRODUCT_INACTIVE')return null;if(error.message!=='PRODUCT_CODE_AMBIGUOUS')throw error;if(!row.sku)throw Error('AMBIGUOUS');}
 }
 const term=row.sku||row.name; if(!term)throw Error('AMBIGUOUS');
 const found=[];
 for(let page=1;page<=25;page++){
  const data=await api(`${root}/products?state=active&page=${page}&search=${encodeURIComponent(term)}`);
  found.push(...data.items.filter(p=>row.sku?p.sku?.toUpperCase()===row.sku.toUpperCase():p.name?.normalize('NFKC').trim().toLowerCase()===row.name.normalize('NFKC').trim().toLowerCase()));
  if(found.length>1)throw Error('AMBIGUOUS');
  if(!data.items.length||page*data.pageSize>=data.total)return found[0]||null;
 }
 throw Error('AMBIGUOUS');
}
function lookupKey(row){
 const id=row.product?.id||row.product?.product?.id;
 if(id)return {kind:'id',value:id};
 if(row.sku)return {kind:'sku',value:row.sku.toUpperCase()};
 if(row.barcode)return {kind:'barcode',value:row.barcode};
 return {kind:'name',value:row.name.trim().toLowerCase()};
}

// Apply duplicate rules in file order, independently of network completion order.
export function classifyMatches(rows,existing,cost){
 const seen=new Set(),priorById=new Map(existing.map(line=>[line.productId,line]));
 return rows.map(row=>{
  if(row.skip||!row.product)return row;
  const missingCost=row.status==='COST'&&!rowIssue(row,cost)&&(!row.unit||unitCode(row.unit)===row.product.unit);
  if(!missingCost&&!['MATCHED','READY','EXISTS','CONFLICT','DUPLICATE'].includes(row.status))return row;
  const product=row.product,quantity=decimal(row.quantity),unitCost=cost?decimal(row.unitCost||product.purchasePrice||''):'';
  const prior=priorById.get(product.id);
  let status;
  if(seen.has(product.id))status='DUPLICATE';
  else if(prior)status=same(prior.quantity,quantity)&&(!cost||same(prior.unitCost,unitCost))?'EXISTS':'CONFLICT';
  else status=cost&&!unitCost?'COST':'READY';
  seen.add(product.id);
  return {...row,sku:row.sku||product.sku,name:row.name||product.name,unit:row.unit||product.unit,quantity,unitCost,status};
 });
}

// Leave room for the JSON envelope in the API's 100 KiB body limit.
export function receiptBatches(entries,maxItems,payload){
 const batches=[];let batch=[],bytes=0;
 for(const entry of entries){
  const size=JSON.stringify(payload(entry)).length*3+1;
  if(batch.length&&(batch.length===maxItems||bytes+size>90000)){batches.push(batch);batch=[];bytes=0;}
  batch.push(entry);bytes+=size;
 }
 if(batch.length)batches.push(batch);
 return batches;
}

export async function inspectRows(rows,api,root,existing,cost,onProgress,onPartial){
 const result=new Array(rows.length),unique=new Map();
 let checked=0;
 rows.forEach((row,index)=>{
  const issue=row.skip?'SKIPPED':rowIssue(row,cost);
  if(issue){result[index]={...row,status:issue};checked++;return;}
  const key=lookupKey(row),token=JSON.stringify(key);
  if(!unique.has(token))unique.set(token,{key,row,indices:[]});
  unique.get(token).indices.push(index);
 });
 onProgress?.(checked);
 function resolve(entry,match){
  for(const index of entry.indices){
   const row=rows[index],product=match.product;
   const status=match.error?'LOOKUP':match.ambiguous?'AMBIGUOUS':!product||product.active===false?'MISSING':
    row.unit&&unitCode(row.unit)!==product.unit?'UNIT':'MATCHED';
   result[index]={...row,product:product||row.product||null,status};
  }
  checked+=entry.indices.length;
  onProgress?.(checked);
 }
 const entries=[...unique.values()];
 if(entries.length<=8){
  await Promise.all(entries.map(async entry=>{
   try{resolve(entry,{product:await matchRow(entry.row,api,root)});}
   catch(e){resolve(entry,e.message==='AMBIGUOUS'?{ambiguous:true}:{error:true});}
  }));
 }else{
  const valid=[];
  for(const entry of entries){
   if(entry.key.value.length>160)resolve(entry,{error:true});
   else valid.push(entry);
  }
  const batches=receiptBatches(valid,400,entry=>entry.key);
  async function lookup(batch){
   let matches;
   try{
    const response=await api(`${root}/products/import-matches`,{method:'POST',body:{keys:batch.map(entry=>entry.key)}});
    if(Array.isArray(response.matches)&&response.matches.length===batch.length)matches=response.matches;
   }catch(error){
    // Older API instances accept up to 100 keys during a rolling deployment.
    if(error.message==='VALIDATION_ERROR'&&batch.length>100){
     for(let i=0;i<batch.length;i+=100)await lookup(batch.slice(i,i+100));
     return;
    }
   }
   batch.forEach((entry,i)=>resolve(entry,matches?.[i]||{error:true}));
  }
  let next=0,prefix=0,lastPaint=-Infinity;
  async function matchBatches(){
   while(next<batches.length){
    const batch=batches[next++];
    await lookup(batch);
    // Only publish a contiguous prefix. Earlier CSV rows own duplicate matches.
    if(onPartial&&checked<rows.length&&result[prefix]&&performance.now()-lastPaint>=150){
     while(prefix<rows.length&&result[prefix])prefix++;
     onPartial(classifyMatches(result.slice(0,prefix),existing,cost),checked);
     lastPaint=performance.now();
    }
   }
  }
  await Promise.all(Array.from({length:Math.min(4,batches.length)},matchBatches));
 }
 return classifyMatches(result,existing,cost);
}
export const readyLines=rows=>rows.filter(row=>!row.skip&&row.status==='READY').map(row=>({productId:row.product.id,sku:row.product.sku,name:row.product.name,unit:row.product.unit,quantity:row.quantity,unitCost:row.unitCost}));
export const canApply=rows=>rows.some(row=>!row.skip)&&rows.every(row=>row.skip||['READY','EXISTS'].includes(row.status));
