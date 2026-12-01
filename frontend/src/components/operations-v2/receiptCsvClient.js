export function parseCsvFile(file){
 return new Promise((resolve,reject)=>{
  const worker=new Worker(new URL('./receiptCsv.worker.js',import.meta.url));
  const fail=()=>{worker.terminate();reject(Error('CSV'));};
  worker.onerror=fail;
  worker.onmessageerror=fail;
  worker.onmessage=({data})=>{
   worker.terminate();
   if(data.error)reject(Error('CSV'));
   else resolve(data.grid);
  };
  try{worker.postMessage(file);}catch{fail();}
 });
}
