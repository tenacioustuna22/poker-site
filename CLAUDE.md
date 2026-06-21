# Claude Instructions — Texas Hold 'Em Poker Project

For full product requirements, see [docs/PRD.md](docs/PRD.md).

## Project Constraints

- Run on localhost only; no public deployment
- In-site currency uses two names: **tokens** (account balance) and **chips** (active in a game)

## Design References

Two screenshots from ClubWPT Gold are saved in [screenshots/reference/](screenshots/reference/) and must be used as the primary visual reference for this project's look and feel:

- [gameplay.jpg](screenshots/reference/reference-1.png) — the active game table: dark felt surface, oval table layout, player avatar bubbles with chip counts around the perimeter, pot amounts displayed in the center, subtle ambient lighting
- [frontpage.png](screenshots/reference/reference-2.png) — the lobby/game list: dark sidebar nav with game type filters, a scrollable table list with stake/player info, and a promotional panel on the right

When building any UI — the lobby, game table, player HUD, or any other screen — open and consult these references first. Match the overall dark theme, typography weight, layout density, and spatial rhythm shown in these screenshots. Do not default to generic poker UI patterns; use these images as the target aesthetic.

## Skills to Use

### Frontend Design
Invoke the `frontend-design` skill before starting any new UI component, page layout, or visual redesign. This project should feel polished and professional — on par with established poker sites — so intentional design decisions matter from the start.

Use it when:
- Building a new page or major UI section (lobby, game table, profile, deposit flow)
- Choosing a color palette, typography, or card/chip visual style
- Unsure how a layout should be structured or what the visual hierarchy should be

### Code Review
Use `/code-review` after completing any significant feature, especially game logic, transaction handling, or real-time backend updates.

### Verify
Use `/verify` after implementing UI changes to confirm the feature works correctly in the browser before reporting it done.

### Screenshots with Puppeteer
Before reporting any UI work as complete, take a screenshot using Puppeteer to visually confirm the result. Do not rely solely on the code being correct — always verify what actually renders.

How to take a screenshot:
1. Ensure the dev server is running on localhost
2. Use a short Puppeteer script to navigate to the relevant page/state and save a screenshot to `screenshots/`
3. Read the saved screenshot file to visually inspect it
4. If something looks wrong, fix it and re-screenshot before reporting done

Example script pattern:
```js
// scripts/screenshot.js
const puppeteer = require('puppeteer');
const browser = await puppeteer.launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
await page.goto('http://localhost:3000');
await page.screenshot({ path: 'screenshots/page-name.png', fullPage: true });
await browser.close();
```

Run it with: `node scripts/screenshot.js`

When to screenshot:
- After building or changing any page layout or component
- After fixing a visual bug
- After any styling changes
- Before and after a significant UI change to compare

## Coding Conventions

- No comments unless the "why" is genuinely non-obvious
- No over-engineering: implement what is asked, not anticipated future needs
- Backend must keep token balances current in real time — player funds must survive a disconnect at any point mid-hand
- Hand evaluation logic must be airtight: chopped pots, all-in side pots, and split pots must all be handled correctly
