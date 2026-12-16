import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { LanguageProvider } from '../../context/LanguageContext';
import PaidAccess from './PaidAccess';

jest.mock('react-router-dom', () => ({ useNavigate: () => () => {} }), { virtual: true });
jest.mock('../ui/dialog', () => ({}));
global.IS_REACT_ACT_ENVIRONMENT = true;

const plan = {id:'plan',name:'Starter',nameAr:'البداية',tier:'STARTER',interval:'MONTH',currency:'USD',
  priceMinor:999,revision:2,maxShops:1,maxMembers:2,maxWarehouses:1};
const paymentDetails = {revision:3,SHAM_CASH:'Wallet 01',BANK_TRANSFER:'Bank 02',CASH:'Office 03',PAYPAL:'pay@example.test'};
let root, host;
beforeEach(() => {
  host=document.createElement('div');
  document.body.appendChild(host);
  root=createRoot(host);
});
afterEach(() => {
  act(()=>root.unmount());
  host.remove();
});

async function render(lang,details,pending=null,paymentPreview) {
  const api=jest.fn(async()=>({paymentDetails:details,paymentPreview,pending,items:[],total:0,pageSize:25}));
  await act(async()=>root.render(<LanguageProvider><PaidAccess api={api} businessId="shop"
    lang={lang} billing={{data:{plans:[plan]}}}/></LanguageProvider>));
  if(!pending)act(()=>host.querySelector('button[aria-pressed]').click());
  return api;
}

it.each(['ar','en'])('shows only the selected %s payment destination and submits its revision',async lang=>{
  const api=await render(lang,paymentDetails);
  for(const radio of host.querySelectorAll('input[type=radio]')){
    act(()=>radio.click());
    expect(host.querySelector('[aria-live=polite]').textContent).toContain(paymentDetails[radio.value]);
    for(const key of ['SHAM_CASH','BANK_TRANSFER','CASH','PAYPAL']){
      if(key!==radio.value)expect(host.textContent).not.toContain(paymentDetails[key]);
    }
  }
  const confirm=Array.from(host.querySelectorAll('button')).find(button=>button.textContent===(lang==='ar'?'تأكيد الاشتراك':'Confirm subscription'));
  await act(async()=>confirm.click());
  expect(api).toHaveBeenCalledWith('/billing/businesses/shop/approvals',{method:'POST',
    body:{planId:'plan',planRevision:2,method:'PAYPAL',detailsRevision:3}});
});

it('hides unconfigured methods and selects the first available one',async()=>{
  await render('en',{revision:1,SHAM_CASH:'',BANK_TRANSFER:'Bank 02',CASH:'',PAYPAL:''});
  expect(host.querySelectorAll('input[type=radio]')).toHaveLength(1);
  expect(host.querySelector('input:checked').value).toBe('BANK_TRANSFER');
  expect(host.textContent).toContain('Bank 02');
});

it.each(['ar','en'])('shows confirmation for every method and only submits configured PayPal before setup in %s',async lang=>{
  const labels={SHAM_CASH:'API wallet',BANK_TRANSFER:'API bank',CASH:'API office',PAYPAL:'owner@example.test'};
  const api=await render(lang,{revision:0,SHAM_CASH:'',BANK_TRANSFER:'',CASH:'',PAYPAL:labels.PAYPAL},null,{[lang]:labels});
  const confirm=Array.from(host.querySelectorAll('button')).find(button=>button.textContent===(lang==='ar'?'تأكيد الاشتراك':'Confirm subscription'));
  expect(host.querySelector('input:checked').value).toBe('PAYPAL');
  expect(confirm.disabled).toBe(false);
  const radios=host.querySelectorAll('input[type=radio]');
  expect(radios).toHaveLength(4);
  for(const radio of radios){
    act(()=>radio.click());
    expect(host.querySelector('[aria-live=polite]').textContent).toContain(labels[radio.value]);
    expect(confirm.disabled).toBe(radio.value!=='PAYPAL');
    if(confirm.disabled){
      expect(host.textContent).toContain(lang==='ar'?'بيانات تجريبية':'Sample details');
      act(()=>confirm.click());
    }
  }
  expect(api.mock.calls.some(([,opts])=>['POST','PATCH'].includes(opts?.method))).toBe(false);
  await act(async()=>confirm.click());
  expect(api).toHaveBeenCalledWith('/billing/businesses/shop/approvals',{method:'POST',
    body:{planId:'plan',planRevision:2,method:'PAYPAL',detailsRevision:0}});
});

