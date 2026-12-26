import fs from 'node:fs';
import path from 'node:path';
import { now, uid, isPathInside } from './util.js';
import { artifactKind, resolveWithinRoot } from './workspace.js';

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
  const root = path.resolve(task.workspace);
  // Reject links (including linked parent directories), even when they point inside.
  let current = root;
  if (fs.lstatSync(current).isSymbolicLink()) throw new Error('artifact workspace is a symbolic link');
  for (const part of path.relative(root, resolved).split(path.sep)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('artifact path contains a symbolic link');
  }
  const realPath = resolveWithinRoot(root, resolved);
  if (!fs.statSync(realPath).isFile()) throw new Error('artifact is not a regular file');
  return { artifact, absPath: realPath };
}

// Use one opened descriptor for validation, metadata and streaming.
export function openArtifactDownload(db, artifactId) {
  const { artifact, absPath } = resolveArtifactDownload(db, artifactId);
  const fd = fs.openSync(absPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error('artifact is not a regular file');
    const checked = resolveArtifactDownload(db, artifactId);
    const current = fs.statSync(checked.absPath);
    if (checked.absPath !== absPath || current.dev !== stat.dev || current.ino !== stat.ino) {
      throw new Error('artifact changed during download validation');
    }
    if (process.platform === 'linux') {
      const openedPath = fs.realpathSync.native('/proc/self/fd/' + fd);
      const task = db.prepare('SELECT workspace FROM tasks WHERE id = ?').get(artifact.task_id);
      resolveWithinRoot(task.workspace, openedPath);
    }
    return { artifact, absPath, fd, size: stat.size };
  } catch (err) {
    fs.closeSync(fd);
    throw err;
  }
}
