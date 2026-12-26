// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from 'vitest';
import { v7 } from 'uuid';
import { Schema } from '@milkdown/kit/prose/model';
import { EditorState } from '@milkdown/kit/prose/state';
import { history, redo, undo } from '@milkdown/kit/prose/history';
import { blockById, blockKey, identityPlugin } from '../../web/editor/identity';
import { DocumentSession } from '../../web/editor/session';
import type { Note, SaveRequest } from '../../web/bridge/types';

const schema = new Schema({nodes:{
  doc:{content:'block+'}, paragraph:{content:'text*',group:'block'},
  quote:{content:'block+',group:'block'}, text:{group:'inline'}
}});
const paragraph = (value: string) => schema.node('paragraph',null,schema.text(value));
const quote = schema.node('quote',null,[paragraph('中文'),paragraph('same'),paragraph('same')]);
const doc = schema.node('doc',null,[paragraph('first'),quote,paragraph('last')]);
const make = (incremental = true) => EditorState.create({doc,plugins:[history(),identityPlugin([],incremental)]});
const live = (state: EditorState) => blockKey.getState(state)!.live;

describe('incremental block identities', () => {
  it('matches the full traversal on a seeded sequence including nested blocks, RTL and surrogate pairs', () => {
    let a = make(), b = make(false), seed = 261226;
    const ids = live(a).map(x => x.id);
    const random = (n:number) => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0) % n);
    for (let i=0;i<500;i++) {
      const block = live(a)[[0,2,3,4,5][random(5)]];
      const text = Array.from(block.node.textContent);
      const start = random(text.length+1);
      const from = block.pos+1+text.slice(0,start).join('').length;
      const to = from + (random(2) ? text[start]?.length ?? 0 : 0);
      const inserted = ['好','語','😀','ש','ع','a',''][random(7)];
      a = a.apply(a.tr.insertText(inserted,from,to));
      b = b.apply(b.tr.insertText(inserted,from,to));
      expect(live(a).map(x=>x.id)).toEqual(ids);
      for (const [ordinal, expected] of live(b).entries()) {
        const actual = blockById(blockKey.getState(a),ids[ordinal])!;
        expect(actual.pos).toBe(expected.pos);
        expect(actual.node.eq(expected.node)).toBe(true);
        expect(actual.path).toEqual(expected.path);
      }
      expect(blockKey.getState(a)?.deleted).toEqual([]);
    }
  });

  it('shares unaffected nodes and keeps grouped history correct across a split', () => {
    let current = make();
    const dispatch = (tr:typeof current.tr) => { current=current.apply(tr); };
    const original = live(current);
    dispatch(current.tr.insertText('p',3));
    expect(live(current)[2].node).toBe(original[2].node);
    expect(live(current)[2].path).toBe(original[2].path);
    dispatch(current.tr.split(4));
    dispatch(current.tr.insertText('字',6));
    const final = live(current).map(x=>x.id);
    while (undo(current,dispatch)) { /* drain every event */ }
    expect(current.doc.eq(doc)).toBe(true);
    expect(live(current).map(x=>x.id)).toEqual(original.map(x=>x.id));
    while (redo(current,dispatch)) { /* replay */ }
    expect(live(current).map(x=>x.id)).toEqual(final);
  });
});

const note = ():Note => {
  const id=v7();
  return {header:{schemaVersion:1,id,date:'2026-01-01',title:'',tags:[],createdAt:'',updatedAt:''},body:'',
    sidecar:{schemaVersion:1,documentId:id,revision:1,contentHash:'h',blocks:[],selections:[]}};
};
describe('deferred Markdown snapshots', () => {
  it('bounds continuous input and materializes only the last immutable state per writer',async()=>{
    vi.useFakeTimers();
    const first=note(), calls:SaveRequest[]=[];
    const capture=vi.fn((i:number)=>({body:String(i),blocks:[]}));
    const session=new DocumentSession(first,async request=>{
      calls.push(request);
      return {...first,body:request.body,sidecar:{...first.sidecar,revision:request.expectedRevision+1}};
    },()=>{});
    try {
      for(let i=0;i<10;i++) {
        session.defer(()=>capture(i));
        expect(session.dirty).toBe(true);
        expect(capture).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(300);
      }
      expect(capture).toHaveBeenCalledTimes(1);
      expect(calls.map(c=>c.body)).toEqual(['9']);
      session.defer(previous=>({body:previous+'字',blocks:[]}));
      session.rename('edited');
      expect(session.body).toBe('9字');
      await Promise.all([session.flush(),session.flush()]);
      expect(calls[1]).toMatchObject({body:'9字',title:'edited',expectedRevision:2});
      expect(calls).toHaveLength(2);
      expect(session.dirty).toBe(false);
    } finally { session.dispose(); vi.useRealTimers(); }
  });
  it('keeps the dirty snapshot after serialization failure, then retries it',async()=>{
    const original=note(), persist=vi.fn(async()=>original);
    const session=new DocumentSession(original,persist,()=>{});
    let fail=true;
    session.defer(()=>{if(fail)throw Error('capture failed');return {body:'retry',blocks:[]};});
    await expect(session.flush()).rejects.toThrow('capture failed');
    expect(session.state).toBe('SaveError');
    expect(session.dirty).toBe(true);
    expect(persist).not.toHaveBeenCalled();
    fail=false;
    await session.flush();
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({body:'retry'}));
    session.dispose();
  });
});
