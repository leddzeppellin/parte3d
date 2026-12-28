// Roda a página de testes num Chrome sem janela e mostra o resultado (window.__results).
// Sem dependências: fala com o Chrome pelo protocolo de depuração, com o WebSocket do próprio Node (22 ou mais novo).
//
// Uso (com o servidor local já rodando):
//   node tools/run-tests.mjs [http://localhost:8080/tests/]
// O Chrome vem de $CHROME ou do caminho padrão de cada sistema. Sai com código 1 se algum teste falhar.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const url = process.argv[2] || 'http://localhost:8080/tests/';
const TIMEOUT = 10 * 60 * 1000; // a página inteira leva ~1 min; folga para máquina lenta

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = {
    win32: [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
    ],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  }[process.platform] || [];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome não encontrado: defina a variável CHROME com o caminho do executável.');
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const port = 9300 + Math.floor(Math.random() * 500);
  const profile = mkdtempSync(join(tmpdir(), 'parte3d-chrome-'));
  const args = [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check',
    // WebGL por software (o teste dos números na tela cria um visualizador)
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    ...(process.env.CI ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const chrome = spawn(findChrome(), args, { stdio: 'ignore' });
  const stop = () => {
    try { chrome.kill(); } catch { /* já saiu */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* arquivo preso no Windows: tudo bem */ }
  };
  try {
    // Espera o Chrome abrir a porta de depuração e abre uma aba com a página de testes
    let target = null;
    for (let i = 0; i < 100 && !target; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURI(url)}`, { method: 'PUT' });
        if (r.ok) target = await r.json();
      } catch { await sleep(200); }
    }
    if (!target) throw new Error('O Chrome não abriu a porta de depuração.');

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Falha ao conectar no Chrome.')); });
    let seq = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    };
    const evaluate = (expression) => new Promise((res) => {
      const id = ++seq;
      pending.set(id, (msg) => res(msg.result?.result?.value));
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });

    const expr = `window.__results ? JSON.stringify({
      failed: window.__results.failed, total: window.__results.total,
      fails: [...document.querySelectorAll('.fail')].map((e) => e.textContent.trim().slice(0, 400)),
    }) : null`;
    const t0 = Date.now();
    let res = null;
    while (!res && Date.now() - t0 < TIMEOUT) {
      await sleep(1000);
      const v = await evaluate(expr);
      if (v) res = JSON.parse(v);
    }
    // Travou: em qual teste? (a página pode nem responder)
    const where = res ? null : await Promise.race([sleep(5000), evaluate(`window.__running
      ? 'Parou no teste "' + __running.name + '" há ' + Math.round((Date.now() - __running.since) / 1000) + ' s, depois de ' + __running.done + ' prontos.'
      : 'Nenhum teste começou.'`)]);
    ws.close();
    if (!res) throw new Error(`A página de testes não terminou em ${TIMEOUT / 60000} min. ${where || 'A página não responde.'}`);
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    if (res.failed) {
      console.log(`✖ ${res.failed} de ${res.total} testes falharam (${secs} s):`);
      for (const f of res.fails) console.log('  ' + f.replace(/\s+/g, ' '));
      process.exitCode = 1;
    } else {
      console.log(`✔ ${res.total} testes passaram (${secs} s).`);
    }
  } finally {
    stop();
  }
}

main().catch((e) => { console.error('Erro: ' + e.message); process.exitCode = 1; });
