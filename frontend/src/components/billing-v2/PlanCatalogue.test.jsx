import {renderToStaticMarkup} from 'react-dom/server';
import {PlanFeatures} from './PlanCatalogue';

function render(plans,lang='en') {
  const root=document.createElement('div');
  root.innerHTML=renderToStaticMarkup(<PlanFeatures plan={plans[0]} plans={plans} lang={lang} limits={false}/>);
  return root;
}

it('uses the seven default Starter locks until the higher tiers are edited',()=>{
  const plans=['STARTER','GROWTH','PRO'].map(tier=>({tier}));
  expect(render(plans).querySelectorAll('[aria-label] [role=listitem]')).toHaveLength(7);
  plans[2].cardFeatures=[];
  expect(render(plans).querySelectorAll('[aria-label] [role=listitem]')).toHaveLength(2);
  expect(render(plans.slice(0,1)).querySelector('[aria-label]')).toBeNull();
});

it.each(['en','ar'])('keeps the %s lock list distinct and excludes summaries and included features',lang=>{
  const shared={en:'Sales',ar:'مبيعات'};
  const extra={en:'<img src=x>',ar:'تكاليف'};
  const plans=[
    {tier:'STARTER',cardFeatures:[shared]},
    {tier:'GROWTH',cardFeatures:[extra]},
    {tier:'PRO',cardFeatures:[{summary:true,en:'All',ar:'الكل'},extra,shared]},
  ];
  const root=render(plans,lang);
  const locked=root.querySelectorAll('[aria-label] [role=listitem]');
  expect(locked).toHaveLength(1);
  expect(locked[0].textContent).toContain(extra[lang]);
  expect(root.querySelector('img')).toBeNull();
});
