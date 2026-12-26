// SPDX-License-Identifier: AGPL-3.0-only
import { definePlugin } from '../../packages/sdk/index';
import type { Disposable } from '../../packages/sdk/index';
export function createCalendarStatsPlugin() {
let stop=()=>{};
return definePlugin({
  manifest: {id: 'official-calendar-stats', name: 'Calendar note counts', version: '0.1.0-alpha.1', apiVersion: 1, level: 1, permissions: ['calendar.read', 'calendar.decorate', 'storage'], storageSchemaVersion:1},
  async activate(api) {
    let alive = true;
    let generation = 0;
    const decorations = new Map<string, Disposable>();
    const pending = new Set<string>();
    let running = false;
    stop=()=>{alive=false;generation++;pending.clear();};
    await api.objectId('calendar-statistics');
    if(!alive)return;
    await api.setSetting('activations',Number(api.getSetting('activations')??0)+1);
    if(!alive)return;
    const show = (date: string, count: number) => {
      decorations.get(date)?.dispose();
      decorations.delete(date);
      if (count) decorations.set(date,api.decorateCalendar({date,label:count + (count === 1 ? ' note' : ' notes')}));
    };
    const refresh = async () => {
      if (running) return;
      running = true;
      try {
        while (alive && pending.size) {
          const day = pending.values().next().value!;
          pending.delete(day);
          const current = generation;
          const counts = new Map<string, number>();
          if (api.queryCalendarCounts) {
            for (const row of await api.queryCalendarCounts(day || undefined)) counts.set(row.date, row.count);
          } else {
            for (const note of await api.queryCalendar(day || undefined))
              counts.set(note.date, (counts.get(note.date) ?? 0) + 1);
          }
          if (!alive || generation !== current) continue;
          if (day) show(day, counts.get(day) ?? 0);
          else {
            for (const date of decorations.keys()) if (!counts.has(date)) show(date,0);
            for (const [date,count] of counts) show(date,count);
          }
        }
      } finally { running = false; }
    };
    api.on('calendar.changed', day => {
      if (typeof day === 'string') { pending.add(day); void refresh().catch(() => {}); }
    });
    api.on('documents.changed', event => {
      // Older hosts invalidate without a payload. Text, title and anchor
      // changes do not affect this plugin's date counts.
      const kinds = (event as {kinds?:unknown})?.kinds;
      if (Array.isArray(kinds) && !kinds.includes('index')) return;
      generation++; pending.clear(); pending.add('');
      void refresh().catch(() => {});
    });
    pending.add('');
    await refresh();
  },
  deactivate(){stop();},
});
}
export default createCalendarStatsPlugin();
