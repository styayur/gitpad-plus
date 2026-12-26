// SPDX-License-Identifier: AGPL-3.0-only
import { v7 } from 'uuid';
import { Plugin, PluginKey, type Transaction } from '@milkdown/kit/prose/state';
import { ReplaceStep, Step, StepMap, StepResult, type Mappable } from '@milkdown/kit/prose/transform';
import type { Node } from '@milkdown/kit/prose/model';
import type { Block } from '../bridge/types';
import { SourceDocument } from '../markdown/source';

export interface LiveBlock { id: string; pos: number; node: Node; aliases: string[]; path: number[] }
export interface BlockState { live: LiveBlock[]; deleted: Block[] }
export const blockKey = new PluginKey<BlockState>('gitpad-block-identity');
type StoredState = {live: {id:string;pos:number;aliases:string[];kind:string}[];deleted:Block[]};
const snapshot=(state:BlockState):StoredState=>({live:state.live.map(b=>({id:b.id,pos:b.pos,aliases:[...b.aliases],kind:b.node.type.name})),deleted:state.deleted});
// Store identity changes in the same ProseMirror history event as content.
// Undo inverses these steps; no content-equality guess or separate undo cache.
class IdentityStep extends Step {
  constructor(readonly before:StoredState,readonly after:StoredState){super();}
  apply(doc:Node){return StepResult.ok(doc);}
  invert(){return new IdentityStep(this.after,this.before);}
  getMap(){return StepMap.empty;}
  map(mapping:Mappable){
    const mapped=(state:StoredState):StoredState=>({...state,live:state.live.flatMap(b=>{const next=mapping.mapResult(b.pos,1);return next.deletedAcross?[]:[{...b,pos:next.pos}];})});
    return new IdentityStep(mapped(this.before),mapped(this.after));
  }
  toJSON(){return {stepType:'gitpadIdentity',before:this.before,after:this.after};}
  static fromJSON(_schema:unknown,json:{before:StoredState;after:StoredState}){return new IdentityStep(json.before,json.after);}
}
Step.jsonID('gitpadIdentity',IdentityStep);
function blocks(doc: Node) {
  const result: Omit<LiveBlock, 'id' | 'aliases'>[] = [];
  const visit = (parent: Node, offset: number, path: number[]) => parent.forEach((node, pos, index) => {
    const next = [...path, index], absolute = offset + pos;
    if (node.isBlock) result.push({node, pos: absolute, path: next});
    if (!node.isLeaf && !node.isTextblock) visit(node, absolute + 1, next);
  });
  visit(doc, 0, []);
  return result;
}
// Inline replacements never change the structural path or block identity.
// Keep an ID -> ordinal table across such edits, independent of position shifts.
const ordinals = new WeakMap<BlockState, ReadonlyMap<string, number>>();
function indexFor(state: BlockState) {
  let index = ordinals.get(state);
  if (!index) {
    index = new Map(state.live.map((block, i) => [block.id, i]));
    ordinals.set(state, index);
  }
  return index;
}
export function blockById(state: BlockState | undefined, id: string) {
  if (!state) return;
  const i = indexFor(state).get(id);
  return i === undefined ? undefined : state.live[i];
}
function lowerBound(live: LiveBlock[], pos: number) {
  let low = 0, high = live.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (live[mid].pos < pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

function inlineEdit(tr: Transaction, before: BlockState): BlockState | undefined {
  const [step] = tr.steps;
  if (tr.steps.length !== 1 || !(step instanceof ReplaceStep) || step.slice.openStart || step.slice.openEnd) return;
  const start = tr.before.resolve(step.from);
  if (!start.parent.isTextblock || !start.depth || !start.sameParent(tr.before.resolve(step.to))) return;
  let inline = true;
  step.slice.content.forEach(node => { if (!node.isInline) inline = false; });
  if (!inline) return;
  const live = before.live.slice();
  const end = tr.doc.resolve(step.from);
  if (end.depth !== start.depth) return;
  // Only the edited textblock and its ancestor chain contain different nodes.
  for (let depth = 1; depth <= start.depth; depth++) {
    const pos = start.before(depth);
    const i = lowerBound(live, pos);
    if (live[i]?.pos !== pos || live[i].node !== start.node(depth)) return;
    live[i] = {...live[i], node:end.node(depth)};
  }
  const delta = tr.mapping.map(step.to, 1) - step.to;
  if (delta) {
    for (let i = lowerBound(live, step.to); i < live.length; i++) {
      live[i] = {...live[i], pos:live[i].pos + delta};
    }
  }
  const result = {live, deleted:before.deleted};
  ordinals.set(result, indexFor(before));
  return result;
}

export function identityPlugin(saved: Block[] = [], incremental = true) {
  return new Plugin<BlockState>({
    key: blockKey,
    appendTransaction(transactions,before,after){
      if(before.doc===after.doc||transactions.some(t=>t.steps.some(step=>step instanceof IdentityStep)))return null;
      const previous=blockKey.getState(before),next=blockKey.getState(after);
      // Pure text changes invert through the original content steps. Adding
      // two complete ID snapshots here would grow history with every key.
      if (previous === next || (previous && next && ordinals.has(previous) && ordinals.get(previous) === ordinals.get(next))) return null;
      if (before.doc.eq(after.doc)) return null;
      return previous&&next?after.tr.step(new IdentityStep(snapshot(previous),snapshot(next))):null;
    },
    state: {
      init: (_, state) => {
        const active = saved.filter(b => !b.deleted), legacy = active.every(b => !b.path);
        const byPath=new Map(active.filter(b=>b.path).map(b=>[b.path!.join('.'),b]));
        let top = 0;
        return {live: blocks(state.doc).map(item => {
          const previous = legacy ? (item.path.length === 1 ? active[top++] : undefined) : byPath.get(item.path.join('.'));
          return {...item, id: previous?.id ?? v7(), aliases: [...previous?.aliases ?? []]};
        }), deleted: saved.filter(b => b.deleted)};
      },
      apply: (transaction, before) => {
        if(transaction.getMeta(blockKey)==='restoreSavedTail'){
          const byPath=new Map(saved.filter(b=>!b.deleted&&b.path).map(b=>[b.path!.join('.'),b]));
          const current=new Map(before.live.map(b=>[b.pos,b]));
          return {live:blocks(transaction.doc).map(node=>{
            const candidate=byPath.get(node.path.join('.')),previous=candidate?.kind===node.node.type.name?candidate:undefined,existing=current.get(node.pos);
            return {...node,id:previous?.id??existing?.id??v7(),aliases:[...previous?.aliases??existing?.aliases??[]]};
          }),deleted:before.deleted};
        }
        if (!transaction.docChanged) return before;
        if (incremental) {
          const result = inlineEdit(transaction, before);
          if (result) return result;
        }
        const nodes = blocks(transaction.doc), used = new Set<string>(), assigned = new Map<number, LiveBlock>();
        const byPosition=new Map(nodes.map(node=>[node.pos,node]));
        const identity=[...transaction.steps].reverse().find(step=>step instanceof IdentityStep);
        if(identity instanceof IdentityStep){
          // A grouped undo may also invert inline edits on either side of
          // this snapshot. Paths then still match but offsets can differ.
          const ordered = identity.after.live.length === nodes.length &&
            identity.after.live.every((item,i) => item.kind === nodes[i].node.type.name);
          const restored=new Map(identity.after.live.map(b=>[b.pos,b])),retained=new Map(before.live.map(b=>[transaction.mapping.map(b.pos,1),b]));
          return {live:nodes.map((node,i)=>{const saved=ordered ? identity.after.live[i] : restored.get(node.pos),previous=retained.get(node.pos);return {...node,id:(saved?.kind===node.node.type.name?saved.id:undefined)??previous?.id??v7(),aliases:[...saved?.aliases??previous?.aliases??[]]};}),deleted:identity.after.deleted};
        }
        for (const old of before.live) {
          const mapped = transaction.mapping.mapResult(old.pos, 1);
          const match = byPosition.get(mapped.pos);
          if (!mapped.deleted && match && !assigned.has(match.pos)) { assigned.set(match.pos, {...match, id: old.id, aliases: [...old.aliases]}); used.add(old.id); }
        }
        // Moves reuse the original identity; copies leave the mapped original intact and get new IDs.
        const candidates = new Map<string, typeof nodes>();
        const key = (node: Node) => node.type.name + '/' + node.nodeSize + '/' + (node.isTextblock ? node.textContent : '');
        for (const item of nodes) if (!assigned.has(item.pos)) {
          const bucket = key(item.node);
          const matches = candidates.get(bucket) ?? [];
          matches.push(item);
          candidates.set(bucket, matches);
        }
        for (const old of before.live) {
          if (used.has(old.id)) continue;
          let match: typeof nodes[number] | undefined;
          for (const item of candidates.get(key(old.node)) ?? []) {
            if (assigned.has(item.pos) || !item.node.eq(old.node)) continue;
            if (match) { match = undefined; break; }
            match = item;
          }
          if (match) { assigned.set(match.pos, {...match, id: old.id, aliases: [...old.aliases]}); used.add(old.id); }
        }
        // Replacing/reformatting one block retains its primary identity. A merge's
        // position is already assigned, so the secondary ID still becomes a tombstone.
        for (const old of before.live.filter(b => !used.has(b.id))) {
          const pos=transaction.mapping.map(old.pos,-1),match=assigned.has(pos)?undefined:byPosition.get(pos);
          if(match&&!transaction.mapping.mapResult(old.pos,1).deletedAcross){assigned.set(match.pos,{...match,id:old.id,aliases:[...old.aliases]});used.add(old.id);}
        }
        const deleted = [...before.deleted];
        const tombstones = new Set(deleted.map(block => block.id));
        const survivors = nodes.flatMap(n => {
          const block = assigned.get(n.pos);
          return block?.node.isTextblock ? [block] : [];
        });
        for (const old of before.live.filter(b => !used.has(b.id))) {
          if(!tombstones.has(old.id))deleted.push({id: old.id, kind: old.node.type.name, start: 0, end: 0, deleted: true, aliases: old.aliases, path:old.path});
          const pos = transaction.mapping.map(old.pos, -1);
          const survivor = survivors[lowerBound(survivors, pos + 1) - 1];
          if (survivor && pos <= survivor.pos + survivor.node.nodeSize) survivor.aliases = [...survivor.aliases, old.id];
        }
        return {live: nodes.map(n => assigned.get(n.pos) ?? {...n, id: v7(), aliases: []}), deleted};
      },
    },
  });
}
export function sourceBlocks(state: BlockState | undefined, body: string, source = new SourceDocument(body)): Block[] {
  const ranges = source.blockRanges,byKind=new Map<string,typeof ranges>(),cursor=new Map<string,number>();
  for(const range of ranges){const list=byKind.get(range.kind)??[];list.push(range);byKind.set(range.kind,list);}
  return [...(state?.live ?? []).map(b => {
    const kind=b.node.type.name,index=cursor.get(kind)??0,range=byKind.get(kind)?.[index];cursor.set(kind,index+1);
    return {id:b.id,kind,start:range?.start??body.length,end:range?.end??body.length,deleted:false,aliases:b.aliases,path:b.path};
  }), ...(state?.deleted ?? [])];
}
