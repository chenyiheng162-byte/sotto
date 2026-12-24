// Opens the replay page in headless Chrome at phone width: no sideways scrolling, every BscScan link of the data is
// there, and the page asks nothing from anywhere but its own server (so it cannot read or write the chain).
//   node scripts/check-replay-page.mjs http://127.0.0.1:5198/ [screenshot.png]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { open } from './browser.mjs';

const [app, shot] = process.argv.slice(2);
assert.ok(app, 'give the address of the app');
const data = JSON.parse(readFileSync(new URL('../web/src/replay.json', import.meta.url), 'utf8'));
const hashes = [data.open, data.close, data.finalize, ...data.bids.flatMap((b) => [b.sealed, b.claim])]
  .map((s) => s.tx).concat(data.bids.map((b) => b.shield));

setTimeout(() => { console.error('timed out'); process.exit(1); }, 60_000).unref();
const page = await open({ app, rpcUrl: 'http://127.0.0.1:9', address: `0x${'0'.repeat(40)}`, width: 375, height: 740 });
try {
  await page.go('#/');
  await page.seen('Walk through a real sale, no wallet', 20_000);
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
  assert.equal(found.links.length, hashes.length);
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
} finally {
  await page.close();
}
