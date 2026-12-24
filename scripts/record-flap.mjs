// Records the silent, captioned Flap demo by driving headless Chrome over the DevTools protocol.
// Needs `npm run chain`, `npm run flap:local` and the web app in local mode. FFMPEG=path is required;
// FORK_LOG=path adds the real output of `npm run fork:flap` as one screen.
//   FFMPEG=... node scripts/record-flap.mjs http://127.0.0.1:5199 web/public/flap-demo.mp4
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [app = 'http://127.0.0.1:5199', out = 'web/public/flap-demo.mp4'] = process.argv.slice(2);
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const RPC = 'http://127.0.0.1:8545';
const dir = mkdtempSync(join(tmpdir(), 'flap-video-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--mute-audio', '--no-first-run', '--hide-scrollbars',
  '--remote-debugging-port=0', `--user-data-dir=${join(dir, 'profile')}`, '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

const frames = [];
let recording = true;
try {
  const portFile = join(dir, 'profile', 'DevToolsActivePort');
  for (let i = 0; !existsSync(portFile); i++) {
    if (i > 100) throw new Error('Chrome did not start');
    await sleep(200);
  }
  await sleep(500);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') console.error('page:', d.params.exceptionDetails.exception?.description);
    waiting.get(d.id)?.(d);
  };
  const cdp = (method, params = {}) => new Promise((r, j) => {
    waiting.set(++id, (d) => (d.error ? j(new Error(`${method}: ${d.error.message}`)) : r(d.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  await cdp('Runtime.enable');
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `${app}/#/flap` });

  const waitFor = async (expression, what, ms = 240_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await js(expression)) return;
    console.error(await js('document.querySelector("main").innerText'));
    console.error('dialog:', await js('document.querySelector("dialog").open + " " + document.querySelector("dialog").innerText'));
    throw new Error(`timed out waiting for ${what}`);
  };
  const seen = (text) => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, text);
  const caption = async (text, hold = 0) => {
    await js(`(() => {
      let c = document.getElementById('cap');
      if (!c) {
        c = document.createElement('div');
        c.id = 'cap'; c.popover = 'manual';
        c.style.cssText = 'position:fixed;inset:auto 0 18px 0;margin:0 auto;width:fit-content;max-width:1100px;border:0;border-radius:8px;padding:12px 20px;background:#0b1220;color:#fff;font:600 21px/1.4 system-ui;text-align:center;';
        document.documentElement.append(c);
      }
      c.textContent = ${JSON.stringify(text)};
      if (c.matches(':popover-open')) c.hidePopover();
      c.showPopover();
    })()`);
    await sleep(hold);
  };
  const scroll = (selector, block = 'center') =>
    js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ behavior: 'smooth', block: '${block}' })`);
  const click = async (text) => {
    const find = `[...document.querySelectorAll('button')].find((b) => b.offsetParent !== null || b.closest('dialog[open]') ? b.innerText.includes(${JSON.stringify(text)}) && !b.disabled : false)`;
    await waitFor(`!!(${find})`, `button ${text}`);
    await js(`(${find}).scrollIntoView({ behavior: 'smooth', block: 'center' })`);
    await sleep(700);
    await js(`(${find}).click()`);
  };
  const type = async (selector, text) => {
    await js(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.focus(); i.select(); })()`);
    for (const ch of text) {
      await cdp('Input.insertText', { text: ch });
      await sleep(120);
    }
  };
  const idle = () => waitFor(`!document.querySelector('.task li.doing, .task li.todo') || !!document.querySelector('.task .error')`, 'steps')
    .then(async () => {
      const error = await js(`document.querySelector('.task .error')?.innerText ?? ''`);
      if (error) throw new Error(error);
    });

  await seen('New launch');
  const film = (async () => {
    while (recording) {
      const t = Date.now();
      // A screenshot can fail while the renderer is busy swapping pages; the next one will do.
      const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 85 }).catch(() => undefined);
      if (!shot) { await sleep(200); continue; }
      const file = join(dir, `f${String(frames.length).padStart(5, '0')}.jpg`);
      writeFileSync(file, Buffer.from(shot.data, 'base64'));
      frames.push({ file, t });
      await sleep(Math.max(0, 150 - (Date.now() - t)));
    }
  })();

  await caption('Sotto on Flap Pool Launch: a sealed-bid raise that opens the token pool. Silent demo.', 4000);
  await caption('SIMULATED: local chain, a stand-in for Flap’s Portal, mock encryption. No real funds.', 4500);
  await click('Connect wallet');
  await seen('A key kept in this browser');
  await caption('A throwaway test wallet made by the page, for the local chain only', 1800);
  await click('test wallet');
  await caption('A creator opens a launch. The transaction is real on the local chain; the Portal is a stand-in.', 2000);
  await click('Open the sealed round');
  await seen('Place a sealed bid');
  const url = await js('location.hash');
  await caption('The sealed round is open. Every rung of the price ladder is redacted.', 4000);

  await scroll('#budget');
  await caption('Wrapping is public, so a round 5 BNB is made confidential first, apart from any bid', 1500);
  await click('Make 5 BNB confidential');
  await waitFor(`document.querySelectorAll('.task li.done').length === 3`, 'wrapping');
  await sleep(1500);

  const bids = [[3, '1.5', 'Bid 1: up to 0.004 BNB per lot, budget 1.5 BNB'], [1, '1', 'Bid 2: a lower limit, budget 1 BNB'], [0, '2', 'Bid 3: the floor price, budget 2 BNB (one test wallet places all three)']];
  for (const [i, [rung, budget, text]] of bids.entries()) {
    await js(`document.querySelectorAll('.rung button')[${3 - rung}].click()`);
    await scroll('#budget');
    await caption(text, 900);
    await type('#budget', budget);
    await click('Seal bid');
    if (i === 0) await caption('Price and budget are encrypted before submitting (SIMULATED: mock encryption here)');
    await waitFor(`document.querySelectorAll('#mine tbody tr').length === ${i + 1}`, 'bid row');
    await idle();
    await sleep(1200);
  }
  await scroll('#mine', 'end');
  await caption('The bidder’s table stays sealed until the bidder asks to decrypt it', 2500);
  await click('Show my bids');
  await waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted bids');
  await caption('Only this bidder can read these values', 4000);

  await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'evm_increaseTime', params: [3700] }) });
  await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'evm_mine', params: [] }) });
  await js('window.scrollTo({ top: 0, behavior: "smooth" })');
  await caption('SIMULATED: the local clock is moved past the one-hour deadline', 3000);
  await click('Close and settle');
  await caption('One clearing price is found under encryption; three numbers are decrypted', 1000);
  await seen('Every winner pays this price');
  await js('window.scrollTo({ top: 0, behavior: "smooth" })');
  await sleep(4000);
  await click('Unwrap the raise');
  await caption('The raise is unwrapped to WBNB and paid to the Launcher', 1000);
  await seen('The Launcher holds');
  await sleep(2500);
  await click('Launch on the stand-in Portal');
  await caption('SIMULATED launch: the stand-in Portal creates the token and takes the whole raise as the pool side', 1000);
  await seen('went into the pool');
  await sleep(4500);
  await click('Claim vouchers and refund');
  await caption('The winner claims confidential vouchers, plus a refund of what was not spent', 1000);
  await waitFor(`[...document.querySelectorAll('#mine tbody tr')].every((r) => r.innerText.includes('Claimed'))`, 'claims');
  await scroll('#mine', 'end');
  await sleep(1500);
  await click('Show my bids');
  await waitFor(`!document.querySelector('#mine .redacted')`, 'decrypted fills');
  await scroll('#mine', 'end');
  await caption('Only the bidder sees what each bid spent and received', 4000);
  await click('Redeem for the token');
  await caption('Vouchers are unwrapped (the amount becomes public) and redeemed 1:1 for the token', 1000);
  await seen('You hold');
  await scroll('#mine', 'end');
  await sleep(4500);

  await js(`location.hash = '#/flap'`);
  await seen('Read it now');
  await scroll('#testnet', 'end');
  await caption('REAL, read-only: Flap’s Pool Launch Portal on BSC testnet. No wallet, no signature.', 1500);
  await click('Read it now');
  await seen('bytes of code');
  await sleep(4000);

  if (process.env.FORK_LOG) {
    const log = readFileSync(process.env.FORK_LOG, 'utf8').split('\n').filter((l) => l.trim() && !/warning|trace-warnings|^>/i.test(l)).join('\n');
    await js(`(() => {
      const p = document.createElement('pre');
      p.style.cssText = 'position:fixed;inset:0;margin:0;z-index:9;background:#0b1220;color:#d6e2f0;padding:32px 40px;font:14px/1.55 ui-monospace,monospace;white-space:pre-wrap;word-break:break-all;';
      p.textContent = '$ npm run fork:flap\\n' + ${JSON.stringify(log)};
      p.id = 'log'; document.body.append(p);
    })()`);
    await caption('Recorded output, run separately: Flap’s real Portal on local forks of BSC testnet (mock encryption, two passes)', 9000);
    await js(`document.getElementById('log').remove()`);
  }
  await js('window.scrollTo({ top: 0, behavior: "smooth" })');
  await caption('Limits: unaudited, not deployed to a public network, real Zama encryption and Flap’s launch never run together.', 5000);
  await caption('Mainnet needs Flap to audit and enable the factory. Built with AI assistance.', 4500);
  recording = false;
  await film;
  ws.close();
} finally {
  recording = false;
  chrome.kill();
}

const list = frames.map((f, i) => `file '${f.file}'\nduration ${(((frames[i + 1]?.t ?? f.t + 200) - f.t) / 1000).toFixed(3)}`).join('\n');
writeFileSync(join(dir, 'list.txt'), `${list}\n`);
const r = spawnSync(process.env.FFMPEG ?? 'ffmpeg', [
  '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-vf', 'setpts=PTS*0.85,fps=12,format=yuv420p',
  '-c:v', 'libx264', '-threads', '3', '-crf', '26', '-an', '-movflags', '+faststart', resolve(out),
], { stdio: ['ignore', 'ignore', 'inherit'] });
if (r.status !== 0) process.exit(1);
console.log(out, `${((frames.at(-1).t - frames[0].t) / 1000).toFixed(1)} s`, `${frames.length} frames`);
rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
