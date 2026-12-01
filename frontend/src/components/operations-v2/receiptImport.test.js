import {readCsvGrid,detectMapping,mappedRows,inspectRows,canApply,readyLines} from './receiptImport';
const product={id:'p',sku:'001',name:'Milk',unit:'LITRE',active:true,purchasePrice:'3'};
test('103 columns use supported fields and ignore every extra column',()=>{
 const headers=['اسم المنتج','الكمية','رمز الصنف',...Array.from({length:100},(_,i)=>`Extra ${i}`)];
 const grid=readCsvGrid(headers.join(',')+'\n'+['Milk','٢','001',...Array(100).fill('anything')].join(','));
 const mapping=detectMapping(grid[0]);expect(mapping.filter(Boolean)).toEqual(['name','quantity','sku']);
 expect(mappedRows(grid,mapping,true)[0]).toMatchObject({name:'Milk',quantity:'٢',sku:'001'});
});
test.each([',',';','\t'])('reads delimiter %j and quoted values',sep=>{
 const grid=readCsvGrid(`SKU${sep}Product name${sep}Qty\n001${sep}"Milk, fresh"${sep}1.25`);
 expect(mappedRows(grid,detectMapping(grid[0]),false)[0]).toMatchObject({name:'Milk, fresh',quantity:'1.25',sku:'001'});
});
test('preserves multi-line fields, escaped quotes, trailing empties and leading zeros',()=>{
 const source='\uFEFFsku;name;qty;cost\r\n0007;"Tea; ""mint""\r\ncold";2;\r\n;;;\r\n0008;"";1;';
 expect(readCsvGrid(source)).toEqual([
  ['sku','name','qty','cost'],['0007','Tea; "mint"\r\ncold','2',''],['0008','','1','']
 ]);
});
test.each(['a,b\n12"3,4','a,b\n"12"x,4','a,b\n"12,4'])('rejects malformed quoting in %s',source=>{
 expect(()=>readCsvGrid(source)).toThrow('CSV');
});
test('requires quantity and identity mappings, rejects duplicate destinations',()=>{
 expect(()=>mappedRows([['a','b'],['1','2']],['sku','sku'],true)).toThrow('MAPPING');
 expect(()=>mappedRows([['a'],['1']],['quantity'],true)).toThrow('MAPPING');
});
test('unknown fields are not included and cost fields cannot bypass permission',()=>{
 expect(()=>mappedRows([['a','b','c'],['001','1','2']],['sku','quantity','unitCost'],false)).toThrow('MAPPING');
});
test('matches exact SKU, normalizes Arabic decimals and confirms only ready rows',async()=>{
 const api=jest.fn().mockResolvedValue({product});
 const rows=await inspectRows([{sku:'001',quantity:'٢٫٥',unit:'لتر',unitCost:'٩٠'}],api,'/businesses/b',[],true);
 expect(rows[0]).toMatchObject({status:'READY',quantity:'2.5',unitCost:'90'});expect(canApply(rows)).toBe(true);expect(readyLines(rows)[0].productId).toBe('p');
});
test('missing and ambiguous names block confirmation; no writes',async()=>{
 const api=jest.fn().mockResolvedValue({items:[product,{...product,id:'q'}],total:2,pageSize:25});
 const rows=await inspectRows([{name:'Milk',quantity:'1'}],api,'/businesses/b',[],false);
 expect(rows[0].status).toBe('AMBIGUOUS');expect(canApply(rows)).toBe(false);expect(api.mock.calls.every(call=>call.length===1)).toBe(true);
});
test('duplicate matches, wrong units and existing draft conflicts remain visible',async()=>{
 const api=jest.fn().mockResolvedValue({product});
 const rows=await inspectRows([{sku:'001',quantity:'1'},{sku:'001',quantity:'2'},{sku:'001',quantity:'1',unit:'BOX'}],api,'/businesses/b',[],false);
 expect(rows.map(r=>r.status)).toEqual(['READY','DUPLICATE','UNIT']);
 const conflict=await inspectRows([{sku:'001',quantity:'2'}],api,'/businesses/b',[{productId:'p',quantity:'1'}],false);expect(conflict[0].status).toBe('CONFLICT');
});
test('excluded rows do not lookup or import; repeated existing lines are skipped',async()=>{
 const api=jest.fn().mockResolvedValue({product});
 const rows=await inspectRows([{sku:'x',skip:true},{sku:'001',quantity:'1.0000',unitCost:'3'}],api,'/businesses/b',[{productId:'p',quantity:'1',unitCost:'3.0000'}],true);
 expect(rows.map(r=>r.status)).toEqual(['SKIPPED','EXISTS']);expect(readyLines(rows)).toEqual([]);expect(api).toHaveBeenCalledTimes(1);
});
test('manual matches are fetched again and inactive products rejected',async()=>{
 const api=jest.fn().mockResolvedValue({...product,active:false});
 const rows=await inspectRows([{product,sku:'001',quantity:'1'}],api,'/businesses/b',[],true);
 expect(api).toHaveBeenCalledWith('/businesses/b/products/p');expect(rows[0].status).toBe('MISSING');
});

