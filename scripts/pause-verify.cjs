// Drives the host pause end to end: two seated players, the host pauses from
// the admin page, no hand deals and the table says why; buy-ins are refused
// politely; resume shuffles up on its own.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const call = (path, body, token, method = 'POST') =>
  fetch(`${API}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
const post = async (p, b, t) => (await call(p, b, t)).body;

async function freshUser(name) {
  const { code } = await post('/dev/invite', {});
  return post('/auth/register', { username: name, password: 'password1', invite: code });
}

async function waitFor(page, selector, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

const clickByText = (page, sel, txt) =>
  page.evaluate(
    (s, t) => {
      const el = [...document.querySelectorAll(s)].find((e) => e.textContent.includes(t));
      if (el) el.click();
      return Boolean(el);
    },
    sel,
    txt
  );

async function openAs(browser, token, path) {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), token);
  await page.goto(`${APP}${path}`, { waitUntil: 'networkidle0' });
  return page;
}

async function sit(page) {
  await page.bringToFront();
  await waitFor(page, '.seat__take');
  await page.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(page, '.modal .act--brass');
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me');
}

(async () => {
  const s = Date.now() % 100000;
  const host = await freshUser(`pv_host_${s}`);
  await post('/dev/promote', { username: host.user.username });
  const p1 = await freshUser(`pv_a_${s}`);
  const p2 = await freshUser(`pv_b_${s}`);
  for (const u of [p1, p2]) {
    await post(`/admin/players/${u.user.id}/adjust`, { amount: 100, note: 'stake' }, host.token);
    await post(`/admin/players/${u.user.id}/member`, { member: true }, host.token);
  }

  const browser = await puppeteer.launch({ protocolTimeout: 20000 });

  // The host pauses BEFORE anyone sits, so no hand is mid-flight for the check.
  const admin = await openAs(browser, host.token, '/admin');
  await waitFor(admin, '.admin__pauseCtl');
  await clickByText(admin, '.admin__pauseCtl button', 'Pause club');
  await clickByText(admin, '.admin__pauseCtl button', 'Confirm pause');
  await sleep(500);
  const pausedNote = await admin.evaluate(
    () => document.querySelector('.admin__pausedNote')?.textContent ?? null
  );
  console.log(
    pausedNote ? `PASS: admin shows "${pausedNote}" with a Resume button` : 'FAIL: no paused state'
  );
  await admin.screenshot({ path: 'screenshots/pause-admin.png' });

  // Two players seat themselves while paused... which should be refused.
  const a = await openAs(browser, p1.token, '/table/1');
  await waitFor(a, '.seat__take');
  await a.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(a, '.modal .act--brass');
  await a.evaluate(() => document.querySelector('.modal .act--brass').click());
  await sleep(700);
  const refused = await a.evaluate(() => document.body.textContent.includes('host has paused'));
  console.log(
    refused
      ? 'PASS: buying in while paused is refused, and the message says why'
      : 'FAIL: no pause message after a buy-in attempt'
  );

  // Resume, seat both, and the deal starts on its own.
  await clickByText(admin, '.admin__pauseCtl button', 'Resume play');
  await sleep(600);
  const b = await openAs(browser, p2.token, '/table/1');
  await sit(a);
  await sit(b);
  let dealt = false;
  const deadline = Date.now() + 12000;
  while (!dealt && Date.now() < deadline) {
    dealt =
      (await a.evaluate(() => Boolean(document.querySelector('.dock__actions')))) ||
      (await b.evaluate(() => Boolean(document.querySelector('.dock__actions'))));
    await sleep(250);
  }
  console.log(dealt ? 'PASS: after resume, a hand deals' : 'FAIL: no hand after resume');

  // Pause mid-session: the table banner appears for seated players.
  await clickByText(admin, '.admin__pauseCtl button', 'Pause club');
  await clickByText(admin, '.admin__pauseCtl button', 'Confirm pause');
  await sleep(800);
  await a.bringToFront();
  const banner = await a.evaluate(() =>
    [...document.querySelectorAll('.tbl__toast--notice')].some((e) =>
      e.textContent.includes('paused the club')
    )
  );
  console.log(
    banner ? 'PASS: seated players see the pause banner' : 'FAIL: no banner at the table'
  );
  await a.screenshot({ path: 'screenshots/pause-table.png' });

  await clickByText(admin, '.admin__pauseCtl button', 'Resume play');
  await sleep(400);
  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
