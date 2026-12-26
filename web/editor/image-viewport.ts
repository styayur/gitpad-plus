// SPDX-License-Identifier: AGPL-3.0-only
import { createTimer, type MilkdownPlugin } from '@milkdown/kit/ctx';
import { EditorStateReady, editorViewTimerCtx, nodeViewCtx } from '@milkdown/kit/core';
import type { NodeViewConstructor } from '@milkdown/kit/prose/view';
import { AssetCache, isAsset } from './asset-cache';

interface Item {
  img: HTMLImageElement;
  path: string;
  first?: (value: string) => void;
  near: boolean;
  loading: boolean;
}

// Keep previews strictly local to this editor. Only sample images that the
// current view has already decoded from an integrity-checked local response.
class Previews {
  private entries = new Map<HTMLImageElement,number>();
  private bytes = 0;

  drop(img:HTMLImageElement) {
    this.bytes -= this.entries.get(img) ?? 0;
    this.entries.delete(img);
    img.style.removeProperty('background');
  }

  replace(img:HTMLImageElement) {
    const scale = 96 / Math.max(img.naturalWidth,img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1,Math.round(img.naturalHeight * scale));
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        const url = canvas.toDataURL();
        const cost = 2 * url.length + 4 * canvas.width * canvas.height;
        while (this.entries.size && this.bytes + cost > 4 * 1024 * 1024)
          this.drop(this.entries.keys().next().value!);
        img.style.background = 'center / contain no-repeat url("'+url+'")';
        this.entries.set(img,cost);
        this.bytes += cost;
      }
    } catch { /* The original must still be released if canvas is unavailable. */ }
    finally { canvas.width = canvas.height = 0; }
    img.width = img.naturalWidth;
    img.height = img.naturalHeight;
    img.removeAttribute('src');
  }
}

// Let Milkdown own editing, resizing, alt text and Markdown serialization.
// Only gate the presentation URL, never mutate ProseMirror node attributes.
export class ImageViewport {
  private items = new Map<Element,Item>();
  private previews = new Previews();
  private queued = new Set<Item>();
  // Keep only pending bindings. Drain identical small references once, never
  // re-scan the entire document for every decoded image.
  private pending = new Map<string, Set<Item>>();
  private active = 0;
  private capture?: (path:string,bind:(url:string)=>void)=>void;
  private observer = new IntersectionObserver(entries=>{
    for(const entry of entries) {
      const item = this.items.get(entry.target);
      if(!item) continue;
      item.near = entry.isIntersecting;
      if(item.near) this.enqueue(item);
      else this.release(item);
    }
  },{rootMargin:'480px'});

  constructor(private readonly assets:AssetCache) {}

  // Milkdown calls the proxy synchronously while constructing a node view.
  // Untrusted input must never be installed as a temporary image URL.
  resolve = (path:string) => {
    if(!isAsset(path)) return '';
    const capture = this.capture;
    if(!capture) return this.assets.resolve(path).catch(()=> '');
    return new Promise<string>(bind=>capture(path,bind));
  };

  private wrap = (create:NodeViewConstructor):NodeViewConstructor => (...args) => {
    let pending: Pick<Item,'path'|'first'> | undefined;
    this.capture = (path,first)=>{ pending={path,first}; };
    let instance;
    try { instance = create(...args); }
    finally { this.capture = undefined; }
    if(!pending) return instance;
    const img = instance.dom instanceof Element && instance.dom.querySelector('img');
    if(!img) {
      void this.assets.resolve(pending.path).catch(()=> '').then(pending.first);
      return instance;
    }
    const item:Item = {...pending,img,near:false,loading:false};
    const group=this.pending.get(item.path) ?? new Set<Item>();
    group.add(item);
    this.pending.set(item.path,group);
    img.removeAttribute('src');
    img.decoding='async';
    img.style.minHeight='1em';
    this.items.set(img,item);
    this.observer.observe(img);
    const destroy = instance.destroy?.bind(instance);
    instance.destroy = () => {
      this.remove(item);
      destroy?.();
    };
    return instance;
  };

  plugin:MilkdownPlugin = ctx=>{
    const ready=createTimer('GitPadImageViews');
    ctx.record(ready).update(editorViewTimerCtx,timers=>[...timers,ready]);
    return async()=>{
      await ctx.wait(EditorStateReady);
      ctx.update(nodeViewCtx,views=>views.map(([name,create])=>
        [name,name==='image' || name==='image-block' ? this.wrap(create) : create]));
      ctx.done(ready);
      return ()=>{ ctx.clearTimer(ready); };
    };
  };

  private enqueue(item:Item) {
    if(item.loading || item.img.hasAttribute('src')) return;
    this.queued.add(item);
    this.pump();
  }

  private pump() {
    while(this.active<2 && this.queued.size) {
      const next=this.queued.values().next().value!;
      this.queued.delete(next);
      next.loading=true;
      this.active++;
      void this.load(next).finally(()=>{
        next.loading=false;
        this.active--;
        if(!next.near) this.release(next);
        this.pump();
      });
    }
  }

  private unbind(item:Item) {
    const group=this.pending.get(item.path);
    group?.delete(item);
    if(!group?.size) this.pending.delete(item.path);
  }

  private async load(item:Item) {
    const {img,path}=item;
    const url=await this.assets.resolve(path).catch(()=> '');
    if(!this.items.has(img)) return;
    if(item.first) {
      this.unbind(item);
      item.first(url);
      item.first=undefined;
      // Allow the component's reactive update to install its first URL.
      await new Promise(resolve=>setTimeout(resolve,0));
    } else if(url) img.src=url;
    if(!this.items.has(img)) return;
    if(!url) { this.previews.drop(img); return; }
    try { await img.decode(); } catch { this.previews.drop(img); return; }
    if(!this.items.has(img)) return;
    this.previews.drop(img);
    img.style.removeProperty('min-height');
    img.removeAttribute('width');
    img.removeAttribute('height');
    // Identical small images share a decoded resource, even in long notes.
    if(img.naturalWidth * img.naturalHeight <= 65536) {
      const group=this.pending.get(path);
      this.pending.delete(path);
      if(group) for(const other of group) this.enqueue(other);
    }
  }

  private release(item:Item) {
    const {img}=item;
    if(!item.loading && this.items.has(img) && img.hasAttribute('src') &&
       img.naturalWidth * img.naturalHeight > 65536) this.previews.replace(img);
  }

  private remove(item:Item) {
    this.unbind(item);
    this.items.delete(item.img);
    this.observer.unobserve(item.img);
    this.queued.delete(item);
    this.previews.drop(item.img);
    item.first?.('');
    item.first=undefined;
  }

  dispose() {
    this.observer.disconnect();
    for(const item of this.items.values()) this.remove(item);
    this.assets.dispose();
  }
}
