import { Building2, Package, PackageCheck, ShoppingCart } from 'lucide-react';
import { useResource } from './useBusinessApi';
function allowed(context,tabs,tab,permissions){return context.role==='OWNER'&&tabs?.includes(tab)&&permissions.every(key=>context.permissions[key]);}
export function useWorkspaceSetup(context,api,visibleTabs){
 const base=`/businesses/${context.business.id}`;
 const shop=allowed(context,visibleTabs,'locations',['locations.manage','locations.view']);
 const product=allowed(context,visibleTabs,'catalogue',['catalogue.create','catalogue.cost','catalogue.view']);
 const sale=allowed(context,visibleTabs,'sales',['sales.create','sales.view']);
 const receive=allowed(context,visibleTabs,'purchases',['receiving.create','purchasing.view']);
 const steps=[
  {id:'shop',tab:'locations',action:'setup',Icon:Building2,allowed:shop},
  {id:'products',tab:'catalogue',action:'setup',Icon:Package,allowed:product},
  {id:'stock',tab:'purchases',action:'new',Icon:PackageCheck,allowed:receive},
  {id:'sale',tab:'sales',action:'setup',Icon:ShoppingCart,allowed:sale},
 ].filter(step=>step.allowed);
 const {data,error,reload}=useResource(api,steps.length?`${base}/setup-status`:null);
 return steps.map((step,index)=>{
  const complete=typeof data?.[step.id]==='boolean'?data[step.id]:null;
  return {...step,number:index+1,complete,error:data&&complete===null?'INVALID_SERVER_RESPONSE':error,retry:reload};
 });
}
