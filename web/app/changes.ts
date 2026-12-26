// SPDX-License-Identifier: AGPL-3.0-only
import type { Note, Summary } from '../bridge/types';
import { sameBlocks } from '../editor/block-equality';

export type Change = 'body' | 'title' | 'tags' | 'date' | 'anchors' | 'created' | 'deleted' | 'restored' | 'index';
const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((tag, i) => tag === b[i]);
export function changes(previous: Note, saved: Note): Change[] {
  if (previous.sidecar.revision === saved.sidecar.revision) return [];
  const result: Change[] = [];
  if (previous.body !== saved.body) result.push('body');
  if (previous.header.title !== saved.header.title) result.push('title');
  if (previous.header.date !== saved.header.date) result.push('date');
  if (!sameTags(previous.header.tags, saved.header.tags)) result.push('tags');
  const before = previous.sidecar.selections, after = saved.sidecar.selections;
  if (!sameBlocks(previous.sidecar.blocks, saved.sidecar.blocks) || before.length !== after.length ||
    before.some((a,i) => {
      const b = after[i];
      return a.id !== b.id || a.blockId !== b.blockId || a.exact !== b.exact || a.start !== b.start ||
        a.end !== b.end || a.prefix !== b.prefix || a.suffix !== b.suffix || a.normalizationVersion !== b.normalizationVersion;
    })) result.push('anchors');
  return result;
}
export function updateSummary(notes: Summary[], summary: Summary) {
  const i = notes.findIndex(note => note.id === summary.id);
  if (i < 0) return notes;
  const old = notes[i];
  if (old.title === summary.title && old.date === summary.date && sameTags(old.tags, summary.tags)) return notes;
  const copy = notes.slice();
  copy[i] = summary;
  return copy;
}
// A URI can address a note created by another client after the catalog loaded.
// Preserve the catalog's date DESC, id ASC order without a second full read.
export function includeLinkedSummary(notes: Summary[], summary: Summary) {
  const old = notes.find(note => note.id === summary.id);
  if (old?.date === summary.date) return updateSummary(notes,summary);
  const copy = old ? notes.filter(note => note.id !== summary.id) : notes.slice();
  const index = copy.findIndex(note => note.date < summary.date ||
    (note.date === summary.date && note.id > summary.id));
  copy.splice(index < 0 ? copy.length : index,0,summary);
  return copy;
}
export function indexByDate(notes: Summary[]) {
  const result = new Map<string, Summary[]>();
  for (const note of notes) {
    const existing = result.get(note.date);
    if (existing) existing.push(note);
    else result.set(note.date,[note]);
  }
  return result;
}
