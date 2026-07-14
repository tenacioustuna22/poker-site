// Drives the real sizing panel: open it from Raise, check it starts at the
// minimum, click each preset, and confirm the raise the server actually books
// matches what the button promised.
const puppeteer = require('puppeteer');

const API = 'http://localhost:4000';
const APP = 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (path, body) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function waitFor(page, selector, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

const text = (page, sel) =>
  page.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? null, sel);

const clickText = (page, sel, want) =>
  page.evaluate(
    ([s, w]) => {
      const el = [...document.querySelectorAll(s)].find((x) => x.textContent.trim() === w);
      if (!el) return false;
      el.click();
      return true;
    },
    [sel, want]
  );

async function sit(page, seatIdx, who) {
  await page.bringToFront();
  await waitFor(page, '.seat__take, .seat--me');
  if (await page.$('.seat--me')) {
    console.log(`${who} already seated from an earlier run`);
    return;
  }
  await page.evaluate((i) => document.querySelectorAll('.seat')[i].querySelector('.seat__take').click(), seatIdx);
  await waitFor(page, '.modal .act--brass', 6000);
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 8000);
  console.log(`${who} seated`);
}

// Whoever is on the clock right now.
async function actor(pages) {
  for (const [page, name] of pages) {
    await page.bringToFront();
    if (await page.$('.dock__actions .act--fold')) return [page, name];
  }
  return [null, null];
}

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 30000 });

  const authA = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const authB = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!authA.token || !authB.token) throw new Error('ui_alice/ui_bob logins failed — run ui-verify first');

  const open = async (token, viewport) => {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport(viewport);
    await page.goto(APP, { waitUntil: 'domcontentloaded' });
    await page.evaluate((t) => sessionStorage.setItem('token', t), token);
    await page.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
    await waitFor(page, '.oval');
    return page;
  };

  const a = await open(authA.token, { width: 1600, height: 900 });
  const b = await open(authB.token, { width: 1280, height: 800 });
  await sit(a, 0, 'Alice');
  await sit(b, 4, 'Bob');

  const pages = [[a, 'Alice'], [b, 'Bob']];
  let [live, name] = await actor(pages);
  for (let i = 0; i < 40 && !live; i++) {
    await sleep(400);
    [live, name] = await actor(pages);
  }
  if (!live) throw new Error('nobody ever got the action');
  console.log(`${name} is on the clock`);

  // The blinds are 0.10/0.20 heads-up, so preflop the button owes 0.10 into a
  // 0.30 pot: a pot-sized raise is 0.60, and half pot is the 0.40 minimum.
  await live.bringToFront();
  const raiseLabel = await text(live, '.dock__actions .act--brass');
  check('the dock offers a single Raise button', raiseLabel === 'Raise', `saw "${raiseLabel}"`);

  await live.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
  await waitFor(live, '.sizer', 4000);

  const opened = await text(live, '.sizer__confirm .act--brass');
  check('sizing opens at the minimum raise', opened === 'Raise to 0.40', `saw "${opened}"`);
  const sliderAtLeft = await live.evaluate(() => {
    const s = document.querySelector('.sizer .dock__slider');
    return s.value === s.min;
  });
  check('the slider starts hard left', sliderAtLeft);

  const labels = await live.evaluate(() =>
    [...document.querySelectorAll('.sizer__preset')].map((x) => x.textContent.trim())
  );
  console.log(`  presets offered: ${labels.join('  ')}`);

  // Each preset must move the confirm button to the price it advertises.
  const want = { '3/4 POT': 'Raise to 0.50', 'POT': 'Raise to 0.60' };
  for (const [label, expected] of Object.entries(want)) {
    if (!labels.includes(label)) {
      check(`${label} is offered`, false, 'preset missing');
      continue;
    }
    await clickText(live, '.sizer__preset', label);
    await sleep(150);
    const got = await text(live, '.sizer__confirm .act--brass');
    check(`${label} prices the raise correctly`, got === expected, `expected "${expected}", saw "${got}"`);
  }

  await clickText(live, '.sizer__preset', 'ALL-IN');
  await sleep(150);
  const shove = await text(live, '.sizer__confirm .act--brass');
  console.log(`  ALL-IN -> ${shove}`);

  // Back out, then reopen: the amount must reset to the minimum, not remember
  // the all-in that was just staged.
  await live.evaluate(() => document.querySelector('.sizer__confirm .act--ghost').click());
  await sleep(150);
  await live.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
  await waitFor(live, '.sizer', 4000);
  const reopened = await text(live, '.sizer__confirm .act--brass');
  check('reopening resets to the minimum', reopened === 'Raise to 0.40', `saw "${reopened}"`);

  await sleep(500); // let the panel's fade-in finish, or the shot catches it half-transparent
  await live.screenshot({ path: 'screenshots/bet-sizing-desktop.png' });
  console.log('saved bet-sizing-desktop.png');

  // Now actually fire a pot-sized raise and confirm the felt agrees.
  await clickText(live, '.sizer__preset', 'POT');
  await sleep(150);
  await live.evaluate(() => document.querySelector('.sizer__confirm .act--brass').click());
  await sleep(900);
  const pot = await text(live, '.oval__pot-amount');
  check('a pot-sized raise lands on the felt', pot === '0.80', `pot reads ${pot} (0.20 + 0.60 expected)`);

  // Phone width, opponent's turn to size.
  const [other] = await actor(pages);
  if (other) {
    await other.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await other.bringToFront();
    await sleep(500);
    if (await other.$('.dock__actions .act--brass')) {
      await other.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
      await waitFor(other, '.sizer', 4000);
      await sleep(400);
      await other.screenshot({ path: 'screenshots/bet-sizing-mobile.png' });
      console.log('saved bet-sizing-mobile.png');
    }
  }

  // Leave for real, so the next run starts from empty seats: mid-hand the exit
  // asks first, and the confirm is the one that gives up the chair.
  for (const [p] of pages) {
    for (let i = 0; i < 6; i++) {
      await p.bringToFront();
      if (!(await p.$('.seat--me'))) break;
      await p.evaluate(() => {
        [...document.querySelectorAll('.tbl__mini')].find((x) => x.textContent === 'Leave table')?.click();
      });
      await sleep(400);
      await p.evaluate(() => {
        [...document.querySelectorAll('.modal .act')]
          .find((x) => x.textContent.trim() === 'Go to lobby')
          ?.click();
      });
      await sleep(1200);
    }
  }

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
