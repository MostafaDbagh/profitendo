import {act,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {LanguageProvider} from '../../context/LanguageContext';
import {installNumericInputGuard} from '../../lib/numericInput';
import CountSheet,{validCount} from './CountSheet';

jest.mock('react-router-dom',()=>({useNavigate:()=>()=>{}}),{virtual:true});
jest.mock('../ui/dialog',()=>({}));
global.IS_REACT_ACT_ENVIRONMENT=true;

test('leaves quantities blank, preserves explicit zero and keeps the first snapshot across pages',async()=>{
  const host=document.createElement('div'),root=createRoot(host);
  document.body.appendChild(host);
  const removeGuard=installNumericInputGuard();
  let entered;
  const generatedSku='PRD-4CCC28E3-9C78-441B-9D2A-2FBE79E24974';
  const api=jest.fn(async path=>{
    const page=Number(new URL(path,'http://localhost').searchParams.get('page'));
    return {page,total:2,pageSize:1,items:[{productId:'p'+page,sku:page===1?generatedSku:'PRD-012',name:'Tea',unit:'KG',
      expected:'4',snapshotToken:'token-'+api.mock.calls.length}]};
  });
  function Editor(){
    const [rows,setRows]=useState([]);
    entered=rows;
    return <CountSheet {...{api,rows,setRows}} root="/businesses/b" location={{id:'shop'}} c={key=>key} lang="ar"/>;
  }
  const input=()=>host.querySelector('input[inputmode="decimal"]');
  const fill=value=>act(()=>{
    expect(input().dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,data:value}))).toBe(true);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input(),value);
    input().dispatchEvent(new Event('input',{bubbles:true}));
  });
  const click=async name=>act(async()=>{[...host.querySelectorAll('button')].find(b=>b.textContent===name).click();});
  try{
    await act(async()=>root.render(<LanguageProvider><Editor/></LanguageProvider>));
    expect(api.mock.calls[0][0]).toContain('/businesses/b/workflows/count-products?locationId=shop');
    expect(input().value).toBe('');
    expect(validCount(entered)).toBe(false);
    expect(input().dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,data:'-١'}))).toBe(false);
    fill('٠');
    expect(validCount(entered)).toBe(true);
    expect(entered[0].sku).toBe(generatedSku);
    expect(host.innerHTML).not.toContain(generatedSku);
    const review=host.querySelector('input[type="checkbox"]');
    await act(async()=>review.click());
    expect(input().value).toBe('0');
    expect(host.innerHTML).not.toContain(generatedSku);
    await act(async()=>review.click());
    await click('next');
    expect(input().value).toBe('');
    expect(host.textContent).toContain('PRD-012');
    expect(input().getAttribute('aria-label')).toContain('PRD-012');
    fill('1.12345');
    expect(validCount(entered)).toBe(false);
    fill('');
    await click('previous');
    expect(input().value).toBe('0');
    fill('٢٫٥');
    expect(entered).toEqual([expect.objectContaining({productId:'p1',quantity:'2.5',snapshotToken:'token-1'})]);
    expect(validCount(Array(101).fill(entered[0]))).toBe(false);
  }finally{removeGuard();act(()=>root.unmount());host.remove();}
});
