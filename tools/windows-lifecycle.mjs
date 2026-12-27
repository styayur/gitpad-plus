// SPDX-License-Identifier: AGPL-3.0-only
import { monitorPair } from './writer-integrity.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { distribution } from './input-probe.mjs';

export function rotationMetrics(times, width) {
  if (!Number.isInteger(width) || width < 1) throw Error('Expected a positive tab count');
  if (!times.length) return {};
  return {
    switchToEditableMs: distribution(times),
    switchFirstRotationMs: distribution(times.slice(0, width)),
    ...(times.length > width ? { switchRevisitMs: distribution(times.slice(width)) } : {})
  };
}

export async function exerciseNativePair({page, vault, seconds, raw, sample, errors}) {
  const verify = monitorPair(vault);
  const editors = page.locator('.ProseMirror[contenteditable=true]');
  if (await editors.count() !== 2) throw Error('Both panes must be editable');
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const counters = async () => {
      const dom = await cdp.send('Memory.getDOMCounters');
      const {metrics} = await cdp.send('Performance.getMetrics');
      const heap = metrics.find(m => m.name === 'JSHeapUsedSize')?.value;
      if (!Number.isFinite(heap)) throw Error('No renderer heap sample');
      const view = await page.evaluate(() => ({
        live: document.querySelectorAll('*').length, state: document.visibilityState
      }));
      return {heap, ...dom, ...view};
    };
    const added = [0, 0];
    const startUtc = new Date().toISOString(), start = performance.now();
    const elapsed = () => (performance.now() - start) / 1000;
    let events = 0, nextSample = 0, previous = 0, maxGapSeconds = 0;
    raw({kind:'native-begin', startUtc, seconds, initial:verify(added)});
    while (elapsed() < seconds) {
      const pane = events % 2;
      const tick = performance.now();
      await editors.nth(pane).focus();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText('λ');
      added[pane]++;
      await page.waitForFunction(() => document.querySelector('.local-state')?.dataset.state === 'Saved' &&
        document.querySelector('.secondary-pane [role=status]')?.textContent === 'Local: Saved');
      const ack = performance.now() - tick;
      const verified = verify(added);
      if (errors.length) throw Error('Page error during sustained editing');
      const memory = await counters();
      const at = elapsed();
      maxGapSeconds = Math.max(maxGapSeconds, at - previous);
      previous = at;
      events++;
      raw({kind:'native-write', utc:new Date().toISOString(), i:events, pane, ack, elapsed:at, verified, ...memory});
      if (at >= nextSample) {
        sample('lifetime-' + events);
        nextSample = at + 180;
      }
      await sleep(4000);
    }
    const duration = elapsed();
    if (added.includes(0)) throw Error('Missing writes from one or both panes');
    sample('lifetime-final');
    const last = verify(added);
    await cdp.send('HeapProfiler.collectGarbage');
    raw({kind:'native-collected', ...await counters()});
    return {elapsed:duration, startUtc, last, i:events, added, maxGapSeconds:Math.max(maxGapSeconds, duration - previous)};
  } finally {
    await cdp.detach();
  }
}
