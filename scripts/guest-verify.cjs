// The site through a stranger's eyes: no account, no token. They can walk
// the lobby and rail a live game, but every name is a chair, every control
// is a locked door, and the way in is always one click away.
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

  // Two members playing a real hand, for the guest to watch.
  const alice = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const bob = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!alice.token || !bob.token) throw new Error('logins failed');
  const { table } = await post(
    '/tables',
    { name: 'Guest Watch', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
    alice.token
  );
  const priv = await post(
    '/tables',
    { name: 'Guest Keep Out', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, isPrivate: true },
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
  await waitFor(pa, '.turnclock');

  // ---- The stranger arrives at the front door ----
  const g = await (await browser.createBrowserContext()).newPage();
  g.on('pageerror', (e) => console.log('GUEST PAGEERROR:', e.message));
  await g.setViewport({ width: 1280, height: 900 });
  await g.goto(APP, { waitUntil: 'networkidle0' });

  const lobby = await g.evaluate(() => ({
    path: window.location.pathname,
    rooms: document.querySelectorAll('.room-row').length,
    guestCard: Boolean(document.querySelector('.guest-card')),
    leaderboard: Boolean(document.querySelector('.lb')),
    wallet: Boolean(document.querySelector('.balance-card__note')),
    create: [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Create a game')),
    signIn: [...document.querySelectorAll('a')].some((a) => a.textContent.trim() === 'Sign in'),
  }));
  check('the front door opens onto the lobby, not a login wall', lobby.path === '/lobby' && lobby.rooms > 0, JSON.stringify(lobby));
  check('the rail shows the velvet rope and the leaderboard, no wallet', lobby.guestCard && lobby.leaderboard && !lobby.wallet, JSON.stringify(lobby));
  check('nothing offers to create a game; Sign in is offered instead', !lobby.create && lobby.signIn, JSON.stringify(lobby));
  await g.screenshot({ path: 'screenshots/guest-lobby.png' });

  // ---- Railing a live game ----
  await g.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
  await waitFor(g, '.seat--taken, .seat__bubble');
  await sleep(800);
  const felt = await g.evaluate(() => ({
    text: document.body.innerText,
    seatNames: [...document.querySelectorAll('.seat__name')].map((s) => s.textContent),
    takeBtns: document.querySelectorAll('.seat__take').length,
    chat: Boolean(document.querySelector('.chat')),
    dock: document.querySelectorAll('.tbl__dock .act').length,
  }));
  check(
    'seats are chairs, not names',
    felt.seatNames.length === 2 && felt.seatNames.every((n) => /^Seat \d+$/.test(n)),
    JSON.stringify(felt.seatNames)
  );
  check(
    'no member name appears anywhere on the page',
    !felt.text.includes('ui_alice') && !felt.text.includes('ui_bob'),
    'a name leaked onto the felt'
  );
  check('no seat can be taken, no action can be sent, no chat exists', felt.takeBtns === 0 && felt.dock === 0 && !felt.chat, JSON.stringify(felt));
  const hint = await g.evaluate(() => document.querySelector('.tbl__hint')?.textContent ?? '');
  check('the felt says how to get in', /watching as a guest/i.test(hint), `hint: "${hint}"`);
  await g.screenshot({ path: 'screenshots/guest-table.png' });

  // ---- The back room stays locked ----
  await g.goto(`${APP}/table/${priv.table.id}`, { waitUntil: 'networkidle0' });
  await sleep(1200);
  const privView = await g.evaluate(() => ({
    seats: document.querySelectorAll('.seat__bubble').length,
    toast: document.body.innerText.includes('private game'),
  }));
  check('a private table shows the guest nothing but the refusal', privView.seats === 0 && privView.toast, JSON.stringify(privView));

  // ---- The way in works ----
  await g.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
  await g.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent.includes('Sign in to play'))?.click());
  await waitFor(g, 'input[autocomplete="username"]');
  check('Sign in to play lands on the sign-in card', true);
  await g.type('input[autocomplete="username"]', 'ui_alice');
  await g.type('input[autocomplete="current-password"]', 'password1');
  await g.evaluate(() => [...document.querySelectorAll('.submit')].find((b) => b.textContent.includes('Sign in'))?.click());
  await waitFor(g, '.balance-card__note', 8000);
  check('signing in from the guest view opens the member lobby', true);
  await g.screenshot({ path: 'screenshots/guest-signed-in.png' });

  // Tidy the felt for the next script.
  await myAction(pa, 'Fold').catch(() => {});
  await clickBtn(pa, 'Leave table').catch(() => {});
  await clickBtn(pb, 'Leave table').catch(() => {});

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
