import { useState } from 'react';
import { Feedback, LoadingState } from '../business-v2/UI';
import { useResource } from '../business-v2/useBusinessApi';
import { SaleDetail } from '../sales-v2/Sales';
import DocumentDetail from '../operations-v2/DocumentDetail';
import TransferDetail from '../transfers-v2/TransferDetail';
import AdjustmentDetail from '../completion-v2/AdjustmentDetail';
import Card from '../loyalty/Card';

// Use the original detail views and their normal, permission-checked GETs.
// References are display labels and need not uniquely identify a document.
export default function MovementSource({row,context,api,c,lang,close,onChanged,onPinStatus}) {
  const root='/businesses/'+context.business.id;
  const {sourceId:id,type}=row;
  const sale=type==='SALE';
  const transfer=type.startsWith('TRANSFER_');
  const path=sale?root+'/sales':root+'/workflows/adjustments';
  const selfLoading=transfer||type==='PURCHASE'||type==='LOYALTY_GIFT';
  const {data,error,reload}=useResource(api,selfLoading?null:path+'/'+id);
  const [updated,setUpdated]=useState(null);
  const common={context,api,c,lang,close};
  if(type==='PURCHASE')return <DocumentDetail {...common} id={id} onChanged={onChanged}/>;
  if(transfer)return <TransferDetail {...common} id={id} readOnly/>;
  if(type==='LOYALTY_GIFT')return <Card {...{api,c,lang}} path={root+'/sales/loyalty'} id={row.customerId} history/>;
  if(error)return <Feedback error={error} c={c} retry={reload}/>;
  if(!data)return <LoadingState>{c('loading')}</LoadingState>;
  if(sale)return <SaleDetail {...common} path={path} doc={updated||data} onPinStatus={onPinStatus}
    onDateSaved={doc=>{setUpdated(doc);onChanged();}}/>;
  return <AdjustmentDetail {...common} doc={data}/>;
}
