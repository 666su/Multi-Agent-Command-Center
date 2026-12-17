import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ensureDir, isPathInside } from './util.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', '.next', '.cache', '__pycache__', '.venv', 'venv']);
const MAX_FILES = 5000;
const MAX_HASH_BYTES = 4 * 1024 * 1024;

/** Resolve a possibly-not-yet-existing path and verify it stays inside root. */
export function resolveWithinRoot(root, target) {
  const rootReal = fs.realpathSync.native(path.resolve(root));
  const resolved = path.resolve(target);
  let probe = resolved;
  const tail = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tail.unshift(path.basename(probe));
    probe = parent;
  }
  let base;
  try {
    base = fs.realpathSync.native(probe);
  } catch {
    base = probe;
  }
  const finalPath = tail.length ? path.join(base, ...tail) : base;
  if (!isPathInside(rootReal, finalPath)) {
    throw new Error(`path escapes allowed root: ${target}`);
  }
  return finalPath;
}

export function normalizeAllowedRoots(roots) {
  const out = [];
  for (const root of roots || []) {
    if (!root || typeof root !== 'string') continue;
    const resolved = path.resolve(root);
    if (fs.existsSync(resolved)) {
      try { out.push(fs.realpathSync.native(resolved)); } catch { out.push(resolved); }
    } else {
      out.push(resolved);
    }
  }
  return [...new Set(out)];
}

export function resolveTaskWorkspace({ requested, allowedRoots, tasksRoot, taskId }) {
  ensureDir(tasksRoot);
  if (requested && String(requested).trim()) {
    const resolved = path.resolve(String(requested).trim());
    const allowed = (allowedRoots || []).some((root) => {
      try { resolveWithinRoot(root, resolved); return true; } catch { return false; }
    });
    if (!allowed) throw new Error('workspace is outside the allowed roots');
    ensureDir(resolved);
    return fs.realpathSync.native(resolved);
  }
  const dir = path.join(tasksRoot, taskId);
  ensureDir(dir);
  return fs.realpathSync.native(dir);
}

function walk(dir, root, out, counter) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (counter.count >= MAX_FILES) return;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(abs, root, out, counter);
    } else if (entry.isFile()) {
      counter.count += 1;
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      const rel = path.relative(root, abs).replaceAll('\\', '/');
      let sha256 = null;
      if (stat.size <= MAX_HASH_BYTES) {
        try { sha256 = createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } catch { /* ignore */ }
      }
      out.set(rel, { abs, size: stat.size, mtimeMs: stat.mtimeMs, sha256 });
    }
  }
}

export function snapshotWorkspace(dir) {
  const out = new Map();
  walk(dir, dir, out, { count: 0 });
  return out;
}

export function diffSnapshots(before, after) {
  const changed = [];
  for (const [rel, info] of after) {
    const prev = before.get(rel);
    if (!prev || prev.size !== info.size || prev.mtimeMs !== info.mtimeMs || (prev.sha256 && info.sha256 && prev.sha256 !== info.sha256)) {
      changed.push({ relPath: rel, ...info });
    }
  }
  return changed;
}

export function artifactKind(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  if (['.py', '.js', '.ts', '.tsx', '.jsx', '.rs', '.go', '.java', '.c', '.cpp', '.h', '.cs', '.rb', '.php', '.sh', '.ps1', '.html', '.css', '.json', '.yaml', '.yml', '.toml', '.xml', '.sql'].includes(ext)) return 'code';
  if (['.md', '.txt', '.rst', '.log'].includes(ext)) return 'report';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'].includes(ext)) return 'image';
  if (['.zip', '.7z', '.rar', '.tar', '.gz'].includes(ext)) return 'archive';
  if (ext === '.pdf' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx') return 'document';
  return 'file';
}
