// Opens the replay page in headless Chrome at phone width: no sideways scrolling, every BscScan link of the data is
// there, and loading it asks nothing from anywhere but its own server. Long handles start folded and can be copied.
// With the browser offline, or the node unreachable, “Run the checks” says “Not checked” and shows no “Pass”.
// The home and Flap pages must link the testnet launches.
// With LIVE=1 it also blocks the decryption module and Zama's relayer in turn (same result), then runs the checks
// against BSC testnet and expects five passes. That needs the public node and relayer, so CI does not do it.
//   node scripts/check-replay-page.mjs http://127.0.0.1:5198/ [screenshot.png]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { open } from './browser.mjs';

const [app, shot] = process.argv.slice(2);
assert.ok(app, 'give the address of the app');
const data = JSON.parse(readFileSync(new URL('../web/src/replay.json', import.meta.url), 'utf8'));
const LIVE = !!process.env.LIVE;
const hashes = [data.open, data.close, data.finalize, ...data.bids.flatMap((b) => [b.sealed, b.claim])]
  .map((s) => s.tx).concat(data.bids.map((b) => b.shield));

setTimeout(() => { console.error('timed out'); process.exit(1); }, 300_000).unref();
const page = await open({ app, rpcUrl: 'http://127.0.0.1:9', address: `0x${'0'.repeat(40)}`, width: 375, height: 740 });
try {
  await page.go('#/');
  await page.seen('Walk through a real sale, no wallet', 20_000);
  await page.js('document.fonts.ready.then(() => true)');
  const resize = (width, height) => page.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await resize(320, 568);
  assert.ok(await page.js(`document.querySelector('a[href="#/replay"]').getBoundingClientRect().bottom <= innerHeight`), 'replay link below the first screen');
  assert.ok(await page.js('document.documentElement.scrollWidth') <= 320, 'the home page is too wide');
  await resize(375, 740);
  // The two launches on testnet: linked from the home page, and the Flap page fits a phone.
  const launches = ['0x966571ea5f926c364db87449dcb99d5db67beaa4f3c4bba8ffcf6fd91698a4a9', '0x7dcbaf04944063030a63781df385fa42fd8e2d8b916d77898783875e79bdfa16'];
  const txLinks = () => page.js(`[...document.querySelectorAll('main a[href*="/tx/"]')].map((a) => a.href)`);
  const home = await txLinks();
  for (const h of launches) assert.ok(home.includes(`https://testnet.bscscan.com/tx/${h}`), `the home page does not link ${h}`);
  await page.go('#/flap');
  await page.seen('Against Flap’s real Portal', 20_000);
  assert.ok((await txLinks()).includes(`https://testnet.bscscan.com/tx/${launches[0]}`), 'the Flap page does not link its launch');
  assert.ok(await page.js('document.documentElement.scrollWidth') <= 375, 'the Flap page is too wide');
  console.log('ok  #/ and #/flap at 375 px: launch transactions linked');
  await page.go('#/replay');
  await page.seen('Published afterwards', 20_000);
  const found = await page.js(`(() => ({
    width: document.documentElement.scrollWidth,
    wide: [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > 375.5).length,
    links: [...document.querySelectorAll('main a[href*="/tx/"]')].map((a) => a.href),
    text: document.querySelector('main').innerText,
  }))()`);
  assert.ok(found.width <= 375, `page is ${found.width} px wide`);
  assert.equal(found.wide, 0, 'something sticks out past 375 px');
  for (const h of hashes) assert.ok(found.links.includes(`https://testnet.bscscan.com/tx/${h}`), `missing link to ${h}`);
  assert.equal(found.links.length, hashes.length + 2); // plus the two launches
  for (const t of ['This is a replay', 'What this sale revealed', 'Bids with a limit above 2.00 add up to 250.00 USDC.',
    'Selling all 200 lots at that price takes 400.00 USDC', 'at 2.50, it would take 500.00', 'the remaining 150.00 USDC',
    'the issuer’s account sent all 4']) {
    assert.ok(found.text.includes(t), `missing: ${t}`);
  }
  if (shot) await page.shot(shot);
  // Loading the replay page directly, not from the home page, so that only its own requests are counted.
  await page.cdp('Page.navigate', { url: 'about:blank' });
  await page.go('#/replay');
  await page.seen('Published afterwards', 20_000);
  await new Promise((r) => setTimeout(r, 1500));
  const outside = await page.js(`performance.getEntriesByType('resource').map((e) => e.name).filter((n) => !n.startsWith(location.origin))`);
  assert.deepEqual(outside, [], 'the replay page made a request elsewhere');
  assert.deepEqual(page.errors, []);
  console.log(`ok  #/replay at 375 px: ${hashes.length} transaction links, no outside requests`);

  const handles = data.bids.flatMap((b) => [b.sealed.rung, b.sealed.budget, b.claim.spend, b.claim.tokens]);
  const main = () => page.js(`document.querySelector('main').innerText`);
  const folded = await main();
  assert.ok(handles.every((h) => !folded.includes(h) && folded.includes(`${h.slice(0, 10)}…${h.slice(-6)}`)), 'handles are not folded');
  await page.js(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })`);
  await page.click('Copy');
  assert.equal(await page.js('window.__copied'), handles[0]);
  await page.js(`document.querySelectorAll('.handle button[aria-expanded]').forEach((b) => b.click())`);
  await new Promise((r) => setTimeout(r, 300));
  assert.ok((await main()).includes(handles.at(-1)), 'a handle does not open');
  assert.ok(await page.js('document.documentElement.scrollWidth') <= 375, 'open handles make the page too wide');
  console.log(`ok  #/replay: ${handles.length} handles fold, open and copy`);

  await page.click('Go to the live check');
  const top = `document.getElementById('check').getBoundingClientRect().top`;
  await page.waitFor(`${top} >= -1 && ${top} < 400`, 'the button at the top to lead to the checks', 10_000);

  assert.equal(await page.js('document.activeElement.id'), 'check', 'the jump to the checks left keyboard focus behind');
  for (const type of ['keyDown', 'keyUp']) {
    await page.cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  }
  assert.equal(await page.js('document.activeElement.innerText'), 'Run the checks');

  /** `who` is the part that has to be named as the one that failed. */
  const notChecked = async (what, who) => {
    await page.click('Run the checks');
    await page.waitFor(`!!document.querySelector('.audit .error, .audit .checks')`, what, 50_000);
    const text = await page.js(`document.querySelector('.audit .outcome').innerText`);
    assert.match(text, /^Not checked\./, `${what}: ${text}`);
    assert.ok(text.includes(who), `${what}: ${text}`);
    assert.equal(await page.js(`document.querySelectorAll('.audit .checks li').length`), 0);
    console.log(`ok  #/replay, ${what}: not checked`);
  };
  await page.cdp('Network.enable');
  const network = (offline) => page.cdp('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await network(true);
  await notChecked('browser offline', 'This browser is offline.');
  await network(false);
  // The page falls back to backup nodes, so all of them have to be blocked.
  const nodes = ['*publicnode.com*', '*data-seed-prebsc*'];
  await page.cdp('Network.setBlockedURLs', { urls: nodes });
  await notChecked('node unreachable', 'The public BSC testnet node');

  if (LIVE) {
    // These two come after a successful chain read, so they need the public node. The page's own decryption module has
    // “zama” in its file name, so each is blocked by its exact address.
    await page.cdp('Network.setBlockedURLs', { urls: ['*/assets/fhe-zama*'] });
    await notChecked('decryption code missing', 'The decryption code did not load');
    // A fresh document, because some browsers keep a module that failed to load until the page is reloaded.
    await page.cdp('Network.setBlockedURLs', { urls: ['*://relayer.testnet.zama.org/*'] });
    await page.cdp('Page.navigate', { url: 'about:blank' });
    await page.go('#/replay');
    await notChecked('relayer unreachable', 'Zama’s relayer');
    // The same page recovers without a reload.
    await page.cdp('Network.setBlockedURLs', { urls: [] });
    await page.click('Run the checks');
    await page.waitFor(`!!document.querySelector('.audit .error, .audit .checks')`, 'the live checks', 60_000);
    const passed = await page.js(`[...document.querySelectorAll('.audit .checks li')].map((l) => l.className)`);
    assert.deepEqual(passed, Array(5).fill('ok'), await page.js(`document.querySelector('.audit .outcome').innerText`));
    assert.ok(await page.js('document.documentElement.scrollWidth') <= 375);
    console.log('ok  #/replay, live: five checks pass at 375 px, no wallet');
    // With only the first node down, the backups have to serve the chain reads and the decryption alike.
    await page.cdp('Network.setBlockedURLs', { urls: nodes.slice(0, 1) });
    await page.cdp('Page.navigate', { url: 'about:blank' });
    await page.go('#/replay');
    await page.click('Run the checks');
    await page.waitFor(`!!document.querySelector('.audit .error, .audit .checks')`, 'the checks on a backup node', 90_000);
    assert.equal(await page.js(`document.querySelectorAll('.audit .checks li.ok').length`), 5, await page.js(`document.querySelector('.audit .outcome').innerText`));
    console.log('ok  #/replay, live: first node down, five checks pass');
  }
} finally {
  await page.close();
}
