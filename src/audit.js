import { now } from './util.js';
import { redactDeep, redactString } from './redact.js';

export function writeAudit(db, { actor = 'local', action, target = null, detail = null, ip = null }) {
  const detailText = detail === null || detail === undefined
    ? null
    : redactString(typeof detail === 'string' ? detail : JSON.stringify(redactDeep(detail)));
  db.prepare('INSERT INTO audit_log(ts, actor, action, target, detail, ip) VALUES(?,?,?,?,?,?)')
    .run(now(), actor, action, target, detailText, ip);
}

export function listAudit(db, limit = 200) {
  const n = Math.max(1, Math.min(1000, Number(limit) || 200));
  return db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?').all(n);
}
