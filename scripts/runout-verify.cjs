// "What would have come?" — the board a fold-win never dealt.
// Private by design: the asker sees it, the table does not.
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

  // Fold it out preflop: the board never comes, so the run-out is all five.
  let actor = null;
  for (let i = 0; i < 50 && !actor; i++) {
    await sleep(400);
    for (const [p, n] of [[a, 'Alice'], [b, 'Bob']]) {
      if (await p.$('.dock__actions .act--fold')) { actor = [p, n]; break; }
    }
  }
  if (!actor) throw new Error('nobody got the action');
  await sleep(400); // clear the 333ms shield
  await actor[0].evaluate(() => document.querySelector('.act--fold').click());
  console.log(`${actor[1]} folded preflop`);
  await sleep(900);

  const boardOnFelt = await a.evaluate(() => document.querySelectorAll('.oval__board .pcard').length);
  check('the real board stayed empty', boardOnFelt === 0, `${boardOnFelt} cards on the felt`);

  await waitFor(a, '.oval__runout', 4000);
  const offerA = await a.evaluate(() => Boolean(document.querySelector('.oval__runout')));
  const offerB = await b.evaluate(() => Boolean(document.querySelector('.oval__runout')));
  check('both players are offered the run-out', offerA && offerB, `alice=${offerA} bob=${offerB}`);
  await a.screenshot({ path: 'screenshots/runout-offer.png' });
  const centring = await a.evaluate(() => {
    const r = document.querySelector('.oval__result').getBoundingClientRect();
    const o = document.querySelector('.oval').getBoundingClientRect();
    return { drift: Math.round((r.x + r.width / 2) - (o.x + o.width / 2)) };
  });
  check('the result banner stays centred on the felt', Math.abs(centring.drift) <= 4, `off by ${centring.drift}px`);

  // The check this script was missing last round: the banner not overlapping
  // *itself* proved nothing. It has to clear what was already on the felt.
  const clashes = await a.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const banner = box(document.querySelector('.oval__result'));
    const named = [];
    const add = (sel, label) => {
      for (const el of document.querySelectorAll(sel)) {
        if (el.offsetParent === null) continue;
        if (hit(banner, box(el))) named.push(label);
      }
    };
    add('.tbl__foldedTag', 'the Folded pill');
    add('.tbl__myHand', 'your hand-strength label');
    add('.tbl__myCards .pcard', 'your own cards');
    add('.seat__bubble', 'a player bubble');
    add('.oval__dealer', 'a dealer/blind chip');
    return [...new Set(named)];
  });
  check('the banner clears everything already on the felt', clashes.length === 0, `it covers ${clashes.join(', ')}`);

  const potGone = await a.evaluate(() => !document.querySelector('.oval__pot'));
  check('the pot blob steps aside for it', potGone, 'both the pot and the result are showing');

  const linkText = await a.evaluate(() => document.querySelector('.oval__runout').textContent.trim());
  check('the link reads "See Runout"', linkText === 'See Runout', `reads "${linkText}"`);

  // A fold-win is the SHORT banner. A split pot or a 7-2 bounty adds lines,
  // and the banner is centred on its spot, so extra height grows it upward
  // toward the top seat. Rather than engineer a chopped pot, grow it by hand
  // and re-measure — the geometry is what is being asked about.
  const tall = await a.evaluate(() => {
    const el = document.querySelector('.oval__result');
    const added = [];
    for (let i = 0; i < 3; i++) {
      const p = document.createElement('p');
      p.className = 'oval__result-line';
      p.textContent = 'somebody_with_a_long_name wins 12.34 — Full House';
      el.appendChild(p);
      added.push(p);
    }
    const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const banner = box(el);
    const scan = (sels) => {
      const named = [];
      for (const sel of sels) {
        for (const n of document.querySelectorAll(sel)) {
          if (n.offsetParent === null) continue;
          if (hit(banner, box(n))) named.push(sel);
        }
      }
      return [...new Set(named)];
    };
    // Seats and cards are the ones that must never be covered — they are what
    // the host actually reported. The board is reported but not failed on:
    // the oval has one free band, and a pathological banner can outgrow it.
    const people = scan(['.tbl__foldedTag', '.tbl__myHand', '.tbl__myCards .pcard', '.seat__bubble']);
    const board = scan(['.oval__board']);
    const h = Math.round(banner.h);
    added.forEach((n) => n.remove());
    return { people, board, h };
  });
  check('a four-line banner still clears every seat and card', tall.people.length === 0, `at ${tall.h}px tall it covers ${tall.people.join(', ')}`);
  console.log(`   grown to ${tall.h}px — seats/cards: ${tall.people.length === 0 ? 'clear' : 'COLLIDES'}; board: ${tall.board.length === 0 ? 'clear' : 'touches'}`);

  // Same question on a phone, where the ring is pulled inboard and the oval
  // is tall and narrow — the free band is a different shape entirely.
  await a.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(700);
  const phoneClash = await a.evaluate(() => {
    const el = document.querySelector('.oval__result');
    if (!el) return ['(no banner)'];
    const box = (n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const hit = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
    const banner = box(el);
    const named = [];
    for (const sel of ['.tbl__foldedTag', '.tbl__myHand', '.tbl__myCards .pcard', '.seat__bubble', '.oval__dealer']) {
      for (const n of document.querySelectorAll(sel)) {
        if (n.offsetParent === null) continue;
        if (hit(banner, box(n))) named.push(sel);
      }
    }
    return [...new Set(named)];
  });
  check('on a phone the banner clears the seats and cards too', phoneClash.length === 0, `covers ${phoneClash.join(', ')}`);
  await a.screenshot({ path: 'screenshots/runout-offer-phone.png' });
  await a.setViewport({ width: 1600, height: 900 });
  await sleep(600);

  await a.evaluate(() => document.querySelector('.oval__runout').click());
  await waitFor(a, '.runout__board', 5000);
  const cards = await a.evaluate(() =>
    [...document.querySelectorAll('.runout__board .pcard')].map((e) => e.getAttribute('aria-label'))
  );
  check('the run-out shows five cards', cards.length === 5, `saw ${cards.length}`);
  check('and no card twice', new Set(cards).size === 5, cards.join(', '));
  const rows = await a.evaluate(() =>
    new Set([...document.querySelectorAll('.runout__board .pcard')].map((e) => Math.round(e.getBoundingClientRect().y))).size
  );
  check('the board reads as one row, not two', rows === 1, `cards sat on ${rows} rows`);
  const heading = await a.evaluate(() => document.querySelector('.modal__card--board .modal__title').textContent.trim());
  check('the modal is headed "Runout"', heading === 'Runout', `reads "${heading}"`);
  const explained = await a.evaluate(() => Boolean(document.querySelector('.modal__card--board .modal__note')));
  check('and explains nothing the player just watched', !explained, 'the paragraph is still there');
  console.log(`   ${cards.join(' | ')}`);

  // The whole point: Bob did not ask, so Bob does not see it.
  const bobSees = await b.evaluate(() => Boolean(document.querySelector('.runout__board')));
  check('the other player sees nothing', !bobSees, 'the run-out leaked to the table');
  await a.screenshot({ path: 'screenshots/runout-modal.png' });

  // It has to outlive the four seconds before the next hand deals.
  await sleep(5000);
  const stillOpen = await a.evaluate(() => Boolean(document.querySelector('.runout__board')));
  check('it survives the next hand starting', stillOpen, 'the modal vanished with the result banner');

  console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`}`);
  await browser.close();
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('ERROR', e.message); process.exit(1); });
