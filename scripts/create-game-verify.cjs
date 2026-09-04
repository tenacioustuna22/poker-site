// Drives the create-a-game modal: the four tiers come from the server, picking
// one fills the house buy-ins, and custom amounts are held inside the band.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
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

  const blindInputs = await page.evaluate(() => document.querySelectorAll('.create__blinds input').length);
  check('custom offers both blinds as their own inputs', blindInputs === 2, `${blindInputs} inputs`);

  const band = await page.evaluate(() => document.querySelector('.create__hint').textContent.trim());
  check(
    'custom states the two hard lines and nothing else',
    /2\.00 big blind/.test(band) && /one big blind to 300\.00 tokens/.test(band),
    `hint reads: ${band}`
  );

  // Type new blinds: the buy-ins are the creator's own numbers and must not be
  // rewritten underneath them.
  const before = await page.evaluate(() => ({
    min: document.querySelectorAll('.create__buyins input')[0].value,
    max: document.querySelectorAll('.create__buyins input')[1].value,
  }));
  await page.evaluate(() => {
    const set = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const [sb, bb] = document.querySelectorAll('.create__blinds input');
    set(sb, '0.15');
    set(bb, '0.45');
  });
  await sleep(250);
  const after = await page.evaluate(() => ({
    min: document.querySelectorAll('.create__buyins input')[0].value,
    max: document.querySelectorAll('.create__buyins input')[1].value,
  }));
  check(
    'changing the blinds leaves the buy-ins alone',
    after.min === before.min && after.max === before.max,
    `buy-ins moved from ${before.min}–${before.max} to ${after.min}–${after.max}`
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

  const nosebleed = await tryCreate({ name: 'Nosebleed Stakes', smallBlind: 150, bigBlind: 300 });
  check(
    'the server refuses blinds above the ceiling',
    nosebleed.status === 400 && /Blinds must be/.test(nosebleed.body.error ?? ''),
    `${nosebleed.status} ${JSON.stringify(nosebleed.body)}`
  );

  const backwards = await tryCreate({ name: 'Backwards Blinds', smallBlind: 50, bigBlind: 25 });
  check(
    'the server refuses a small blind above the big one',
    backwards.status === 400 && /Blinds must be/.test(backwards.body.error ?? ''),
    `${backwards.status} ${JSON.stringify(backwards.body)}`
  );

  const lopsided = await tryCreate({ name: 'Lopsided Game', smallBlind: 15, bigBlind: 45 });
  check(
    'the server accepts blinds of any shape inside the lines',
    lopsided.status === 201 && lopsided.body.table?.bigBlind === 45,
    `${lopsided.status} ${JSON.stringify(lopsided.body)}`
  );

  const bbOnly = await tryCreate({ name: 'Big Blind Only', smallBlind: 0, bigBlind: 20 });
  check(
    'a zero small blind is a legal game',
    bbOnly.status === 201 && bbOnly.body.table?.smallBlind === 0,
    `${bbOnly.status} ${JSON.stringify(bbOnly.body)}`
  );

  const noBlinds = await tryCreate({ name: 'No Blinds At All', smallBlind: 0, bigBlind: 0 });
  check(
    'a zero big blind is not',
    noBlinds.status === 400 && /Blinds must be/.test(noBlinds.body.error ?? ''),
    `${noBlinds.status} ${JSON.stringify(noBlinds.body)}`
  );

  const negative = await tryCreate({ name: 'Negative Blind', smallBlind: -5, bigBlind: 20 });
  check(
    'a negative blind is refused, not defaulted',
    negative.status === 400 && /Blinds must be/.test(negative.body.error ?? ''),
    `${negative.status} ${JSON.stringify(negative.body)}`
  );

  // And the lobby keeps the house four on top, however cheap a player room is.
  const { tables: lobby } = await fetch(`${API}/api/tables`, {
    headers: { authorization: `Bearer ${auth.token}` },
  }).then((r) => r.json());
  const listedNames = lobby.map((t) => t.name);
  const houseFour = ['Micro Stakes', 'Small Stakes', 'Medium Stakes', 'Large Stakes'];
  check(
    'the house tables anchor the top of the lobby',
    houseFour.every((n, i) => listedNames[i] === n),
    `lobby order starts: ${listedNames.slice(0, 5).join(', ')}`
  );

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
