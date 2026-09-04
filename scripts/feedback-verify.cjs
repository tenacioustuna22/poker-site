// The felt says what happened: a badge for what each player just did, and the
// size of the pot beside the stack it just changed.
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

const badges = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.seat__tag--did')].map((e) => e.textContent.trim()));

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

  const actorOf = async () => {
    for (const [p, n] of [[a, 'Alice'], [b, 'Bob']]) {
      if (await p.$('.dock__actions .act--fold')) return [p, n];
    }
    return [null, null];
  };

  let live = null, name = null;
  for (let i = 0; i < 50 && !live; i++) { await sleep(400); [live, name] = await actorOf(); }
  if (!live) throw new Error('nobody got the action');
  const [watcher] = [a, b].filter((p) => p !== live);

  // ---- the badge ----
  check('the felt is silent before anyone acts', (await badges(watcher)).length === 0, (await badges(watcher)).join(', '));

  await sleep(400); // clear the turn shield
  const called = await live.evaluate(() => {
    const btn = [...document.querySelectorAll('.dock__actions .act--flat')]
      .find((x) => /^(Call|Check)/.test(x.textContent.trim()));
    if (!btn) return null;
    btn.click();
    return btn.textContent.trim();
  });
  check(`${name} could act`, Boolean(called), 'no Call/Check button');
  await sleep(900);

  const shown = await badges(watcher);
  console.log(`   badges on the felt: ${shown.join(' | ') || '(none)'}`);
  check('the action shows on the felt', shown.length > 0, 'nothing appeared');
  check(
    'and it reads as the action taken',
    shown.some((t) => new RegExp(called.split(' ')[0], 'i').test(t)),
    `clicked "${called}", felt says "${shown.join(', ')}"`
  );

  // You know what you just did, and your own badge collided with your own
  // hand-strength label. The badge is for reading other people.
  const ownBadge = await live.evaluate(() => Boolean(document.querySelector('.seat--me .seat__tag--did')));
  check('you are not told what you just did', !ownBadge, 'the badge is on your own seat');
  const theirBadge = await watcher.evaluate(() => Boolean(document.querySelector('.seat:not(.seat--me) .seat__tag--did')));
  check('but everyone else still is', theirBadge, 'the badge vanished for other players too');
  await watcher.screenshot({ path: 'screenshots/feedback-badge.png' });

  // ---- the win flash ----
  // Fold it out so a pot lands on somebody.
  for (let i = 0; i < 12; i++) {
    const [p] = await actorOf();
    if (!p) break;
    await sleep(400);
    await p.evaluate(() => document.querySelector('.act--fold')?.click());
    await sleep(700);
    if (await a.$('.oval__result')) break;
  }
  await waitFor(a, '.seat__won', 5000).catch(() => {});
  const flash = await a.evaluate(() => document.querySelector('.seat__won')?.textContent?.trim() ?? null);
  console.log(`   win flash: ${flash === null ? '(none)' : `"${flash}"`}`);
  check('the pot won is shown beside the stack', Boolean(flash) && /^\+/.test(flash), `saw "${flash}"`);
  const besideStack = await a.evaluate(() => Boolean(document.querySelector('.seat__stack .seat__won')));
  check('and it sits inside the player card, next to the chips', besideStack, 'it landed somewhere else');
  const colours = await a.evaluate(() => {
    const won = document.querySelector('.seat__won');
    const name = won.closest('.seat__bubble').querySelector('.seat__name');
    return { won: getComputedStyle(won).color, name: getComputedStyle(name).color };
  });
  check('in the same colour as the username beside it', colours.won === colours.name, `won ${colours.won} vs name ${colours.name}`);
  await a.screenshot({ path: 'screenshots/feedback-won.png' });

  await sleep(4200);
  const gone = await a.evaluate(() => !document.querySelector('.seat__won'));
  check('it clears itself after a few seconds', gone, 'the flash stuck around');

  // ---- phones get chip motion back ----
  await a.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(600);
  const hidden = await a.evaluate(() => {
    const probe = document.createElement('span');
    probe.className = 'oval__chipfly';
    document.querySelector('.oval').appendChild(probe);
    const d = getComputedStyle(probe).display;
    probe.remove();
    return d === 'none';
  });
  check('chip motion is no longer switched off on phones', !hidden, 'still display:none');

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
