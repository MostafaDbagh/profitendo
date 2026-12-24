import {renderToStaticMarkup} from 'react-dom/server';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import PlanCatalogue, {PlanFeatures} from './PlanCatalogue';

function render(plans,lang='en') {
  const root=document.createElement('div');
  root.innerHTML=renderToStaticMarkup(<PlanFeatures plan={plans[0]} plans={plans} lang={lang} limits={false}/>);
  return root;
}

it('keeps the eight Starter locks when higher-tier notes change',()=>{
  const plans=['STARTER','GROWTH','PRO'].map(tier=>({tier}));
  expect(render(plans).querySelectorAll('[aria-label] [role=listitem]')).toHaveLength(8);
  plans[2].cardFeatures=[];
  expect(render(plans).querySelectorAll('[aria-label] [role=listitem]')).toHaveLength(8);
  expect(render(plans.slice(0,1)).querySelector('[aria-label]')).toBeNull();
});

it.each([['ar','حركة المادة'],['en','Product movement']])('lists product movement once per plan in %s', (lang,label)=>{
  const plans=['STARTER','GROWTH','PRO'].map(tier=>({tier}));
  const starter=render(plans,lang);
  expect(starter.querySelector('[role=list]').textContent).not.toContain(label);
  expect(starter.querySelector('[aria-label]').textContent.split(label)).toHaveLength(2);
  for(const plan of plans.slice(1))expect(render([plan],lang).textContent.split(label)).toHaveLength(2);
});

it.each(['en','ar'])('keeps %s notes separate from fixed access and escapes markup',lang=>{
  const extra={en:'<img src=x>',ar:'ملاحظة'};
  const premium={en:'Daily email reports',ar:'تقارير يومية عبر البريد الإلكتروني'};
  const plans=[
    {tier:'STARTER',cardFeatures:[extra,premium]},
    {tier:'PRO',cardFeatures:[]},
  ];
  const root=render(plans,lang);
  const included=root.querySelector('[role=list]');
  expect(included.textContent).not.toContain(extra[lang]);
  expect(included.textContent).not.toContain(premium[lang]);
  expect(root.querySelector('[aria-label]').textContent).toContain(premium[lang]);
  expect(root.textContent).toContain(extra[lang]);
  expect(root.querySelector('img')).toBeNull();
  expect(render([plans[1]],lang).textContent).toContain(premium[lang]);
});

const monthly={tier:'STARTER',currency:'USD',interval:'MONTH',priceMinor:999,maxShops:1,maxMembers:2};
const yearly={...monthly,interval:'YEAR',priceMinor:9900,maxShops:3};

it('switches prices, limits and actions independently on each card',()=>{
  global.IS_REACT_ACT_ENVIRONMENT=true;
  const host=document.createElement('div');
  const root=createRoot(host);
  const plans=[yearly,monthly,{...monthly,tier:'PRO',priceMinor:4999},{...yearly,tier:'PRO',priceMinor:39900}];
  const prices=()=>Array.from(host.querySelectorAll('bdi'),node=>node.textContent);
  try {
    act(()=>root.render(<PlanCatalogue plans={plans} lang="en" action={plan=><button>{plan.interval}</button>}/>));
    expect(prices()).toEqual(['$9.99','$49.99']);
    act(()=>host.querySelector('input[value="YEAR"]').click());
    expect(prices()).toEqual(['$99.00','$49.99']);
    expect(host.querySelectorAll('button')[1].textContent).toBe('MONTH');
    act(()=>host.querySelectorAll('input[value="YEAR"]')[1].click());
    expect(prices()).toEqual(['$99.00','$399.00']);
    expect(host.textContent).toContain('Up to 3 branches');
    expect(host.querySelector('button').textContent).toBe('YEAR');
  } finally {
    act(()=>root.unmount());
  }
});

it('shows a yearly-only catalogue without a switch',()=>{
  const html=renderToStaticMarkup(<PlanCatalogue plans={[yearly]} lang="ar"/>);
  expect(html).toContain('$99.00');
  expect(html).toContain('سنويًا');
  expect(html).not.toContain('type="radio"');
});
