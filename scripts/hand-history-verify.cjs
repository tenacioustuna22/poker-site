// The reported bug, end to end: a big blind checks in for free, folds to a
// flop bet, and their hand history must say "Folded on the flop" — not
// "Folded preflop" — and must still show the cards they folded.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

const post = (path, body, token) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function waitFor(page, selector, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function clickBtn(page, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = await page.evaluate((l) => {
      const btn = [...document.querySelectorAll('button')].find(
        (b) => !b.disabled && b.textContent.trim().startsWith(l)
      );
      if (btn) btn.click();
      return Boolean(btn);
    }, label);
    if (hit) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for button "${label}"`);
}

async function myAction(page, label) {
  await waitFor(page, '.turnclock');
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const hit = await page.evaluate((l) => {
      const b = [...document.querySelectorAll('.tbl__dock .act')].find(
        (x) => !x.disabled && x.textContent.trim().startsWith(l)
      );
      if (b) b.click();
      return Boolean(b);
    }, label);
    if (hit) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for action "${label}"`);
}

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 60000 });
  const alice = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const bob = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!alice.token || !bob.token) throw new Error('logins failed — run ui-verify first');

  const { table } = await post(
    '/tables',
    { name: 'History Verify', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
    alice.token
  );

  const open = async (token) => {
    const p = await browser.newPage();
    p.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto(APP, { waitUntil: 'domcontentloaded' });
    await p.evaluate((t) => sessionStorage.setItem('token', t), token);
    await p.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
    return p;
  };
  const pa = await open(alice.token);
  const pb = await open(bob.token);

  await clickBtn(pa, 'Take this seat');
  await clickBtn(pa, 'Take seat');
  await sleep(400);
  await clickBtn(pb, 'Take this seat');
  await clickBtn(pb, 'Take seat');

  // Hand 1: alice is button/SB. She limps, bob checks his big blind in for
  // free (no VPIP). Flop: bob checks, alice bets, bob folds — on the flop.
  await myAction(pa, 'Call');
  await myAction(pb, 'Check');
  await myAction(pb, 'Check');
  await myAction(pa, 'Bet');
  await waitFor(pa, '.sizer');
  await clickBtn(pa, 'Bet ');
  await myAction(pb, 'Fold');
  await sleep(1200);

  // What did bob hold? His own dimmed cards on the felt are the reference.
  const held = await pb.evaluate(() =>
    [...document.querySelectorAll('.tbl__myCards .pcard')].map(
      (c) => c.getAttribute('aria-label')
    )
  );
  check('bob still holds two visible cards after folding', held.length === 2, JSON.stringify(held));

  // His history must show those cards and name the street.
  await clickBtn(pb, 'Profile');
  await clickBtn(pb, 'Hand history');
  await waitFor(pb, '.hist__row');
  const row = await pb.evaluate(() => {
    const r = document.querySelector('.hist__row');
    return {
      cards: [...r.querySelectorAll('.hist__cards .hist__card')].map((c) => c.textContent.trim()),
      mucked: Boolean(r.querySelector('.hist__mucked')),
      outcome: r.querySelector('.hist__bottom span').textContent.trim(),
    };
  });
  // Two hole cards plus three board cards, none of them the old "— —".
  check(
    'the folded cards are right there in the history',
    row.cards.length === 5 && !row.mucked,
    JSON.stringify(row)
  );
  check(
    'the fold is named honestly: on the flop, not preflop',
    row.outcome === 'Folded on the flop',
    `outcome reads: ${row.outcome}`
  );

  await pb.screenshot({ path: 'screenshots/hand-history-folded.png' });
  console.log('saved hand-history-folded.png');

  await clickBtn(pb, 'Close');
  await clickBtn(pa, 'Leave table').catch(() => {});
  await clickBtn(pb, 'Leave table').catch(() => {});

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
