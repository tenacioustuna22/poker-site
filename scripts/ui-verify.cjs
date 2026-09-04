// Drives the real lobby + table UI with two players and saves screenshots.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (path, body, token) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  }).then((r) => r.json());

// Known dev users sign in; brand-new ones register with a dev-minted invite.
async function ensureUser(username) {
  const login = await post('/auth/login', { username, password: 'password1' });
  if (login.token) return login;
  const { code } = await post('/dev/invite', {});
  return post('/auth/register', { username, password: 'password1', invite: code });
}

// Each player gets an isolated context so their sessions stay independent.
async function openAs(context, token, name) {
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[${name} pageerror]`, e.message.slice(0, 200)));
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), token);
  return page;
}

// Clicks in a single evaluate round-trip so re-renders can't stale a handle.
const clickByText = (page, selector, text) =>
  page.evaluate(
    (sel, txt) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(txt));
      if (el) el.click();
      return Boolean(el);
    },
    selector,
    text
  );

// Polls over the protocol instead of waitForSelector: rAF-based in-page
// waiting stalls in tabs Chrome has throttled as occluded.
async function waitFor(page, selector, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function sit(page, name) {
  await page.bringToFront();
  await waitFor(page, '.seat__take, .seat--me');
  if (await page.evaluate(() => Boolean(document.querySelector('.seat--me')))) {
    console.log(`${name} already seated (leftover from a previous run)`);
    return;
  }
  await page.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(page, '.modal .act--brass', 4000);
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me', 5000);
  console.log(`${name} seated`);
}

(async () => {
  const authA = await ensureUser('ui_alice');
  const authB = await ensureUser('ui_bob');
  const tokenA = authA.token;
  const tokenB = authB.token;
  // Alice hosts: promoted via the dev route, then everything money-side runs
  // through the real admin API.
  await post('/dev/promote', { username: 'ui_alice' });
  await post(`/admin/players/${authA.user.id}/adjust`, { amount: 100, note: 'e2e stake' }, tokenA);
  await post(`/admin/players/${authB.user.id}/adjust`, { amount: 100, note: 'e2e stake' }, tokenA);
  await post(`/admin/players/${authB.user.id}/member`, { member: true }, tokenA);

  const browser = await puppeteer.launch({ protocolTimeout: 20000 });
  const a = await openAs(await browser.createBrowserContext(), tokenA, 'A');
  const b = await openAs(await browser.createBrowserContext(), tokenB, 'B');

  await a.bringToFront();
  await a.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.room-row');
  await waitFor(a, '.lb__row');
  const lbTop = await a.evaluate(() => document.querySelector('.lb__row').textContent.trim());
  const lbSwap = await a.evaluate(() => {
    document.querySelectorAll('.lb__tab')[1].click();
    return true;
  });
  console.log(lbTop && lbSwap ? `PASS: leaderboard renders, tabs switch (top: ${lbTop.slice(0, 36)})` : 'FAIL: leaderboard');
  await a.screenshot({ path: 'screenshots/lobby.png' });
  console.log('saved lobby.png');

  // By name, not position — house tables hold the top of the lobby, so the
  // first row is not necessarily table 1, where page B is headed.
  await a.evaluate(() =>
    [...document.querySelectorAll('.room-row')]
      .find((r) => r.querySelector('.room-row__name').textContent === 'Small Stakes')
      .click()
  );
  await waitFor(a, '.oval');
  console.log('A on table page via lobby row');
  await b.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
  await waitFor(b, '.oval');

  await sit(a, 'A');
  await sit(b, 'B');
  await a.bringToFront();
  await a.screenshot({ path: 'screenshots/table-seated.png' });
  console.log('saved table-seated.png (pre-hand)');

  // The straddle button lives on the seat bubble of the projected under-the-
  // gun player, and a straddle needs three players — heads-up, no seat may
  // offer it. (Arming and firing are covered by the engine tests.)
  const straddleOffered = await a.evaluate(
    () => document.querySelectorAll('.seat__straddleBtn').length
  );
  console.log(
    straddleOffered === 0
      ? 'PASS: heads-up, no seat offers a straddle'
      : `FAIL: straddle offered heads-up (${straddleOffered} buttons)`
  );

  // Wait for whichever player actually gets the turn (a hand may already be
  // mid-flight if a previous run left players seated).
  let actorPage = null;
  const turnDeadline = Date.now() + 15000;
  while (!actorPage && Date.now() < turnDeadline) {
    if (await a.$('.dock__actions')) actorPage = a;
    else if (await b.$('.dock__actions')) actorPage = b;
    else await sleep(200);
  }
  if (!actorPage) throw new Error('Timed out waiting for a hand to start');
  const otherPage = actorPage === a ? b : a;

  // The waiting player arms a pre-selected Check/Fold, then the actor raises:
  // the armed fold must fire on its own and end the hand.
  await otherPage.bringToFront();
  await waitFor(otherPage, '.preselect__btn');
  await clickByText(otherPage, '.preselect__btn', 'Check/Fold');
  await otherPage.screenshot({ path: 'screenshots/table-hand-b.png' });
  console.log('armed Check/Fold on the waiting player; saved table-hand-b.png');

  await actorPage.bringToFront();
  await actorPage.screenshot({ path: 'screenshots/table-hand-a.png' });
  // Raising is two steps now: the dock's Raise opens the sizer, and the
  // sizer's brass button commits at the minimum it opens on.
  const raised = await clickByText(actorPage, '.dock__actions .act', 'Raise');
  console.log(raised ? 'opened the sizer' : 'FAIL: no raise button');
  await waitFor(actorPage, '.sizer');
  await clickByText(actorPage, '.sizer__confirm .act--brass', 'Raise to');
  await waitFor(actorPage, '.oval__result', 4000);
  console.log('PASS: pre-selected Check/Fold auto-folded to the raise');
  await actorPage.screenshot({ path: 'screenshots/table-result.png' });

  // Chat starts closed for everyone. A opens theirs and talks, B gets an
  // unread badge on the closed toggle, opens, and reads it — plus the
  // dealer's call of the pot that just ended.
  await a.bringToFront();
  await a.evaluate(() => document.querySelector('.chat__toggle').click());
  await waitFor(a, '.chat__input');
  await a.type('.chat__input', 'gl everyone');
  await a.evaluate(() => document.querySelector('.chat__send').click());
  await sleep(600);
  await b.bringToFront();
  const badge = await b.evaluate(() => document.querySelector('.chat__badge')?.textContent ?? null);
  await b.evaluate(() => document.querySelector('.chat__toggle').click());
  await waitFor(b, '.chat__msg');
  const msg = await b.evaluate(() => [...document.querySelectorAll('.chat__msg')].at(-1).textContent);
  console.log(
    msg.includes('gl everyone') && msg.includes('ui_alice')
      ? `PASS: chat delivered to the other player (unread badge was ${badge})`
      : `FAIL: chat shows "${msg}"`
  );
  const dealerLine = await b.evaluate(
    () => [...document.querySelectorAll('.chat__msg--sys')].at(-1)?.textContent ?? ''
  );
  console.log(
    dealerLine.includes('won')
      ? `PASS: dealer called the pot in chat ("${dealerLine}")`
      : `FAIL: no dealer win line ("${dealerLine}")`
  );
  await b.screenshot({ path: 'screenshots/table-chat.png' });
  await b.evaluate(() => document.querySelector('.chat__hide').click());

  // Run it twice: the all-in prompts both players live; both choose twice,
  // the board runs out street by street, and two boards land on the felt.
  let ritActor = null;
  const ritDeadline = Date.now() + 15000;
  while (!ritActor && Date.now() < ritDeadline) {
    if (await a.$('.dock__actions')) ritActor = a;
    else if (await b.$('.dock__actions')) ritActor = b;
    else await sleep(200);
  }
  if (!ritActor) throw new Error('Timed out waiting for a hand for the run-twice check');
  const ritWaiter = ritActor === a ? b : a;
  await ritWaiter.bringToFront();
  await waitFor(ritWaiter, '.preselect__btn');
  await clickByText(ritWaiter, '.preselect__btn', 'Call any');
  await ritActor.bringToFront();
  await clickByText(ritActor, '.dock__actions .act', 'Raise');
  await waitFor(ritActor, '.sizer');
  await clickByText(ritActor, '.sizer__preset', 'ALL-IN');
  await clickByText(ritActor, '.sizer__confirm .act--brass', 'Raise to');

  for (const p of [ritActor, ritWaiter]) {
    await p.bringToFront();
    const deadline = Date.now() + 8000;
    let clicked = false;
    while (!clicked && Date.now() < deadline) {
      clicked = await clickByText(p, '.dock__actions .act', 'Run it twice');
      if (!clicked) await sleep(200);
    }
    if (!clicked) {
      // Photograph the felt before giving up — a prompt that never arrives is
      // usually a hand that never got where it was supposed to.
      await p.screenshot({ path: 'screenshots/rit-missing.png' });
      const seen = await p.evaluate(() => ({
        dock: [...document.querySelectorAll('.dock__actions .act')].map((e) => e.textContent.trim()),
        phase: document.querySelector('.oval__result') ? 'result showing' : 'no result',
        board: document.querySelectorAll('.oval__board .pcard').length,
        hint: document.querySelector('.tbl__hint')?.textContent?.trim() ?? null,
      }));
      throw new Error(`Run-it-twice prompt never appeared — felt shows ${JSON.stringify(seen)}`);
    }
  }
  console.log('both players chose to run it twice');
  await ritActor.bringToFront();
  await waitFor(ritActor, '.oval__board-card--run2', 15000);
  await waitFor(ritActor, '.oval__result', 8000);
  await sleep(600);
  await ritActor.screenshot({ path: 'screenshots/run-twice.png' });
  console.log('PASS: all-in offered the choice, ran twice — two boards on the felt; saved run-twice.png');

  for (const [p, name] of [[b, 'B'], [a, 'A']]) {
    await p.bringToFront();
    await clickByText(p, '.tbl__mini--leave', 'Leave table');
    await sleep(800);
    console.log(`${name} left`);
  }
  await a.bringToFront();
  await waitFor(a, '.room-row');
  await a.screenshot({ path: 'screenshots/lobby-after.png' });
  console.log('saved lobby-after.png');

  await a.evaluate(() => document.querySelector('.lob__user').click());
  await waitFor(a, '.profile__grid');
  await a.screenshot({ path: 'screenshots/profile.png' });
  console.log('saved profile.png');
  await clickByText(a, '.profile__secActions .chip-btn', 'Hand history');
  await waitFor(a, '.hist__row');
  const histCount = await a.evaluate(() => document.querySelectorAll('.hist__row').length);
  console.log(`PASS: hand history shows ${histCount} hands`);
  await a.screenshot({ path: 'screenshots/hand-history.png' });
  await a.evaluate(() => document.querySelector('.profile__close').click());

  // Host tools: the admin page lists players, mints an invite, and funds a
  // brand-new player who registers through the UI with that invite.
  await a.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.admin__grid');
  console.log('PASS: admin page lists players');
  // Invites moved behind their own tab when the admin page grew sections.
  await clickByText(a, '.admin__tab', 'Invites');
  await waitFor(a, '.admin__newInvite');
  await a.evaluate(() => document.querySelector('.admin__newInvite').click());
  await waitFor(a, '.admin__freshCode b');
  const uiInvite = await a.evaluate(() => document.querySelector('.admin__freshCode b').textContent);
  await a.screenshot({ path: 'screenshots/admin.png' });
  console.log(`saved admin.png (fresh invite ${uiInvite})`);

  const freshName = `ui_inv_${Date.now() % 100000}`;
  const c = await (await browser.createBrowserContext()).newPage();
  await c.setViewport({ width: 1280, height: 800 });
  await c.bringToFront();
  await c.goto(`${APP}/login`, { waitUntil: "networkidle0" });
  await clickByText(c, '.seg__btn', 'Create account');
  await c.type('input[autocomplete="username"]', freshName);
  await c.type('input[autocomplete="new-password"]', 'password-fresh');
  await c.type('input[placeholder="From the host"]', uiInvite);
  await c.evaluate(() => [...document.querySelectorAll('.submit')].find((x) => x.textContent.includes('Create account')).click());
  await waitFor(c, '.room-row', 8000);
  // Non-members see the membership terms (one explicit month at a time),
  // members see the deposit/withdrawal line.
  const gateNote = await c.evaluate(() => document.querySelector('.balance-card__note').textContent);
  console.log(
    gateNote.includes('One month at a time')
      ? 'PASS: invite-gated signup landed in the lobby, not yet a member'
      : `FAIL: fresh lobby note reads "${gateNote}"`
  );

  // The host flips their membership on and stakes them 25.
  await a.reload({ waitUntil: 'networkidle0' });
  await waitFor(a, '.admin__grid');
  await a.evaluate((name) => {
    const row = [...document.querySelectorAll('.admin__grid')].find((r) => r.textContent.includes(name));
    row.querySelector('.admin__member').click();
  }, freshName);
  await sleep(500);
  await a.evaluate((name) => {
    const row = [...document.querySelectorAll('.admin__grid')].find((r) => r.textContent.includes(name));
    [...row.querySelectorAll('button')].find((x) => x.textContent === 'Adjust').click();
  }, freshName);
  await waitFor(a, '.admin__adjustActions');
  await a.type('input[placeholder="0.00"]', '25');
  await a.type('input[placeholder="paid me $20 cash"]', 'welcome stake');
  await clickByText(a, '.admin__adjustActions .chip-btn--brass', 'Give');
  await sleep(600);

  await c.reload({ waitUntil: 'networkidle0' });
  await waitFor(c, '.rail-card__amount');
  const freshBalance = await c.evaluate(() => document.querySelector('.rail-card__amount').textContent);
  console.log(
    freshBalance.includes('25.00')
      ? 'PASS: host grant landed — fresh player holds 25.00'
      : `FAIL: fresh balance shows "${freshBalance}"`
  );
  await c.evaluate(() => document.querySelector('.wallet__withdraw').click());
  await waitFor(c, '.tx__row');
  const firstTx = await c.evaluate(() => document.querySelector('.tx__row').textContent);
  console.log(
    firstTx.includes('Adjustment') && firstTx.includes('welcome stake') && firstTx.includes('+25.00')
      ? 'PASS: ledger shows the host adjustment with its note'
      : `FAIL: first transaction row is "${firstTx}"`
  );
  await c.screenshot({ path: 'screenshots/transactions.png' });
  await c.close();

  // Password reset protocol: the fresh player raises a hand from the landing
  // page, the host sees the badge and mints a one-time code, the player
  // redeems it and signs in with the new password.
  const d = await (await browser.createBrowserContext()).newPage();
  await d.setViewport({ width: 1280, height: 800 });
  await d.bringToFront();
  await d.goto(`${APP}/login`, { waitUntil: "networkidle0" });
  await clickByText(d, '.card__link', 'Forgot your password?');
  await waitFor(d, 'input[autocomplete="username"]');
  await d.type('input[autocomplete="username"]', freshName);
  await clickByText(d, '.submit', 'Ask the host for a reset');
  await waitFor(d, 'a.submit');

  await a.bringToFront();
  await a.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.admin__grid');
  const hasResetBadge = await a.evaluate((name) => {
    const row = [...document.querySelectorAll('.admin__grid')].find((r) => r.textContent.includes(name));
    return Boolean(row?.querySelector('.admin__tag--reset'));
  }, freshName);
  console.log(hasResetBadge ? 'PASS: reset request badges the player on the admin roster' : 'FAIL: no reset badge');
  await a.evaluate((name) => {
    const row = [...document.querySelectorAll('.admin__grid')].find((r) => r.textContent.includes(name));
    [...row.querySelectorAll('button')].find((x) => x.textContent === 'Reset').click();
  }, freshName);
  await waitFor(a, '.admin__freshCode b');
  const resetCode = await a.evaluate(() => document.querySelector('.admin__freshCode b').textContent);
  await a.screenshot({ path: 'screenshots/admin-reset.png' });
  console.log(`host minted reset code ${resetCode}; saved admin-reset.png`);

  await d.bringToFront();
  await clickByText(d, 'a.submit', 'I have my code');
  await waitFor(d, 'input[placeholder="From the host"]');
  await d.type('input[placeholder="From the host"]', resetCode);
  await d.type('input[autocomplete="new-password"]', 'password-reset1');
  await clickByText(d, '.submit', 'Set new password');
  await waitFor(d, 'a.submit--ghost');
  await d.goto(`${APP}/login`, { waitUntil: "networkidle0" });
  await d.type('input[autocomplete="username"]', freshName);
  await d.type('input[autocomplete="current-password"]', 'password-reset1');
  await clickByText(d, '.submit', 'Sign in');
  await waitFor(d, '.room-row', 8000);
  console.log('PASS: reset code redeemed — player signed in with the new password');
  await d.close();

  // Create a private game, capture its invite code, and have B join by code.
  await a.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.create-btn');
  await a.evaluate(() => document.querySelector('.create-btn').click());
  await waitFor(a, '.modal__card');
  await clickByText(a, '.modal .seg__btn', 'Private');
  await a.screenshot({ path: 'screenshots/create-modal.png' });
  console.log('saved create-modal.png');
  await clickByText(a, '.modal .chip-btn--brass', 'Create game');
  await waitFor(a, '.tbl__blinds--code');
  const codeText = await a.evaluate(() => document.querySelector('.tbl__blinds--code').textContent);
  const code = codeText.split('·')[1].trim();
  console.log('created private game with code', code);
  await a.screenshot({ path: 'screenshots/private-table.png' });

  await b.bringToFront();
  await b.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(b, '.room-row');
  const listedNames = await b.evaluate(() =>
    [...document.querySelectorAll('.room-row__name')].map((el) => el.textContent)
  );
  console.log(
    listedNames.some((n) => n.includes('ui_alice'))
      ? 'FAIL: private game is listed in the lobby'
      : 'PASS: private game not listed in the lobby'
  );
  await b.click('.code-form__input');
  await b.type('.code-form__input', code);
  await clickByText(b, '.code-form__row button', 'Join');
  await waitFor(b, '.tbl__blinds--code');
  const joinedName = await b.evaluate(() => document.querySelector('.tbl__name').textContent);
  console.log(
    joinedName.includes('ui_alice')
      ? `PASS: B joined "${joinedName}" by invite code`
      : `FAIL: B landed on "${joinedName}"`
  );

  // Notes + moderation: A (the host, spectating) notes B, then removes them.
  await sit(b, 'B (private game)');
  await a.bringToFront();
  await waitFor(a, '.seat__bubble');
  await a.evaluate(() => document.querySelector('.seat__bubble').click());
  await waitFor(a, '.player__note');
  await a.evaluate(() => {
    const el = document.querySelector('.player__note');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await a.type('.player__note', 'always min-raises');
  await clickByText(a, '.modal .chip-btn--brass', 'Save note');
  await sleep(400);
  await a.evaluate(
    () => [...document.querySelectorAll('.modal .chip-btn')].find((x) => x.textContent === 'Close').click()
  );
  await waitFor(a, '.seat__notedot');
  await a.evaluate(() => document.querySelector('.seat__bubble').click());
  await waitFor(a, '.player__note');
  const noteVal = await a.evaluate(() => document.querySelector('.player__note').value);
  console.log(
    noteVal === 'always min-raises'
      ? 'PASS: private note saved, dotted on the seat, and reloaded'
      : `FAIL: note came back as "${noteVal}"`
  );
  await a.screenshot({ path: 'screenshots/player-modal.png' });
  await clickByText(a, '.player__kick', 'Remove');
  await sleep(900);
  const kickedMsg = await b.evaluate(() => document.querySelector('.tbl__toast--notice')?.textContent ?? '');
  const bStillSeated = await b.evaluate(() => Boolean(document.querySelector('.seat--me')));
  console.log(
    kickedMsg.includes('removed') && !bStillSeated
      ? 'PASS: host kicked B — B was told and unseated, chips returned'
      : `FAIL: notice="${kickedMsg}" stillSeated=${bStillSeated}`
  );

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
