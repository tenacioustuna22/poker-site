// Verifies the session behavior: a token in sessionStorage lands you in the
// lobby, and after the idle window (temporarily 10s) with no interaction the
// app signs you out back to the landing page and clears the token.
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

async function ensureUser(username) {
  const login = await post('/auth/login', { username, password: 'password1' });
  if (login.token) return login;
  const { code } = await post('/dev/invite', {});
  return post('/auth/register', { username, password: 'password1', invite: code });
}

(async () => {
  const auth = await ensureUser('idle_tester');
  const token = auth.token;

  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
  await page.setViewport({ width: 1280, height: 800 });

  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), token);
  await page.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await page.evaluate(() => Boolean(document.querySelector('.room-row')))) break;
    await sleep(150);
  }
  const inLobby = await page.evaluate(() => Boolean(document.querySelector('.room-row')));
  console.log(inLobby ? 'PASS: sessionStorage token landed in the lobby' : 'FAIL: never reached lobby');
  await page.screenshot({ path: 'screenshots/idle-1-loggedin.png' });

  // Sit completely still past the 10s idle window. Since the lobby went
  // public there is no redirect — the page demotes in place to the guest
  // view: wallet gone, velvet-rope card in the rail.
  let loggedOut = false;
  const idleDeadline = Date.now() + 20000;
  while (Date.now() < idleDeadline) {
    const demoted = await page.evaluate(
      () => Boolean(document.querySelector('.guest-card')) && !document.querySelector('.balance-card__note')
    );
    if (demoted) {
      loggedOut = true;
      break;
    }
    await sleep(500);
  }
  const tokenAfter = await page.evaluate(() => sessionStorage.getItem('token'));
  console.log(
    loggedOut && !tokenAfter
      ? 'PASS: idle timeout signed the player out and cleared the token'
      : `FAIL: loggedOut=${loggedOut} tokenCleared=${!tokenAfter}`
  );
  await page.screenshot({ path: 'screenshots/idle-2-loggedout.png' });

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
