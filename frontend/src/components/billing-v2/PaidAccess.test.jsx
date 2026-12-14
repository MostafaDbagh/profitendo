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
