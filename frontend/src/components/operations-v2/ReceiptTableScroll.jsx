import {Fragment,useCallback,useLayoutEffect,useRef,useState} from 'react';
import {defaultRangeExtractor,useVirtualizer} from '@tanstack/react-virtual';

function Spacer({height,columns}){
 if(height<=0)return null;
 return <tbody aria-hidden="true"><tr><td colSpan={columns} className="border-0 p-0" style={{height}}/></tr></tbody>;
}

export default function ReceiptTableScroll({ar,indices,headings,filter,editing,children}){
 const viewport=useRef(null);
 const [limit,setLimit]=useState(0);
 const [position,setPosition]=useState(0);
 const [focusedRow,setFocusedRow]=useState(null);
 const focusedPosition=focusedRow===null?-1:indices.indexOf(focusedRow);
 const editorPosition=editing===null?-1:indices.indexOf(editing);
 const getItemKey=useCallback(i=>indices[i],[indices]);
 // Keep the focused control mounted even when the user scrolls away from it.
 const rangeExtractor=useCallback(range=>{
  const items=defaultRangeExtractor(range);
  if(focusedPosition>=0&&!items.includes(focusedPosition))items.push(focusedPosition);
  return items.sort((a,b)=>a-b);
 },[focusedPosition]);
 const virtualizer=useVirtualizer({
  count:indices.length,getScrollElement:()=>viewport.current,getItemKey,rangeExtractor,
  estimateSize:()=>49,overscan:8,useFlushSync:false,
 });
 const items=virtualizer.getVirtualItems();
 useLayoutEffect(()=>{
  if(editing===null)return;
  const node=viewport.current;
  const row=node.querySelector(`tbody[data-row="${editing}"]`);
  if(!row)return;
  // Reveal the inline editor within the table, keeping its toggle in view.
  const bounds=node.getBoundingClientRect(),details=row.getBoundingClientRect();
  const headerHeight=row.parentElement.tHead.offsetHeight;
  const overflow=Math.min(details.bottom-bounds.bottom,details.top-bounds.top-headerHeight);
  if(overflow>0)node.scrollTop+=overflow;
 },[editing]);
 const previousFilter=useRef(filter);
 useLayoutEffect(()=>{
  if(previousFilter.current===filter)return;
  previousFilter.current=filter;
  if(focusedPosition>=0)virtualizer.scrollToIndex(focusedPosition,{align:'auto'});
  else viewport.current.scrollTop=0;
 },[filter,focusedPosition,virtualizer]);
 useLayoutEffect(()=>{
  const node=viewport.current;
  function measure(){
   setLimit(Math.max(0,node.scrollWidth-node.clientWidth));
   setPosition(Math.abs(node.scrollLeft));
  }
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(measure);
  observer.observe(node);
  observer.observe(node.firstElementChild);
  return ()=>observer.disconnect();
 },[ar]);
 return <div className="min-w-0 space-y-2" dir={ar?'rtl':'ltr'}>
  {limit>0&&<label className="flex flex-wrap items-center gap-x-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-sm text-slate-700">
   <span>{ar?'مرّر أفقياً لعرض الأعمدة':'Scroll horizontally to view columns'}</span>
   <input type="range" min="0" max={limit} value={Math.min(position,limit)} className="h-8 min-w-24 flex-1 cursor-pointer accent-emerald-600"
    onChange={event=>{const value=Number(event.target.value);viewport.current.scrollLeft=ar?-value:value;setPosition(value);}}/>
  </label>}
  <div ref={viewport} tabIndex={0} role="region" aria-label={ar?'جدول مراجعة الأصناف':'Item review table'}
   className="max-h-[48vh] overflow-auto rounded-lg border border-slate-200 focus-visible:ring-2 focus-visible:ring-emerald-700"
   onScroll={event=>setPosition(Math.abs(event.currentTarget.scrollLeft))}
   onFocusCapture={event=>{const row=event.target.closest('tbody[data-row]');setFocusedRow(row?Number(row.dataset.row):null);}}
   onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget))setFocusedRow(null);}}>
   <table aria-rowcount={1+indices.length+Number(editorPosition>=0)} className="w-full min-w-[800px] text-start text-sm">
    <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600"><tr aria-rowindex={1}>
     {headings.map(title=><th key={title} scope="col" className="px-3 py-2 text-start font-semibold">{title}</th>)}
    </tr></thead>
    {items.map((item,i)=><Fragment key={item.key}>
     <Spacer columns={headings.length} height={item.start-(items[i-1]?.end??0)}/>
     <tbody ref={virtualizer.measureElement} data-index={item.index} data-row={item.key}>
      {children(item.key,item.index+2+Number(editorPosition>=0&&editorPosition<item.index))}
     </tbody>
    </Fragment>)}
    <Spacer columns={headings.length} height={virtualizer.getTotalSize()-(items[items.length-1]?.end??0)}/>
   </table>
  </div>
 </div>;
}
