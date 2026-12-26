// A small headless Chrome driver over the DevTools protocol, with a simulated injected (EIP-6963) wallet for checks.
// The wallet forwards to a local Hardhat node, which holds or impersonates the account: no key is in the page.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME
  ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function rpc(url, method, params = []) {
  const res = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const { result, error } = await res.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
}

/**
 * Runs in the page. `window.__rejectTx = n` makes the n-th transaction from now fail as if the user refused it.
 * `window.__holdTx = promise` keeps transactions waiting until it resolves.
 */
function injectedWallet(url, address) {
  const request = async ({ method, params = [] }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address];
    if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null;
    if (method === 'eth_sendTransaction' && window.__rejectTx > 0 && --window.__rejectTx === 0) {
      throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
    }
    if (method === 'eth_sendTransaction') await window.__holdTx;
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const { result, error } = await res.json();
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return result;
  };
  const detail = { info: { uuid: 'sim', name: 'Simulated wallet', rdns: 'test.sim' }, provider: { request, on() {}, removeListener() {} } };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
  window.addEventListener('eip6963:requestProvider', announce);
}

export async function open({ app, rpcUrl, address, width = 1280, height = 800 }) {
  const dir = mkdtempSync(join(tmpdir(), 'sotto-web-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--mute-audio', '--no-first-run', '--hide-scrollbars',
    '--remote-debugging-port=0', `--user-data-dir=${dir}`, 'about:blank',
  ], { stdio: 'ignore' });
  // A time limit ends the script through process.exit(): Chrome must not outlive it.
  const stop = () => chrome.kill();
  process.on('exit', stop);
  const portFile = join(dir, 'DevToolsActivePort');
  for (let i = 0; !existsSync(portFile); i++) {
    if (i > 150) throw new Error('Chrome did not start');
    await sleep(200);
  }
  await sleep(500);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description);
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
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(${injectedWallet})(${JSON.stringify(rpcUrl)}, ${JSON.stringify(address)})` });

  const waitFor = async (expression, what, ms = 180_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await js(expression)) return;
    throw new Error(`timed out waiting for ${what}. Page says:\n${await js('document.querySelector("main").innerText')}`);
  };
  const seen = (text, ms) => waitFor(`document.body.innerText.includes(${JSON.stringify(text)})`, text, ms);
  const button = (text) => `[...document.querySelectorAll('button')].find((b) => (b.offsetParent || b.closest('dialog[open]')) && !b.disabled && b.innerText.includes(${JSON.stringify(text)}))`;
  const has = (text) => js(`!!(${button(text)})`);
  const click = async (text, pause = 0) => {
    await waitFor(`!!(${button(text)})`, `button ${text}`);
    if (pause) {
      await js(`(${button(text)}).scrollIntoView({ behavior: 'smooth', block: 'center' })`);
      await sleep(pause);
    }
    await js(`(${button(text)}).click()`);
    await sleep(300);
  };
  /** Waits for the step lists on the page to finish; returns the first error shown, or ''. */
  const idle = async (ms) => {
    await waitFor(`!!document.querySelector('.task .error') || !document.querySelector('.task li.doing, .task li.todo')`, 'steps', ms);
    return js(`document.querySelector('.task .error')?.innerText ?? ''`);
  };
  const done = async (ms) => {
    const error = await idle(ms);
    if (error) throw new Error(`the page reports: ${error}`);
  };
  const type = async (selector, text, delay = 0) => {
    await js(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); i.focus(); i.select(); })()`);
    for (const ch of text) {
      await cdp('Input.insertText', { text: ch });
      if (delay) await sleep(delay);
    }
  };
  const go = async (hash) => {
    await cdp('Page.navigate', { url: `${app}${hash}` });
    await waitFor(`!!document.querySelector('main')`, 'the app');
  };
  const connect = async () => {
    await click('Connect wallet');
    await click('Simulated wallet');
    await waitFor(`!!document.querySelector('.wallet button[title]')`, 'the wallet');
  };
  const shot = async (file) => writeFileSync(file, Buffer.from((await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })).data, 'base64'));
  const close = async () => {
    ws.close();
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await gone;
    process.off('exit', stop);
    // Chrome's helper processes can still write to the profile for a moment after the main process exits.
    for (let left = 20; ; left--) {
      try {
        rmSync(dir, { recursive: true, force: true });
        break;
      } catch (e) {
        if (!left) { console.warn(`left behind: ${dir} (${e.code})`); break; }
        await sleep(250);
      }
    }
  };
  return { cdp, js, waitFor, seen, has, click, idle, done, type, go, connect, shot, close, errors };
}
