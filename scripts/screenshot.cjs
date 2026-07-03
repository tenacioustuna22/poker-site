const puppeteer = require('puppeteer');
const path = require('path');

const OUT = path.join(__dirname, '..', 'screenshots');
const URL = 'http://localhost:5173';

(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 2 });

  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.hero__title');
  await page.evaluate(() => document.fonts.ready);
  await new Promise((r) => setTimeout(r, 1800)); // let the rake ticker settle
  await page.screenshot({ path: path.join(OUT, 'auth-desktop.png') });
  console.log('saved auth-desktop.png');

  // Register a fresh user to capture the logged-in dashboard
  const username = 'shot_' + Math.floor(Math.random() * 100000);
  await page.click('.seg__btn:nth-child(2)'); // Create account
  await page.type('.field:nth-child(1) .field__input', username);
  await page.type('.field:nth-child(2) .field__input', 'hunter2secret');
  await page.click('.submit');
  await page.waitForSelector('.dash__hi', { timeout: 8000 });
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: path.join(OUT, 'dashboard-desktop.png') });
  console.log('saved dashboard-desktop.png as', username);

  // Mobile view of the auth screen
  const page2 = await browser.newPage();
  await page2.setViewport({ width: 420, height: 880, deviceScaleFactor: 2 });
  await page2.goto(URL, { waitUntil: 'networkidle0' });
  await page2.waitForSelector('.hero__title');
  await page2.evaluate(() => document.fonts.ready);
  await new Promise((r) => setTimeout(r, 1800));
  await page2.screenshot({ path: path.join(OUT, 'auth-mobile.png') });
  console.log('saved auth-mobile.png');

  await browser.close();
})();
