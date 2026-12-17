import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canTransition, TRANSITIONS } from '../src/task-engine.js';
import { redactString, redactDeep } from '../src/redact.js';
import { resolveWithinRoot, resolveTaskWorkspace, snapshotWorkspace, diffSnapshots } from '../src/workspace.js';
import { protectSecret, unprotectSecret } from '../src/vault.js';

test('task state machine accepts only declared transitions', () => {
  assert.equal(canTransition('queued', 'assigned'), true);
  assert.equal(canTransition('assigned', 'running'), true);
  assert.equal(canTransition('running', 'waiting'), true);
  assert.equal(canTransition('waiting', 'running'), true);
  assert.equal(canTransition('running', 'succeeded'), true);
  assert.equal(canTransition('running', 'failed'), true);
  assert.equal(canTransition('failed', 'queued'), true);
  assert.equal(canTransition('cancelled', 'queued'), true);
  assert.equal(canTransition('queued', 'succeeded'), false);
  assert.equal(canTransition('succeeded', 'running'), false);
  assert.equal(canTransition('queued', 'running'), false);
  for (const [from, tos] of Object.entries(TRANSITIONS)) {
    for (const to of tos) assert.equal(canTransition(from, to), true, `${from} -> ${to}`);
  }
});

test('redaction removes common credential shapes', () => {
  const input = [
    'key sk-abcdefghijklmnop1234567890',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    'api_key=supersecretvalue',
    'password: "hunter2hunter2"',
    '{"token":"abcdef123456","ok":true}',
    'Cookie: session=abc123; other=def456',
  ].join('\n');
  const out = redactString(input);
  assert.equal(out.includes('supersecretvalue'), false);
  assert.equal(out.includes('hunter2hunter2'), false);
  assert.equal(out.includes('abcdef123456'), false);
  assert.equal(out.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(out.includes('abcdefghijklmnop1234567890'), false);
  const deep = redactDeep({ api_key: 'plain-secret', nested: { token: 'another-secret', note: 'sk-abcdefghijklmnop1234567890' } });
  assert.equal(deep.api_key, '[REDACTED]');
  assert.equal(deep.nested.token, '[REDACTED]');
  assert.equal(deep.nested.note, 'sk-[REDACTED]');
});

test('workspace guard rejects paths outside the allowed root', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-outside-'));
  try {
    const inside = path.join(root, 'a', 'b.txt');
    assert.equal(resolveWithinRoot(root, inside), path.join(fs.realpathSync.native(root), 'a', 'b.txt'));
    assert.throws(() => resolveWithinRoot(root, path.join(outside, 'x.txt')), /escapes allowed root/);
    assert.throws(() => resolveWithinRoot(root, path.join(root, '..', 'escape.txt')), /escapes allowed root/);
    const tasksRoot = path.join(root, 'tasks');
    const ws = resolveTaskWorkspace({ requested: '', allowedRoots: [root], tasksRoot, taskId: 't1' });
    assert.equal(ws, path.join(fs.realpathSync.native(root), 'tasks', 't1'));
    assert.throws(() => resolveTaskWorkspace({ requested: outside, allowedRoots: [root], tasksRoot, taskId: 't2' }), /outside the allowed roots/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('workspace snapshot diff detects new and modified files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-snap-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one');
    const before = snapshotWorkspace(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two-two');
    fs.writeFileSync(path.join(dir, 'b.py'), 'print(1)');
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'c.txt'), 'c');
    const after = snapshotWorkspace(dir);
    const changed = diffSnapshots(before, after).map((f) => f.relPath).sort();
    assert.deepEqual(changed, ['a.txt', 'b.py', 'sub/c.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DPAPI vault roundtrip and wrong-scope failure', () => {
  if (process.platform !== 'win32') return;
  const secret = 'sk-test-1234567890abcdef-中文';
  const cipher = protectSecret(secret);
  assert.notEqual(cipher, secret);
  assert.equal(cipher.includes('sk-test'), false);
  assert.equal(unprotectSecret(cipher), secret);
  assert.throws(() => unprotectSecret(Buffer.from('not-a-valid-blob').toString('base64')));
});
