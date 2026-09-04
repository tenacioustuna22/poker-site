// The creator's own pause on their own table: the button exists for them and
// nobody else, the break banner reaches everyone, and resume demands a click
// back in before any cards fly.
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

const clickMini = (page, txt) =>
  page.evaluate((t) => {
    const el = [...document.querySelectorAll('.tbl__mini')].find((e) => e.textContent.includes(t));
    if (el) el.click();
    return Boolean(el);
  }, txt);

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
  const admin = await freshUser(`tp_adm_${s}`);
  await post('/dev/promote', { username: admin.user.username });
  const creator = await freshUser(`tp_own_${s}`);
  const guest = await freshUser(`tp_gst_${s}`);
  for (const u of [creator, guest]) {
    await post(`/admin/players/${u.user.id}/adjust`, { amount: 100, note: 'stake' }, admin.token);
    await post(`/admin/players/${u.user.id}/member`, { member: true }, admin.token);
  }
  const table = await post(
    '/api/tables'.replace('/api', ''),
    { name: 'Break Room', smallBlind: 10, isPrivate: true, minBuyIn: 1000, maxBuyIn: 4000 },
    creator.token
  );
  const tid = table.id ?? table.table?.id;
  if (!tid) throw new Error(`no table id in ${JSON.stringify(table)}`);

  const browser = await puppeteer.launch({ protocolTimeout: 20000 });
  const own = await openAs(browser, creator.token, `/table/${tid}`);
  const gst = await openAs(browser, guest.token, `/table/${tid}`);

  const guestSeesButton = await gst.evaluate(() =>
    [...document.querySelectorAll('.tbl__mini')].some((e) => e.textContent.includes('Pause table'))
  );
  const ownerSeesButton = await own.evaluate(() =>
    [...document.querySelectorAll('.tbl__mini')].some((e) => e.textContent.includes('Pause table'))
  );
  console.log(
    ownerSeesButton && !guestSeesButton
      ? 'PASS: the pause button exists for the creator and nobody else'
      : `FAIL: owner=${ownerSeesButton} guest=${guestSeesButton}`
  );

  await own.bringToFront();
  await clickMini(own, 'Pause table');
  await sleep(600);
  await gst.bringToFront();
  const banner = await gst.evaluate(() =>
    [...document.querySelectorAll('.tbl__toast--notice')].some((e) =>
      e.textContent.includes('on a break')
    )
  );
  console.log(banner ? 'PASS: the guest sees the break banner' : 'FAIL: no banner for the guest');
  await gst.screenshot({ path: 'screenshots/table-pause-guest.png' });

  // Both sit during the break; no cards until the creator resumes and both
  // prove they're back.
  await sit(own);
  await sit(gst);
  await sleep(800);
  const dealtDuringBreak = await own.evaluate(() => Boolean(document.querySelector('.dock__actions')));
  console.log(
    dealtDuringBreak ? 'FAIL: cards flew during the break' : 'PASS: no deal while on break'
  );

  await own.bringToFront();
  await clickMini(own, 'Resume table');
  await sleep(800);
  const satOut = await own.evaluate(() => document.body.textContent.includes("You're sitting out"));
  console.log(
    satOut
      ? 'PASS: resume sat everyone out — presence must be proven'
      : 'FAIL: not sitting out after resume'
  );

  for (const p of [own, gst]) {
    await p.bringToFront();
    await p.evaluate(() => {
      [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Deal me back in'))?.click();
    });
    await sleep(300);
  }
  let dealt = false;
  const deadline = Date.now() + 10000;
  while (!dealt && Date.now() < deadline) {
    dealt = await own.evaluate(() => Boolean(document.querySelector('.dock__actions')));
    await sleep(250);
  }
  console.log(dealt ? 'PASS: two clicks back in, and the cards fly' : 'FAIL: no deal after sit-ins');

  await browser.close();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