it('respects an explicit decision to disable all methods',async()=>{
  await render('en',{revision:1,SHAM_CASH:'',BANK_TRANSFER:'',CASH:'',PAYPAL:''});
  expect(host.textContent).not.toContain('Confirm subscription');
  expect(host.textContent).toContain('Payment details are unavailable');
});

it('prioritizes the pending request instructions over platform defaults',async()=>{
  await render('en',paymentDetails,{kind:'SUBSCRIBE',paymentMethod:'PAYPAL',instructions:'Override',plan});
  expect(host.textContent).toContain('Override');
  expect(host.textContent).not.toContain(paymentDetails.PAYPAL);
});

it.each(['en','ar'])('quotes only the difference and submits the reviewed %s upgrade',async lang=>{
  const upgrade={amountMinor:8000,creditMinor:2000,paymentId:'active',endsAt:'2099-01-01T00:00:00Z'};
  const target={...plan,priceMinor:10000,upgrade};
  const api=jest.fn(async()=>({paymentDetails,items:[],total:0,pageSize:25}));
  const show=offer=><LanguageProvider><PaidAccess api={api} lang={lang} businessId="shop"
    billing={{data:{plans:[offer]}}}/></LanguageProvider>;
  await act(async()=>root.render(show(target)));
  expect(host.querySelector('button[aria-pressed]').textContent).toContain('$80.00');
  act(()=>host.querySelector('button[aria-pressed]').click());
  expect(Array.from(host.querySelectorAll('dl dd'),el=>el.textContent)).toEqual(['$100.00','−$20.00','$80.00']);
  const button=()=>Array.from(host.querySelectorAll('button')).find(el=>el.textContent===(lang==='ar'?'طلب الترقية':'Request upgrade'));
  await act(async()=>root.render(show({...target,upgrade:undefined})));
  expect(host.querySelector('input[type=radio]')).toBeNull();
  await act(async()=>root.render(show(target)));
  act(()=>host.querySelector('button[aria-pressed]').click());
  await act(async()=>button().click());
  expect(api).toHaveBeenCalledWith('/billing/businesses/shop/approvals',{method:'POST',body:expect.objectContaining({
    expectedAmountMinor:8000,expectedPaymentId:'active',planId:'plan',
  })});
});

it('hides payment details for an expired pending upgrade',async()=>{
  await render('en',paymentDetails,{kind:'RENEW',plan,paymentMethod:'CASH',
    upgrade:{amountMinor:8000,creditMinor:2000,endsAt:'2000-01-01T00:00:00Z'}});
  expect(host.querySelector('[role=alert]').textContent).toContain('expired');
  expect(host.textContent).not.toContain(paymentDetails.CASH);
});

it.each(['en','ar'])('keeps %s owner checkout cycles independent and submits the selected offer',async lang=>{
  const pro={...plan,id:'pro',tier:'PRO',priceMinor:10000,name:'Pro',nameAr:'الاحترافية'};
  const annual=p=>({...p,id:p.id+'-year',interval:'YEAR',priceMinor:p.priceMinor*10});
  const api=jest.fn(async()=>({paymentDetails,items:[],total:0,pageSize:25}));
  await act(async()=>root.render(<LanguageProvider><PaidAccess api={api} businessId="shop" lang={lang}
    billing={{data:{plans:[annual(plan),plan,pro,annual(pro)]}}}/></LanguageProvider>));
  const cards=host.querySelectorAll('article');
  expect(cards).toHaveLength(2);
  act(()=>cards[1].querySelector('button').click());
  act(()=>host.querySelector('input[value=PAYPAL]').click());
  act(()=>cards[0].querySelector('input[value=YEAR]').click());
  expect(cards[0].textContent).toContain('$99.90');
  expect(cards[0].textContent).not.toContain('$9.99');
  expect(cards[1].textContent).toContain('$100.00');
  expect(cards[1].querySelector('button').getAttribute('aria-pressed')).toBe('true');
  act(()=>cards[1].querySelector('input[value=YEAR]').click());
  expect(cards[1].textContent).toContain('$1,000.00');
  expect(host.querySelector('input[value=PAYPAL]').checked).toBe(true);
  const submit=Array.from(host.querySelectorAll('button')).find(b=>b.textContent===(lang==='ar'?'تأكيد الاشتراك':'Confirm subscription'));
  await act(async()=>submit.click());
  expect(api).toHaveBeenCalledWith('/billing/businesses/shop/approvals',{method:'POST',
    body:{planId:'pro-year',planRevision:2,method:'PAYPAL',detailsRevision:3}});
});

