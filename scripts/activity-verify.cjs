// Checks the admin roster renders a Last seen column, that a real login moves
// the clock to "now", and that a long-idle account reads in days/months.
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

async function freshUser(name) {
  const { code } = await post('/dev/invite', {});
  return post('/auth/register', { username: name, password: 'password1', invite: code });
}

async function waitFor(page, selector, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

(async () => {
  const stamp = Date.now() % 100000;
  const host = await freshUser(`act_host_${stamp}`);
  await post('/dev/promote', { username: host.user.username });

  // One player who just signed in, one who has not been here in months.
  const active = await freshUser(`act_now_${stamp}`);
  await post('/auth/login', { username: active.user.username, password: 'password1' });
  const stale = await freshUser(`act_old_${stamp}`);

  // pg and dotenv live in the backend's tree, not the repo root.
  const fromBackend = (m) =>
    require(require.resolve(m, { paths: [require('node:path').join(__dirname, '..', 'backend')] }));
  const { Pool } = fromBackend('pg');
  fromBackend('dotenv').config({ path: 'backend/.env' });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query(
    `UPDATE users SET last_active_at = now() - interval '75 days' WHERE username = $1`,
    [stale.user.username]
  );
  await pool.end();

  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), host.token);
  await page.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  await waitFor(page, '.admin__grid');

  const cellFor = (name) =>
    page.evaluate((n) => {
      const row = [...document.querySelectorAll('.admin__grid')].find((r) =>
        r.querySelector('.admin__name')?.textContent.includes(n)
      );
      return row?.querySelector('.admin__seen')?.textContent?.trim() ?? null;
    }, name);

  const header = await page.evaluate(
    () => [...document.querySelectorAll('.admin__grid--head span')].map((s) => s.textContent.trim())
  );
  console.log(
    header.includes('Last seen')
      ? `PASS: roster has a Last seen column (${header.filter(Boolean).join(' | ')})`
      : `FAIL: header is ${JSON.stringify(header)}`
  );

  const nowCell = await cellFor(active.user.username);
  console.log(
    nowCell === 'now'
      ? 'PASS: a player who just signed in reads "now"'
      : `FAIL: freshly-logged-in player reads "${nowCell}"`
  );

  const staleCell = await cellFor(stale.user.username);
  console.log(
    staleCell === '2mo ago'
      ? 'PASS: an account idle 75 days reads "2mo ago"'
      : `FAIL: 75-day-idle player reads "${staleCell}"`
  );

  const isCold = await page.evaluate((n) => {
    const row = [...document.querySelectorAll('.admin__grid')].find((r) =>
      r.querySelector('.admin__name')?.textContent.includes(n)
    );
    return row?.querySelector('.admin__seen')?.classList.contains('admin__seen--cold');
  }, stale.user.username);
  console.log(
    isCold
      ? 'PASS: a month-plus idle account is dimmed as cold'
      : 'FAIL: stale account is not marked cold'
  );

  await page.screenshot({ path: 'screenshots/admin-last-seen.png' });
  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
