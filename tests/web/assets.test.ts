// SPDX-License-Identifier: AGPL-3.0-only
import {expect,it,vi} from 'vitest';
import {AssetCache, localImageUrl} from '../../web/editor/asset-cache';

const asset = (digit:string) => '../Assets/'+digit.repeat(64)+'.png';
it('only maps an exact content address to a scoped local URL',async()=>{
  const prefix='/__gitpad_images/'+'b'.repeat(32)+'/';
  expect(localImageUrl(prefix,asset('a'))).toBe(prefix+'a'.repeat(64)+'.png');
  expect(localImageUrl('https://example.com/',asset('a'))).toBeUndefined();
  const read=vi.fn(async()=>'unexpected');
  const cache=new AssetCache(read);
  for(const bad of ['https://example.com','//host/x','file:///a','data:image/png,x','../Assets/../a.png',
    asset('a')+'\n',asset('x'),asset('0')+'?secret']) {
    expect(await cache.resolve(bad)).toBe('');
    expect(localImageUrl(prefix,bad)).toBeUndefined();
  }
  expect(read).not.toHaveBeenCalled();
});
it('coalesces concurrent images, evicts least recent entries and retries failures',async()=>{
  const read=vi.fn(async (path:string)=>path.slice(10,12));
  const cache=new AssetCache(read,8);
  await Promise.all(Array.from({length:256},()=>cache.resolve(asset('0'))));
  expect(read).toHaveBeenCalledTimes(1);
  for(const id of ['1','0','2','0','1']) await cache.resolve(asset(id));
  expect(read).toHaveBeenCalledTimes(4);
  read.mockRejectedValueOnce(new Error('corrupt'));
  await expect(cache.resolve(asset('3'))).rejects.toThrow('corrupt');
  expect(await cache.resolve(asset('3'))).toBe('33');
});
it('bounds distinct transfers and does not start queued reads after unmount',async()=>{
  let release!:()=>void;
  const pending = new Promise<void>(resolve=>{release=resolve;});
  const read=vi.fn(async()=>{await pending;return 'data';});
  const cache=new AssetCache(read);
  const work=['1','2','3','4'].map(id=>cache.resolve(asset(id)));
  expect(read).toHaveBeenCalledTimes(2);
  cache.dispose();release();
  expect(await Promise.all(work)).toEqual(['','','','']);
  expect(read).toHaveBeenCalledTimes(2);
});