test('keeps the first item in a headerless file larger than 1 MB',()=>{
 const grid=readCsvGrid('001,2,'+'x'.repeat(1000001));
 expect(mappedRows(grid,['sku','quantity',''],false,false)).toEqual([{sku:'001',quantity:'2',sourceRow:1,skip:false}]);
});

test('a thousand CSV rows use three catalogue requests and keep the first matching source row',async()=>{
 const rows=Array.from({length:1000},(_,i)=>({name:'Item '+i,quantity:'2',sourceRow:i+2}));
 rows[999].name=rows[0].name;
 const api=jest.fn(async(path,{body:{keys}})=>{
  expect(path).toBe('/b/products/import-matches');
  expect(keys.length).toBeLessThanOrEqual(400);
  return {matches:keys.map(({value})=>({product:{...product,id:value}}))};
 });
 const checked=await inspectRows(rows,api,'/b',[],true);
 expect(api).toHaveBeenCalledTimes(3);
 expect(checked.filter(r=>r.status==='READY')).toHaveLength(999);
 expect(checked[999]).toMatchObject({sourceRow:1001,status:'DUPLICATE'});
});

test('a failed batch stays retryable and never becomes a missing or ready product',async()=>{
 const rows=Array.from({length:401},(_,i)=>({name:'item '+i,quantity:'1'}));
 const api=jest.fn().mockRejectedValueOnce(Error('NETWORK_ERROR')).mockResolvedValueOnce({matches:[{product}]});
 const checked=await inspectRows(rows,api,'/b',[],true);
 expect(checked.slice(0,400).every(r=>r.status==='LOOKUP')).toBe(true);
 expect(checked[400].status).toBe('READY');expect(canApply(checked)).toBe(false);
});

test('limits simultaneous lookups and keeps duplicate ownership in CSV order when batches finish out of order',async()=>{
 const rows=Array.from({length:2001},(_,i)=>({sku:'SKU-'+i,quantity:'1'}));
 const pending=[];
 const api=jest.fn((path,{body:{keys}})=>new Promise(resolve=>{
  pending.push(()=>resolve({matches:keys.map(({value})=>({product:{...product,id:value==='SKU-800'?'SKU-0':value}}))}));
 }));
 const partial=jest.fn();
 const review=inspectRows(rows,api,'/b',[],true,undefined,partial);
 expect(pending).toHaveLength(4);
 pending[2]();await new Promise(resolve=>setTimeout(resolve,0));
 expect(pending).toHaveLength(5);expect(partial).not.toHaveBeenCalled();
 pending[0]();await new Promise(resolve=>setTimeout(resolve,0));
 expect(partial.mock.calls[0][0]).toHaveLength(400);
 expect(pending).toHaveLength(6);
 for(const i of [5,4,3,1])pending[i]();
 const matched=await review;
 expect(matched[0].status).toBe('READY');
 expect(matched[800].status).toBe('DUPLICATE');
 expect(matched.filter(row=>row.status==='READY')).toHaveLength(2000);
});

test('keeps long Unicode match requests within the body limit',async()=>{
 const rows=Array.from({length:450},(_,i)=>({name:'茶'.repeat(154)+i,quantity:'1'}));
 const api=jest.fn(async(path,{body})=>{
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(102400);
  return {matches:body.keys.map(()=>({product:null}))};
 });
 const checked=await inspectRows(rows,api,'/b',[],false);
 expect(api.mock.calls.length).toBeGreaterThan(2);expect(checked.every(r=>r.status==='MISSING')).toBe(true);
});
test('an older catalogue still resolves the larger batch',async()=>{
 const rows=Array.from({length:220},(_,i)=>({sku:'Item-'+i,quantity:'1'}));
 const api=jest.fn(async(path,{body:{keys}})=>{
  if(keys.length>100)throw Error('VALIDATION_ERROR');
  return {matches:keys.map(({value})=>({product:{...product,id:value}}))};
 });
 expect((await inspectRows(rows,api,'/b',[],false)).every(row=>row.status==='READY')).toBe(true);
 expect(api).toHaveBeenCalledTimes(4);
});
