// Minimal CDP helper for the running Tauri/WebView2 app.
// Usage: node scripts/cdp-eval.mjs "<js expression>" [screenshot.png]
const expression = process.argv[2] || 'document.body.innerText.slice(0,2000)';
const shot = process.argv[3] || null;

const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
const wanted = process.env.CDP_TARGET || '';
const target = wanted
  ? targets.find((t) => t.url.includes(wanted) || t.type === wanted)
  : targets.find((t) => t.type === 'page' && t.url.includes('tauri.localhost')) || targets[0];
if (!target) throw new Error('no CDP page target');
const ws = new WebSocket(target.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
if (result.exceptionDetails) {
  console.error('EXCEPTION', JSON.stringify(result.exceptionDetails).slice(0, 1000));
  process.exitCode = 1;
} else {
  console.log(typeof result.result?.value === 'string' ? result.result.value : JSON.stringify(result.result?.value, null, 2));
}
if (shot) {
  await send('Page.enable');
  const capture = await send('Page.captureScreenshot', { format: 'png' });
  const fs = await import('node:fs');
  fs.writeFileSync(shot, Buffer.from(capture.data, 'base64'));
  console.log(`screenshot -> ${shot}`);
}
ws.close();
