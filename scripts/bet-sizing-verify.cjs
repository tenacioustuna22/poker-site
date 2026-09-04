// Drives the real sizing panel: open it from Raise, check it starts at the
// minimum, click each preset, and confirm the raise the server actually books
// matches what the button promised.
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

  // PREFLOP — the button faces the 0.20 big blind, so this is the multiplier
  // menu: 2x is the minimum raise (the club doubles the current bet), 3x and 4x
  // step up from there.
  await live.bringToFront();
  const raiseLabel = await text(live, '.dock__actions .act--brass');
  check('the dock offers a single Raise button', raiseLabel === 'Raise', `saw "${raiseLabel}"`);

  await live.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
  await waitFor(live, '.sizer', 4000);

  // The action clock is real and short, so the panel can close under us if this
  // script dawdles. Reopen it rather than reporting a layout failure that isn't.
  const ensureSizer = async (page) => {
    if (await page.$('.sizer')) return true;
    if (!(await page.$('.dock__actions .act--brass'))) return false; // turn is gone
    await page.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
    await waitFor(page, '.sizer', 4000);
    return true;
  };

  // Phone width, still facing a bet — the busiest the action row ever gets:
  // clock, Back, Call and Raise all on one line. Checked first, while there is
  // plenty of clock left.
  await live.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(500);
  if (await ensureSizer(live)) {
    const overflows = await live.evaluate(() => {
      const row = document.querySelector('.sizer__confirm');
      return row.scrollWidth > row.clientWidth + 1;
    });
    check('the action row fits on a phone with a Call in it', !overflows, 'the buttons overflow their row');
    await live.screenshot({ path: 'screenshots/bet-sizing-mobile.png' });
    console.log('saved bet-sizing-mobile.png');
  } else {
    check('the action row fits on a phone with a Call in it', false, 'lost the turn before checking');
  }
  await live.setViewport({ width: 1600, height: 900 });
  await sleep(300);
  await ensureSizer(live);

  const opened = await text(live, '.sizer__confirm .act--brass');
  check('sizing opens on 2x, the minimum raise', opened === 'Raise to 0.40', `saw "${opened}"`);
  const sliderAtLeft = await live.evaluate(() => {
    const s = document.querySelector('.sizer .dock__slider');
    return s.value === s.min;
  });
  check('the slider starts hard left', sliderAtLeft);

  const twoXOn = await live.evaluate(
    () => document.querySelector('.sizer__preset--on')?.textContent.trim() ?? null
  );
  check('2x is the preset lit up on open', twoXOn === '2x', `lit: ${twoXOn}`);

  const callInMenu = await live.evaluate(() =>
    [...document.querySelectorAll('.sizer__confirm .act')].map((x) => x.textContent.trim())
  );
  check(
    'the menu carries a Call, so changing your mind costs nothing',
    callInMenu.some((t) => t === 'Call 0.10'),
    `action row: ${callInMenu.join(' | ')}`
  );

  // Sizing a raise is when the clock actually bites. The clock and its +15s
  // moved into the shot clock riding above the dock, so both must still be on
  // screen while the sizing panel is open.
  const timeBank = await live.evaluate(() => {
    const btn = document.querySelector('.turnclock .dock__time');
    return btn
      ? { label: btn.textContent.trim(), disabled: btn.disabled, clock: Boolean(document.querySelector('.sizer') && document.querySelector('.turnclock')) }
      : null;
  });
  check(
    'the extra-time button stays reachable while sizing — up in the shot clock',
    timeBank?.label === '+15s' && timeBank?.clock === true,
    `saw ${JSON.stringify(timeBank)}`
  );
  check(
    'extra time is pressable on a base clock — 15s is already inside the press window',
    timeBank?.disabled === false,
    'the button only locks while the clock is above 15 seconds (big-pot bonus time)'
  );

  const labels = await live.evaluate(() =>
    [...document.querySelectorAll('.sizer__preset')].map((x) => x.textContent.trim())
  );
  console.log(`  facing a bet -> ${labels.join('  ')}`);
  check('facing a bet shows multiples, not pot fractions', !labels.some((l) => l.includes('POT')), labels.join(' '));

  const want = { '2x': 'Raise to 0.40', '3x': 'Raise to 0.60', '4x': 'Raise to 0.80' };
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
  console.log(`  ALL-IN -> ${await text(live, '.sizer__confirm .act--brass')}`);

  // Back out, then reopen: the amount must reset to 2x, not remember the all-in
  // that was just staged.
  await live.evaluate(() => document.querySelector('.sizer__confirm .act--ghost').click());
  await sleep(150);
  await live.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
  await waitFor(live, '.sizer', 4000);
  const reopened = await text(live, '.sizer__confirm .act--brass');
  check('reopening resets to 2x', reopened === 'Raise to 0.40', `saw "${reopened}"`);

  await sleep(400); // let the panel's fade-in finish, or the shot catches it half-transparent
  await live.screenshot({ path: 'screenshots/bet-sizing-reraise.png' });
  console.log('saved bet-sizing-reraise.png');

  // Raise 3x and have the other player call, to reach a flop.
  await ensureSizer(live);
  await clickText(live, '.sizer__preset', '3x');
  await sleep(150);
  await live.evaluate(() => document.querySelector('.sizer__confirm .act--brass').click());
  await sleep(900);

  const bets = await live.evaluate(() =>
    [...document.querySelectorAll('.oval__bet')].map((x) => x.textContent.trim())
  );
  check('the 3x raise lands on the felt', bets.includes('0.60'), `bets on the felt: ${bets.join(', ')}`);

  const pot = await text(live, '.oval__pot-amount');
  check(
    'the pot does not double-count the chips still in front of players',
    pot === '0.00',
    `pot reads ${pot}, but every chip is still a live bet — nothing has been collected yet`
  );

  const [caller] = await actor(pages);
  if (caller) {
    await caller.bringToFront();
    await caller.evaluate(() => {
      const acts = [...document.querySelectorAll('.dock__actions .act')];
      acts.find((x) => x.textContent.startsWith('Call'))?.click();
    });
    await sleep(1800);

    // The bets sweep in when the street ends: both put 0.60 in, so the flop
    // opens on a 1.20 pot and a clean felt.
    const swept = await text(live, '.oval__pot-amount');
    const leftOut = await live.evaluate(() => document.querySelectorAll('.oval__bet').length);
    check('the bets sweep into the pot when the street ends', swept === '1.20', `pot reads ${swept}`);
    check('no stray bets left on the felt after the sweep', leftOut === 0, `${leftOut} bet chips remain`);

    // POSTFLOP, FIRST TO ACT — nothing to call, so now it is the pot menu, the
    // button says Bet, and there is no Call to offer.
    const [opener] = await actor(pages);
    if (opener) {
      await opener.bringToFront();
      const betLabel = await text(opener, '.dock__actions .act--brass');
      check('opening the betting says Bet, not Raise', betLabel === 'Bet', `saw "${betLabel}"`);
      await opener.evaluate(() => document.querySelector('.dock__actions .act--brass').click());
      await waitFor(opener, '.sizer', 4000);

      const openLabels = await opener.evaluate(() =>
        [...document.querySelectorAll('.sizer__preset')].map((x) => x.textContent.trim())
      );
      console.log(`  opening the betting -> ${openLabels.join('  ')}`);
      check(
        'opening the betting shows pot fractions',
        openLabels.some((l) => l.includes('POT')),
        openLabels.join(' ')
      );

      // Pot is 1.20 with nothing to call, so a pot bet is simply 1.20.
      await clickText(opener, '.sizer__preset', 'POT');
      await sleep(150);
      const potBet = await text(opener, '.sizer__confirm .act--brass');
      check('a pot bet with nothing to call is just the pot', potBet === 'Bet 1.20', `saw "${potBet}"`);

      const noCall = await opener.evaluate(() =>
        [...document.querySelectorAll('.sizer__confirm .act')].every((x) => !x.textContent.includes('Call'))
      );
      check('no Call button when there is nothing to call', noCall);

      await sleep(400);
      await opener.screenshot({ path: 'screenshots/bet-sizing-open.png' });
      console.log('saved bet-sizing-open.png');
      await opener.evaluate(() => document.querySelector('.sizer__confirm .act--ghost').click());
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
