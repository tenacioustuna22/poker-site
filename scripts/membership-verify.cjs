// Drives the real membership flow: a lapsed player buys a month with the
// button (confirm step included), can't renew early afterwards, and the host's
// comped month lands in the ledger as a 0.00 membership_grant.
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

const get = (path, token) =>
  fetch(`${API}/api${path}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());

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

const text = (page, sel) =>
  page.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? null, sel);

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

(async () => {
  // Host mints tokens; a brand-new player starts with no membership at all.
  const host = await freshUser(`mv_host_${Date.now() % 100000}`);
  await post('/dev/promote', { username: host.user.username });
  const player = await freshUser(`mv_p_${Date.now() % 100000}`);
  await post(`/admin/players/${player.user.id}/adjust`, { amount: 20, note: 'stake' }, host.token);

  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('[pageerror]', e.message.slice(0, 200)));
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), player.token);
  await page.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await waitFor(page, '.rail-card__amount');

  // 1. Inactive member sees the start button and a 20.00 balance.
  const startLabel = await text(page, '.balance-card__renew .member__start');
  const balBefore = await text(page, '.rail-card__amount');
  console.log(
    startLabel?.includes('5 tokens') && balBefore.includes('20.00')
      ? `PASS: lapsed player is offered "${startLabel}" at ${balBefore.replace(/\s+/g, ' ')}`
      : `FAIL: label="${startLabel}" balance="${balBefore}"`
  );
  await page.screenshot({ path: 'screenshots/membership-1-inactive.png' });

  // 2. Clicking asks for confirmation before any tokens move.
  await page.evaluate(() => document.querySelector('.balance-card__renew .member__start').click());
  await waitFor(page, '.balance-card__renew .member__cancel');
  const confirmLabel = await text(page, '.balance-card__renew .member__start');
  const balDuring = await text(page, '.rail-card__amount');
  console.log(
    confirmLabel?.includes('Confirm') && balDuring.includes('20.00')
      ? `PASS: confirm step shown ("${confirmLabel}") — still 20.00, nothing charged yet`
      : `FAIL: confirm="${confirmLabel}" balance="${balDuring}"`
  );
  await page.screenshot({ path: 'screenshots/membership-2-confirm.png' });

  // 3. Confirming charges exactly 5 and turns the membership on.
  await clickByText(page, '.balance-card__renew .member__start', 'Confirm');
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if ((await text(page, '.rail-card__amount'))?.includes('15.00')) break;
    await sleep(200);
  }
  const balAfter = await text(page, '.rail-card__amount');
  const daysLeft = await page.evaluate(
    () => [...document.querySelectorAll('.rail-card__amount')].at(-1)?.textContent?.trim() ?? ''
  );
  console.log(
    balAfter.includes('15.00')
      ? `PASS: renewal charged exactly 5 tokens (20.00 -> 15.00), membership now "${daysLeft.replace(/\s+/g, ' ')}"`
      : `FAIL: balance after renew is "${balAfter}"`
  );

  // 4. An active member is not offered an early renewal.
  const renewGone = await page.evaluate(
    () => !document.querySelector('.balance-card__renew')
  );
  console.log(
    renewGone
      ? 'PASS: active member has no renew button — cannot pay for time they are not using'
      : 'FAIL: renew button still offered while membership is active'
  );
  await page.screenshot({ path: 'screenshots/membership-3-active.png' });

  // 5. The ledger records the paid month.
  const { transactions } = await get('/users/me/transactions', player.token);
  const paid = transactions.find((t) => t.type === 'membership');
  console.log(
    paid && Number(paid.amount) === -5
      ? `PASS: ledger row written — type=membership amount=${paid.amount}`
      : `FAIL: membership ledger row is ${JSON.stringify(paid)}`
  );

  // 6. A comped month costs nothing but is still counted.
  const comped = await freshUser(`mv_c_${Date.now() % 100000}`);
  await post(`/admin/players/${comped.user.id}/member`, { member: true }, host.token);
  const compLedger = await get('/users/me/transactions', comped.token);
  const grant = compLedger.transactions.find((t) => t.type === 'membership_grant');
  console.log(
    grant && Number(grant.amount) === 0
      ? `PASS: host-granted month logged — type=membership_grant amount=${grant.amount} (no tokens moved)`
      : `FAIL: grant ledger row is ${JSON.stringify(grant)}`
  );

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
