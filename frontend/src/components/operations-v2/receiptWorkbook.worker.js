/* eslint-env worker */
import Excel from 'exceljs';
self.onmessage=async({data})=>{
 try{
  // Bound declared expansion before the XLSX reader inflates the archive.
  const bytes=new Uint8Array(data),view=new DataView(data);let expanded=0,entries=0;
  for(let i=0;i+46<=bytes.length;i++)if(view.getUint32(i,true)===0x02014b50){
   expanded+=view.getUint32(i+24,true);entries++;
   const length=view.getUint16(i+28,true),name=new TextDecoder().decode(bytes.slice(i+46,i+46+length));
   if(expanded>100_000_000||entries>200||/vbaProject|externalLinks|embeddings/i.test(name))throw Error('WORKBOOK');
  }
  if(!entries)throw Error('WORKBOOK');
  const workbook=new Excel.Workbook();await workbook.xlsx.load(data);
  if(!workbook.worksheets.length||workbook.worksheets.length>10)throw Error('WORKBOOK');
  const sheets=workbook.worksheets.map(sheet=>{
   if(sheet.model.merges.length)throw Error('WORKBOOK');
   const grid=[];
   let width=0;
   sheet.eachRow(sourceRow=>{
    const row=[];
    sourceRow.eachCell((cell,column)=>{
     const value=cell.value;
     if(typeof value==='string')row[column-1]=value;
     else if(typeof value==='number'&&Number.isFinite(value))row[column-1]=cell.text;
     else if(typeof value==='boolean')row[column-1]=String(value);
     else throw Error('FORMULA');
    });
    if(row.some(v=>v.trim())){grid.push(row);width=Math.max(width,row.length);}
   });
   if(grid.length)grid[0]=Array.from({length:width},(_,i)=>grid[0][i]??'');
   if(!grid.length)throw Error('WORKBOOK');return {name:sheet.name,grid};
  });
  self.postMessage({sheets});
 }catch(error){self.postMessage({error:error.message==='FORMULA'?'FORMULA':'WORKBOOK'});}
};
