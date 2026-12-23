import {feedbackCopy} from './feedbackCopy';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import Settings from './Settings';
import {LanguageProvider} from '../../context/LanguageContext';
jest.mock('@/lib/utils',()=>jest.requireActual('../../lib/utils'),{virtual:true});
jest.mock('../operations-v2/ProductSearch',()=>()=>null);
jest.mock('./FifoSettings',()=>({__esModule:true,default:()=> <section data-testid="fifo-settings">FIFO review</section>}));
jest.mock('./OwnerPin',()=>({OwnerPinUnlock:()=>null}));
jest.mock('./BusinessBackup',()=>({__esModule:true,default:()=>null}));
jest.mock('./DangerZone',()=>({__esModule:true,default:()=>null}));
jest.mock('./SettingsSelect',()=>({__esModule:true,default:({label,id,children,...props})=><label>{label}<select id={id} {...props}>{children}</select></label>}));
jest.mock('../ui/dialog',()=>({Dialog:({children})=><div role="dialog">{children}</div>,DialogContent:({children})=><div>{children}</div>,DialogTitle:({children})=><h2>{children}</h2>,DialogDescription:({children})=><p>{children}</p>}));
global.IS_REACT_ACT_ENVIRONMENT=true;
global.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
let host,root,api;
const business={id:'business',name:'Test shop',revision:2,countryCode:'AE',baseCurrency:'AED',timezone:'Asia/Dubai',salesTaxRate:'5',dateFormat:'dmy',numberFormat:'western'};
beforeEach(()=>{host=document.createElement('div');document.body.append(host);root=createRoot(host);api=jest.fn(async(path,{body})=>({...business,...body,revision:3}));});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(lang='en',props={},permissions={}){localStorage.setItem('profitlens_lang',lang);await act(async()=>root.render(<LanguageProvider><Settings context={{role:'OWNER',business,permissions:{'business.edit':true,'migration.manage':true,...permissions}}} {...{api,lang}} c={key=>key} reload={()=>{}} onName={()=>{}} {...props}/></LanguageProvider>));}
for(const lang of ['en','ar'])test(`business settings come first and accounting stays collapsed (${lang})`,async()=>{
 await render(lang);const form=host.querySelector('form'),fifo=host.querySelector('[data-testid="fifo-settings"]');
 expect(form.compareDocumentPosition(fifo)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();expect(fifo.closest('details').open).toBe(false);
 act(()=>fifo.closest('details').querySelector('summary').click());expect(api).not.toHaveBeenCalled();
 await act(async()=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledTimes(1);expect(api.mock.calls[0][1].body).toMatchObject({revision:2,baseCurrency:'AED',salesTaxRate:'5'});
 expect(api.mock.calls[0][1].body).not.toHaveProperty('timezone');
 expect(host.querySelector('#business-timezone')).not.toBeNull();
});
test('new businesses see their suggested local timezone during setup',async()=>{
 const context={business:{...business,timezone:'UTC',countryCode:'SY',baseCurrency:'SYP'},permissions:{'business.edit':true}};
 const complete=jest.fn();
 await render('ar',{context,initialSetup:true,onSetupComplete:complete});
 expect(host.querySelector('#business-timezone')).not.toBeNull();
 expect(host.querySelector('[data-testid="fifo-settings"]')).toBeNull();
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api.mock.calls[0][1].body.timezone).toBe('Asia/Damascus');
 expect(complete).toHaveBeenCalledTimes(1);
});
test('read-only access disables the settings form and hides unavailable accounting setup',async()=>{
 await render('en',{}, {'business.edit':false,'migration.manage':false});
 expect(host.querySelector('fieldset').disabled).toBe(true);
 expect(host.querySelector('[data-testid="fifo-settings"]')).toBeNull();
});
test('a failed initial setup save preserves the selected country and the existing timezone',async()=>{
 await render('en',{initialSetup:true,onSetupComplete:()=>{}});
 api.mockRejectedValueOnce(Error('NETWORK_ERROR'));await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(host.querySelector('[role="alert"]').textContent).toContain(feedbackCopy.ar.NETWORK_ERROR);
 expect(host.querySelector('#business-country').value).toBe('AE');
 expect(api.mock.calls[0][1].body).not.toHaveProperty('timezone');
});

test('only a business administrator can save the cashier price setting',async()=>{
 const reload=jest.fn();
 await render('en',{reload});
 const control=host.querySelector('#cashier-price-changes');
 expect(control.getAttribute('aria-checked')).toBe('false');
 act(()=>control.click());
 expect(control.getAttribute('aria-checked')).toBe('true');
 expect(api).not.toHaveBeenCalled();
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 expect(api).toHaveBeenCalledWith('/businesses/business',expect.objectContaining({method:'PATCH',body:expect.objectContaining({allowCashierPriceChanges:true,revision:2})}));
 expect(reload).toHaveBeenCalled();
 await render('ar',{}, {'business.edit':false,'migration.manage':false});
 expect(host.querySelector('#cashier-price-changes')).toBeNull();
});
test('opening stock costs stay hidden while the owner PIN is locked',async()=>{
 await render('en',{pinLocked:true});
 expect(host.querySelector('[data-testid="fifo-settings"]')).toBeNull();
 await render('en',{pinLocked:false});
 expect(host.querySelector('[data-testid="fifo-settings"]')).not.toBeNull();
});
test('settings preserve prices by locking currency after financial activity',async()=>{
 await render('en',{context:{business:{...business,currencyLockedAt:'2026-12-15'},permissions:{'business.edit':true}}});
 expect(host.querySelector('#business-currency').disabled).toBe(true);
 expect(host.textContent).toContain('CURRENCY_LOCKED');
});

test.each([false,true])('selecting a city updates the correct clock on save (locked %s)',async timezoneLocked=>{
 const reload=jest.fn();
 await render('en',{reload,context:{business:{...business,timezoneLocked,timezone:'UTC'},permissions:{'business.edit':true}}});
 act(()=>host.querySelector('#business-timezone').click());
 const city=[...document.querySelectorAll('li button')].find(el=>el.textContent==='Dubai');
 act(()=>city.click());
 expect(api).not.toHaveBeenCalled();
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const body=api.mock.calls[0][1].body;
 expect(body[timezoneLocked?'reportingTimezone':'timezone']).toBe('Asia/Dubai');
 expect(body[timezoneLocked?'timezone':'reportingTimezone']).toBeUndefined();
 expect(reload).toHaveBeenCalled();
});

test.each(['en','ar'])('keeps closed reports on their saved clock while other settings stay editable (%s)', async lang=>{
 const context={role:'OWNER',business:{...business,timezone:'UTC',timezoneLocked:true,reportingTimezone:'Asia/Dubai',
    booksClosedThrough:'2026-11-30'}, permissions:{'business.edit':true}};
 await render(lang,{context});
 expect(host.querySelector('#business-timezone').disabled).toBe(true);
 expect(host.querySelector('fieldset').disabled).toBe(false);
 expect(host.textContent).toContain(lang==='ar'?'فترات محاسبية مقفلة':'accounting periods are closed');
 await act(async()=>host.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 const {body}=api.mock.calls[0][1];
 expect(body).not.toHaveProperty('timezone');
 expect(body).not.toHaveProperty('reportingTimezone');
});
