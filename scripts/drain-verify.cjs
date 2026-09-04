// The restart that voided a hand while telling the table its chips were safe.
//
// Run against a backend started with a short budget, e.g.
//   DRAIN_MS=6000 node src/index.js
// Seats two players, leaves a hand running, triggers the real graceful
// shutdown, and reads what the felt actually tells them.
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

async function waitFor(page, selector, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function sit(page, seatIdx, who) {
  await page.bringToFront();
  await waitFor(page, '.seat__take, .seat--me');
  if (await page.$('.seat--me')) { console.log(`${who} already seated`); return; }
  await page.evaluate((i) => document.querySelectorAll('.seat')[i].querySelector('.seat__take').click(), seatIdx);
  await waitFor(page, '.modal .act--brass', 6000);
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 8000);
  console.log(`${who} seated`);
}

const notice = (page) =>
  page.evaluate(() => document.querySelector('.tbl__toast--notice')?.textContent?.trim() ?? null);

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 30000 });
  const authA = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const authB = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!authA.token || !authB.token) throw new Error('logins failed — run ui-verify first');

  const open = async (token) => {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport({ width: 1600, height: 900 });
    await page.goto(APP, { waitUntil: 'domcontentloaded' });
    await page.evaluate((t) => sessionStorage.setItem('token', t), token);
    await page.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, '.oval');
    return page;
  };

  const a = await open(authA.token);
  const b = await open(authB.token);
  await sit(a, 0, 'Alice');
  await sit(b, 4, 'Bob');

  // A hand must be live, and nobody acts: it has to outlive the budget.
  let running = false;
  for (let i = 0; i < 50 && !running; i++) {
    await sleep(400);
    running = await a.evaluate(() => Boolean(document.querySelector('.tbl__myCards .pcard')));
  }
  check('a hand is live before the restart', running, 'no hand ever started');

  const before = await notice(a);
  console.log(`   notice before the restart: ${before === null ? '(none)' : `"${before}"`}`);

  await post('/dev/drain');
  await sleep(1200);

  const during = await notice(a);
  console.log(`   during drain: "${during}"`);
  check('the drain notice warns the hand can be voided', Boolean(during) && /voided/i.test(during), `saw "${during}"`);
  check('the drain notice counts a deadline down', Boolean(during) && /\d:\d\d/.test(during), `saw "${during}"`);
  check('it no longer promises the hand will finish', Boolean(during) && !/after this hand/i.test(during), `saw "${during}"`);
  await a.screenshot({ path: 'screenshots/drain-countdown.png' });

  const first = during;
  await sleep(2500);
  const later = await notice(a);
  check('the countdown is actually ticking', later !== first, `stuck on "${later}"`);
  console.log(`   2.5s later: "${later}"`);

  // Past the budget, the hand is given up on and the table is told.
  for (let i = 0; i < 40; i++) {
    const n = await notice(a);
    if (n && /was voided/i.test(n)) break;
    await sleep(400);
  }
  const after = await notice(a);
  console.log(`   after the budget: "${after}"`);
  check('the table is told the hand was voided', Boolean(after) && /was voided/i.test(after), `saw "${after}"`);
  check('and told nothing was lost', Boolean(after) && /nothing was lost/i.test(after), `saw "${after}"`);
  await a.screenshot({ path: 'screenshots/drain-voided.png' });

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
