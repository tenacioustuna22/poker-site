// Bans a player who is sitting at a table with chips, and checks the ban
// actually lands: their chips come home, their live session dies, they can't
// sign back in, and the money is untouched.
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
const get = async (p, t) => (await call(p, null, t, 'GET')).body;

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

(async () => {
  const stamp = Date.now() % 100000;
  const host = await freshUser(`ban_host_${stamp}`);
  await post('/dev/promote', { username: host.user.username });

  const victim = await freshUser(`ban_v_${stamp}`);
  await post(`/admin/players/${victim.user.id}/adjust`, { amount: 100, note: 'stake' }, host.token);
  await post(`/admin/players/${victim.user.id}/member`, { member: true }, host.token);

  // Sit them at a table with real chips in play.
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), victim.token);
  await page.goto(`${APP}/table/1`, { waitUntil: 'networkidle0' });
  await waitFor(page, '.seat__take');
  await page.evaluate(() => document.querySelector('.seat__take').click());
  await waitFor(page, '.modal .act--brass');
  await page.evaluate(() => document.querySelector('.modal .act--brass').click());
  await waitFor(page, '.seat--me');

  const seated = await get('/admin/overview', host.token);
  const beforeRow = seated.players.find((p) => p.id === victim.user.id);
  console.log(
    Number(beforeRow.chips_in_play) > 0
      ? `PASS: victim is seated with ${Number(beforeRow.chips_in_play) / 100} tokens of chips in play`
      : 'FAIL: victim never got chips onto the table'
  );
  const walletBefore = Number(beforeRow.token_balance);
  const totalBefore = walletBefore + Number(beforeRow.chips_in_play) / 100;

  // The host bans them.
  await post(`/admin/players/${victim.user.id}/ban`, { banned: true }, host.token);
  await sleep(1500);

  const after = await get('/admin/overview', host.token);
  const afterRow = after.players.find((p) => p.id === victim.user.id);
  const totalAfter = Number(afterRow.token_balance) + Number(afterRow.chips_in_play) / 100;

  console.log(
    afterRow.banned_at ? 'PASS: player is marked banned' : 'FAIL: banned_at not set'
  );
  console.log(
    Number(afterRow.chips_in_play) === 0
      ? `PASS: chips came home — wallet is now ${Number(afterRow.token_balance).toFixed(2)}, nothing stranded on the felt`
      : `FAIL: ${afterRow.chips_in_play} chips still stranded at the table`
  );
  console.log(
    totalAfter === totalBefore
      ? `PASS: the money is untouched (${totalBefore.toFixed(2)} before, ${totalAfter.toFixed(2)} after)`
      : `FAIL: total moved ${totalBefore} -> ${totalAfter}`
  );

  // Their live token must stop working.
  const meNow = await call('/users/me', null, victim.token, 'GET');
  console.log(
    meNow.status === 401
      ? 'PASS: the session they were holding is dead (401)'
      : `FAIL: banned player's old token still works (${meNow.status})`
  );

  // And they must not be able to sign back in.
  const relogin = await call('/auth/login', {
    username: victim.user.username,
    password: 'password1',
  });
  console.log(
    relogin.status === 403 && /not active/i.test(relogin.body.error ?? '')
      ? `PASS: login refused — "${relogin.body.error}"`
      : `FAIL: login returned ${relogin.status} ${JSON.stringify(relogin.body)}`
  );

  // Unban restores access, balance intact.
  await post(`/admin/players/${victim.user.id}/ban`, { banned: false }, host.token);
  const back = await call('/auth/login', {
    username: victim.user.username,
    password: 'password1',
  });
  console.log(
    back.status === 200 && back.body.token
      ? `PASS: unban lets them back in, holding ${Number(back.body.user.token_balance).toFixed(2)} tokens`
      : `FAIL: unban did not restore access (${back.status})`
  );

  // Screenshot the roster with a banned player on it.
  await post(`/admin/players/${victim.user.id}/ban`, { banned: true }, host.token);
  const adminPage = await browser.newPage();
  await adminPage.setViewport({ width: 1440, height: 900 });
  await adminPage.goto(APP, { waitUntil: 'domcontentloaded' });
  await adminPage.evaluate((t) => sessionStorage.setItem('token', t), host.token);
  await adminPage.goto(`${APP}/admin`, { waitUntil: 'networkidle0' });
  // The Banned bucket starts collapsed; searching reaches into every bucket
  // and forces them open, so the tag is only in the DOM after a search.
  await waitFor(adminPage, 'input[aria-label="Search players"]');
  await adminPage.type('input[aria-label="Search players"]', victim.user.username);
  await waitFor(adminPage, '.admin__tag--banned');
  console.log('PASS: the roster shows a banned tag');
  await adminPage.screenshot({ path: 'screenshots/admin-banned.png' });

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
