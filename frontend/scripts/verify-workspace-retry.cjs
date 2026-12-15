// Run against a B2B production build. All browser requests are handled locally.
const {chromium} = require('../../backend-node/node_modules/playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const build = path.resolve(__dirname, '../build');
const origin = 'http://localhost:3100';

async function verify(browser, lang, width) {
  const page = await browser.newPage({viewport:{width,height:900}, serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(value => localStorage.setItem('profitlens_lang',value),lang);
  let failure, sessionChecks;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const resource = url.pathname;
    if (url.origin === origin && ['/auth-v2','/business-v2'].includes(resource)) {
      return route.fulfill({path:path.join(build,'app.html')});
    }
    if (url.origin === origin && resource.startsWith('/static/')) {
      return route.fulfill({path:path.join(build,resource)});
    }
    if (!resource.startsWith('/api/')) return route.abort();
    const headers = {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true'};
    if (resource === '/api/auth/me') sessionChecks++;
    if (failure === 'offline') return route.abort('connectionfailed');
    if (resource === failure) return route.fulfill({headers,status:503,json:{error:{code:'SERVER_UNAVAILABLE'}}});
    if (resource === '/api/auth/me') return route.fulfill({headers,json:{stage:'authenticated',user:{platformRole:'USER'}}});
    if (resource === '/api/businesses') return route.fulfill({headers,json:[{id:'shop',name:'Test shop'}]});
    if (resource === '/api/auth/config') return route.fulfill({headers,json:{}});
    return route.abort();
  });
  for (failure of ['/api/auth/me','/api/businesses','/api/businesses/shop','offline']) {
    sessionChecks = 0;
    await page.goto(origin+'/business-v2');
    const alert = page.getByRole('alert').filter({hasText:lang==='ar'?'تعذّر فتح مساحة العمل':'Couldn’t open your workspace'});
    const retry = alert.getByRole('button',{name:lang==='ar'?'إعادة المحاولة':'Try again'});
    if (width >= 1024) await retry.press('Enter');
    else await retry.click();
    await page.locator('#v2-password').waitFor();
    assert.equal(page.url(),origin+'/auth-v2');
    assert.equal(await page.locator('#v2-email').isVisible(),true);
    assert.equal(await page.locator('html').getAttribute('dir'),lang==='ar'?'rtl':'ltr');
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(sessionChecks,1,'Retry should open the form without resuming the broken workspace');
  }
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS',lang,width,'session, business list, business details and offline recovery');
}

(async()=>{
  const browser = await chromium.launch({channel:'chrome'});
  try {
    for (const lang of ['ar','en']) for (const width of [320,390,768,1024,1440]) await verify(browser,lang,width);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
