// Refreshes the two README images: a four-handed table on the flop, seen from
// ui_alice's seat, and the lobby that table sits in.
const puppeteer = require('puppeteer');
const path = require('path');

const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const OUT = path.join(__dirname, '..', 'docs', 'images');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (p, body, token) =>
  fetch(`${API}/api${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function player(username) {
  const login = await post('/auth/login', { username, password: 'password1' });
  if (login.token) return login;
  const { code } = await post('/dev/invite', {});
  return post('/auth/register', { username, password: 'password1', invite: code });
}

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
      const btn = [...document.querySelectorAll('button')].find((b) => !b.disabled && b.textContent.trim().startsWith(l));
      if (btn) btn.click();
      return Boolean(btn);
    }, label);
    if (hit) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for button "${label}"`);
}

const passive = (page) =>
  page.evaluate(() => {
    if (!document.querySelector('.turnclock')) return false;
    const b = [...document.querySelectorAll('.tbl__dock .act')].find(
      (x) => !x.disabled && /^(Check|Call)/.test(x.textContent.trim())
    );
    if (b) b.click();
    return Boolean(b);
  });

const boardCount = (page) => page.evaluate(() => document.querySelectorAll('.oval__board-card').length);
const myTurn = (page) => page.evaluate(() => Boolean(document.querySelector('.turnclock')));

(async () => {
  const host = await player('readme_host');
  await post('/dev/promote', { username: 'readme_host' });
  const hostLogin = await post('/auth/login', { username: 'readme_host', password: 'password1' });

  const names = ['ui_alice', 'nora_v', 'big_slick', 'river_rat'];
  const users = [];
  for (const n of names) {
    const u = await player(n);
    if (!u.token) throw new Error(`could not get ${n}: ${JSON.stringify(u)}`);
    if (n !== 'ui_alice') {
      await post(`/admin/players/${u.user.id}/adjust`, { amount: 500, note: 'readme stake' }, hostLogin.token || host.token);
      await post(`/admin/players/${u.user.id}/member`, { member: true }, hostLogin.token || host.token);
    }
    users.push(u);
  }

  const { table } = await post(
    '/tables',
    { name: 'Friday Night', smallBlind: 10, bigBlind: 20, minBuyIn: 1000, maxBuyIn: 4000, maxSeats: 8 },
    users[0].token
  );
  if (!table) throw new Error('table creation failed');

  const browser = await puppeteer.launch({ protocolTimeout: 60000 });
  const pages = [];
  for (const [i, u] of users.entries()) {
    const ctx = await browser.createBrowserContext();
    const p = await ctx.newPage();
    p.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto(APP, { waitUntil: 'domcontentloaded' });
    await p.evaluate((t) => sessionStorage.setItem('token', t), u.token);
    await p.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
    await waitFor(p, '.seat__take');
    await p.evaluate((idx) => document.querySelectorAll('.seat__take')[idx].click(), i);
    await clickBtn(p, 'Take seat');
    await sleep(500);
    pages.push(p);
  }
  const hero = pages[0];

  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if ((await boardCount(hero)) >= 3 && (await myTurn(hero))) break;
    for (const [i, p] of pages.entries()) {
      if (i === 0 && (await boardCount(hero)) >= 3) continue;
      await passive(p);
    }
    await sleep(300);
  }
  if (!((await boardCount(hero)) >= 3 && (await myTurn(hero)))) throw new Error('never reached the flop on alice');

  await sleep(1500);
  await hero.evaluate(() => document.fonts.ready);
  await hero.screenshot({ path: path.join(OUT, 'table.png') });
  console.log('saved table.png');

  const lobby = await browser.newPage();
  await lobby.setViewport({ width: 1280, height: 800 });
  await lobby.goto(APP, { waitUntil: 'domcontentloaded' });
  await lobby.evaluate((t) => sessionStorage.setItem('token', t), users[0].token);
  await lobby.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(lobby, '.room-row');
  await lobby.evaluate(() => document.fonts.ready);
  await sleep(1000);
  await lobby.screenshot({ path: path.join(OUT, 'lobby.png') });
  console.log('saved lobby.png');

  for (const p of pages) await clickBtn(p, 'Leave table', 4000).catch(() => {});
  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
