import {useLayoutEffect,useRef,useState} from 'react';

export default function ReceiptTableScroll({ar,children}){
 const viewport=useRef(null);
 const [limit,setLimit]=useState(0);
 const [position,setPosition]=useState(0);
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
  <div ref={viewport} tabIndex={0} role="region" aria-label={ar?'جدول مراجعة الأصناف':'Item review table'} className="max-h-[48vh] overflow-auto rounded-lg border border-slate-200" onScroll={event=>setPosition(Math.abs(event.currentTarget.scrollLeft))}>{children}</div>
 </div>;
}
