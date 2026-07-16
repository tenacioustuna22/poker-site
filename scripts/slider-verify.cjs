// The sizing slider should glide between notches on a spring, not teleport.
// Proof: click a preset, sample the input's rendered value every frame — we
// must see intermediate positions, and the final position must be exactly
// the preset target. Keyboard arrows must still move one small blind.
const puppeteer = require('puppeteer');

const API = 'http://localhost:4000';
const APP = 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`);
  if (!ok) failures++;
};

const post = (path, body, token) =>
  fetch(`${API}/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  }).then((r) => r.json());

async function waitFor(page, selector, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate((s) => Boolean(document.querySelector(s)), selector)) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${selector}`);
}

async function clickBtn(page, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const hit = await page.evaluate((l) => {
      const btn = [...document.querySelectorAll('button')].find(
        (b) => !b.disabled && b.textContent.trim().startsWith(l)
      );
      if (btn) btn.click();
      return Boolean(btn);
    }, label);
    if (hit) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for button "${label}"`);
}

async function myAction(page, label) {
  await waitFor(page, '.turnclock');
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const hit = await page.evaluate((l) => {
      const b = [...document.querySelectorAll('.tbl__dock .act')].find(
        (x) => !x.disabled && x.textContent.trim().startsWith(l)
      );
      if (b) b.click();
      return Boolean(b);
    }, label);
    if (hit) return;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for action "${label}"`);
}

const sliderVal = (page) =>
  page.evaluate(() => Number(document.querySelector('.dock__slider').value));

// Click a target button and record the slider's rendered value every frame
// until it has sat still for 30 straight frames (headless rAF can run at
// ~4ms/frame, so a fixed frame count is not a fixed amount of time).
async function sampleSpring(page, clickLabel) {
  return page.evaluate(async (label) => {
    const btn = [...document.querySelectorAll('button')].find(
      (b) => !b.disabled && b.textContent.trim() === label
    );
    if (!btn) throw new Error(`no button "${label}"`);
    const slider = document.querySelector('.dock__slider');
    const samples = [Number(slider.value)];
    btn.click();
    let still = 0;
    for (let i = 0; i < 2000 && still < 30; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const v = Number(slider.value);
      still = v === samples[samples.length - 1] ? still + 1 : 0;
      samples.push(v);
    }
    return samples;
  }, clickLabel);
}

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 60000 });
  const alice = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const bob = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!alice.token || !bob.token) throw new Error('logins failed — run ui-verify first');

  const { table } = await post(
    '/tables',
    { name: 'Slider Verify', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
    alice.token
  );

  const open = async (token) => {
    const p = await browser.newPage();
    p.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
    await p.setViewport({ width: 1280, height: 900 });
    await p.goto(APP, { waitUntil: 'domcontentloaded' });
    await p.evaluate((t) => sessionStorage.setItem('token', t), token);
    await p.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
    return p;
  };
  const pa = await open(alice.token);
  const pb = await open(bob.token);

  await clickBtn(pa, 'Take this seat');
  await clickBtn(pa, 'Take seat');
  await sleep(400);
  await clickBtn(pb, 'Take this seat');
  await clickBtn(pb, 'Take seat');

  // Preflop: alice (button/SB) calls, bob checks. Flop: bob checks, alice
  // opens the sizer — pot presets are on the menu with nothing to call.
  await myAction(pa, 'Call');
  await myAction(pb, 'Check');
  await myAction(pb, 'Check');
  await myAction(pa, 'Bet');
  await waitFor(pa, '.sizer');
  await pa.bringToFront();

  const start = await sliderVal(pa);
  check('sizer opens with the slider hard left (min bet 0.10)', start === 10, `value: ${start}`);

  // POT on a 20-cent pot: target 20. The thumb should pass through
  // intermediate positions and settle exactly on target.
  const potSamples = await sampleSpring(pa, 'POT');
  const potFinal = potSamples[potSamples.length - 1];
  const potBetween = potSamples.filter((v) => v > start && v < 20);
  check('preset click lands exactly on the pot-sized bet', potFinal === 20, `final: ${potFinal}`);
  check(
    'the thumb glides through intermediate positions on the way',
    potBetween.length >= 3,
    `samples: ${JSON.stringify(potSamples.slice(0, 20))}`
  );
  const overshoot = Math.max(...potSamples);
  check(
    'the spring stays inside the rail (no wild overshoot past all-in)',
    overshoot <= 20 * 1.25,
    `peak: ${overshoot}`
  );

  // ALL-IN springs the full track and still settles exactly on max.
  const trackMax = await pa.evaluate(() => Number(document.querySelector('.dock__slider').max));
  const allinSamples = await sampleSpring(pa, 'ALL-IN');
  const allinFinal = allinSamples[allinSamples.length - 1];
  const allinBetween = allinSamples.filter((v) => v > 20 && v < allinFinal);
  check('all-in settles exactly on the stack', allinFinal === trackMax, `final: ${allinFinal}, max: ${trackMax}`);
  check(
    'the long travel is animated too',
    allinBetween.length >= 5,
    `samples: ${JSON.stringify(allinSamples.slice(0, 20))}`
  );

  // Keyboard on the slider still moves one small blind per arrow.
  const backToPot = await sampleSpring(pa, 'POT');
  check('springs back down the track too', backToPot[backToPot.length - 1] === 20, `final: ${backToPot[backToPot.length - 1]}`);
  await pa.focus('.dock__slider');
  await pa.keyboard.press('ArrowRight');
  await sleep(600);
  const afterArrow = await sliderVal(pa);
  const confirmLabel = await pa.evaluate(
    () => [...document.querySelectorAll('.sizer__confirm .act--brass')][0].textContent.trim()
  );
  check(
    'arrow key still steps one small blind (0.20 → 0.25)',
    afterArrow === 25 && confirmLabel.includes('0.25'),
    `value: ${afterArrow}, confirm: ${confirmLabel}`
  );

  await pa.screenshot({ path: 'screenshots/slider-spring.png' });
  console.log('saved slider-spring.png');

  // Fold out of the hand so the table isn't left mid-decision.
  await clickBtn(pa, '‹ Back');
  await myAction(pa, 'Check');
  await clickBtn(pa, 'Leave table').catch(() => {});
  await clickBtn(pb, 'Leave table').catch(() => {});

  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
