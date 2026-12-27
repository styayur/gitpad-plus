// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Only called on newly generated dual fixtures after the initial input run.
// Recompute both hashes on every read, independently of the RPC response.
export function monitorPair(vault) {
  const gitpad = join(vault, '.gitpad');
  const session = JSON.parse(readFileSync(join(gitpad, 'session.json'), 'utf8'));
  const ids = [session.activeId, session.secondaryId];
  if (new Set(ids).size !== 2 || ids.some(id => typeof id !== 'string' || !uuid.test(id)))
    throw Error('Expected two distinct synthetic notes');

  const read = id => {
    const md = readFileSync(join(vault, 'Journal', id + '.md'));
    const side = readFileSync(join(gitpad, 'anchors', id + '.json'));
    const meta = JSON.parse(side.toString('utf8'));
    const head = JSON.parse(readFileSync(join(gitpad, 'heads', id + '.json'), 'utf8'));
    if (meta.documentId !== id || !Number.isSafeInteger(meta.revision) || meta.revision < 1 ||
        head.markdownHash !== digest(md) || meta.contentHash !== head.markdownHash || head.sidecarHash !== digest(side))
      throw Error('Persisted note, sidecar and head disagree');
    const source = md.toString('utf8').replaceAll('\r\n', '\n');
    const end = source.indexOf('\n---\n', 4);
    if (!source.startsWith('---\n') || end < 0 || !source.slice(0, end).split('\n').includes('id: ' + id))
      throw Error('Unexpected synthetic header');
    const blocks = meta.blocks.map(b => [b.id, b.kind, b.deleted, b.path]);
    if (blocks.length !== 2 || new Set(blocks.map(b => b[0])).size !== 2 ||
        blocks.some(([key,kind,deleted]) => !uuid.test(key) || kind !== 'paragraph' || deleted))
      throw Error('Expected the two original paragraph IDs');
    return {body: source.slice(end + 5), blocks: JSON.stringify(blocks), hash: head.markdownHash, revision: meta.revision};
  };
  const base = ids.map(read);
  return inserted => ids.map((id, pane) => {
    const current = read(id);
    if (!Number.isSafeInteger(inserted[pane]) || inserted[pane] < 0 ||
        current.revision !== base[pane].revision + inserted[pane] ||
        current.body !== 'λ'.repeat(inserted[pane]) + base[pane].body ||
        current.blocks !== base[pane].blocks)
      throw Error('Unexpected persisted edit or block identity in pane ' + pane);
    return {revision: current.revision, hash: current.hash};
  });
}
