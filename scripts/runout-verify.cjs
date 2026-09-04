// "What would have come?" — the board a fold-win never dealt.
// Private by design: the asker sees it, the table does not.
const puppeteer = require('puppeteer');

const API = 'http://localhost:4000';
const APP = 'http://localhost:5173';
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