it('reloads stale non-upgrade prices and requires selection again',async()=>{
  const api=jest.fn(async(_,opts)=>{
    if(opts.method==='POST')throw new Error('REVISION_CONFLICT');
    return {paymentDetails,items:[],total:0,pageSize:25};
  });
  const reload=jest.fn();
  await act(async()=>root.render(<LanguageProvider><PaidAccess api={api} lang="en" businessId="shop"
    billing={{data:{plans:[plan]},reload}}/></LanguageProvider>));
  act(()=>host.querySelector('button[aria-pressed]').click());
  await act(async()=>Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Confirm subscription').click());
  expect(reload).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Confirm subscription');
});

it('shows prepaid totals and stops displaying payment instructions when the quote expires',async()=>{
  jest.useFakeTimers();
  try {
    const upgrade={amountMinor:16000,creditMinor:4000,periods:2,endsAt:'2099-01-01T00:00:00Z',
      validUntil:new Date(Date.now()+1000).toISOString()};
    await render('en',paymentDetails,{kind:'RENEW',plan:{...plan,priceMinor:10000},paymentMethod:'CASH',upgrade});
    expect(host.textContent).toContain('Your request is under review');
    expect(Array.from(host.querySelectorAll('dl dd'),el=>el.textContent)).toEqual(['$200.00','−$40.00','$160.00']);
    expect(host.textContent).toContain(paymentDetails.CASH);
    act(()=>jest.advanceTimersByTime(1000));
    expect(host.textContent).not.toContain(paymentDetails.CASH);
    expect(host.textContent).toContain('cancel the request');
  } finally {jest.useRealTimers();}
});

it.each(['ar','en'])('distinguishes the active %s subscription from a selected offer',async lang=>{
  const annual={...plan,id:'annual',interval:'YEAR',priceMinor:9990};
  const pro={...plan,id:'pro',tier:'PRO',name:'Pro',nameAr:'الاحترافية'};
  const api=jest.fn(async()=>({paymentDetails,items:[],total:0,pageSize:25}));
  const label=lang==='ar'?'خطتك الحالية':'Current plan';
  const show=async (current,status,active)=>act(async()=>root.render(
    <LanguageProvider><PaidAccess api={api} businessId="shop" lang={lang}
      billing={{data:{plans:[plan,annual,pro],active,status,subscription:{plan:current,planId:current.id,trialEndsAt:'2027-01-04T00:00:00Z'}}}}/>
    </LanguageProvider>));
  await show(annual,'ACTIVE',true);
  const [starter,other]=host.querySelectorAll('article');
  expect(starter.querySelector('input[value=YEAR]').checked).toBe(true);
  act(()=>other.querySelector('button').click());
  expect(starter.textContent).toContain(label);
  expect(other.textContent).not.toContain(label);
  act(()=>starter.querySelector('input[value=MONTH]').click());
  expect(starter.textContent).not.toContain(label);
  expect(host.textContent).toContain(label);
  await show({id:'trial',name:'Business Trial',nameAr:'تجربة النشاط التجاري'},'TRIAL',true);
  expect(host.textContent).toContain(lang==='ar'?'التجربة نشطة':'Trial active');
  expect(host.textContent).toContain(lang==='ar'?'تجربة النشاط التجاري':'Business Trial');
  expect(host.querySelector('article [aria-current]')).toBeNull();
  await show(plan,'EXPIRED',false);
  expect(host.textContent).not.toContain(label);
});
