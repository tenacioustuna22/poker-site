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

  // Custom: the tiers get out of the way, and blinds become yours to set.
  await page.evaluate(() => document.querySelector('.create__customBtn').click());
  await waitFor(page, '.create__buyins', 3000);

  const tiersGone = await page.evaluate(() => document.querySelectorAll('.tier').length === 0);
  check('the tier cards clear out of the way in custom mode', tiersGone, 'they are still on screen');

  const hasBlinds = await page.evaluate(() => Boolean(document.querySelector('.create__blinds input')));
  check('custom lets you set the blinds, not just the buy-ins', hasBlinds);

  const band = await page.evaluate(() => document.querySelector('.create__hint').textContent.trim());
  check(
    'custom states the bands it will be held to',
    /Blinds up to 0\.50 \/ 1\.00/.test(band) && /20–300 big blinds/.test(band),
    `hint reads: ${band}`
  );

  // Type an off-tier blind: the big blind follows at 2x and the buy-ins move to a
  // sane depth rather than staying at numbers that meant something else.
  await page.evaluate(() => {
    const el = document.querySelector('.create__blinds input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, '0.15');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(250);
  const shape = await page.evaluate(() => ({
    bb: document.querySelector('.create__bb').textContent.trim(),
    min: document.querySelectorAll('.create__buyins input')[0].value,
    max: document.querySelectorAll('.create__buyins input')[1].value,
  }));
  check('the big blind tracks the small one at 2x', shape.bb === '0.30', `big blind reads ${shape.bb}`);
  check(
    'the buy-ins follow the blinds to a sane depth',
    shape.min === '15' && shape.max === '60',
    `buy-ins ${shape.min} – ${shape.max} (50–200bb of 0.30 expected)`
  );

  await sleep(200);
  await page.screenshot({ path: 'screenshots/create-game-custom.png' });
  console.log('saved create-game-custom.png');

  // Going back restores the tiers.
  await page.evaluate(() => document.querySelector('.create__customBtn').click());
  await waitFor(page, '.tier', 3000);
  const backToTiers = await page.evaluate(() => document.querySelectorAll('.tier').length);
  check('backing out brings the tiers back', backToTiers === 4, `${backToTiers} tiers`);

  // And the server holds both lines — real dollars per buy-in, and the blinds
  // that would smuggle them in.
  const tryCreate = (body) =>
    fetch(`${API}/api/tables`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

  const deep = await tryCreate({ name: 'Way Too Deep', smallBlind: 50, minBuyIn: 2000, maxBuyIn: 100000 });
  check(
    'the server refuses a buy-in beyond the band',
    deep.status === 400 && /Buy-ins must be/.test(deep.body.error ?? ''),
    `${deep.status} ${JSON.stringify(deep.body)}`
  );

  const nosebleed = await tryCreate({ name: 'Nosebleed Stakes', smallBlind: 500 });
  check(
    'the server refuses blinds above the top tier',
    nosebleed.status === 400 && /Blinds must be/.test(nosebleed.body.error ?? ''),
    `${nosebleed.status} ${JSON.stringify(nosebleed.body)}`
  );

  const offTier = await tryCreate({ name: 'Fifteen Cent Game', smallBlind: 15 });
  check(
    'the server accepts an off-tier blind',
    offTier.status === 201 && offTier.body.table?.bigBlind === 30,
    `${offTier.status} ${JSON.stringify(offTier.body)}`
  );

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
