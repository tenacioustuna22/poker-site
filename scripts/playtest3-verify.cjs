// The third playtest batch, end to end: the sit-out-to-top-up flow, showing
// cards during an all-in runout, the pot-scaled shot clock, the extra-time
// button that winds back to 15s, the taller create-game button, and the
// hand tag staying clear of the Show buttons on a phone.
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
    { name: 'Playtest Three', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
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

  // ---- Sit out, mid-hand: queued, cancellable, applied at the boundary ----
  await waitFor(pa, '.turnclock');
  await clickBtn(pb, 'Sit out');
  await sleep(400);
  const queued = await pb.evaluate(() => {
    const b = [...document.querySelectorAll('.tbl__mini')].find((x) =>
      x.textContent.trim() === 'Stay in'
    );
    return b ? b.getAttribute('aria-pressed') : null;
  });
  check('mid-hand sit-out queues: the button flips to "Stay in"', queued === 'true', `aria-pressed: ${queued}`);

  await myAction(pa, 'Fold');
  await sleep(800);
  const sittingOut = await pb.evaluate(() =>
    Boolean([...document.querySelectorAll('button')].find((b) => b.textContent.includes('Deal me back in')))
  );
  check('the fold ends the hand and the sit-out lands at the boundary', sittingOut);

  // ---- Top up while sitting out; the top-up does not un-sit them ----
  const stackBefore = await pb.evaluate(
    () => document.querySelector('.seat--me .seat__stack').textContent
  );
  await clickBtn(pb, 'Add chips');
  await waitFor(pb, '.modal__slider');
  await pb.evaluate(() => {
    const btn = [...document.querySelectorAll('.modal__actions button')].find((b) =>
      b.textContent.includes('Add chips')
    );
    btn.click();
  });
  await sleep(800);
  const stackAfter = await pb.evaluate(
    () => document.querySelector('.seat--me .seat__stack').textContent
  );
  check(
    'chips go in while sitting out',
    stackAfter !== stackBefore,
    `stack stayed at ${stackAfter}`
  );
  const stillOut = await pb.evaluate(() =>
    Boolean([...document.querySelectorAll('button')].find((b) => b.textContent.includes('Deal me back in')))
  );
  check('the top-up does not deal them back in by itself', stillOut);

  await clickBtn(pb, 'Deal me back in');
  await sleep(400);

  // ---- All-in: the caller's clock scales with the pot ----
  // Next hand: bob is button/SB and acts first. He shoves.
  await myAction(pb, 'Raise');
  await waitFor(pb, '.sizer');
  await clickBtn(pb, 'ALL-IN');
  await pb.evaluate(() => {
    const b = [...document.querySelectorAll('.sizer__confirm .act--brass')][0];
    b.click();
  });

  await waitFor(pa, '.turnclock');
  await sleep(300);
  const facing = await pa.evaluate(() => ({
    secs: Number(document.querySelector('.turnclock__secs').textContent.replace(/\D/g, '')),
    bankDisabled: document.querySelector('.turnclock__bank')?.disabled ?? null,
  }));
  check(
    'facing an all-in pot, the clock is pot-scaled well past the 15s base',
    facing.secs > 20,
    `clock read ${facing.secs}s`
  );
  check(
    'with bonus time on the clock, +15s stays locked until under 15s',
    facing.bankDisabled === true,
    `disabled: ${facing.bankDisabled}`
  );

  await myAction(pa, 'Call');
  await sleep(600);

  // ---- Showing during the all-in, before the board finishes ----
  const showNow = await pa.evaluate(() => {
    const btn = [...document.querySelectorAll('.tbl__myCards .tbl__hole')].find((b) => !b.disabled);
    if (!btn) return false;
    btn.click();
    return true;
  });
  check('a hole card can be turned face up during the all-in', showNow);
  await sleep(600);
  const midHandState = await pa.evaluate(() => ({
    complete: document.querySelector('.oval__result') !== null,
    shown: Boolean(document.querySelector('.tbl__hole--shown')),
  }));
  check(
    'the card reads Shown while the runout is still going',
    midHandState.shown && !midHandState.complete,
    JSON.stringify(midHandState)
  );

  // One "once" vote resolves the whole offer; the board runs out.
  await clickBtn(pa, 'Run it once');
  await waitFor(pa, '.oval__result', 25000);

  const dealerCalledIt = await pa.evaluate(() => {
    const toggle = document.querySelector('.chat__toggle');
    if (toggle) toggle.click();
    return null;
  });
  void dealerCalledIt;
  await waitFor(pa, '.chat__msg--sys');
  const chatShows = await pa.evaluate(() =>
    [...document.querySelectorAll('.chat__msg--sys')].some((m) => m.textContent.includes('shows'))
  );
  check('the dealer called the early show in chat', chatShows);

  // ---- Phone: the hand tag must stay clear of the Show buttons ----
  await pa.setViewport({ width: 390, height: 740 });
  await pa.bringToFront();
  await sleep(600);
  const overlap = await pa.evaluate(() => {
    const tag = document.querySelector('.tbl__myHand');
    if (!tag) return { tag: false };
    const t = tag.getBoundingClientRect();
    const hits = [...document.querySelectorAll('.tbl__showTag')].filter((s) => {
      const r = s.getBoundingClientRect();
      return t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top;
    });
    return { tag: true, overlaps: hits.length };
  });
  check(
    'on a phone the hand tag sits clear of the Show buttons',
    overlap.tag && overlap.overlaps === 0,
    JSON.stringify(overlap)
  );
  await pa.screenshot({ path: 'screenshots/phone-showtags.png' });
  await pa.setViewport({ width: 1280, height: 900 });

  // ---- Next hand: +15s winds the clock back, immediately pressable ----
  // Stacks changed hands; whoever won covers whoever lost, and a fresh hand
  // starts on its own. Bust-outs would end the table, so just wait and see.
  const actorPage = await (async () => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (await pa.evaluate(() => Boolean(document.querySelector('.turnclock__bank')))) return pa;
      if (await pb.evaluate(() => Boolean(document.querySelector('.turnclock__bank')))) return pb;
      await sleep(200);
    }
    return null;
  })();
  if (actorPage) {
    await sleep(1200);
    await actorPage.evaluate(() => document.querySelector('.turnclock__bank').click());
    await sleep(500);
    const afterPress = await actorPage.evaluate(() => ({
      secs: document.querySelector('.turnclock__secs')?.textContent.trim() ?? '',
    }));
    check(
      'pressing +15s winds the clock back to a 15s budget (shows +N)',
      afterPress.secs.startsWith('+') && Number(afterPress.secs.replace(/\D/g, '')) <= 15,
      `clock read "${afterPress.secs}"`
    );
    await actorPage.evaluate(() => {
      const b = [...document.querySelectorAll('.tbl__dock .act')].find(
        (x) => !x.disabled && (x.textContent.trim().startsWith('Fold') || x.textContent.trim().startsWith('Check'))
      );
      if (b) b.click();
    });
  } else {
    check('a next hand offered the extra-time button', false, 'no turnclock appeared');
  }

  // ---- The create-game button is a real target now ----
  await pa.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await clickBtn(pa, '+ Create a game');
  await waitFor(pa, '.create__submit');
  const btnH = await pa.evaluate(
    () => document.querySelector('.create__submit').getBoundingClientRect().height
  );
  check('the create-game button is tall enough to hit', btnH >= 44, `height: ${btnH}px`);
  await pa.screenshot({ path: 'screenshots/create-game-button.png' });

  await pb.bringToFront();
  await clickBtn(pb, 'Leave table').catch(() => {});

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
