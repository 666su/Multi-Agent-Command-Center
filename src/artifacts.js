import fs from 'node:fs';
import path from 'node:path';
import { now, uid, isPathInside } from './util.js';
import { artifactKind } from './workspace.js';

export function replaceArtifacts(db, taskId, workspace, changedFiles) {
  db.prepare('DELETE FROM artifacts WHERE task_id = ?').run(taskId);
  const insert = db.prepare(`INSERT INTO artifacts(id, task_id, path, rel_path, kind, size, sha256, created_at)
    VALUES(?,?,?,?,?,?,?,?)`);
  const created = [];
  for (const file of changedFiles) {
    const id = uid('art');
    const relPath = file.relPath;
    const abs = path.join(workspace, ...relPath.split('/'));
    if (!isPathInside(workspace, abs)) continue;
    insert.run(id, taskId, abs, relPath, artifactKind(relPath), file.size ?? 0, file.sha256 ?? null, now());
    created.push({ id, taskId, relPath, kind: artifactKind(relPath), size: file.size ?? 0 });
  }
  return created;
}

export function listArtifacts(db, taskId = null) {
  if (taskId) {
    return db.prepare('SELECT * FROM artifacts WHERE task_id = ? ORDER BY rel_path').all(taskId);
  }
  return db.prepare('SELECT * FROM artifacts ORDER BY created_at DESC LIMIT 500').all();
}

export function resolveArtifactDownload(db, artifactId) {
  const artifact = db.prepare('SELECT * FROM artifacts WHERE id = ?').get(artifactId);
  if (!artifact) throw new Error('artifact not found');
  const task = db.prepare('SELECT workspace FROM tasks WHERE id = ?').get(artifact.task_id);
  if (!task) throw new Error('task not found');
  const resolved = path.resolve(artifact.path);
  if (!isPathInside(path.resolve(task.workspace), resolved)) throw new Error('artifact path escapes task workspace');
  if (!fs.existsSync(resolved)) throw new Error('artifact file no longer exists');
  return { artifact, absPath: resolved };
}
