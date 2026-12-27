// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { monitorPair } from '../tools/writer-integrity.mjs';
import { rotationMetrics } from '../tools/windows-lifecycle.mjs';

test('switch samples retain first visits and only report revisits after a rotation', () => {
  assert.deepEqual(rotationMetrics([], 2), {});
  const first = rotationMetrics([200, 3], 2);
  assert.equal(first.switchRevisitMs, undefined);
  assert.deepEqual(first.switchFirstRotationMs, first.switchToEditableMs);
  const both = rotationMetrics([200, 3, 4, 5], 2);
  assert.equal(both.switchToEditableMs.n, 4);
  assert.equal(both.switchToEditableMs.max, 200);
  assert.equal(both.switchFirstRotationMs.max, 200);
  assert.deepEqual(both.switchRevisitMs, {n:2, p50:4, p95:5, p99:5, max:5});
});

const uuid = n => '019b76da-a800-7000-8000-' + n.toString().padStart(12, '0');
const hash = s => createHash('sha256').update(s).digest('hex');

function fixture(t) {
  const root = resolve(tmpdir());
  const vault = mkdtempSync(join(root, 'gitpad-probe-'));
  t.after(() => {
    assert.equal(dirname(vault), root);
    assert.match(basename(vault), /^gitpad-probe-[a-z0-9]{6}$/i);
    rmSync(vault, {recursive:true});
  });
  const state = join(vault, '.gitpad');
  for (const path of ['Journal', '.gitpad/heads', '.gitpad/anchors'])
    mkdirSync(join(vault, path), {recursive:true});
  const session = secondaryId => writeFileSync(join(state, 'session.json'),
    JSON.stringify({activeId:uuid(1), secondaryId}));
  session(uuid(2));
  const persist = (pane, {body='base', revision=2, block=3, stale=false, corrupt=false}={}) => {
    const id = uuid(pane+1);
    const md = '---\nid: ' + id + '\n---\n' + body + '\n\n---\nend 👋';
    const side = JSON.stringify({documentId:id, revision, contentHash:hash(md),
      blocks:[block, 4].map((n,i) => ({id:uuid(n), kind:'paragraph', deleted:false, path:[i]}))});
    writeFileSync(join(vault, 'Journal', id + '.md'), corrupt ? md + '!' : md);
    writeFileSync(join(state, 'anchors', id + '.json'), side);
    writeFileSync(join(state, 'heads', id + '.json'), JSON.stringify({
      markdownHash:hash(md), sidecarHash:hash(stale ? 'old' : side)
    }));
  };
  persist(0);
  persist(1);
  return {vault, persist, session};
}

test('both panes are re-read and hashed on every acknowledgement', t => {
  const {vault,persist} = fixture(t);
  const verify = monitorPair(vault);
  persist(0, {body:'λbase', revision:3});
  assert.deepEqual(verify([1,0]).map(n => n.revision), [3,2]);
  persist(1, {body:'λbase', revision:3});
  assert.deepEqual(verify([1,1]).map(n => n.revision), [3,3]);
  persist(0, {body:'λbase', revision:3, stale:true});
  assert.throws(() => verify([1,1]), /disagree/);
  persist(0, {body:'λbase', revision:3, corrupt:true});
  assert.throws(() => verify([1,1]), /disagree/);
});

test('valid hashes cannot mask an incorrect edit, a changed block ID or a revision gap', t => {
  const {vault,persist} = fixture(t);
  const verify = monitorPair(vault);
  for (const change of [{body:'wrongλ'}, {block:5}, {revision:4}]) {
    persist(1, {body:'λbase', revision:3, ...change});
    assert.throws(() => verify([0,1]), /Unexpected persisted edit/);
  }
});

test('reject aliased panes and unexpected IDs before opening the note files', t => {
  const {vault,session} = fixture(t);
  for (const id of [uuid(1), '../outside', null]) {
    session(id);
    assert.throws(() => monitorPair(vault), /two distinct/);
  }
});
