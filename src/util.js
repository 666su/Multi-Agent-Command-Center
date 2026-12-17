import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

export const now = () => Date.now();
export const uid = (prefix = 'id') => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

export function parseJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function toJson(value) {
  return JSON.stringify(value ?? null);
}

export function truncate(text, max = 8000) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n…[truncated ${s.length - max} chars]`;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function isPathInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function safeName(name, fallback = 'item') {
  const cleaned = String(name ?? '').replace(/[^\w\u4e00-\u9fff.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return cleaned || fallback;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
