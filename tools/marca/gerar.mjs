// Gera icons/og.png (1200×630) e os ícones do app a partir de tools/marca/*.html, num Chrome sem janela.
// Uso (com o servidor local na porta 8080): node tools/marca/gerar.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const chromePath = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=9419', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'p3d-marca-'))}`,
  '--no-first-run', 'about:blank'], { stdio: 'ignore' });
try {
  await sleep(1500);
  let target;
  for (let i = 0; i < 50 && !target; i++) { try { const r = await fetch('http://127.0.0.1:9419/json/new?about:blank', { method: 'PUT' }); if (r.ok) target = await r.json(); } catch { await sleep(200); } }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((r) => { const id = ++seq; pend.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const shot = async (page, w, h, out, transparent = false) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    if (transparent) await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await send('Page.navigate', { url: `http://localhost:8080/tools/marca/${page}` });
    await sleep(2500);
    await send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => 1)', awaitPromise: true });
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
    writeFileSync(join(repo, out), Buffer.from(r.result.data, 'base64'));
    console.log(out);
  };
  await shot('og.html', 1200, 630, 'icons/og.png');
  await shot('icone.html', 512, 512, 'icons/icon-512.png');
  await shot('icone.html', 192, 192, 'icons/icon-192.png');
  ws.close();
} finally { try { chrome.kill(); } catch {} }
