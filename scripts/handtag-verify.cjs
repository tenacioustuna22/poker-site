// The hand tag on a phone, both positions: mid-hand it must clear the
// player's own nametag bubble (and everything else), at showdown it must
// clear the Show pills. Boxes, not eyeballs.
const puppeteer = require('puppeteer');

// Retarget with VERIFY_API / VERIFY_APP to run the same checks elsewhere — the
// production build served from a restored clone, for instance:
//   VERIFY_API=http://localhost:4320 VERIFY_APP=http://localhost:4320 node scripts/ui-verify.cjs
const API = process.env.VERIFY_API || 'http://localhost:4000';
const APP = process.env.VERIFY_APP || 'http://localhost:5173';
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

const tagBoxes = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const hits = (t, sel) =>
      t
        ? [...document.querySelectorAll(sel)].filter((s) => {
            const r = s.getBoundingClientRect();
            return t.left < r.right && t.right > r.left && t.top < r.bottom && t.bottom > r.top;
          }).length
        : null;
    const tag = box(document.querySelector('.tbl__myHand'));
    return {
      tag: Boolean(tag),
      bubbleHits: hits(tag, '.seat--me .seat__bubble'),
      showHits: hits(tag, '.tbl__showTag'),
      cardHits: hits(tag, '.tbl__myCards .pcard'),
    };
  });

(async () => {
  const browser = await puppeteer.launch({ protocolTimeout: 60000 });
  const alice = await post('/auth/login', { username: 'ui_alice', password: 'password1' });
  const bob = await post('/auth/login', { username: 'ui_bob', password: 'password1' });
  if (!alice.token || !bob.token) throw new Error('logins failed');

  const { table } = await post(
    '/tables',
    { name: 'Tag Verify', smallBlind: 5, bigBlind: 10, minBuyIn: 500, maxBuyIn: 2000, maxSeats: 2 },
    alice.token
  );

  const open = async (token, width) => {
    const p = await browser.newPage();
    p.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
    await p.setViewport({ width, height: 844 });
    await p.goto(APP, { waitUntil: 'domcontentloaded' });
    await p.evaluate((t) => sessionStorage.setItem('token', t), token);
    await p.goto(`${APP}/table/${table.id}`, { waitUntil: 'networkidle0' });
    return p;
  };
  // pb is a deliberately short desktop window: the oval compresses until the
  // nametag bubble overlaps the cards' bottom edge — where the Show pills
  // live, and where they once vanished beneath it.
  const pa = await open(alice.token, 390);
  const pb = await open(bob.token, 1280);
  await pb.setViewport({ width: 1280, height: 760 });

  await clickBtn(pa, 'Take this seat');
  await clickBtn(pa, 'Take seat');
  await sleep(400);
  await clickBtn(pb, 'Take this seat');
  await clickBtn(pb, 'Take seat');

  // Mid-hand on the phone: the tag must sit clear of the nametag bubble,
  // the cards, and (nonexistent yet) show pills.
  await waitFor(pa, '.tbl__myHand');
  await pa.bringToFront();
  await sleep(400);
  // (No card-box check: the rotated cards' bounding boxes dip below their
  // visible corners, so grazing them is a false positive — the pill riding
  // the cards' bottom edge is the intended look.)
  const during = await tagBoxes(pa);
  check('mid-hand: the tag renders', during.tag, JSON.stringify(during));
  check('mid-hand: clear of the nametag bubble', during.bubbleHits === 0, JSON.stringify(during));
  await pa.screenshot({ path: 'screenshots/handtag-midhand.png' });

  // All-in and runout: show pills appear; the tag must drop below them and
  // still not touch the bubble.
  await myAction(pa, 'Raise');
  await waitFor(pa, '.sizer');
  await clickBtn(pa, 'ALL-IN');
  await pa.evaluate(() => [...document.querySelectorAll('.sizer__confirm .act--brass')][0].click());
  await myAction(pb, 'Call');
  await clickBtn(pa, 'Run it once');

  // Mid-runout, desktop, short window: every Show pill must win the hit test
  // against the nametag bubble — visible and tappable, not buried under it.
  await pb.bringToFront();
  await waitFor(pb, '.tbl__showTag');
  const pills = await pb.evaluate(() => {
    const bubble = document.querySelector('.seat--me .seat__bubble')?.getBoundingClientRect();
    const tags = [...document.querySelectorAll('.tbl__myCards .tbl__showTag')];
    const buried = tags.filter((t) => {
      const r = t.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !(hit === t || t.contains(hit) || t.closest('.tbl__hole')?.contains(hit));
    });
    const nearBubble = tags.filter((t) => {
      const r = t.getBoundingClientRect();
      return bubble && r.left < bubble.right && r.right > bubble.left && r.top < bubble.bottom && r.bottom > bubble.top;
    });
    return { tags: tags.length, buried: buried.length, overlappingBubble: nearBubble.length };
  });
  check(
    'desktop short window: the pills geometrically overlap the bubble (the trap is armed)',
    pills.tags === 2 && pills.overlappingBubble > 0,
    JSON.stringify(pills)
  );
  check(
    'and every pill still wins the hit test — tappable, not buried',
    pills.buried === 0,
    JSON.stringify(pills)
  );
  await pb.screenshot({ path: 'screenshots/desktop-show-pills.png' });

  await waitFor(pa, '.oval__result', 25000);
  await pa.bringToFront();
  await sleep(400);
  const showdown = await tagBoxes(pa);
  if (showdown.tag) {
    check('showdown: clear of the Show pills', showdown.showHits === 0, JSON.stringify(showdown));
    check('showdown: still clear of the nametag bubble', showdown.bubbleHits === 0, JSON.stringify(showdown));
  } else {
    check('showdown: the tag renders', false, 'no .tbl__myHand at showdown');
  }
  await pa.screenshot({ path: 'screenshots/handtag-showdown.png' });

  await clickBtn(pb, 'Leave table').catch(() => {});
  await clickBtn(pa, 'Leave table').catch(() => {});
  await browser.close();
  process.exit(failures ? 1 : 0);
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
