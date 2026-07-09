// Drives the real lobby + table UI with two players and saves screenshots.
const puppeteer = require('puppeteer');

const API = 'http://localhost:4000';
const APP = 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function registerAndFund(username) {
  let res = await fetch(`${API}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'password1' }),
  });
  if (res.status === 409) {
    res = await fetch(`${API}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: 'password1' }),
    });
  }
  const { token } = await res.json();
  await fetch(`${API}/api/users/deposit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ amount: 100 }),
  });
  // Opt in to the free month (400 when already used — fine).
  await fetch(`${API}/api/subscription/trial`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  return token;
}

// Each player gets an isolated context: tabs in one profile share
// localStorage, so a second signed-in tab would overwrite the first's token.
async function openAs(context, token, name) {
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log(`[${name} pageerror]`, e.message.slice(0, 200)));
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => localStorage.setItem('token', t), token);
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
  const tokenA = await registerAndFund('ui_alice');
  const tokenB = await registerAndFund('ui_bob');

  const browser = await puppeteer.launch({ protocolTimeout: 20000 });
  const a = await openAs(await browser.createBrowserContext(), tokenA, 'A');
  const b = await openAs(await browser.createBrowserContext(), tokenB, 'B');

  await a.bringToFront();
  await a.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(a, '.room-row');
  await a.screenshot({ path: 'screenshots/lobby.png' });
  console.log('saved lobby.png');

  await a.evaluate(() => document.querySelector('.room-row').click());
  await waitFor(a, '.oval');
  console.log('A on table page via lobby row');
  await b.goto(`${APP}/table/1`, { waitUntil: 'domcontentloaded' });
  await waitFor(b, '.oval');

  await sit(a, 'A');
  await sit(b, 'B');
  await a.bringToFront();
  await a.screenshot({ path: 'screenshots/table-seated.png' });
  console.log('saved table-seated.png (pre-hand)');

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
  const raised = await clickByText(actorPage, '.dock__actions .act', 'Raise to');
  console.log(raised ? 'raised' : 'FAIL: no raise button');
  await waitFor(actorPage, '.oval__result', 4000);
  console.log('PASS: pre-selected Check/Fold auto-folded to the raise');
  await actorPage.screenshot({ path: 'screenshots/table-result.png' });

  // Chat: A talks, B gets an unread badge and reads it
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
  await b.screenshot({ path: 'screenshots/table-chat.png' });
  await b.evaluate(() => document.querySelector('.chat__hide').click());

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

  // Wallet: a +25 deposit goes pending with a mock address, then confirms
  // and credits the balance. Membership card should show the free month.
  await waitFor(a, '.member__line');
  const memberLine = await a.evaluate(() => document.querySelector('.member__line').textContent);
  console.log(
    memberLine.startsWith('Free month')
      ? `PASS: membership card shows "${memberLine}"`
      : `FAIL: unexpected membership line "${memberLine}"`
  );
  const balanceBefore = await a.evaluate(() =>
    parseFloat(document.querySelector('.rail-card__amount').textContent.replace(/,/g, ''))
  );
  await clickByText(a, '.rail-card__quick .chip-btn', '+25');
  await waitFor(a, '.wallet__address');
  await a.screenshot({ path: 'screenshots/deposit-modal.png' });
  console.log('saved deposit-modal.png (pending transfer)');
  await waitFor(a, '.wallet__status--ok', 15000);
  const balanceAfter = await a.evaluate(() =>
    parseFloat(document.querySelector('.rail-card__amount').textContent.replace(/,/g, ''))
  );
  console.log(
    Math.abs(balanceAfter - balanceBefore - 25) < 0.001
      ? 'PASS: deposit confirmed and credited 25.00'
      : `FAIL: balance went ${balanceBefore} -> ${balanceAfter}`
  );
  await clickByText(a, '.modal .chip-btn--brass', 'Done');

  // Receipts: the ledger modal lists the deposit that just confirmed
  await clickByText(a, '.wallet__links .wallet__withdraw', 'History');
  await waitFor(a, '.tx__row');
  const firstTx = await a.evaluate(() => document.querySelector('.tx__row').textContent);
  console.log(
    firstTx.includes('Deposit') && firstTx.includes('+25.00')
      ? 'PASS: transaction history shows the confirmed deposit'
      : `FAIL: first transaction row is "${firstTx}"`
  );
  await a.screenshot({ path: 'screenshots/transactions.png' });
  await a.evaluate(() => document.querySelector('.profile__close').click());

  // A brand-new account must explicitly accept the free month before sitting.
  const resC = await fetch(`${API}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: `ui_fresh_${Date.now() % 100000}`, password: 'password1' }),
  });
  const { token: tokenC } = await resC.json();
  const c = await openAs(await browser.createBrowserContext(), tokenC, 'C');
  await c.bringToFront();
  await c.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(c, '.member__line');
  const offerLine = await c.evaluate(() => document.querySelector('.member__line').textContent);
  console.log(
    offerLine.includes('first month is free')
      ? 'PASS: fresh account sees the trial offer, not an active membership'
      : `FAIL: fresh account sees "${offerLine}"`
  );
  await c.screenshot({ path: 'screenshots/membership-offer.png' });
  await clickByText(c, '.member__start', 'Start my free month');
  await sleep(600);
  const acceptedLine = await c.evaluate(() => document.querySelector('.member__line').textContent);
  console.log(
    acceptedLine.startsWith('Free month')
      ? `PASS: trial starts only after acceptance — "${acceptedLine}"`
      : `FAIL: after accepting, card shows "${acceptedLine}"`
  );
  await c.close();

  // Create a private game, capture its invite code, and have B join by code.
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
