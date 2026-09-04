// Checks the restructured admin page: four buckets with the right precedence,
// a search that reaches into collapsed sections, and tabs that split the page.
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

async function waitFor(page, selector, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

// Which section is a given username rendered under?
const sectionOf = (page, name) =>
  page.evaluate((n) => {
    for (const card of document.querySelectorAll('.admin__card')) {
      const title = card.querySelector('.admin__sectionTitle')?.textContent?.trim();
      const has = [...card.querySelectorAll('.admin__uname')].some((u) => u.textContent === n);
      if (has) return title;
    }
    return null;
  }, name);

const countsBySection = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('.admin__card')]
        .filter((c) => c.querySelector('.admin__sectionTitle'))
        .map((c) => [
          c.querySelector('.admin__sectionTitle').textContent.trim(),
          Number(c.querySelector('.admin__sectionCount').textContent),
        ])
    )
  );

(async () => {
  const s = Date.now() % 100000;
  const host = await freshUser(`sec_host_${s}`);
  await post('/dev/promote', { username: host.user.username });

  const mk = async (tag) => {
    const u = await freshUser(`sec_${tag}_${s}`);
    await post(`/admin/players/${u.user.id}/adjust`, { amount: 50, note: 'stake' }, host.token);
    return u;
  };

  // One player for each bucket, plus a banned+idle player to prove precedence.
  const active = await mk('active');
  await post(`/admin/players/${active.user.id}/member`, { member: true }, host.token);
  const needs = await mk('needs'); // recent, no membership
  const idle = await mk('idle');
  const bannedIdle = await mk('bnidle');

  const fromBackend = (m) =>
    require(require.resolve(m, { paths: [require('node:path').join(__dirname, '..', 'backend')] }));
  const { Pool } = fromBackend('pg');
  fromBackend('dotenv').config({ path: 'backend/.env' });
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query(`UPDATE users SET last_active_at = now() - interval '90 days' WHERE id = ANY($1)`, [
    [idle.user.id, bannedIdle.user.id],
  ]);
  await pool.end();
  // Banned AND idle: banned must win.
  await post(`/admin/players/${bannedIdle.user.id}/ban`, { banned: true }, host.token);

  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), host.token);
  await page.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  await waitFor(page, '.admin__sectionHead');

  // Inactive and Banned start collapsed, so open them to read placement.
  await page.evaluate(() => {
    for (const b of document.querySelectorAll('.admin__sectionHead')) {
      if (b.getAttribute('aria-expanded') === 'false') b.click();
    }
  });
  await sleep(400);

  const checks = [
    [active.user.username, 'Active'],
    [needs.user.username, 'Needs membership'],
    [idle.user.username, 'Inactive'],
    [bannedIdle.user.username, 'Banned'],
  ];
  for (const [name, want] of checks) {
    const got = await sectionOf(page, name);
    console.log(
      got === want
        ? `PASS: ${name.replace(/_\d+$/, '')} sits under "${want}"`
        : `FAIL: ${name} is under "${got}", expected "${want}"`
    );
  }
  console.log('  (the last one is banned AND 90 days idle — banned wins, as designed)');
  console.log('  section counts:', JSON.stringify(await countsBySection(page)));
  await page.screenshot({ path: 'screenshots/admin-sections.png' });

  // Collapse everything again, then search: a hit must surface from a shut section.
  await page.reload({ waitUntil: 'networkidle0' });
  await waitFor(page, '.admin__searchInput');
  const hiddenBefore = await sectionOf(page, idle.user.username);
  await page.type('.admin__searchInput', idle.user.username);
  await sleep(400);
  const foundAfter = await sectionOf(page, idle.user.username);
  console.log(
    hiddenBefore === null && foundAfter === 'Inactive'
      ? 'PASS: search pulls a player out of a collapsed section'
      : `FAIL: before=${hiddenBefore} after=${foundAfter}`
  );

  const visible = await page.evaluate(
    () => document.querySelectorAll('.admin__grid:not(.admin__grid--head)').length
  );
  console.log(
    visible === 1
      ? 'PASS: search narrows the roster to the single match'
      : `FAIL: ${visible} rows shown for a one-player search`
  );
  await page.screenshot({ path: 'screenshots/admin-search.png' });

  // Tabs
  await page.evaluate(() => {
    document.querySelectorAll('.admin__tab')[1].click();
  });
  await sleep(300);
  const onInvites = await page.evaluate(
    () => Boolean(document.querySelector('.admin__invites')) && !document.querySelector('.admin__searchInput')
  );
  console.log(
    onInvites
      ? 'PASS: the Invites tab swaps out the roster'
      : 'FAIL: Invites tab did not isolate its section'
  );
  await page.screenshot({ path: 'screenshots/admin-invites-tab.png' });

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
