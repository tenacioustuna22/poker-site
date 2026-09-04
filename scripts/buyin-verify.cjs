// Typing the buy-in. The one money-touching change in this batch, so the
// check goes past the UI: the chips on the felt and the row in the ledger
// must both say exactly what was typed.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (path, body) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }).then((r) => r.json());

const get = (path, token) =>
  fetch(`${API}/api${path}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());

async function waitFor(page, selector, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

// Select-all then type: a triple-click and Backspace only ate the decimal
// point, and everything after was typed into $2,000 instead of $20.00.
const type = async (page, value) => {
  await page.focus('.modal__amountInput');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.type(value);
};

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 30000 });
  const auth = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!auth.token) throw new Error('login failed — run ui-verify first');

  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1600, height: 900 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), auth.token);
  await page.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
  await waitFor(page, '.oval');

  // Start from an empty seat.
  if (await page.$('.seat--me')) {
    await page.evaluate(() => [...document.querySelectorAll('.tbl__mini')].find((b) => /Leave table/.test(b.textContent))?.click());
    await sleep(1200);
    if (await page.$('.modal .act--brass')) {
      await page.evaluate(() => document.querySelector('.modal .act--brass').click());
      await sleep(1500);
    }
    await page.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, '.oval');
  }
  await waitFor(page, '.seat__take', 8000);

  const before = (await get('/users/me', auth.token)).user;
  console.log(`   balance before: ${before.token_balance}`);

  await page.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(page, '.modal__amountInput', 6000);

  const editable = await page.evaluate(() => {
    const el = document.querySelector('.modal__amountInput');
    return el && !el.readOnly && !el.disabled;
  });
  check('the amount is a field you can type in', editable, 'still read-only');

  // Below the minimum: it warns, and settles into range rather than sending it.
  const min = await page.evaluate(() => document.querySelector('.modal__range span').textContent.trim());
  await type(page, '0.05');
  await sleep(250);
  const warned = await page.evaluate(() => Boolean(document.querySelector('.modal__warn')));
  check('typing below the minimum warns', warned, 'no warning shown');
  await page.evaluate(() => document.querySelector('.modal__amountInput').blur());
  await sleep(300);
  const settled = await page.evaluate(() => document.querySelector('.modal__amountInput').value);
  check('and settles to the minimum on blur', settled === min.replace(/[^0-9.]/g, ''), `min is ${min}, field says ${settled}`);

  // The real point: an amount the whole-dollar slider could never express.
  await type(page, '24.50');
  await sleep(250);
  // The slider steps in whole dollars, so its thumb lands on the nearest one;
  // the field keeps the cents, and the field is what gets submitted.
  const sliderTracks = await page.evaluate(() => Number(document.querySelector('.modal__slider').value));
  check('the slider follows to within its step', Math.abs(sliderTracks - 2450) <= 100, `slider reads ${sliderTracks}`);
  const kept = await page.evaluate(() => document.querySelector('.modal__amountInput').value);
  check('and the cents survive the coarse slider', kept === '24.50', `field says "${kept}"`);
  await page.screenshot({ path: 'screenshots/buyin-typed.png' });

  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 10000);
  await sleep(900);

  const stack = await page.evaluate(() => document.querySelector('.seat--me .seat__stack').textContent.trim());
  check('the seat holds exactly what was typed', stack.startsWith('24.50'), `seat shows "${stack}"`);

  const after = (await get('/users/me', auth.token)).user;
  const moved = (Number(before.token_balance) - Number(after.token_balance)).toFixed(2);
  check('the wallet moved by exactly that', moved === '24.50', `moved ${moved}`);

  const tx = await get('/users/me/transactions', auth.token);
  const row = (Array.isArray(tx) ? tx : tx.transactions ?? [])[0];
  check('and the ledger records it as a buy-in', row?.type === 'buy_in' && Number(row.amount).toFixed(2) === '-24.50',
    `top row: ${JSON.stringify(row)}`);

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
