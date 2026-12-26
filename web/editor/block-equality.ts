// SPDX-License-Identifier: AGPL-3.0-only
import type { Block } from '../bridge/types';

function sameNumbersOrIds<T>(a?: T[] | null, b?: T[] | null) {
  return a === b || (!!a && !!b && a.length === b.length && a.every((v,i) => v === b[i]));
}
export function sameBlocks(left: Block[], right: Block[]) {
  return left.length === right.length && left.every((a,i) => {
    const b = right[i];
    return a.id === b.id && a.kind === b.kind && a.start === b.start && a.end === b.end &&
      a.deleted === b.deleted && sameNumbersOrIds(a.aliases,b.aliases) && sameNumbersOrIds(a.path,b.path);
  });
}
