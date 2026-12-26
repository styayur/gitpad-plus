// SPDX-License-Identifier: AGPL-3.0-only
const image = /^\.\.\/Assets\/[a-f0-9]{64}\.(?:png|jpg|gif)$/;
export const isAsset = (path:string) => image.test(path) && path.trim() === path;
const route = /^\/__gitpad_images\/[a-f0-9]{32}\/$/;

// Lifetime is one editor mount. URLs are resolved only for actual image
// nodes. Never reinterpret arbitrary document URLs as local RPC requests.
export class AssetCache {
  private waiting: (() => void)[] = [];
  private active = 0;
  private bytes = 0;
  private alive = true;
  private readonly cache = new Map<string,string>();
  private readonly pending = new Map<string,Promise<string>>();

  constructor(private readonly read: (path:string)=>Promise<string>,
              private readonly budget = 8 * 1024 * 1024, private readonly concurrency = 2) {
    if (budget < 0 || concurrency < 1) throw new RangeError('Invalid cache limits');
  }

  resolve = (path:string):Promise<string> => {
    if (!this.alive || !isAsset(path)) return Promise.resolve('');
    const cached = this.cache.get(path);
    if (cached !== undefined) {
      this.cache.delete(path);
      this.cache.set(path,cached);
      return Promise.resolve(cached);
    }
    const existing = this.pending.get(path);
    if (existing) return existing;
    const result = this.load(path).finally(()=>this.pending.delete(path));
    this.pending.set(path,result);
    return result;
  };

  private async load(path:string) {
    if (this.active >= this.concurrency) await new Promise<void>(resolve=>this.waiting.push(resolve));
    else this.active++;
    try {
      if (!this.alive) return '';
      const value = await this.read(path);
      if (!this.alive) return '';
      const cost = value.length*2;
      if (cost <= this.budget && value) {
        while (this.bytes + cost > this.budget || this.cache.size >= 256) {
          const victim = this.cache.keys().next().value!;
          this.bytes -= this.cache.get(victim)!.length*2;
          this.cache.delete(victim);
        }
        this.cache.set(path,value);
        this.bytes += cost;
      }
      return value;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  dispose() {
    this.alive = false;
    this.cache.clear();
    this.pending.clear();
    this.bytes = 0;
    for (const release of this.waiting.splice(0)) release();
  }
}

export function localImageUrl(prefix:string, path:string) {
  if (!route.test(prefix) || prefix.trim()!==prefix || !isAsset(path)) return;
  return prefix + path.slice('../Assets/'.length);
}
