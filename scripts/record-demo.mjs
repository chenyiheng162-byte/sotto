// Records the silent, captioned demo from the published app, without a wallet and without sending a transaction.
//   gh run view <run id> -R chenyiheng162-byte/sotto --log > ci.log      a CI run of the commit that is published
//   CI_LOG=ci.log CI_RUN=<run id> FFMPEG=path node scripts/record-demo.mjs demo.mp4
// Writes demo.mp4, demo.jpg (cover) and demo.srt (the burnt-in captions as text). APP=… records another copy, KEEP=1 keeps the frames.
// Stills are held for as long as their caption needs, and scrolling is drawn frame by frame, so a slow machine gives the
// same video. The wait for “Run the checks” is the only part that plays in real time.
// Captions sit in a band under the page, never on top of it. Each scene first checks that the page says what the
// caption says, and stops the recording if it does not.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { open, sleep } from './browser.mjs';

const out = resolve(process.argv[2] ?? 'demo.mp4');
const APP = process.env.APP ?? 'https://chenyiheng162-byte.github.io/sotto/';
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const TICK = 40; // ms per frame, 25 frames per second
// The picture is always 1920 × 1080. The replay page is one narrow column, so it is laid out in a smaller window and drawn
// larger. The caption band keeps its size in the picture: its lengths are written for a 1280-pixel window and scaled by `k`.
const BAND = 112;
let width = 1280;
let k = 1;

