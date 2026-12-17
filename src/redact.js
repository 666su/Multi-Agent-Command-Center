// Redaction for anything persisted or streamed to the UI.
// Keep it conservative: redact obvious credential shapes, never whole paths.

const KEY = '(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|secret|cookie|authorization)';

const RULES = [
  // sk-... style API keys
  [/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]'],
  // Authorization: Bearer xxx / Bearer xxx
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]'],
  // key=value / key: value / "key": "value"
  [new RegExp(`(${KEY}\\s*["']?\\s*[:=]\\s*["']?)([^\\s"',;}\\]]{4,})`, 'gi'), '$1[REDACTED]'],
  // Cookie header value
  [/(Cookie\s*[:=]\s*)([^\r\n]{4,})/gi, '$1[REDACTED]'],
  // GitHub tokens
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[REDACTED]'],
  // JWT
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED-JWT]'],
];

export function redactString(input) {
  let s = String(input ?? '');
  for (const [pattern, replacement] of RULES) {
    s = s.replace(pattern, replacement);
  }
  return s;
}

export function redactDeep(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value !== 'object') return value;
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (new RegExp(`^${KEY}$`, 'i').test(key) && typeof item === 'string') {
      out[key] = item ? '[REDACTED]' : item;
    } else {
      out[key] = redactDeep(item, depth + 1);
    }
  }
  return out;
}
