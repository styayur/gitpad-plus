// SPDX-License-Identifier: AGPL-3.0-only
// Create an isolated, explicitly instrumented production bundle. Never ship it.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, relative, sep, isAbsolute } from 'node:path';
import { build } from 'vite';

const [output] = process.argv.slice(2);
const inside = relative('web-dist',resolve(output ?? '.'));
if (!output || existsSync(output) || !(isAbsolute(inside) || inside.startsWith('..'+sep)))
  throw Error('Expected a new profiling directory outside web-dist');
const out = resolve(output);
mkdirSync(out, {recursive:true});
let injected = false;
const modules = {};
const instrument = {
  name: 'foundation-profiler',
  enforce: 'pre',
  transform(code, id) {
    if (!id.replaceAll('\\','/').endsWith('/web/app/main.tsx')) return;
    const app = /\.render\(\s*<App\s*\/>\s*\)/;
    if (!app.test(code)) throw Error('Entry point changed');
    injected = true;
    return `import {Profiler as BenchProfiler} from 'react';
      window.__foundationCommits = [];
      const benchCommit = (id, phase, actualMs, baseMs, start, commit) =>
        window.__foundationCommits.push({id,phase,actualMs,baseMs,start,commit});\n` +
      code.replace(app,'.render(<BenchProfiler id="Workspace" onRender={benchCommit}><App/></BenchProfiler>)');
  },
  generateBundle(_, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== 'chunk') continue;
      for (const [id, mod] of Object.entries(file.modules)) {
        const normalized = id.replaceAll('\\','/');
        if (!normalized.includes('/node_modules/')) continue;
        const name = normalized.split('/node_modules/').at(-1).match(/^(@[^/]+\/)?[^/]+/)?.[0];
        if (!name) continue;
        const key = JSON.stringify([name,file.fileName]);
        const entry = modules[key] ??= {name,chunk:file.fileName,entry:file.isEntry,bytes:0,count:0};
        entry.bytes += mod.renderedLength;
        entry.count++;
      }
    }
  }
};
await build({resolve:{alias:{'react-dom/client':'react-dom/profiling'}},plugins:[instrument],
  build:{outDir:resolve(out,'profile'),emptyOutDir:false}});
if (!injected) throw Error('Missing React instrumentation');
writeFileSync(resolve(out,'rendered-modules.json'),JSON.stringify(Object.values(modules),null,2));
