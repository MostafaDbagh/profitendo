import type { Tx } from '../auth/service.js';
import type { ImportMatchKey } from './contracts.js';

type Candidate={id:string;sku:string;name:string;active:boolean;barcodes:{value:string}[]};

export async function importCandidates(tx:Tx,businessId:string,keys:ImportMatchKey[]){
 const values=(kind:ImportMatchKey['kind'])=>keys.filter(key=>key.kind===kind).map(key=>key.value);
 const codes=values('barcode');
 return tx.product.findMany({where:{businessId,OR:[
  {id:{in:values('id')}},
  {sku:{in:[...values('sku'),...codes].map(code=>code.toUpperCase())}},
  {active:true,name:{in:values('name'),mode:'insensitive'}},
  {barcodes:{some:{value:{in:codes}}}},
 ]},include:{barcodes:true}});
}

export class ReceiptMatchIndex {
 private entries=new Map<string,Set<string>>();
 constructor(rows:Candidate[]){for(const row of rows)this.add(row);}
 add(row:Candidate){
  const keys=['id:'+row.id,'sku:'+row.sku,...row.barcodes.map(b=>'barcode:'+b.value)];
  if(row.active)keys.push('name:'+row.name.toLowerCase());
  for(const key of keys){
   const ids=this.entries.get(key);
   if(ids)ids.add(row.id);else this.entries.set(key,new Set([row.id]));
  }
 }
 find({kind,value}:ImportMatchKey){
  if(kind==='barcode')return new Set([...(this.entries.get('barcode:'+value)??[]),...(this.entries.get('sku:'+value.toUpperCase())??[])]);
  const normalized=kind==='sku'?value.toUpperCase():kind==='name'?value.toLowerCase():value;
  return this.entries.get(kind+':'+normalized)??new Set<string>();
 }
}