assert.ok(process.env.CI_LOG && process.env.CI_RUN, 'set CI_LOG and CI_RUN, see the top of this file');
const log = readFileSync(process.env.CI_LOG, 'utf8').split('\n').map((l) => l.replace(/^.*?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').trimEnd());
const summary = log.find((l) => /^\s*\d+ passing/.test(l))?.trim();
assert.match(summary ?? '', /^60 passing/, 'the captions say 60 tests');
assert.ok(!log.some((l) => /^\s*\d+ failing/.test(l)));
// The checkout step prints the commit that was tested right after this command.
const head = log[log.findIndex((l) => l.includes('git log -1 --format=%H')) + 1];
assert.match(head ?? '', /^[0-9a-f]{40}$/, 'no commit in the CI log');
const wanted = ['clears at the highest price', 'matches the reference model', 'rejects a forged certificate', 'lets only the bidder decrypt',
  'keeps the rest of the demand curve', 'gives away a lone bid', 'agrees with the certificate', 'follows the grants'];
const lines = wanted.map((w) => log.find((l) => l.includes(`✔ ${w}`))?.trim());
assert.ok(lines.every(Boolean), 'a test named on the card is missing from the log');

const dir = mkdtempSync(join(tmpdir(), 'sotto-demo-'));
const frames = [];
const captions = [];
let clock = 0;
const limit = setTimeout(() => { console.error('timed out'); process.exit(1); }, 900_000);
const page = await open({ app: APP, rpcUrl: 'http://127.0.0.1:9', address: `0x${'0'.repeat(40)}`, width: 1280, height: 720 });
const layout = async (w) => {
  width = w;
  k = w / 1280;
  await page.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: (w * 9) / 16, deviceScaleFactor: 1920 / w, mobile: false });
};
/** Where the band starts, in CSS pixels. */
const view = () => (width * 9) / 16 - BAND * k;
await layout(1280);
await page.cdp('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });

const grab = async (ms) => {
  const hold = Math.max(1, Math.round(ms / TICK)) * TICK;
  const { data } = await page.cdp('Page.captureScreenshot', { format: 'png' });
  const file = join(dir, `f${String(frames.length).padStart(5, '0')}.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, ms: hold });
  clock += hold;
};
const endCaption = () => { if (captions.length) captions.at(-1).end ??= clock; };
/** Shows a caption. `label` says where the picture comes from and stays until it is replaced. */
let source = '';
const write = async (text, label = source) => {
  source = label;
  endCaption();
  captions.push({ start: clock, text });
  await page.js(`(() => {
    let b = document.getElementById('band');
    if (!b) {
      b = document.createElement('div');
      b.id = 'band'; b.popover = 'manual';
      b.style.cssText = 'position:fixed;inset:auto 0 0 0;width:100%;height:calc(${BAND}px * var(--k));margin:0;border:0;box-sizing:border-box;padding:calc(10px * var(--k)) calc(64px * var(--k)) 0;background:#0b1220;color:#fff;text-align:left;overflow:hidden;';
      b.innerHTML = '<div style="font:600 calc(14px * var(--k))/calc(20px * var(--k)) system-ui;letter-spacing:.03em;color:#b6c6da"></div><div style="font:600 calc(23px * var(--k))/calc(32px * var(--k)) system-ui;margin-top:calc(4px * var(--k));text-wrap:pretty"></div>';
      document.documentElement.append(b);
      document.body.style.paddingBottom = '${BAND + 40}px';
    }
    b.style.setProperty('--k', ${k});
    b.children[0].textContent = ${JSON.stringify(label)};
    b.children[1].textContent = ${JSON.stringify(text)};
    if (!b.matches(':popover-open')) b.showPopover();
  })()`);
  const lines = await page.js(`Math.round(document.getElementById('band').children[1].getBoundingClientRect().height / ${32 * k})`);
  assert.ok(Math.abs(await page.js(`document.getElementById('band').getBoundingClientRect().top`) - view()) < 1, 'the caption band is not where it should be');
  assert.ok(lines <= 2, `caption takes ${lines} lines: ${text}`);
};
/** Long enough to read: 17 characters per second plus a moment to look, never under 4.5 seconds. */
const reading = (text) => Math.max(4500, 1000 + (text.length / 17) * 1000);
const say = async (text, label) => {
  await write(text, label);
  await sleep(120);
  await grab(reading(text));
};
const glide = async (to) => {
  const [from, max] = await page.js('[window.scrollY, document.documentElement.scrollHeight - innerHeight]');
  const end = Math.min(max, Math.max(0, Math.round(to)));
  const n = Math.min(24, Math.max(10, Math.round(Math.abs(end - from) / 40)));
  if (Math.abs(end - from) < 2) return;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    await page.js(`window.scrollTo({ top: ${from + (end - from) * (t * t * (3 - 2 * t))}, behavior: 'instant' })`);
    await grab(TICK);
  }
};
/** The element expression `el` ends up `gap` pixels under the top edge. */
const to = async (el, gap = 24) => glide(await page.js(`(${el}).getBoundingClientRect().top + window.scrollY - ${gap}`));
const mark = (...els) => page.js(`(() => {
  document.querySelectorAll('[data-mark]').forEach((e) => { e.style.outline = ''; e.style.outlineOffset = ''; delete e.dataset.mark; });
  for (const e of [${els.join(',')}].flat()) { e.dataset.mark = 1; e.style.outline = '3px solid #d9480f'; e.style.outlineOffset = '4px'; }
})()`);
/** Nothing that is pointed at may sit outside the picture or under the caption band. */
const visible = async () => assert.ok(await page.js(`[...document.querySelectorAll('[data-mark]')].every((e) => {
  const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= ${view()}; })`), `marked element is not in view: ${captions.at(-1).text}`);
const point = async (...els) => { await mark(...els); await visible(); };
const has = async (...texts) => {
  const text = await page.js(`document.querySelector('main').innerText`);
  for (const t of texts) assert.ok(text.includes(t), `the page does not say: ${t}`);
};
const withText = (selector, text) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.includes(${JSON.stringify(text)}))`;
const step = (n) => `document.querySelectorAll('ol.steps > li')[${n - 1}]`;
const press = async (text) => {
  await point(withText('a, button', text));
  await grab(1000);
  await mark();
  await page.js(`(${withText('a, button', text)}).click()`);
};

const LIVE = 'PUBLISHED APP, NO WALLET';
const REPLAY = 'REPLAY PAGE  |  data recorded from BSC testnet  |  a script played the issuer and all 4 bidders';
const SALE = 'LIVE SALE PAGE  |  read from BSC testnet while recording  |  no wallet connected';

try {
  await page.go('#/');
  await page.seen('Cleared at', 40_000);
  await page.js('document.fonts.ready.then(() => 1)');

  // 1. The problem, in one sentence, then the idea.
  await say('Public bids show bots what others will pay, so token launches get sniped.', LIVE);
  await has('every winner pays the same price', 'three numbers');
  await say('Sotto sells new tokens by sealed bid. Price and budget are encrypted in the browser, and every winner pays the same price.');
  await press('Walk through a real sale, no wallet');

  // 2. The replay.
  await page.seen('Published afterwards');
  await layout(1040);
  await page.js(`window.scrollTo({ top: 0, behavior: 'instant' })`);
  await has('settled on BSC testnet on 18 December 2026', 'We ran it ourselves');
  await say('This is a replay of a real sale that settled on BSC testnet on 18 December 2026. It was our own test, with 4 scripted bidders.', REPLAY);

  await write('Step 1, sealed bids. On chain, a limit price and a budget are only handles that point to encrypted values.');
  await to(step(1));
  await point(`[...${step(1)}.querySelectorAll('dl')].slice(0, 2)`);
  await grab(reading(captions.at(-1).text));
  const bidTx = `[...${step(1)}.querySelectorAll('a[href*="/tx/"]')].filter((a) => a.innerText === 'Bid transaction')`;
  const href = await page.js(`${bidTx}[0].href`);
  assert.match(href, /^https:\/\/testnet\.bscscan\.com\/tx\/0x[0-9a-f]{64}$/);
  await write(`Every step links to its transaction on BSC testnet. Bid 1: ${href.replace('https://', '').slice(0, 34)}…${href.slice(-6)}`);
  await point(`${bidTx}.slice(0, 2)`);
  await grab(reading(captions.at(-1).text));

  await mark();
  await write('Step 2, close. Anyone can call it. The contract finds the clearing price while every bid stays encrypted.');
  await to(step(2));
  await has('finds the clearing price while every bid stays encrypted');
  await point(withText('ol.steps a', 'Close transaction'));
  await grab(reading(captions.at(-1).text));

  await mark();
  await write('Step 3, certificate. Three numbers are opened: the price, 2.00; the demand at it, 450; and the demand above it, 250.');
  await to(step(3));
  assert.deepEqual(await page.js(`[...${step(3)}.querySelectorAll('dl.facts dd')].slice(0, 3).map((d) => d.innerText)`), ['2.00 USDC', '450.00 USDC', '250.00 USDC']);
  await point(`[...${step(3)}.querySelectorAll('dl.facts > div')].slice(0, 3)`);
  await grab(reading(captions.at(-1).text));
  await has('takes 400.00 USDC', 'at 2.50, it would take 500.00');
  await point(withText('ol.steps p', 'Why 2.00?'));
  await say('At 2.00, demand of 450 covers the 400 needed. At 2.50, 250 does not cover 500. So 2.00 is the highest price that sells everything.');

  await mark();
  await write('Step 4, claim. Every bid gets the same two encrypted transfers, tokens and a refund, each claim with its own transaction.');
  await to(step(4));
  await has('two encrypted transfers, tokens and a refund');
  await point(`[...${step(4)}.querySelectorAll('a[href*="/tx/"]')].slice(0, 2)`);
  await grab(reading(captions.at(-1).text));
  await mark();
  await to(withText('a', 'Open this sale’s live page'), 400);
  await press('Open this sale’s live page');

  // 3. The live sale and its checks.
  await layout(1280);
  await page.seen('Check the result yourself', 40_000);
  await page.waitFor(`document.querySelectorAll('table.access tbody tr').length === 4`, 'the access list', 40_000);
  await page.js(`window.scrollTo({ top: 0, behavior: 'instant' })`);
  await has('2.00 USDC per lot.', 'Everything sold');
  await say('The same sale on its live page. Anyone can check the result here, without a wallet.', SALE);
  await to(`document.querySelector('.columns')`, 40);
  const began = clock;
  await press('Run the checks');
  await write('“Run the checks” reads the chain and asks Zama’s relayer for a fresh decryption. This wait is in real time.');
  for (let t = Date.now(); ;) {
    const done = await page.js(`!!document.querySelector('.audit .checks, .checks, .outcome .error')`);
    const now = Date.now();
    await grab(done ? Math.max(TICK, reading(captions.at(-1).text) - (clock - captions.at(-1).start)) : Math.max(300, now - t));
    if (done) break;
    assert.ok(clock - began < 60_000, 'the checks take too long');
    t = now;
    await sleep(250);
  }
  assert.deepEqual(await page.js(`[...document.querySelectorAll('.checks li')].map((l) => l.className)`), Array(5).fill('ok'));
  await to(`document.querySelector('ul.checks')`, 24);
  await point(`document.querySelector('ul.checks')`);
  await say('Five checks pass: the contract applied its pricing rule to the three numbers. That they are the true sums rests on the Zama Protocol.');

  // 4. Who can read the bids.
  await mark();
  await write('Who can read these bids? Zama’s access contract says: each bidder can read their own. The issuer and the public cannot.');
  await to(withText('section', 'Who can read these bids'));
  assert.deepEqual(await page.js(`[...document.querySelectorAll('table.access tbody tr')].map((r) => [...r.cells].slice(1).map((c) => c.innerText).join())`), Array(4).fill('Yes,No,No'));
  await point(`document.querySelector('table.access').parentElement`);
  await grab(reading(captions.at(-1).text));
  await has('A bidder can let an auditor in.');
  await say('A bidder can also let an auditor read a bid. That permission is per bid and permanent.');
  await mark();

  // 5. Claims, and what gives them away later.
  await page.go('#/replay');
  await page.seen('Published afterwards');
  await layout(1040);
  await page.js(`(() => { const e = ${step(4)}; window.scrollTo({ top: e.getBoundingClientRect().top + scrollY - 24, behavior: 'instant' }); })()`);
  await has('so a claim does not show who won');
  await say('Back to the claims. Winners and losers claim in the same way, so a claim does not show who won.', REPLAY);
  await say('Unwrapping later can. A winner who turns the sale tokens into the plain ERC-20 does that in public.');

  // 6. What became public.
  await write('What became public: the price and two totals, 200 USDC bid at exactly 2.00 and 250 above it. Bidder addresses and times are public too.');
  await to(withText('section', 'What this sale revealed'));
  await has('Bids with a limit of exactly 2.00 add up to 200.00 USDC.', 'Bids with a limit above 2.00 add up to 250.00 USDC.', 'Who placed a bid, and when, is always public.');
  await point(`document.querySelector('#revealed-title').parentElement.querySelector('ul')`);
  await grab(reading(captions.at(-1).text));
  await mark();
  await has('Bid 3 (cleo): limit 2.00, budget 200 USDC');
  await write('Small sales are not private. Only bid 3 was at 2.00, so that total is its whole budget. We published these test bids to show it.');
  await to(`document.querySelector('#after-title').parentElement`, 90);
  await point(withText('main li', 'Bid 3 (cleo)'));
  await grab(reading(captions.at(-1).text));
  await say('With a single bid, the public numbers always give away its budget. The contract sets no minimum number of bids.');
  await mark();

  // 7. Tests. This card is not a page of the app: it prints lines of the CI log.
  await layout(1280);
  const card = async (html) => page.js(`(() => {
    document.getElementById('card')?.remove();
    const d = document.createElement('div');
    d.id = 'card';
    d.style.cssText = 'position:fixed;inset:0 0 ${BAND}px 0;z-index:9;background:#e7ebee;color:#14213d;padding:56px 64px;box-sizing:border-box;';
    d.innerHTML = ${JSON.stringify(html)};
    document.body.append(d);
  })()`);
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  await card(`<h2 style="margin:0 0 20px;font-size:30px">npm test on GitHub Actions</h2>
    <pre style="margin:0;font:17px/1.75 ui-monospace,Menlo,monospace;white-space:pre-wrap">${lines.map(esc).join('\n')}\n…\n\n<b style="font-size:24px;color:#0b6b50">${esc(summary)}</b></pre>`);
  await say('60 tests pass. The 47 contract tests run on a local chain with mock encryption; the sale you just saw ran on BSC testnet.',
    `SELECTED LINES OF THE CI LOG  |  commit ${head.slice(0, 7)}  |  github.com/chenyiheng162-byte/sotto/actions/runs/${process.env.CI_RUN}`);

  // 8. Where to find it.
  await card(`<div style="height:100%;display:flex;flex-direction:column;justify-content:center;gap:22px">
    <h1 style="margin:0;font-size:64px">Sotto</h1>
    <p style="margin:0;font-size:32px;font-weight:600">chenyiheng162-byte.github.io/sotto</p>
    <p style="margin:0;font-size:24px">Code: github.com/chenyiheng162-byte/sotto</p>
    <p style="margin:0;font-size:20px">Unaudited hackathon software. BSC testnet and test tokens only. Written with AI assistance.</p></div>`);
  await say('Try it without a wallet: chenyiheng162-byte.github.io/sotto', 'BNB PRIVACY HACKATHON  |  built on the Zama Protocol');
  endCaption();
  assert.deepEqual(page.errors, []);
} finally {
  clearTimeout(limit);
  await page.close();
}

const ff = (args) => {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
  if (r.status !== 0) process.exit(1);
};
writeFileSync(join(dir, 'list.txt'), `${frames.map((f) => `file '${f.file}'\nduration ${(f.ms / 1000).toFixed(3)}`).join('\n')}\nfile '${frames.at(-1).file}'\n`);
ff(['-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-t', (clock / 1000).toFixed(3),
  '-vf', 'fps=25,scale=1920:1080:out_color_matrix=bt709:out_range=tv,format=yuv420p',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'stillimage', '-crf', '20', '-g', '125', '-threads', '1',
  '-an', '-map_metadata', '-1', '-movflags', '+faststart', out]);
ff(['-i', frames[1].file, '-q:v', '3', out.replace(/\.mp4$/, '.jpg')]);
const stamp = (ms) => `${new Date(ms).toISOString().slice(11, 23).replace('.', ',')}`;
writeFileSync(out.replace(/\.mp4$/, '.srt'), captions.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n'));
if (!process.env.KEEP) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
console.log(out, `${(clock / 1000).toFixed(1)} s`, `${captions.length} captions`, `${frames.length} frames`);
