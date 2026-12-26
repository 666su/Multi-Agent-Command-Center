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
 * Resolve existing filesystem ancestors, including symlinks/junctions, even
 * before a new profile directory has been created. Never silently ignore a
 * dangling link or access error.
 */
function canonicalDirectory(p) {
  const absolute = path.resolve(p);
  try {
    fs.lstatSync(absolute);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const parent = path.dirname(absolute);
    if (parent === absolute) throw err;
    return path.join(canonicalDirectory(parent), path.basename(absolute));
  }
  const real = fs.realpathSync.native(absolute);
  if (!fs.statSync(real).isDirectory()) throw new Error('browser profile path must be a directory');
  return real;
}

function containsDirectory(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

function overlaps(a, b) {
  return containsDirectory(a, b) || containsDirectory(b, a);
}

/**
 * Guard browser login-state separation. A profile must belong to one account;
 * sharing or nesting paths risks shared cookies, local storage and locked files.
 * A null accountId is used to validate a custom path before account creation.
 */
export function assertProfileIsolation(db, dataDir, accountId, configuredDir) {
  const root = path.resolve(dataDir, 'browser-profiles');
  const canonicalRoot = canonicalDirectory(root);
  const defaultDir = accountId ? path.join(root, accountId) : null;
  if (!configuredDir && !defaultDir) return null;
  const raw = configuredDir || defaultDir;
  const dir = canonicalDirectory(raw);
  const ownManaged = accountId ? path.join(canonicalRoot, accountId) : null;
  if (defaultDir && path.relative(defaultDir, path.resolve(raw)) === '' &&
      path.relative(ownManaged, dir) !== '') {
    throw new Error('managed browser profile directory resolves outside its account-specific location');
  }
  if (overlaps(canonicalRoot, dir) && (!ownManaged || path.relative(ownManaged, dir) !== '')) {
    throw new Error('browser profile path overlaps the managed profiles directory');
  }
  for (const row of db.prepare('SELECT id, profile_dir FROM accounts').all()) {
    if (row.id === accountId) continue;
    const other = canonicalDirectory(row.profile_dir || path.join(root, row.id));
    if (overlaps(dir, other)) throw new Error('browser profile directory conflicts with another account');
  }
  return dir;
}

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
