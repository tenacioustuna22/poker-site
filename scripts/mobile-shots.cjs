// Captures the phone-sized UI: landing, lobby, a live hand with the action
// dock, the chat sheet, and the admin page. Needs both dev servers up.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (path, body, token) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function waitFor(page, selector, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function phonePage(context, token) {
  const page = await context.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  if (token) await page.evaluate((t) => sessionStorage.setItem('token', t), token);
  return page;
}

async function sit(page, name) {
  await page.bringToFront();
  await waitFor(page, '.seat__take, .seat--me');
  if (await page.evaluate(() => Boolean(document.querySelector('.seat--me')))) {
    console.log(`${name} already seated`);
    return;
  }
  await page.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(page, '.modal .act--brass', 4000);
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 5000);
  console.log(`${name} seated`);
}

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 20000 });

  const anon = await phonePage(await browser.createBrowserContext(), null);
  await anon.bringToFront();
  await sleep(400);
  await anon.screenshot({ path: 'screenshots/mobile-landing.png' });
  console.log('saved mobile-landing.png');
  await anon.close();

  const authA = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const authB = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!authA.token || !authB.token) throw new Error('ui_alice/ui_bob logins failed — run ui-verify first');

  const a = await phonePage(await browser.createBrowserContext(), authA.token);
  await a.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await a.bringToFront();
  await waitFor(a, '.room-row');
  await a.screenshot({ path: 'screenshots/mobile-lobby.png', fullPage: true });
  console.log('saved mobile-lobby.png');

  const b = await (await browser.createBrowserContext()).newPage();
  await b.setViewport({ width: 1280, height: 800 });
  await b.goto(APP, { waitUntil: 'domcontentloaded' });
  await b.evaluate((t) => sessionStorage.setItem('token', t), authB.token);

  await a.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
  await b.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
  await waitFor(a, '.oval');
  await waitFor(b, '.oval');
  await sit(a, 'A (phone)');
  await sit(b, 'B (desktop)');

  // Pass the action to the phone so the shot shows the full dock.
  const deadline = Date.now() + 20000;
  let phoneActs = false;
  while (Date.now() < deadline) {
    await a.bringToFront();
    if (await a.$('.dock__actions')) { phoneActs = true; break; }
    await b.bringToFront();
    if (await b.$('.dock__actions')) {
      await b.evaluate(() => {
        const acts = [...document.querySelectorAll('.dock__actions .act')];
        (acts.find((x) => x.textContent === 'Check') ?? acts.find((x) => x.textContent.startsWith('Call')))?.click();
      });
    }
    await sleep(300);
  }
  await a.bringToFront();
  await sleep(500);
  await a.screenshot({ path: 'screenshots/mobile-table.png' });
  console.log(`saved mobile-table.png (${phoneActs ? 'phone on the action' : 'no turn reached — still saved'})`);

  await a.evaluate(() => document.querySelector('.chat__toggle')?.click());
  await sleep(400);
  await a.screenshot({ path: 'screenshots/mobile-chat.png' });
  console.log('saved mobile-chat.png');
  await a.evaluate(() => document.querySelector('.chat__hide')?.click());

  for (const [p, name] of [[a, 'A'], [b, 'B']]) {
    await p.bringToFront();
    await p.evaluate(() => {
      [...document.querySelectorAll('.tbl__mini')].find((x) => x.textContent === 'Leave table')?.click();
    });
    await sleep(700);
    console.log(`${name} left`);
  }

  await a.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.admin__grid');
  await a.screenshot({ path: 'screenshots/mobile-admin.png' });
  console.log('saved mobile-admin.png');

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
