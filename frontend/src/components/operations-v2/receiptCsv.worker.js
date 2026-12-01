/* eslint-env worker */
import {readCsvGrid} from './receiptImport';

self.onmessage=async({data:file})=>{
 try{self.postMessage({grid:readCsvGrid(await file.text())});}
 catch{self.postMessage({error:'CSV'});}
};
