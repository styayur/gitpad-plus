// SPDX-License-Identifier: AGPL-3.0-only
import { validate, version } from 'uuid';

export function requireId(id: string): string { if (!validate(id) || version(id) !== 7) throw new Error('UUIDv7 required'); return id.toLowerCase(); }
export function parseLink(value: string) {
  const uri = new URL(value);
  if (uri.protocol !== 'gitpadplus:' || uri.hostname !== 'note' || uri.username || uri.password || uri.port || value.includes('#') || uri.pathname.split('/').length !== 2) throw new Error('Invalid note URI');
  const id = requireId(uri.pathname.slice(1));
  const entries = [...uri.searchParams];
  if (entries.length > 1 || entries.some(([key]) => key !== 'block' && key !== 'selection')) throw new Error('Invalid link target');
  return {id, block: entries[0]?.[0] === 'block' ? requireId(entries[0][1]) : undefined, selection: entries[0]?.[0] === 'selection' ? requireId(entries[0][1]) : undefined};
}
