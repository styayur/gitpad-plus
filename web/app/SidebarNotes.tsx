// SPDX-License-Identifier: AGPL-3.0-only
import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Summary } from '../bridge/types';
import { NoteRow } from './controls';

// Keep the rendered subtree stable without capturing an obsolete workspace
// in a delayed row click. Only publish callbacks from committed renders.
export function useNoteAction(action: (id: string) => Promise<void>) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; });
  return useCallback((id: string) => { void latest.current(id); }, []);
}

interface Props {
  notes: Summary[];
  current?: string;
  expanded: string | null;
  expand: (id: string | null) => void;
  open: (id: string) => void;
  trash: (id: string) => void;
}

const overscan = 10;
export const SidebarNotes = memo(function SidebarNotes({notes, current, expanded, expand, open, trash}: Props) {
  const root = useRef<HTMLElement>(null);
  const virtual = notes.length > 100;
  const [window, setWindow] = useState({first: 0, count: 40, pitch: 68});
  useLayoutEffect(() => {
    const list = root.current;
    const scroller = list?.closest<HTMLElement>('aside,.notes-page,.search-page');
    if (!virtual || !list || !scroller) return;
    const measure = () => {
      const height = scroller.clientHeight;
      const row = list.querySelector('.note-row');
      if (!height || !row) return;
      // All note titles are single-line. Re-measure after zoom or font changes.
      const pitch = row.getBoundingClientRect().height + 4;
      if (pitch <= 4) return;
      const top = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(top / pitch) - overscan);
      const count = Math.ceil(height / pitch) + 2 * overscan + 1;
      setWindow(old => old.first === first && old.count === count && old.pitch === pitch
        ? old : {first,count,pitch});
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    const firstRow = list.querySelector('.note-row');
    if (firstRow) observer.observe(firstRow);
    scroller.addEventListener('scroll', measure, {passive:true});
    return () => { observer.disconnect(); scroller.removeEventListener('scroll',measure); };
  }, [virtual, notes]);
  const first = virtual ? Math.min(window.first,Math.max(0,notes.length-window.count)) : 0;
  const end = virtual ? Math.min(notes.length,first+window.count) : notes.length;
  const rows = notes.slice(first,end).map(n => <NoteRow key={n.id} id={n.id} title={n.title} date={n.date}
    current={current===n.id} expanded={expanded===n.id} onExpand={expand}
    onOpen={()=>open(n.id)} onTrash={()=>trash(n.id)}/>);
  return <nav ref={root} aria-label="Notes" style={virtual ? {
    paddingBlockStart:first*window.pitch,paddingBlockEnd:(notes.length-end)*window.pitch
  } : undefined}>{rows}</nav>;
});

// Construct the native select's option collection only while a large library
// is being browsed. Small libraries keep immediate native type-ahead.
export const BesideOptions = memo(function BesideOptions({notes, active, label, placeholder, open}: {
  notes: Summary[]; active?: string; label: string; placeholder: string; open: (id: string) => void;
}) {
  const [browsing,setBrowsing] = useState(false);
  return <select aria-label={label} value="" onPointerDown={()=>setBrowsing(true)}
    onFocus={()=>setBrowsing(true)} onBlur={()=>setBrowsing(false)} onChange={e=>{
      if (!e.target.value) return;
      e.currentTarget.closest('details')?.removeAttribute('open');
      open(e.target.value);
    }}><option value="">{placeholder}</option>
    {(browsing || notes.length <= 500) && notes.map(n=>n.id===active ? null : <option key={n.id} value={n.id}>{n.title}</option>)}
  </select>;
});
