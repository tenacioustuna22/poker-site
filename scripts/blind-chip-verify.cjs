// Reproduces the reported collision: an opponent seated straight across holds
// the big blind, and their BB chip lands on the pot total. Seats the two players
// four apart so the opponent takes the top slot, waits until the BB is theirs,
// then shoots the felt at desktop and phone widths.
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

async function waitFor(page, selector, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function sitAt(page, seatIdx, who) {
  await page.bringToFront();
  await waitFor(page, '.seat__take');
  const took = await page.evaluate((i) => {
    const btn = document.querySelectorAll('.seat')[i]?.querySelector('.seat__take');
    if (!btn) return false;
    btn.click();
    return true;
  }, seatIdx);
  if (!took) throw new Error(`${who}: seat ${seatIdx} was not open`);
  await waitFor(page, '.modal .act--brass', 5000);
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 6000);
  console.log(`${who} seated at seat ${seatIdx}`);
}

// Where the BB chip and the pot actually are on screen, so the check is about
// pixels rather than my arithmetic.
const boxes = (page) =>
  page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    return { bb: pick('.oval__dealer--bb'), pot: pick('.oval__pot') };
  });

const overlaps = (a, b) =>
  a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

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

  // Four seats apart on an 8-max table: from Alice's chair, Bob sits dead across.
  await sitAt(a, 0, 'Alice');
  await sitAt(b, 4, 'Bob');

  // Play on until the big blind belongs to the player across the table — that is
  // the hand the collision showed up in. Heads-up, it alternates every hand.
  let ready = false;
  for (let attempt = 0; attempt < 6 && !ready; attempt++) {
    await a.bringToFront();
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const { bb, pot } = await boxes(a);
      if (bb && pot) {
        // The top seat's chip sits above the middle of the felt.
        const feltMid = (await a.evaluate(() => {
          const r = document.querySelector('.oval').getBoundingClientRect();
          return r.top + r.height / 2;
        }));
        if (bb.top < feltMid) { ready = true; break; }
      }
      await sleep(300);
    }
    if (ready) break;
    // Fold whoever is on the clock to bring the next hand — and the other button.
    for (const p of [a, b]) {
      await p.bringToFront();
      await p.evaluate(() => document.querySelector('.act--fold')?.click());
    }
    await sleep(1200);
  }

  await a.bringToFront();
  await sleep(600);
  const shot = await boxes(a);
  const hit = overlaps(shot.bb, shot.pot);
  console.log(`BB chip  ${JSON.stringify(shot.bb)}`);
  console.log(`pot      ${JSON.stringify(shot.pot)}`);
  console.log(hit ? 'FAIL — the blind chip still overlaps the pot' : 'PASS — the blind chip is clear of the pot');
  await a.screenshot({ path: 'screenshots/blind-chip-desktop.png' });
  console.log('saved blind-chip-desktop.png');

  // Same felt, phone width: the portrait ring puts the pot pill across most of
  // the table, so this is the tighter of the two.
  await a.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(700);
  const mob = await boxes(a);
  const mobHit = overlaps(mob.bb, mob.pot);
  console.log(mobHit ? 'FAIL — phone: blind chip overlaps the pot' : 'PASS — phone: blind chip is clear of the pot');
  await a.screenshot({ path: 'screenshots/blind-chip-mobile.png' });
  console.log('saved blind-chip-mobile.png');

  for (const p of [a, b]) {
    await p.bringToFront();
    await p.evaluate(() => {
      [...document.querySelectorAll('.tbl__mini')].find((x) => x.textContent === 'Leave table')?.click();
    });
    await sleep(800);
  }

  await browser.close();
  process.exit(hit || mobHit ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
