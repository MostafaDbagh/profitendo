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

async function render(lang,details,pending=null) {
  const api=jest.fn(async()=>({paymentDetails:details,pending,items:[],total:0,pageSize:25}));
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

it('keeps confirmation unavailable until the platform configures a payment method',async()=>{
  await render('en',{revision:0,SHAM_CASH:'',BANK_TRANSFER:'',CASH:'',PAYPAL:''});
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
