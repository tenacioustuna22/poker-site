// Drives the create-a-game modal: the four tiers come from the server, picking
// one fills the house buy-ins, and custom amounts are held inside the band.
const puppeteer = require('puppeteer');

const API = 'http://localhost:4000';
const APP = 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const post = (path, body) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function waitFor(page, selector, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

const openModal = async (page) => {
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Create a game'))?.click();
  });
  await waitFor(page, '.tier');
};

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 30000 });
  const auth = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  if (!auth.token) throw new Error('ui_alice login failed — run ui-verify first');

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => sessionStorage.setItem('token', t), auth.token);
  await page.goto(`${APP}/lobby`, { waitUntil: 'networkidle0' });
  await openModal(page);

  // The tiers, and what each one says it costs to sit down.
  const tiers = await page.evaluate(() =>
    [...document.querySelectorAll('.tier')].map((t) => ({
      name: t.querySelector('.tier__name').textContent.trim(),
      blinds: t.querySelector('.tier__blinds').textContent.trim(),
      buyin: t.querySelector('.tier__buyin').textContent.trim(),
      on: t.classList.contains('tier--on'),
    }))
  );
  for (const t of tiers) console.log(`  ${t.name.padEnd(7)} ${t.blinds.padEnd(14)} ${t.buyin}`);

  check(
    'all four tiers are offered',
    tiers.map((t) => t.name).join(',') === 'Micro,Small,Medium,Large',
    tiers.map((t) => t.name).join(',')
  );

  // The whole point: a tier must promise exactly what the house table of that
  // name actually is.
  const { tables } = await fetch(`${API}/api/tables`, {
    headers: { authorization: `Bearer ${auth.token}` },
  }).then((r) => r.json());
  const money = (c) => (c / 100).toFixed(2);
  for (const t of tiers) {
    const house = tables.find((x) => x.name === `${t.name} Stakes`);
    if (!house) {
      check(`${t.name} has a house table`, false);
      continue;
    }
    const wantBlinds = `${money(house.smallBlind)} / ${money(house.bigBlind)}`;
    const wantBuyin = `${money(house.minBuyIn)} – ${money(house.maxBuyIn)}`;
    check(
      `${t.name} matches the house ${t.name} table`,
      t.blinds === wantBlinds && t.buyin === wantBuyin,
      `card says ${t.blinds} / ${t.buyin}, house is ${wantBlinds} / ${wantBuyin}`
    );
  }

  check('a tier is chosen up front', tiers.some((t) => t.on));

  // Picking a tier states the standard range rather than making you read numbers
  // out of two empty boxes.
  await page.evaluate(() => {
    [...document.querySelectorAll('.tier')].find((t) => t.textContent.includes('Large')).click();
  });
  await sleep(200);
  const standard = await page.evaluate(() => document.querySelector('.create__hint')?.textContent.trim());
  check(
    'the standard buy-in is stated for the chosen tier',
    /20\.00 – 80\.00/.test(standard ?? '') && /house Large table/.test(standard ?? ''),
    `hint reads: ${standard}`
  );
  const noInputs = await page.evaluate(() => !document.querySelector('.create__buyins'));
  check('no buy-in boxes until you ask for them', noInputs);

  await page.screenshot({ path: 'screenshots/create-game.png' });
  console.log('saved create-game.png');

  // Custom: the boxes appear, and the band is spelled out.
  await page.evaluate(() => document.querySelector('.create__customBtn').click());
  await waitFor(page, '.create__buyins', 3000);
  const band = await page.evaluate(() => document.querySelector('.create__hint').textContent.trim());
  check(
    'custom states the band it will be held to',
    /20\.00 to 300\.00/.test(band) && /20–300 big blinds/.test(band),
    `hint reads: ${band}`
  );
  await sleep(200);
  await page.screenshot({ path: 'screenshots/create-game-custom.png' });
  console.log('saved create-game-custom.png');

  // And the server actually holds that line — a stack of real dollars is refused.
  const refused = await fetch(`${API}/api/tables`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
    body: JSON.stringify({ name: 'Way Too Deep', smallBlind: 50, minBuyIn: 2000, maxBuyIn: 100000 }),
  });
  const body = await refused.json();
  check(
    'the server refuses a buy-in beyond the band',
    refused.status === 400 && /Buy-ins must be/.test(body.error ?? ''),
    `${refused.status} ${JSON.stringify(body)}`
  );

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
