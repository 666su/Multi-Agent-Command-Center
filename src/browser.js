import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CANDIDATES = [
  process.env.MCC_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

export function detectBrowser() {
  for (const candidate of CANDIDATES) {
    try { if (fs.existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  return null;
}

export const PLATFORM_URLS = {
  muse: 'https://muse.ai',
  cue: 'https://cue.im',
  hark: 'https://app.hark.com',
  gpt: 'https://chatgpt.com',
  gemini: 'https://gemini.google.com',
  deepseek: 'https://chat.deepseek.com',
  'meta-model': 'https://dev.meta.ai',
};

/**
 * Open a Chromium-family browser with an isolated profile directory.
 * This is a real browser profile (cookies/storage isolated by the browser),
 * but it is NOT an automation/Agent execution channel.
 */
export function openBrowserProfile({ profileDir, url }) {
  const browser = detectBrowser();
  if (!browser) throw new Error('no Chromium browser found (Edge/Chrome); set MCC_BROWSER to the executable path');
  if (!profileDir || typeof profileDir !== 'string') throw new Error('profileDir is required');
  const dir = path.resolve(profileDir);
  fs.mkdirSync(dir, { recursive: true });
  let target = url || null;
  if (target) {
    let parsed;
    try { parsed = new URL(target); } catch { throw new Error('url must be a valid http(s) URL'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('url must use http or https');
    target = parsed.toString();
  }
  const args = [
    `--user-data-dir=${dir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeProfilePromo',
  ];
  if (target) args.push(target);
  const child = spawn(browser, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  return { ok: true, browser, profileDir: dir, url: target };
}
