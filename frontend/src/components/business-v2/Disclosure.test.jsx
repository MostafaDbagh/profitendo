import React, {act} from 'react';
import {createRoot} from 'react-dom/client';
import {LanguageProvider} from '../../context/LanguageContext';
import {OptionalFields} from './Disclosure';
import {LocalDraftNotice,DraftNotifications} from '../../lib/localDraft';
import TableTools from './TableTools';
global.IS_REACT_ACT_ENVIRONMENT=true;
let host,root;
beforeEach(()=>{window.history.replaceState({},'', '/workspace');localStorage.setItem('profitlens_lang','en');host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();jest.restoreAllMocks();});
function render(node){act(()=>root.render(<LanguageProvider>{node}</LanguageProvider>));}
const rows=[<tr key="a"><td>Milk</td><td>Active</td><td><button>Edit</button></td></tr>,<tr key="b"><td>Bread</td><td>Inactive</td><td><button>Edit</button></td></tr>];
function table(props={}){return <TableTools headers={['name','status','actions']} c={key=>key} render={items=><table><tbody>{items}</tbody></table>} {...props}>{rows}</TableTools>;}
function change(el,value){act(()=>{el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));});}
function toolbar(){
 const toggle=host.querySelector('button[aria-expanded]');
 return {toggle,row:toggle.parentElement,get panel(){return document.getElementById(toggle.getAttribute('aria-controls'));}};
}
test('empty optional fields collapse, restored values reveal them, invalid fields reopen them',()=>{
 render(<OptionalFields><input required/></OptionalFields>);const details=host.querySelector('details');expect(details.open).toBe(false);
 render(<OptionalFields hasValue><input required/></OptionalFields>);expect(details.open).toBe(true);
 details.open=false;act(()=>host.querySelector('input').dispatchEvent(new Event('invalid',{bubbles:false})));expect(details.open).toBe(true);
});
test('draft notifications are outside the form, last five seconds and do not repeat on edits',()=>{
 jest.useFakeTimers();
 try {
  const draft={key:'purchase',status:'idle',online:true,restored:false,discard:jest.fn()};
  const show=(changes={},busy=false)=>render(<DraftNotifications><form><LocalDraftNotice draft={{...draft,...changes}} lang="en" busy={busy}/></form></DraftNotifications>);
  const notice=()=>host.querySelector('[data-testid="local-draft-notice"]');
  show();expect(notice()).toBeNull();
  const restored={status:'saved',restored:true};
  show(restored);expect(notice().textContent).toContain('restored');
  expect(host.querySelector('form').textContent).toBe('');
  act(()=>jest.advanceTimersByTime(4000));show(restored,true);
  expect(notice().querySelector('button').disabled).toBe(true);
  act(()=>jest.advanceTimersByTime(999));expect(notice()).not.toBeNull();
  act(()=>jest.advanceTimersByTime(1));expect(notice()).toBeNull();
  show(restored);expect(notice()).toBeNull();
  show({status:'error'});expect(notice().querySelector('[role=alert]').textContent).toContain('could not be saved');
  act(()=>notice().querySelector('button').click());expect(draft.discard).toHaveBeenCalledTimes(1);
  act(()=>notice().querySelector('[aria-label="Dismiss notification"]').click());expect(notice()).toBeNull();
  show({online:false});expect(notice().textContent).toContain('offline');
  show();expect(notice()).toBeNull();
 } finally {jest.useRealTimers();}
});
test('inline draft confirmations leave warnings in the notification overlay',()=>{
 const draft={key:'sale',status:'saved',online:true,restored:false,discard:jest.fn()};
 const show=(patch={})=>render(<DraftNotifications><section><LocalDraftNotice draft={{...draft,...patch}} lang="en" inlineSaved/></section></DraftNotifications>);
 show();
 expect(host.querySelector('section [role=status]').textContent).toContain('Draft saved');
 act(()=>host.querySelector('section button').click());
 expect(draft.discard).toHaveBeenCalledTimes(1);
 for(const patch of [{online:false},{restored:true},{status:'conflict'}]){
  show(patch);
  expect(host.querySelector('section').textContent).toBe('');
  expect(host.querySelector('[data-testid=local-draft-notice]')).not.toBeNull();
 }
});
test.each(['en','ar'])('search, options, and export share one row in logical order (%s)',async lang=>{
 localStorage.setItem('profitlens_lang',lang);
 render(table());
 const controls=toolbar(),{toggle,row}=controls;
 const button=row.querySelector('button[aria-label*="CSV"]');
 expect(row.children).toHaveLength(3);
 const input=row.children[0].querySelector('input');
 expect(input).not.toBeNull();
 expect(input.form.lastElementChild.getAttribute('aria-label')).toBe(lang==='ar'?'بحث':'Search');
 expect(input.hasAttribute('aria-autocomplete')).toBe(false);
 expect(row.children[1]).toBe(toggle);
 expect(row.children[2].contains(button)).toBe(true);
 expect(row.dir).toBe(lang==='ar'?'rtl':'ltr');
 expect(controls.panel).toBeNull();
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 act(()=>toggle.click());
 expect(controls.panel).not.toBeNull();
 expect(controls.panel.dir).toBe(row.dir);
 expect(toggle.getAttribute('aria-expanded')).toBe('true');
 expect(row.children).toHaveLength(3);
 expect(host.contains(controls.panel)).toBe(false);
 expect(controls.panel.contains(button)).toBe(false);
 act(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
 expect(toggle.getAttribute('aria-expanded')).toBe('false');
 await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
 expect(document.activeElement).toBe(toggle);
});
test('table column filter still filters rows and identifies active filters when collapsed',()=>{
 render(table());const controls=toolbar(),{toggle}=controls;act(()=>toggle.click());
 change(controls.panel.querySelector('select'),'1');change(controls.panel.querySelectorAll('select')[1],'Inactive');
 act(()=>toggle.click());
 expect(host.querySelectorAll('tbody tr').length).toBe(1);expect(host.querySelector('tbody').textContent).toContain('Bread');
 expect(toggle.getAttribute('aria-label')).toContain('Filtered');expect(controls.panel).toBeNull();
 act(()=>toggle.click());
 expect(controls.panel.querySelectorAll('select')[1].value).toBe('Inactive');
 change(controls.panel.querySelectorAll('select')[1],'');expect(host.querySelectorAll('tbody tr').length).toBe(2);
});
test('clearing table search restores matching rows, keeps the column filter and returns focus',()=>{
 render(table());const controls=toolbar();act(()=>controls.toggle.click());
 change(controls.panel.querySelector('select'),'1');change(controls.panel.querySelectorAll('select')[1],'Inactive');
 act(()=>controls.toggle.click());
 const input=host.querySelector('input');act(()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Milk');input.dispatchEvent(new Event('input',{bubbles:true}));});
 expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
 act(()=>input.form.querySelector('button[type="submit"]').click());
 expect(host.querySelectorAll('tbody tr')).toHaveLength(0);
 act(()=>host.querySelector('button[aria-label="Clear search"]').click());
 expect(host.querySelectorAll('tbody tr')).toHaveLength(1);expect(host.querySelector('tbody').textContent).toContain('Bread');expect(document.activeElement).toBe(input);
 expect(host.querySelector('[role="status"]').textContent).toContain('1 of 2');
 act(()=>[...host.querySelectorAll('button')].find(b=>b.textContent==='Clear column filter').click());expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
});
test('a custom search and report export replace the defaults in the same toolbar',()=>{
 const exportReport=jest.fn();
 render(table({searchContent:<input aria-label="Product search"/>,searchActions:<button onClick={exportReport}>Export report</button>,
  filters:<select aria-label="Status"><option>All</option></select>,filtersActive:true}));
 const controls=toolbar(),{toggle,row}=controls;
 expect(row.querySelectorAll('input')).toHaveLength(1);
 expect(host.querySelector('input[aria-label="Product search"]')).not.toBeNull();
 expect(row.querySelectorAll('button')).toHaveLength(2);
 expect(toggle.getAttribute('aria-label')).toContain('Filtered');
 expect(controls.panel).toBeNull();
 act(()=>toggle.click());
 expect(controls.panel.querySelectorAll('select')).toHaveLength(1);
 act(()=>row.children[2].querySelector('button').click());
 expect(exportReport).toHaveBeenCalledTimes(1);
});
