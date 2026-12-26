import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { DshConnector } from '../src/dsh-connector.js';
import { replaceArtifacts, resolveArtifactDownload, openArtifactDownload } from '../src/artifacts.js';
import { createAccount, updateAccount } from '../src/accounts.js';
import { unprotectField } from '../src/vault.js';

async function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-regression-'));
  const app = await createApp({ dataDir: path.join(base,'data'), workspaceRoot: path.join(base,'work'), dshPath: 'missing-dsh', token:'fixture-token' });
  app.engine.closed = true; // Do not start a real DSH process.
  t.after(async () => { await app.close(); fs.rmSync(base,{recursive:true,force:true}); });
  return {base,app};
}
test('ACP preserves Chinese and emoji across arbitrary stdout byte splits', () => {
  const connector = new DshConnector(); let got;
  connector.on('notification', (_, params) => { got = params.text; });
  const expected = '中文🙂';
  for (const byte of Buffer.from(JSON.stringify({method:'test',params:{text:expected}})+'\n')) connector._onData(Buffer.from([byte]));
  assert.equal(got, expected);
  connector._onData(Buffer.from('null\n[]\n'));
});
test('artifact validates a regular file and refuses symlink replacement', async t => {
  const {app,base} = await fixture(t);
  const task = app.engine.submit({prompt:'fixture'});
  const file = path.join(task.workspace,'file.txt');
  fs.writeFileSync(file,'inside');
  const [artifact] = replaceArtifacts(app.db,task.id,task.workspace,[{relPath:'file.txt',size:6}]);
  const opened = openArtifactDownload(app.db, artifact.id);
  try { assert.equal(fs.readFileSync(opened.fd,'utf8'),'inside'); } finally { fs.closeSync(opened.fd); }
  const outside=path.join(base,'outside.txt'); fs.writeFileSync(outside,'outside');
  fs.unlinkSync(file);
  try { fs.symlinkSync(outside,file,'file'); } catch(err) { if (process.platform==='win32' && ['EPERM','EACCES'].includes(err.code)) { t.skip('Windows symlink privileges unavailable'); return; } throw err; }
  assert.throws(()=>resolveArtifactDownload(app.db,artifact.id),/symbolic link|escapes/);
  assert.throws(()=>openArtifactDownload(app.db,artifact.id),/symbolic link|escapes/);
});
test('dependencies block scheduling until successful, invalid IDs rejected', async t => {
  const {app} = await fixture(t);
  const first = app.engine.submit({prompt:'first'});
  const follow = app.engine.submit({prompt:'follow',dependencies:[first.id]});
  assert.equal(app.engine.pickAgent(app.engine.getTaskRow(follow.id)),null);
  assert.throws(()=>app.engine.submit({prompt:'bad',dependencies:['absent']}),/dependency task not found/);
  app.engine.updateTaskFields(first.id,{status:'succeeded'});
  assert.ok(app.engine.pickAgent(app.engine.getTaskRow(follow.id)));
});
test('new prompts encrypted at rest, detail retains original, old rows readable', async t => {
  const {app}=await fixture(t);
  const prompt='fixture password=synthetic-secret-123';
  const task=app.engine.submit({prompt});
  const row=app.engine.getTaskRow(task.id);
  assert.ok(!row.prompt.includes('synthetic-secret-123'));
  assert.ok(!row.title.includes('synthetic-secret-123'));
  assert.equal(app.engine.getTaskDetail(task.id).prompt,prompt);
  app.engine.updateTaskFields(task.id,{prompt:'legacy prompt'});
  assert.equal(app.engine.getTaskDetail(task.id).prompt,'legacy prompt');
});
test('proxy credentials are encrypted, never returned, retained on unrelated edits', async t => {
  const {app}=await fixture(t);
  const proxy='http://fixture:synthetic-secret-123@127.0.0.1:9999';
  const account=createAccount(app.db,{platform:'muse',name:'fixture',proxyUrl:proxy});
  assert.equal(account.proxy_url,'http://127.0.0.1:9999/');
  const raw=()=>app.db.prepare('SELECT proxy_url FROM accounts WHERE id=?').get(account.id).proxy_url;
  assert.ok(!raw().includes('synthetic-secret-123'));
  assert.equal(unprotectField(raw()),proxy);
  updateAccount(app.db,account.id,{notes:'unchanged',proxyUrl:account.proxy_url});
  assert.equal(unprotectField(raw()),proxy);
  updateAccount(app.db,account.id,{proxyUrl:null});
  assert.equal(raw(),null);
});
test('restart closes orphan approvals including reviewing tasks', async t => {
  const {app}=await fixture(t);
  const task=app.engine.submit({prompt:'fixture'});
  app.engine.setStatus(task.id,'assigned',{agent_id:'dsh-local'});
  app.engine.setStatus(task.id,'running');
  const waiting=app.engine.handlePermission(app.engine.getTaskRow(task.id),{}, {options:[{kind:'allow_once',optionId:'allow'}]});
  const approval=app.engine.listApprovals('pending')[0];
  const review=app.engine.submit({prompt:'review fixture'});
  app.engine.updateTaskFields(review.id,{status:'reviewing'});
  app.engine.recoverInterrupted();
  assert.equal(app.engine.getTaskRow(review.id).status,'failed');
  assert.equal(await waiting,null);
  assert.equal(app.engine.listApprovals('pending').length,0);
  assert.equal(app.engine.getTaskRow(task.id).status,'failed');
  assert.throws(()=>app.engine.decideApproval(approval.id,'allow'),/already rejected/);
});
test('auto approvals accept only explicit allow-once, otherwise fail closed', async t => {
  const {app}=await fixture(t);
  const task=app.engine.submit({prompt:'fixture',approvalPolicy:'auto'});
  const row=app.engine.getTaskRow(task.id);
  assert.equal(await app.engine.handlePermission(row,{}, {options:[{kind:'allow_always',optionId:'permanent'}]}),null);
  assert.equal(await app.engine.handlePermission(row,{}, {options:[{kind:'allow_always',optionId:'permanent'},{kind:'allow_once',optionId:'once'}]}),'once');
});
