// Drives the five playtest fixes end to end on the dev stack (backend :4000,
// Vite :5173): the shot clock above the dock, folded cards staying with their
// owner, tap-to-show after the hand, the fold-win amount without the uncalled
// raise, and a run-it-twice that never re-deals the cards already out.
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

async function waitFor(page, selector, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

// Case-insensitive: innerText reflects CSS text-transform, so an uppercased
// label would never match its source text.
async function waitForText(page, text, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (
      await page.evaluate(
        (t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()),
        text
      )
    )
      return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for text "${text}"`);
}

// Clicks the visible button whose text starts with the label.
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

// A real table action, taken only on this player's actual turn: wait for
// their shot clock (it only renders for the actor), then click among the
// action buttons proper — never the look-alike pre-select toggles, which
// carry the same labels while someone else is thinking.
async function myAction(page, label, timeout = 20000) {
  await waitFor(page, '.turnclock', timeout);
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

async function openPage(browser, token, tableId) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), token);
  await page.goto(`${APP}/table/${tableId}`, { waitUntil: 'networkidle0' });
  return page;
}

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 60000 });
  const alice = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const bob = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!alice.token || !bob.token) throw new Error('logins failed — run ui-verify first');

  // A fresh heads-up room: alice is the creator, so she can pause the table
  // to freeze the between-hands window while we poke at it.
  const { table } = await post(
    '/tables',
    { name: 'Playtest Verify', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
    alice.token
  );
  if (!table?.id) throw new Error('could not create the verify table');

  const pa = await openPage(browser, alice.token, table.id);
  const pb = await openPage(browser, bob.token, table.id);

  // Seats: alice takes the first open seat (seat 0 → button/SB heads-up),
  // bob takes the other.
  await clickBtn(pa, 'Take this seat');
  await clickBtn(pa, 'Take seat');
  await sleep(400);
  await clickBtn(pb, 'Take this seat');
  await clickBtn(pb, 'Take seat');

  // ---- The shot clock ----
  await waitFor(pa, '.turnclock', 20000);
  // The clock ticks on a 200ms interval; right at appearance it can still
  // read one second high, which keeps +15s locked for a beat. Let it settle.
  await sleep(700);
  const clock = await pa.evaluate(() => {
    const c = document.querySelector('.turnclock');
    const dock = document.querySelector('.tbl__dock');
    const cr = c.getBoundingClientRect();
    const dr = dock.getBoundingClientRect();
    const bank = document.querySelector('.turnclock__bank');
    return {
      secs: document.querySelector('.turnclock__secs').textContent.trim(),
      fill: Boolean(document.querySelector('.turnclock__fill')),
      aboveDock: cr.bottom <= dr.top + 2,
      width: cr.width,
      bankThere: Boolean(bank),
      bankLocked: bank ? bank.disabled : null,
    };
  });
  check('the shot clock shows big seconds and a fuse bar', /^\d+s$/.test(clock.secs) && clock.fill, JSON.stringify(clock));
  check('it rides above the dock, off the button row', clock.aboveDock && clock.width > 250, JSON.stringify(clock));
  check(
    '+15s sits beside the clock, ready — a 15s base clock is already inside the press window',
    clock.bankThere && clock.bankLocked === false
  );
  const bobHasClock = await pb.evaluate(() => Boolean(document.querySelector('.turnclock')));
  check("the clock is the actor's, not everyone's", !bobHasClock);

  await pa.screenshot({ path: 'screenshots/shot-clock.png' });
  console.log('saved shot-clock.png');

  // Freeze the post-hand window before finishing the hand.
  await clickBtn(pa, 'Pause table');

  // Alice raises to 0.30; the clock must stay reachable inside the sizer.
  await myAction(pa, 'Raise');
  await waitFor(pa, '.sizer');
  const clockWhileSizing = await pa.evaluate(() => Boolean(document.querySelector('.turnclock')));
  check('the clock stays up while sizing a raise', clockWhileSizing);
  await pa.evaluate(() => {
    const el = document.querySelector('.sizer__amount');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '0.30');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(150);
  await clickBtn(pa, 'Raise to');

  // Bob folds facing the raise — his clock first.
  await myAction(pb, 'Fold');

  // ---- The announced win excludes the uncalled raise ----
  // Blinds 5/10: alice's 30 was matched only to bob's 10, so the contested
  // pot is 20 cents — not the 40 the old accounting would have called.
  await waitForText(pa, 'wins 0.20', 10000);
  check('the fold-win announces 0.20 — the uncalled 0.20 of the raise is a refund, not a prize', true);

  // ---- Folded cards stay with their owner ----
  const folded = await pb.evaluate(() => {
    const wrap = document.querySelector('.tbl__myCards--folded');
    if (!wrap) return { wrap: false };
    const cards = [...wrap.querySelectorAll('.pcard')];
    return {
      wrap: true,
      faces: cards.filter((c) => !c.classList.contains('pcard--back')).length,
      tag: wrap.querySelector('.tbl__foldedTag')?.textContent.trim(),
      showTags: [...wrap.querySelectorAll('.tbl__showTag')].map((t) => t.textContent.trim()),
    };
  });
  check('bob still sees both folded cards, face up but dimmed', folded.wrap && folded.faces === 2, JSON.stringify(folded));
  check('they are clearly marked folded', folded.tag === 'Folded', JSON.stringify(folded));
  check('each card offers its own Show tab after the hand', folded.showTags?.join(',') === 'Show,Show', JSON.stringify(folded));

  // ---- Show one card ----
  await pb.evaluate(() => document.querySelector('.tbl__hole:not(:disabled)').click());
  await sleep(600);
  const bobTags = await pb.evaluate(() =>
    [...document.querySelectorAll('.tbl__showTag')].map((t) => t.textContent.trim())
  );
  check('the shown card flips its tab to Shown and locks', bobTags.join(',') === 'Shown,Show', bobTags.join(','));

  const bobSeatOnAlice = await pa.evaluate(() => {
    const seat = [...document.querySelectorAll('.seat')].find((s) => s.textContent.includes('ui_bob'));
    const cards = seat ? [...seat.querySelectorAll('.seat__cards .pcard')] : [];
    return {
      total: cards.length,
      faces: cards.filter((c) => !c.classList.contains('pcard--back')).length,
    };
  });
  check(
    "alice sees bob's shown card face up next to one still down",
    bobSeatOnAlice.total === 2 && bobSeatOnAlice.faces === 1,
    JSON.stringify(bobSeatOnAlice)
  );

  await pa.evaluate(() => document.querySelector('.chat__toggle')?.click());
  await waitForText(pa, 'ui_bob shows', 5000);
  check('the dealer calls the shown card in chat', true);
  await pa.evaluate(() => document.querySelector('.chat__hide')?.click());

  await pb.screenshot({ path: 'screenshots/folded-show.png' });
  console.log('saved folded-show.png');

  // ---- Profile from the table ----
  await clickBtn(pb, 'Profile');
  await waitForText(pb, 'Player profile', 5000).catch(async (err) => {
    console.log('modal debug:', await pb.evaluate(() => ({
      modals: document.querySelectorAll('.modal').length,
      buttons: [...document.querySelectorAll('.tbl__bar-right button')].map((b) => b.textContent.trim()),
    })));
    throw err;
  });
  const profile = await pb.evaluate(() => ({
    name: document.querySelector('.profile__name')?.textContent.trim(),
    security: document.body.innerText.toLowerCase().includes('security'),
    twofa: document.body.innerText.toLowerCase().includes('two-factor'),
  }));
  check('the profile opens over the table, no trip to the lobby', profile.name === 'ui_bob', JSON.stringify(profile));
  check('settings come with it — security and 2FA', profile.security && profile.twofa);
  await pb.screenshot({ path: 'screenshots/table-profile.png' });
  console.log('saved table-profile.png');
  await clickBtn(pb, 'Hand history');
  await waitForText(pb, 'Your last', 5000);
  check('hand history opens from the table profile', true);
  await clickBtn(pb, 'Close');

  // ---- Run it twice without re-dealing the board ----
  await clickBtn(pa, 'Resume table');
  await sleep(400);
  await clickBtn(pa, 'Deal me back in');
  await clickBtn(pb, 'Deal me back in');

  // Play to the turn: 4 cards out, then the all-in. The button rotated to
  // bob for hand two, so he is the small blind and speaks first preflop;
  // alice is out of position after the flop.
  await myAction(pb, 'Call');
  await myAction(pa, 'Check');
  // Flop.
  await myAction(pa, 'Check');
  await myAction(pb, 'Check');
  // Turn: mark the four cards on alice's felt so a remount can't hide.
  const marked = await pa.evaluate(async () => {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const cards = document.querySelectorAll('.oval__board-card');
      if (cards.length === 4) {
        cards.forEach((c) => (c.dataset.mark = 'keep'));
        return 4;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return document.querySelectorAll('.oval__board-card').length;
  });
  check('four cards on the felt before the all-in', marked === 4, `${marked} cards`);

  // Turn: alice checks, bob jams, alice calls.
  await myAction(pa, 'Check');
  await myAction(pb, 'Bet');
  await waitFor(pb, '.sizer');
  await pb.evaluate(() => {
    [...document.querySelectorAll('.sizer__preset')].find((b) => b.textContent.trim() === 'ALL-IN')?.click();
  });
  await sleep(150);
  await clickBtn(pb, 'Bet ');
  await myAction(pa, 'Call');

  // Both take the twice option — the clock covers this decision too.
  await waitForText(pa, 'Run it twice', 10000);
  const ritClock = await pa.evaluate(() => Boolean(document.querySelector('.turnclock')));
  check('the shot clock covers the run-it-twice decision', ritClock);
  await myAction(pa, 'Run it twice');
  await myAction(pb, 'Run it twice');

  // Headless Chrome throttles animations in background pages, which can hold
  // a card at mid-fade forever — focus the page we're about to judge.
  await pa.bringToFront();
  await waitFor(pa, '.oval__board-card--run2', 15000);
  // Let the deal animations finish so the screenshot shows the settled split.
  await sleep(2200);
  const split = await pa.evaluate(() => ({
    split: Boolean(document.querySelector('.oval__board--split')),
    kept: document.querySelectorAll('.oval__board-card[data-mark="keep"]').length,
    run2: document.querySelectorAll('.oval__board-card--run2').length,
    rivers: [...document.querySelectorAll('.oval__ritcol .oval__board-card')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), opacity: getComputedStyle(el).opacity };
    }),
  }));
  check(
    'both river cards are visible on the felt',
    split.rivers.length === 2 && split.rivers.every((r) => r.w > 30 && Number(r.opacity) === 1),
    JSON.stringify(split.rivers)
  );
  check('the board splits for the second run', split.split, JSON.stringify(split));
  check(
    'the four dealt cards never re-deal — same DOM nodes straight through',
    split.kept === 4,
    JSON.stringify(split)
  );
  check('only the river ran twice', split.run2 === 1, JSON.stringify(split));

  await pa.screenshot({ path: 'screenshots/rit-no-redeal.png' });
  console.log('saved rit-no-redeal.png');

  // Tidy: both leave so the empty room can close itself.
  await sleep(2500);
  await clickBtn(pa, 'Leave table').catch(() => {});
  await clickBtn(pb, 'Leave table').catch(() => {});

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
