// The misclick that cost real chips: reaching for Check/Fold as the turn
// arrives, and landing on Call because the button set swapped underneath.
//
// Two independent defences, checked separately:
//   1. The pre-select buttons no longer sit where the live action buttons land.
//   2. A click inside 333ms of the turn arriving does not commit.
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
    body: JSON.stringify(body),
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

async function actor(pages) {
  for (const [page, name] of pages) {
    if (await page.$('.dock__actions .act--fold')) return [page, name];
  }
  return [null, null];
}

const rects = (page, sel) =>
  page.evaluate((s) =>
    [...document.querySelectorAll(s)].map((el) => {
      const r = el.getBoundingClientRect();
      return { label: el.textContent.trim(), x: r.x, y: r.y, w: r.width, h: r.height };
    }), sel);

const overlaps = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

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

  const view = { width: 1600, height: 900 };
  const open = async (token) => {
    const page = await (await browser.createBrowserContext()).newPage();
    await page.setViewport(view);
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

  const pages = [[a, 'Alice'], [b, 'Bob']];
  let [live, name] = await actor(pages);
  for (let i = 0; i < 50 && !live; i++) { await sleep(400); [live, name] = await actor(pages); }
  if (!live) throw new Error('nobody ever got the action');
  const [waiting, waitingName] = pages.find(([p]) => p !== live);
  console.log(`${name} is on the clock; ${waitingName} is waiting\n`);

  // ---- 1. Geometry: the two button sets must not share space ----
  const preRects = await rects(waiting, '.preselect__btn');
  const actRects = await rects(live, '.dock__actions .act');
  check('the waiting player sees pre-select buttons', preRects.length > 0, 'none rendered');
  check('the acting player sees live action buttons', actRects.length > 0, 'none rendered');

  const collisions = [];
  for (const p of preRects) for (const c of actRects) if (overlaps(p, c)) collisions.push(`"${p.label}" over "${c.label}"`);
  check('no pre-select button sits where a live action button lands', collisions.length === 0, collisions.join(', '));
  console.log(`   pre-select x: ${preRects.map((r) => Math.round(r.x)).join(', ')}`);
  console.log(`   live action x: ${actRects.map((r) => Math.round(r.x)).join(', ')}\n`);

  await waiting.screenshot({ path: 'screenshots/misclick-preselect.png' });
  await live.screenshot({ path: 'screenshots/misclick-actions.png' });

  // ---- 1b. Same test on a phone, where the buttons span the full width and
  // the separation has to be vertical instead of horizontal ----
  const phone = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
  await waiting.setViewport(phone);
  await live.setViewport(phone);
  await sleep(600);
  const preM = await rects(waiting, '.preselect__btn');
  const actM = await rects(live, '.dock__actions .act');
  const clashM = [];
  for (const p of preM) for (const c of actM) if (overlaps(p, c)) clashM.push(`"${p.label}" over "${c.label}"`);
  check('on a phone too, the two sets stay clear of each other', preM.length > 0 && actM.length > 0 && clashM.length === 0, clashM.join(', ') || 'buttons missing');
  const spill = await waiting.evaluate(() => {
    const g = document.querySelector('.preselect');
    const last = [...document.querySelectorAll('.preselect__btn')].pop();
    return { over: g.scrollWidth > g.clientWidth + 1, right: Math.round(last.getBoundingClientRect().right), vw: window.innerWidth };
  });
  check('the pre-select pills fit the phone width', !spill.over && spill.right <= spill.vw, `last pill ends at ${spill.right} of ${spill.vw}`);
  console.log(`   phone pre-select y: ${preM.map((r) => Math.round(r.y)).join(', ')}`);
  console.log(`   phone live action y: ${actM.map((r) => Math.round(r.y)).join(', ')}
`);
  await waiting.screenshot({ path: 'screenshots/misclick-preselect-phone.png' });
  await waiting.setViewport(view);
  await live.setViewport(view);
  await sleep(500);

  // ---- 2. The shield: a click the instant the turn lands must not commit ----
  await waiting.evaluate(() => {
    window.__mis = { clicked: false };
    const tick = () => {
      const btn = document.querySelector('.dock__actions .act--fold');
      if (btn) { window.__mis.clicked = true; btn.click(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  // Pass the turn: the actor calls or checks, never folds (heads-up a fold
  // ends the hand and the turn never arrives).
  await live.bringToFront();
  const passed = await live.evaluate(() => {
    const btn = [...document.querySelectorAll('.dock__actions .act--flat')]
      .find((x) => /^(Call|Check)/.test(x.textContent.trim()));
    if (!btn) return null;
    btn.click();
    return btn.textContent.trim();
  });
  check('the actor could pass the turn', Boolean(passed), 'no Call/Check button found');
  console.log(`   ${name} clicked "${passed}"`);

  await sleep(1200);
  const fired = await waiting.evaluate(() => window.__mis.clicked);
  const stillMyTurn = await waiting.$('.dock__actions .act--fold');
  check('a click landed the instant the buttons appeared', fired, 'the racing click never fired');
  check('that instant click did NOT commit an action', Boolean(stillMyTurn), `${waitingName} acted on a stray click`);

  // ---- 3. Control: past the shield, the buttons still work ----
  if (stillMyTurn) {
    await waiting.bringToFront();
    await waiting.evaluate(() => document.querySelector('.dock__actions .act--fold').click());
    await sleep(1000);
    const gone = !(await waiting.$('.dock__actions .act--fold'));
    check('a deliberate click after the shield still acts', gone, 'the button stopped working entirely');
  }

  await waiting.screenshot({ path: 'screenshots/misclick-after.png' });
  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
