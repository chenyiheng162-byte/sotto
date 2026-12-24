// Records a silent, captioned Flap round of under 60 seconds and burns the setting and playback speed into the picture.
// Terminal 1: npm run chain
// Terminal 2: npm run flap:local && npm run web:local
// Terminal 3: FFMPEG=path node scripts/record-flap.mjs web/public/flap-demo.mp4
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { open, rpc, sleep } from './browser.mjs';

const out = process.argv[2] ?? 'web/public/flap-demo.mp4';
const RPC = 'http://127.0.0.1:8545';
const APP = 'http://127.0.0.1:5199/';
const dir = mkdtempSync(join(tmpdir(), 'flap-video-'));
const accounts = await rpc(RPC, 'eth_accounts');
const page = await open({ app: APP, rpcUrl: RPC, address: accounts[15] });
const frames = [];
let recording = true;
let endCard = 0;

const caption = async (text, hold = 0) => {
  await page.js(`(() => {
    let c = document.getElementById('cap');
    if (!c) {
      c = document.createElement('div');
      c.id = 'cap'; c.popover = 'manual';
      c.style.cssText = 'position:fixed;inset:auto 0 18px 0;margin:0 auto;width:fit-content;max-width:1150px;border:0;border-radius:8px;padding:12px 20px;background:#0b1220;color:#fff;font:600 23px/1.4 system-ui;text-align:center;';
      document.documentElement.append(c);
    }
    c.textContent = ${JSON.stringify(text)};
    if (c.matches(':popover-open')) c.hidePopover();
    c.showPopover();
  })()`);
  await sleep(hold);
};
const scroll = (selector, block = 'center') =>
  page.js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ behavior: 'smooth', block: '${block}' })`);
const top = () => page.js('window.scrollTo({ top: 0, behavior: "smooth" })');
const rows = (n) => page.waitFor(`document.querySelectorAll('#mine tbody tr').length === ${n}`, 'bid rows');

try {
  await page.go('#/flap');
  await page.seen('New launch');
  await page.connect();
  const film = (async () => {
    while (recording) {
      const t = Date.now();
      const shot = await page.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 88 }).catch(() => undefined);
      if (!shot) { await sleep(200); continue; }
      const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
      frames.push({ file, t });
      await sleep(Math.max(0, 150 - (Date.now() - t)));
    }
  })();

  await caption('Sotto on Flap Pool Launch: a sealed-bid raise that opens the token pool', 4000);
  await caption('A creator opens a launch', 800);
  await page.click('Open the sealed round');
  await page.seen('Place a sealed bid');
  await caption('The sealed round is open: nobody can see demand at any price', 3500);
  await scroll('#budget');
  await page.click('Make 5 BNB confidential');
  await caption('WBNB is made confidential first, apart from any bid', 800);
  await page.waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
  for (const [i, [rung, budget]] of [[3, '1.5'], [1, '1'], [0, '2']].entries()) {
    await page.js(`document.querySelectorAll('.rung button')[${3 - rung}].click()`);
    await scroll('#budget');
    await caption(`Sealed bid ${i + 1} of 3: limit price and budget go in encrypted (mock here)`, 500);
    await page.type('#budget', budget, 120);
    await page.click('Seal bid');
    await rows(i + 1);
    await page.done();
    await sleep(600);
  }
  await scroll('#mine', 'end');
  await page.click('Show my bids');
  await page.waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted bids');
  await caption('Only the bidder can read these values', 2800);

  await rpc(RPC, 'evm_increaseTime', [3700]);
  await rpc(RPC, 'evm_mine');
  await top();
  await caption('Local clock skips the 1-hour deadline. Anyone can now close and settle.', 1800);
  await page.click('Close and settle');
  await page.seen('Every winner pays this price');
  await top();
  await caption('One clearing price, found under encryption. Every winner pays it.', 4000);
  await page.click('Unwrap the raise');
  await page.seen('The Launcher holds');
  await caption('The raise is unwrapped to WBNB and paid to the Launcher', 2000);
  await page.click('Launch on the stand-in Portal');
  await page.seen('went into the pool');
  await caption('Launch (stand-in Portal): the whole raise becomes the pool side', 3500);
  await page.click('Claim vouchers and refund');
  await page.waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
  await page.click('Show my bids');
  await page.waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted fills');
  await scroll('#mine', 'end');
  await caption('Claimed: vouchers plus a refund of what was not spent', 3000);
  await page.click('Redeem for the token');
  await page.seen('You hold');
  await scroll('#mine', 'end');
  await caption('Vouchers redeemed 1:1 for the token', 3000);

  endCard = Date.now();
  const log = readFileSync(new URL('../docs/evidence/flap-fork.txt', import.meta.url), 'utf8').trim();
  await page.js(`(() => {
    const p = document.createElement('pre');
    p.style.cssText = 'position:fixed;inset:0;margin:0;z-index:9;background:#0b1220;color:#d6e2f0;padding:40px;font:16px/1.7 ui-monospace,monospace;white-space:pre-wrap;word-break:break-all;';
    p.textContent = ${JSON.stringify(log)};
    document.body.append(p);
  })()`);
  await caption("Separate recorded run: Flap's real Portal on local forks, two passes. Unaudited.", 6000);
  recording = false;
  await film;
} finally {
  recording = false;
  await page.close();
}

const seconds = (frames.at(-1).t - frames[0].t) / 1000;
const speed = Math.max(1, Math.ceil((seconds / 57) * 10) / 10);
const list = frames.map((f, i) => `file '${f.file}'\nduration ${(((frames[i + 1]?.t ?? f.t + 500) - f.t) / 1000 / speed).toFixed(4)}`).join('\n');
writeFileSync(join(dir, 'list.txt'), `${list}\n`);
const label = `LOCAL CHAIN, not testnet  |  stand-in for Flap's Portal  |  mock encryption  |  playback ${speed}x`;
writeFileSync(join(dir, 'label.txt'), label);
// The last frames show the output of another run, which had the real Portal: they get their own label.
writeFileSync(join(dir, 'end.txt'), "SEPARATE RUN, output only  |  Flap's real Portal on LOCAL FORKS, not testnet  |  mock encryption");
const cut = ((frames.find((f) => f.t >= endCard).t - frames[0].t) / 1000 / speed).toFixed(3);
const font = process.env.FONT ?? '/System/Library/Fonts/Supplemental/Arial Bold.ttf';
const text = (file, when) =>
  `drawtext=fontfile='${font}':textfile='${join(dir, file)}':expansion=none:fontcolor=white:fontsize=22:x=(w-tw)/2:y=11:enable='${when}'`;
const r = spawnSync(process.env.FFMPEG ?? 'ffmpeg', [
  '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'),
  '-vf', `fps=12,pad=iw:ih+44:0:44:color=0xb3261e,${text('label.txt', `lt(t,${cut})`)},${text('end.txt', `gte(t,${cut})`)},format=yuv420p`,
  '-c:v', 'libx264', '-threads', '2', '-crf', '26', '-an', '-movflags', '+faststart', resolve(out),
], { stdio: ['ignore', 'ignore', 'inherit'] });
if (r.status !== 0) process.exit(1);
console.log(out, `recorded ${seconds.toFixed(1)} s`, `speed ${speed}x`, `${frames.length} frames`);
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
