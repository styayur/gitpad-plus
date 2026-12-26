// SPDX-License-Identifier: AGPL-3.0-only
import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { RpcClient, NativeTransport } from '../bridge/client';
import { HttpTransport } from '../bridge/http';
import { changes, includeLinkedSummary, indexByDate, updateSummary, type Change } from './changes';
import type { Note, Summary, Settings } from '../bridge/types';
import { localImageUrl } from '../editor/asset-cache';
import { DocumentSession } from '../editor/session';
import type { EditorHandle } from '../editor/Editor';
import { parseLink } from '../anchors/links';
import { PluginHost, type PluginData } from '../plugin-host/host';
import toolbar from '../../plugins/official-toolbar';
import stats from '../../plugins/official-calendar-stats';
import { packagedPlugins as reviewedBundles } from 'virtual:gitpad-packaged-plugins';
import type { GitPadPlugin } from '../../packages/sdk/index';
import './style.css';
import { SidebarNotes, BesideOptions, useNoteAction } from './SidebarNotes';
import { Icon, Modal, NoteActions, CommandLabel } from './controls';

const rpc = new RpcClient(import.meta.env.DEV ? new HttpTransport() : new NativeTransport());
const packagedPlugins=reviewedBundles as GitPadPlugin[];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const tabLabel = (n: Summary) => n.tags[0] ?? n.title;
const mobileQuery = () => typeof window.matchMedia==='function' ? window.matchMedia('(max-width:760px)') : null;
const Editor = lazy(() => import('../editor/Editor').then(module => ({ default: module.Editor })));
interface Preview { confirmation: string; notes: number; attachments: number; attachmentBytes: number; indexBytes: number }
interface Recovery { id: string; fingerprint: string; versions: {name:string;markdown:string;sidecar:string}[] }
function App() {
  const [, redraw] = useState(0), [notes,setNotes]=useState<Summary[]>([]), [date,setDate]=useState(iso(new Date())), [month,setMonth]=useState(new Date(new Date().getFullYear(),new Date().getMonth(),1));
  const [tabs,setTabs]=useState<Summary[]>([]), [session,setSession]=useState<DocumentSession|null>(null), [message,setMessage]=useState(''), [search,setSearch]=useState('');
  const [settings,setSettings]=useState<Settings>({markdownPeek:true,nativeWordSelection:false,theme:'system'}), [showSettings,setShowSettings]=useState(false), [preview,setPreview]=useState<Preview|null>(null);
  const [enabled,setEnabled]=useState({toolbar:true,stats:true}), [editorKey,setEditorKey]=useState(0);
  const [pendingPlugins,setPendingPlugins]=useState<string[]>([]),pendingPluginIds=useRef(new Set<string>());
  const [issues,setIssues]=useState<{documentId:string|null;code:string}[]>([]),[recovery,setRecovery]=useState<Recovery|null>(null),[recoveryText,setRecoveryText]=useState('');
  const [repairSelection,setRepairSelection]=useState<string|null>(null);
  const [secondary,setSecondary]=useState<DocumentSession|null>(null),secondaryRef=useRef<DocumentSession|null>(null),secondaryEditor=useRef<EditorHandle|null>(null);
  const sessionRef = useRef<DocumentSession|null>(null), editor = useRef<EditorHandle|null>(null), generation=useRef(0), loadGeneration=useRef(0);
  const [pluginVersion,pluginsChanged] = useState(0);
  const hostRef = useRef<PluginHost|null>(null);
  const activePane = useRef<'primary'|'secondary'>('primary');
  const secondaryGeneration=useRef(0);
  const pendingNavigation = useRef<ReturnType<typeof parseLink>|null>(null);
  const [workspaceRestored,setWorkspaceRestored]=useState(false),workspaceSequence=useRef(0);
  const [calendarOpen,setCalendarOpen]=useState(true);
  const [expandedNote,setExpandedNote]=useState<string|null>(null);
  const [trash,setTrash]=useState<Summary[]|null>(null),[undoId,setUndoId]=useState<string|null>(null);
  const [trashError,setTrashError]=useState('');
  const recycling=useRef(false);
  const [recyclingNote,setRecyclingNote]=useState(false);
  const [canSaveMarkdown,setCanSaveMarkdown]=useState(false);
  const [exporting,setExporting]=useState(false);
  useEffect(()=>{if(workspaceRestored)void rpc.call<boolean>('files.canSaveMarkdown').then(setCanSaveMarkdown).catch(()=>{});},[workspaceRestored]);
  const [isMobile,setIsMobile]=useState(()=>mobileQuery()?.matches??false);
  const [mobileView,setMobileView]=useState<'calendar'|'day'|'write'|'search'|'more'>('calendar');
  const [mobilePane,setMobilePane]=useState<'primary'|'secondary'>('primary');
  const [commandCategory,setCommandCategory]=useState<string|null>(null);
  useEffect(()=>{
    const query=mobileQuery();if(!query)return;
    const update=()=>{
      // Calendar is the default on a fresh phone launch. A live desktop
      // writer entering compact mode keeps the focused document on screen.
      if(query.matches&&(sessionRef.current||secondaryRef.current)){
        const showSecond=secondaryRef.current&&(!sessionRef.current||activePane.current==='secondary');
        setMobilePane(showSecond?'secondary':'primary');
        setMobileView('write');
      }
      setIsMobile(query.matches);
    };
    update();query.addEventListener('change',update);return()=>query.removeEventListener('change',update);
  },[]);
  useEffect(()=>{setCommandCategory(null);},[mobilePane,mobileView]);
  useEffect(()=>{if(!secondary&&mobilePane==='secondary')setMobilePane('primary');},[secondary,mobilePane]);
  useEffect(()=>{setExpandedNote(null);},[calendarOpen,date,search]);
  useEffect(()=>{if(!undoId)return;const timer=setTimeout(()=>setUndoId(null),10000);return()=>clearTimeout(timer);},[undoId]);

  const error = (e: unknown) => setMessage(String(e));
  const calendar=useRef<HTMLDivElement>(null);
  function calendarKey(event:React.KeyboardEvent<HTMLDivElement>){
    const target=(event.target as HTMLElement).closest<HTMLButtonElement>('button[data-date]');if(!target)return;
    const current=new Date(target.dataset.date!+'T12:00:00');const day=current.getDay();
    const delta:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7,Home:-((day+6)%7),End:6-((day+6)%7)};
    if(event.key in delta)current.setDate(current.getDate()+delta[event.key]);
    else if(event.key==='PageUp'||event.key==='PageDown'){const wanted=current.getDate();current.setDate(1);current.setMonth(current.getMonth()+(event.key==='PageUp'?-1:1));current.setDate(Math.min(wanted,new Date(current.getFullYear(),current.getMonth()+1,0).getDate()));}
    else return;
    event.preventDefault();setMonth(new Date(current.getFullYear(),current.getMonth(),1));
    requestAnimationFrame(()=>calendar.current?.querySelector<HTMLButtonElement>(`button[data-date="${iso(current)}"]`)?.focus());
  }
  function tabKey(event:React.KeyboardEvent<HTMLDivElement>){
    const items=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')],index=items.indexOf(event.target as HTMLButtonElement);
    if(index<0)return;const next=event.key==='ArrowRight'?(index+1)%items.length:event.key==='ArrowLeft'?(index+items.length-1)%items.length:event.key==='Home'?0:event.key==='End'?items.length-1:-1;
    if(next>=0){event.preventDefault();items[next].focus();items[next].click();}
  }
  useEffect(()=>{
    const appearance=(event:Event)=>{try{const value=JSON.parse((event as CustomEvent<{message:string}>).detail.message);if(value.type!=='appearance')return;
      if(/^#[0-9a-f]{6}$/i.test(value.accent)){document.documentElement.style.setProperty('--system-accent',value.accent);const [r,g,b]=[1,3,5].map(i=>parseInt(value.accent.slice(i,i+2),16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);document.documentElement.style.setProperty('--system-accent-ink',.2126*r+.7152*g+.0722*b>.179?'#000000':'#ffffff');}
      document.documentElement.dataset.highContrast=String(value.highContrast===true);
    }catch{/* Other native messages are handled by their own listeners. */}};
    window.addEventListener('HybridWebViewMessageReceived',appearance);return()=>window.removeEventListener('HybridWebViewMessageReceived',appearance);
  },[]);
  const [indexStatus,setIndexStatus]=useState(!import.meta.env.DEV && window.HybridWebView ? 'Verifying index · results may change' : '');
  const [composition,setComposition]=useState<string|null>(null);
  const [displayedQuery,setDisplayedQuery]=useState('');
  const searchPending=composition!==null||displayedQuery!==search;
  const searchInput=<label className="search"><Icon name="search"/><input
    type="search" aria-label="Search notes" placeholder="Search your notes"
    aria-busy={searchPending} value={composition??search}
    onCompositionStart={e=>setComposition(e.currentTarget.value)}
    onCompositionEnd={e=>{setComposition(null);setSearch(e.currentTarget.value);}}
    onBlur={()=>setComposition(null)}
    onChange={e=>composition===null?setSearch(e.target.value):setComposition(e.target.value)}
  /></label>;
  const searchNotice=searchPending&&<p className="empty-notes" aria-live="polite">
    {composition!==null?'Finish composing to search':'Updating results…'}
  </p>;
  const currentSearch = useRef(search);
  currentSearch.current = search;
  const pendingQuery = useRef<AbortController | null>(null);
  const refresh = async (restoring = false) => {
    const current = ++loadGeneration.current;
    pendingQuery.current?.abort();
    const query = new AbortController();
    pendingQuery.current = query;
    const term = restoring ? '' : currentSearch.current;
    try {
      const result = await rpc.call<Summary[]>(term?'documents.search':'documents.list',{search:term || null},query.signal,60_000);
      if (current !== loadGeneration.current || (!restoring && term !== currentSearch.current)) return;
      setDisplayedQuery(term);
      setNotes(result);
      const byId = new Map(result.map(note => [note.id,note]));
      setTabs(before => before.reduce((list,tab) => {
        const value = byId.get(tab.id);
        return value ? updateSummary(list,value) : list;
      },before));
      return byId;
    } catch (failure) { if (!query.signal.aborted) throw failure; }
    finally { if (pendingQuery.current === query) pendingQuery.current = null; }
  };
  if(!hostRef.current) hostRef.current=new PluginHost({
    queryCalendarCounts: (day, pluginId) => rpc.call('plugins.invoke',{pluginId,method:'calendar.query',params:{date:day??null,countsOnly:true}}),
    queryCalendar: (day, pluginId) => rpc.call('plugins.invoke',{pluginId,method:'calendar.query',params:{date:day??null}}),
    readDocument: (id, pluginId) => rpc.call('plugins.invoke',{pluginId,method:'documents.load',params:{id}}),
    editDocument: async () => { throw new Error('No bundled plugin has write permission'); },
    editorCommand: name => (activePane.current==='secondary'&&secondaryEditor.current?secondaryEditor.current:editor.current)?.command(name), theme: () => settings.theme,
  }, () => pluginsChanged(n=>n+1), {
    load: pluginId=>rpc.call<PluginData|null>('plugins.storage.read',{pluginId}),
    save: (pluginId,data)=>rpc.call('plugins.storage.write',{pluginId,data}),
  });
  const host=hostRef.current;
  const reportedDirty = useRef(false);
  const updateDirty = () => {
    redraw(n=>n+1);
    const dirty = !!sessionRef.current?.dirty || !!secondaryRef.current?.dirty;
    if (dirty === reportedDirty.current) return;
    reportedDirty.current = dirty;
    void rpc.call('documents.dirty',dirty).catch(failure=>{
      if (reportedDirty.current === dirty) reportedDirty.current = !dirty;
      error(failure);
    });
  };
  function publishChange(kinds: Change[], dates: string[] = []) {
    if (!kinds.length) return;
    // Legacy subscribers still receive the event. No document data is broadcast.
    host.emit('documents.changed', {kinds});
    for (const kind of kinds) host.emit('documents.'+kind, {});
    for (const day of new Set(dates)) host.emit('calendar.changed', day);
  }
  function createSession(note: Note) {
    const next: DocumentSession = new DocumentSession(note, async request => {
      const previous = next.note;
      const saved = await rpc.call<Note>('documents.save',request,undefined,60_000);
      const kinds = changes(previous,saved);
      const {id,title,date,tags} = saved.header;
      const summary = {id,title,date,tags};
      if (kinds.includes('title') || kinds.includes('tags') || kinds.includes('date')) {
        setTabs(list=>updateSummary(list,summary));
        setNotes(list=>updateSummary(list,summary));
      }
      if (kinds.includes('date') || (currentSearch.current && (kinds.includes('body') || kinds.includes('title'))))
        void refresh().catch(error);
      publishChange(kinds,kinds.includes('date') ? [previous.header.date,date] : []);
      return saved;
    },updateDirty);
    return next;
  }
  async function flush() { await sessionRef.current?.flush();await secondaryRef.current?.flush(); }
  async function saveMarkdownAs() {
    const current = sessionRef.current;
    if (!current || exporting) return;
    setExporting(true);
    try {
      const filename = await rpc.call<string|null>('files.saveMarkdown', {
        filename: current.note.header.date + '.md',
        text: current.body,
      }, undefined, 300_000);
      setMessage(filename ? `Exported ${filename}` : 'Export cancelled');
    } catch (failure) { error(failure); }
    finally { setExporting(false); }
  }
  async function openBeside(id:string){
    if(recycling.current)return;
    setExpandedNote(null);
    const current=++secondaryGeneration.current;
    try{
      if(id===sessionRef.current?.note.header.id)throw new Error('Choose a different note for the second pane');
      await flush();const note=await rpc.call<Note>('documents.load',{id});if(current!==secondaryGeneration.current)return;
      if (secondaryRef.current?.dirty || sessionRef.current?.note.header.id===id) throw new Error('Pane changed during load. Save and reopen.');
      secondaryRef.current?.dispose();
      const next=createSession(note);
      secondaryRef.current=next;setSecondary(next);
      if(isMobile){setMobilePane('secondary');setMobileView('write');}
    }catch(e){error(e);}
  }
  async function open(id: string) {
    if(recycling.current)return;
    setExpandedNote(null);
    const current=++generation.current;
    try {
      if(id===secondaryRef.current?.note.header.id)throw new Error('This note is already open in the second pane. Close that pane before opening it here.');
      await flush(); const note=await rpc.call<Note>('documents.load',{id}); if(current!==generation.current)return;
      if (sessionRef.current?.dirty || secondaryRef.current?.note.header.id===id) throw new Error('Pane changed during load. Save and reopen.');
      sessionRef.current?.dispose();
      const next=createSession(note);
      sessionRef.current=next; setSession(next);
      setCalendarOpen(false);
      setDate(note.header.date);setMonth(new Date(Number(note.header.date.slice(0,4)),Number(note.header.date.slice(5,7))-1,1));
      const summary={id:note.header.id,date:note.header.date,title:note.header.title,tags:note.header.tags};
      setTabs(before=>before.some(n=>n.id===id)?before.map(n=>n.id===id?summary:n):[...before,summary]);setMessage('');
      if(isMobile){setMobilePane('primary');setMobileView('write');}
    } catch(e){error(e);}
  }
  useEffect(()=>{
    if (!workspaceRestored || composition!==null || displayedQuery === search) return;
    const timer = setTimeout(()=>{
      void refresh().catch(error);
    }, search ? 24 : 0);
    return () => clearTimeout(timer);
  },[search,workspaceRestored,composition,displayedQuery]);
  useEffect(()=>{
    let alive = true;
    const frame = requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if (alive && document.visibilityState==='visible') void rpc.call('app.visible',{},undefined,180_000).catch(error);
    }));
    void(async()=>{
      // A first index build can exceed the ordinary RPC deadline. Never
      // replace a timed-out workspace with an empty session.
      const [saved, prefs] = await Promise.all([
        rpc.call<{tabs:string[];activeId:string|null;sequence:number;secondaryId?:string|null}>('workspace.get',{},undefined,180_000),
        rpc.call<Settings>('settings.get',{},undefined,180_000)
      ]);
      if (!alive) return;
      workspaceSequence.current=saved.sequence;
      setSettings(prefs);
      setEnabled({toolbar:!prefs.disabledPlugins?.includes(toolbar.manifest.id),stats:!prefs.disabledPlugins?.includes(stats.manifest.id)});
      if (saved.activeId) await open(saved.activeId);
      if (saved.secondaryId) await openBeside(saved.secondaryId);
      if (!alive) return;
      const [available, recoveryIssues] = await Promise.all([
        refresh(true), rpc.call<{documentId:string|null;code:string}[]>('recovery.snapshot',{},undefined,60_000)
      ]);
      if (!alive || !available) return;
      setTabs(saved.tabs.flatMap(id=>available.get(id) ?? []));
      setIssues(recoveryIssues);
      if (recoveryIssues.length) setMessage(`${recoveryIssues.length} recovery issue(s): original files retained. Open Recovery to compare versions.`);
      setWorkspaceRestored(true);
      // Paint the restored workspace before plugin storage and calendar work.
      await new Promise<void>(done=>requestAnimationFrame(()=>done()));
      for(const plugin of packagedPlugins)if(alive && !prefs.disabledPlugins?.includes(plugin.manifest.id)){
        try {
          await rpc.call('plugins.activate',{pluginId:plugin.manifest.id});
          if (alive) await host.activate(plugin,plugin.manifest.permissions);
        } catch (failure) { error(failure); }
      }
    })().catch(error);
    const key=(event:KeyboardEvent)=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();void flush().catch(error);}};
    const before=(event:BeforeUnloadEvent)=>{if(sessionRef.current?.dirty||secondaryRef.current?.dirty){event.preventDefault();}};
    const visible=()=>{
      if (document.visibilityState==='hidden') void flush().catch(error);
      else if (window.HybridWebView) void rpc.call('index.check').catch(error);
    };
    const reopen=()=>{const current=sessionRef.current;if(current)void open(current.note.header.id);};
    const navigate=(event:Event)=>{void navigateLink((event as CustomEvent<string>).detail);};
    const native=(event:Event)=>{try{const message=JSON.parse((event as CustomEvent<{message:string}>).detail.message);
      if(message.type==='index-state'){
        const progress = message.total ? ' '+message.count+'/'+message.total : '';
        setIndexStatus(message.state==='ready' ? '' : message.state==='checking'
          ? 'Verifying index'+progress+' · results may change'
          : message.state==='polling' ? 'Periodic checks · results may be stale' : 'Index incomplete · check recovery');
        if(message.changed){
          void refresh().catch(error);
          void rpc.call<typeof issues>('recovery.current').then(setIssues).catch(error);
          publishChange(['index']);
        }
      }
      if(message.type==='native-date'){setDate(message.date);setMonth(new Date(Number(message.date.slice(0,4)),Number(message.date.slice(5,7))-1,1));};if(message.type==='navigate')void navigateLink(message.uri);if(message.type==='flush')void flush().then(()=>rpc.call('app.flushed')).catch(error);}catch{/* RPC responses handled by transport. */}};
    window.addEventListener('keydown',key);window.addEventListener('beforeunload',before);document.addEventListener('visibilitychange',visible);window.addEventListener('gitpad-reopen',reopen);window.addEventListener('gitpad-navigate',navigate);window.addEventListener('HybridWebViewMessageReceived',native);
    return()=>{alive=false;cancelAnimationFrame(frame);pendingQuery.current?.abort();window.removeEventListener('keydown',key);window.removeEventListener('beforeunload',before);document.removeEventListener('visibilitychange',visible);window.removeEventListener('gitpad-reopen',reopen);window.removeEventListener('gitpad-navigate',navigate);window.removeEventListener('HybridWebViewMessageReceived',native);void host.dispose();sessionRef.current?.dispose();secondaryRef.current?.dispose();};
  },[]);
  useEffect(()=>{document.documentElement.dataset.theme=settings.theme;},[settings]);
  useEffect(()=>{document.documentElement.dataset.workspaceReady=String(workspaceRestored);},[workspaceRestored]);
  useEffect(()=>{if(workspaceRestored)void rpc.call('app.ready').catch(error);},[workspaceRestored]);
  useEffect(()=>{if(workspaceRestored)void rpc.call('workspace.save',{tabs:tabs.map(n=>n.id),activeId:session?.note.header.id??null,sequence:++workspaceSequence.current,secondaryId:secondary?.note.header.id??null}).catch(error);},[tabs,session,secondary,workspaceRestored]);
  async function navigateLink(value:string){
    try{
      const target=parseLink(value);await open(target.id);const current=sessionRef.current;if(current?.note.header.id!==target.id)return;
      const {id,title,date,tags}=current.note.header;
      if(currentSearch.current)void refresh().catch(error);
      else setNotes(list=>includeLinkedSummary(list,{id,title,date,tags}));
      host.emit('calendar.changed',date);
      if(target.block&&!current.blocks.some(b=>!b.deleted&&(b.id===target.block||b.aliases?.includes(target.block!))))throw new Error('Block deleted or unavailable; repair required');
      if(target.selection)setRepairSelection(target.selection);
      if(target.block||target.selection){pendingNavigation.current=target;setMessage('Locating link…');}
    }catch(e){error(e);}
  }
  async function create(){if(!workspaceRestored)return;try{await flush();const note=await rpc.call<Note>('documents.create',{date,title:'Untitled'});await refresh();publishChange(['created'],[note.header.date]);await open(note.header.id);}catch(e){error(e);}}
  async function recycle(id:string) {
    if(recycling.current)return;
    recycling.current=true;setRecyclingNote(true);
    generation.current++;secondaryGeneration.current++;
    try {
      const opened=[sessionRef.current,secondaryRef.current].find(item=>item?.note.header.id===id);
      if(opened?.dirty||opened?.state==='Saving'||opened?.state==='SaveError')throw new Error('Save this note successfully before moving it to trash.');
      const note=opened?.note??await rpc.call<Note>('documents.load',{id});
      await rpc.call('documents.delete',{id,revision:note.sidecar.revision});
      if(sessionRef.current?.note.header.id===id){sessionRef.current.dispose();sessionRef.current=null;setSession(null);}
      if(secondaryRef.current?.note.header.id===id){secondaryRef.current.dispose();secondaryRef.current=null;setSecondary(null);}
      setTabs(before=>before.filter(item=>item.id!==id));setExpandedNote(null);setUndoId(id);
      await refresh();publishChange(['deleted'],[note.header.date]);
    }catch(e){error(e);}finally{recycling.current=false;setRecyclingNote(false);}
  }
  async function restore(id:string) {
    setTrashError('');
    try {
      const restored=await rpc.call<Note>('documents.restore',{id});
      setUndoId(null);await refresh();publishChange(['restored'],[restored.header.date]);
      if(trash)setTrash(await rpc.call<Summary[]>('documents.trash'));
    }catch(e){if(trash)setTrashError(String(e));else error(e);}
  }
  async function copy(level:'note'|'block'|'selection') {try{const value=level==='note'&&session?`gitpadplus://note/${session.note.header.id}`:level==='block'?editor.current?.blockLink():editor.current?.selectionLink();if(!value)throw new Error('Select text inside one paragraph first');await flush();await navigator.clipboard.writeText(value);setMessage('Link copied');}catch(e){error(e);}}
  const upload=async(file:File)=>{if(file.size>16_000_000)throw new Error('Images must be at most 16 MB.');const bytes=new Uint8Array(await file.arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));return await rpc.call<string>('media.import',{filename:file.name,base64:btoa(binary)});};
  const prefix = useRef<Promise<string> | null>(null);
  const imageUrl = async (path:string) => {
    prefix.current ??= rpc.call<string>('media.prefix').catch(()=> '');
    return localImageUrl(await prefix.current,path) ?? rpc.call<string>('media.read',{path});
  };
  const pickImage=import.meta.env.DEV?undefined:async()=>{await flush();return rpc.call<string|null>('media.pickImage',{},undefined,300_000);};
  async function importMarkdown(text:string){await create();const current=sessionRef.current;if(!current)return;current.edit(text,[]);await current.flush();await open(current.note.header.id);}
  function closeSettings(){if(pendingPluginIds.current.size===0)setShowSettings(false);}
  async function toggleBundle(plugin:GitPadPlugin) {
    if(pendingPluginIds.current.size>0)return;
    pendingPluginIds.current.add(plugin.manifest.id);setPendingPlugins([...pendingPluginIds.current]);
    const previous=!(settings.disabledPlugins??[]).includes(plugin.manifest.id),which=plugin.manifest.id===toolbar.manifest.id?'toolbar':plugin.manifest.id===stats.manifest.id?'stats':null;
    if(which)setEnabled(before=>({...before,[which]:!previous}));
    try{if(previous){await host.deactivate(plugin.manifest.id);await rpc.call('plugins.deactivate',{pluginId:plugin.manifest.id});}else{await rpc.call('plugins.activate',{pluginId:plugin.manifest.id});await host.activate(plugin,plugin.manifest.permissions);}
      const next={...settings,disabledPlugins:previous?[...new Set([...settings.disabledPlugins??[],plugin.manifest.id])]:(settings.disabledPlugins??[]).filter(id=>id!==plugin.manifest.id)};
      await rpc.call('settings.update',next);setSettings(next);
    }
    catch(e){if(which)setEnabled(before=>({...before,[which]:previous}));error(e);}
    finally{pendingPluginIds.current.delete(plugin.manifest.id);setPendingPlugins([...pendingPluginIds.current]);}
  }
  const count = new Date(month.getFullYear(),month.getMonth()+1,0).getDate(), offset=(month.getDay()+6)%7;
  const days=useMemo(()=>indexByDate(notes),[notes]);
  const todayNotes=days.get(date);
  const visibleNotes=search ? notes : todayNotes ?? [];
  const selectedDate=new Date(date+'T12:00:00');
  const today=()=>{const now=new Date();setDate(iso(now));setMonth(new Date(now.getFullYear(),now.getMonth(),1));};
  const mobileActive=isMobile&&mobilePane==='secondary'?secondary:session;
  const runActiveCommand=(name:string)=>{if(mobilePane==='secondary')secondaryEditor.current?.command(name);else editor.current?.command(name);};
  const commandName=(id:string)=>id.split(':').at(-1)??id;
  const toolbarCommands=useMemo(()=>[...host.commands.values()].filter(c=>c.toolbar),[host,pluginVersion]);
  const textCommandIds=new Set(['bold','italic','underline','strike','mark','color','link']);
  const blockCommandIds=new Set(['bullet','fold','expandAll','collapseAll']);
  const groupedCommands:{id:string;label:string;commands:typeof toolbarCommands;editor:[string,string][]}[]=[
    {id:'text',label:'Text',commands:toolbarCommands.filter(c=>textCommandIds.has(commandName(c.id))),editor:[]},
    {id:'block',label:'Block',commands:toolbarCommands.filter(c=>blockCommandIds.has(commandName(c.id))),editor:[]},
    {id:'insert',label:'Insert',commands:[],editor:[['image','Image'],['pasteImage','Paste image']]},
    {id:'view',label:'View',commands:[],editor:[['peek','Source peek']]},
  ];
  const extraCommands=toolbarCommands.filter(c=>!textCommandIds.has(commandName(c.id))&&!blockCommandIds.has(commandName(c.id)));
  if(extraCommands.length)groupedCommands.push({id:'more',label:'More',commands:extraCommands,editor:[]});
  const desktopToolbar=useMemo(()=>(
      <div className="format-toolbar" role="toolbar" aria-label="Formatting">{toolbarCommands.map(c=><button key={c.id} aria-label={c.title} title={c.title} data-command={c.id} onPointerDown={e=>e.preventDefault()} onClick={()=>void c.run()}><CommandLabel id={commandName(c.id)} title={c.title}/></button>)}</div>
  ),[toolbarCommands]);
  const calendarGrid=useMemo(()=>{
    const decorations=new Map<string,{label:string}>();
  for (const d of host.decorations.values()) if (!decorations.has(d.date)) decorations.set(d.date,d);
    return <><div className="weekdays" aria-hidden="true">{['M','T','W','T','F','S','S'].map((s,i)=><span key={i}>{s}</span>)}</div><div className="calendar" ref={calendar} onKeyDown={calendarKey}>{Array.from({length:offset},(_,i)=><span key={'blank'+i}/>)}{Array.from({length:count},(_,i)=>{const day=iso(new Date(month.getFullYear(),month.getMonth(),i+1));const notesCount=days.get(day)?.length??0;const decoration=decorations.get(day);return <button key={day} data-date={day} aria-label={day} aria-pressed={date===day} aria-current={day===iso(new Date())?'date':undefined} className={`${day===iso(new Date())?'today':''} ${notesCount?'has-notes':''}`} onClick={()=>setDate(day)}><span className="date-number">{i+1}</span><small title={decoration?.label}>{decoration?.label??(notesCount?String(notesCount):'')}</small></button>;})}</div></>;
  },[month,offset,count,date,days,pluginVersion,host]);
  const openNote=useNoteAction(open),trashNote=useNoteAction(recycle),beside=useNoteAction(openBeside);
  const renderNotes=(list:Summary[])=><SidebarNotes notes={list} current={mobileActive?.note.header.id}
    expanded={expandedNote} expand={setExpandedNote} open={openNote} trash={trashNote}/>;
  const tabsBar=<div className="tabs" role="tablist" aria-label="Open notes" onKeyDown={tabKey}>{tabs.map(n=><div className="tab" data-selected={session?.note.header.id===n.id} key={n.id}><button role="tab" aria-selected={session?.note.header.id===n.id} tabIndex={session?.note.header.id===n.id?0:-1} title={n.id} onClick={()=>void open(n.id)}><time dateTime={n.date}>{n.date.slice(8)}<span>{new Date(n.date+'T12:00:00').toLocaleDateString(undefined,{month:'short'})}</span></time><span className="tab-title">{tabLabel(n)}</span></button><button className="close-tab" aria-label={'Close '+n.title} onClick={()=>void(async()=>{try{await flush();setTabs(before=>before.filter(t=>t.id!==n.id));if(session?.note.header.id===n.id){sessionRef.current?.dispose();sessionRef.current=null;setSession(null);}}catch(e){error(e);}})()}>×</button></div>)}</div>;
  const welcome=<section className="welcome"><div className="welcome-date"><span>{selectedDate.toLocaleDateString(undefined,{day:'2-digit'})}</span><div>{selectedDate.toLocaleDateString(undefined,{month:'long',year:'numeric'})}<small>{selectedDate.toLocaleDateString(undefined,{weekday:'long'})}</small></div></div><h1>A place for today’s thoughts</h1><p>Choose a day, then create a note. Your Markdown stays on this device.</p><button disabled={!workspaceRestored} onClick={()=>void create()}>Create a note</button>{import.meta.env.DEV?<label>Import Markdown<input disabled={!workspaceRestored} type="file" accept=".md,.markdown,text/markdown" onChange={event=>{const file=event.target.files?.[0];if(file)void file.text().then(importMarkdown).catch(error);}}/></label>:<button disabled={!workspaceRestored} onClick={()=>void rpc.call<{filename:string;text:string}|null>('files.pickMarkdown',{},undefined,300_000).then(file=>file?importMarkdown(file.text):undefined).catch(error)}>Import Markdown</button>}</section>;
  const closeSecondary=()=>void(async()=>{try{await secondary?.flush();secondary?.dispose();secondaryRef.current=null;setSecondary(null);}catch(e){error(e);}})();

  return <div className="shell" data-mobile={isMobile||undefined} data-writing={!!mobileActive} data-calendar-open={isMobile?undefined:calendarOpen}><a className="skip-link" href="#writing-workspace">Skip to writing workspace</a>
  {isMobile?<>
    <header className="mobile-top">
      {mobileView==='calendar'&&<><strong>Journal</strong><button className="text-button push" onClick={today}>Today</button></>}
      {mobileView==='day'&&<><button className="text-button" onClick={()=>setMobileView('calendar')}>‹ Month</button><strong className="push">{selectedDate.toLocaleDateString(undefined,{month:'short',day:'numeric',weekday:'short'})}</strong></>}
      {mobileView==='search'&&<><strong>Search</strong>{search&&<button className="text-button push" onClick={()=>{setComposition(null);setSearch('');}}>Clear</button>}</>}
      {mobileView==='more'&&<strong>More</strong>}
      {mobileView==='write'&&<>
        {secondary&&<div className="pane-switch" role="group" aria-label="Open documents"><button aria-pressed={mobilePane==='primary'} aria-label="First document" onClick={()=>setMobilePane('primary')}>A</button><button aria-pressed={mobilePane==='secondary'} aria-label="Second document" onClick={()=>setMobilePane('secondary')}>B</button></div>}
        {mobileActive?<input className="mobile-title-input" aria-label="Note title" value={mobileActive.title} onChange={e=>mobileActive.rename(e.target.value)}/>:<span className="mobile-title-placeholder push">Write</span>}
        {mobileActive&&<span className="mobile-save-state" data-state={mobileActive.state} aria-label={'Local: '+mobileActive.state+' · Git: NotConfigured'} role="status">{mobileActive.state==='Saved'?'':mobileActive.state}</span>}
        {mobileActive&&<button className="icon-button" aria-label={mobilePane==='secondary'?'Save second pane':'Save'} title="Save" onClick={()=>void flush().catch(error)}><Icon name="save"/></button>}
        {mobileActive&&mobilePane==='primary'&&<NoteActions><button onClick={()=>void copy('note')}>Copy note link</button><button onClick={()=>void copy('block')}>Block link</button><button onClick={()=>void copy('selection')}>Selection link</button><label>Open beside<BesideOptions notes={notes} active={session?.note.header.id} label="Open beside in menu" placeholder="Choose a note…" open={beside}/></label><button onClick={()=>void recycle(session!.note.header.id)}>Move to trash</button></NoteActions>}
        {mobileActive&&mobilePane==='secondary'&&<button className="icon-button" aria-label="Close second pane" title="Close second pane" onClick={closeSecondary}>×</button>}
      </>}
    </header>
    <main className="mobile-body" id="writing-workspace" aria-label="Writing workspace" inert={recovery||recyclingNote?true:undefined}>
      {indexStatus&&mobileView!=='write'&&<div className="mobile-index" role="status">{indexStatus}</div>}
      {mobileView==='calendar'&&<div className="mobile-page calendar-page">
        <div className="month"><h2>{month.toLocaleDateString(undefined,{month:'long',year:'numeric'})}</h2><div><button className="icon-button" aria-label="Previous month" onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()-1,1))}>‹</button><button className="icon-button" aria-label="Next month" onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()+1,1))}>›</button></div></div>
        {calendarGrid}
        {!import.meta.env.DEV&&<button className="native-date-button" onClick={()=>window.HybridWebView?.SendRawMessage('{"type":"show-native-calendar"}')}>Open date picker</button>}
        <div className="day-bar"><span><time dateTime={date}>{selectedDate.toLocaleDateString(undefined,{month:'short',day:'numeric'})}</time><small>{(todayNotes?.length??0)} note{(todayNotes?.length??0)===1?'':'s'}</small></span><button className="text-button" onClick={()=>setMobileView('day')}>Notes</button><button className="new-note" title="New note" aria-label="New note" disabled={!workspaceRestored} onClick={()=>void create()}><Icon name="plus"/></button></div>
      </div>}
      {mobileView==='day'&&<div className="mobile-page notes-page">
        {renderNotes(visibleNotes)}
        {visibleNotes.length===0&&<p className="empty-notes">No notes for this day yet.</p>}
      </div>}
      {mobileView==='search'&&<div className="mobile-page search-page">
        {searchInput}{searchNotice}
        {!searchPending&&renderNotes(notes)}
        {!searchPending&&notes.length===0&&<p className="empty-notes">{search?'No notes match this search.':'No notes yet.'}</p>}
      </div>}
      {mobileView==='more'&&<div className="mobile-page more-page">
        <section><h2>Writing</h2><button onClick={()=>setShowSettings(true)}>Settings, plugins and appearance</button></section>
        <section><h2>Data</h2><button onClick={()=>void rpc.call<Summary[]>('documents.trash').then(setTrash).catch(error)}>Trash</button><button onClick={()=>void rpc.call<typeof issues>('recovery.list').then(value=>{setIssues(value);setMessage(value.length?`${value.length} recovery issue(s): original files retained.`:'No recovery issues.');}).catch(error)}>Check recovery</button></section>
        {issues.length>0&&<section><h2>Recovery issues</h2>{issues.map((issue,index)=><p key={index}>{issue.code} {issue.documentId}{issue.documentId&&<button onClick={()=>void rpc.call<Recovery>('recovery.inspect',{id:issue.documentId}).then(value=>{setRecovery(value);setRecoveryText(value.versions[0].markdown);}).catch(error)}>Compare</button>}</p>)}</section>}
        <section><h2>About</h2><p>GitPad+ 0.1.0-alpha.3 · Early Alpha</p><p>Markdown and sidecars stay on this device.</p></section>
      </div>}
      {mobileView==='write'&&<div className="mobile-write">
        {tabsBar}
        {mobileActive?<div className="mobile-editor-stack">
          <div className="mobile-editor-slot" hidden={mobilePane!=='primary'}>{session&&<Suspense fallback={<div className="editor-loading" role="status">Loading editor…</div>}><Editor key={session.instanceId+':'+editorKey} session={session} settings={settings} handle={value=>{editor.current=value;if(value&&pendingNavigation.current){setMessage(value.navigate(pendingNavigation.current));pendingNavigation.current=null;}}} upload={upload} imageUrl={imageUrl} pasteImage={()=>rpc.call<string>('media.importClipboard')} pickImage={pickImage}/></Suspense>}</div>
          <div className="mobile-editor-slot" hidden={mobilePane!=='secondary'}>{secondary&&<Suspense fallback={<div className="editor-loading" role="status">Loading editor…</div>}><Editor key={secondary.instanceId+':'+editorKey} session={secondary} settings={settings} handle={value=>{secondaryEditor.current=value;}} upload={upload} imageUrl={imageUrl} pasteImage={()=>rpc.call<string>('media.importClipboard')} pickImage={pickImage}/></Suspense>}</div>
        </div>:welcome}
      </div>}
    </main>
    {mobileView==='write'&&mobileActive&&<div className="mobile-command-dock">
      <div className="format-toolbar" role="toolbar" aria-label="Formatting">{groupedCommands.map(group=><button key={group.id} aria-pressed={commandCategory===group.id} aria-label={group.label+' commands'} onPointerDown={e=>e.preventDefault()} onClick={()=>setCommandCategory(value=>value===group.id?null:group.id)}>{group.label}</button>)}</div>
      {commandCategory&&<div className="command-panel" role="group" aria-label={(groupedCommands.find(group=>group.id===commandCategory)?.label??'More')+' commands'}>
        {groupedCommands.find(group=>group.id===commandCategory)?.commands.map(c=><button key={c.id} aria-label={c.title} title={c.title} onPointerDown={e=>e.preventDefault()} onClick={()=>void c.run()}><CommandLabel id={commandName(c.id)} title={c.title}/></button>)}
        {groupedCommands.find(group=>group.id===commandCategory)?.editor.map(([name,label])=><button key={name} onClick={()=>{runActiveCommand(name);setCommandCategory(null);}}>{label}</button>)}
        <button className="command-close" aria-label="Close command panel" onClick={()=>setCommandCategory(null)}>×</button>
      </div>}
    </div>}
    <nav className="mobile-nav" aria-label="Primary">
      <button aria-current={mobileView==='calendar'||mobileView==='day'?'page':undefined} onClick={()=>setMobileView('calendar')}><Icon name="calendar"/><span>Calendar</span></button>
      <button aria-current={mobileView==='write'?'page':undefined} onClick={()=>setMobileView(session||secondary?'write':'calendar')}><Icon name="source"/><span>Write</span></button>
      <button aria-current={mobileView==='search'?'page':undefined} onClick={()=>setMobileView('search')}><Icon name="search"/><span>Search</span></button>
      <button aria-current={mobileView==='more'?'page':undefined} onClick={()=>setMobileView('more')}><Icon name="more"/><span>More</span></button>
    </nav>
  </>:<>
    <header className="app-header">{session&&<button className="mobile-only text-button" onClick={()=>setCalendarOpen(false)}>Back to writing</button>}<div className="brand"><Icon name="brand"/><strong>GitPad<span>+</span></strong><span className="alpha">Journal · Early Alpha</span></div><button className="calendar-toggle" aria-label="Calendar" aria-expanded={calendarOpen} onClick={()=>setCalendarOpen(value=>!value)}><Icon name="calendar"/><span>Calendar</span></button><BesideOptions notes={notes} active={session?.note.header.id} label="Open beside" placeholder="Open beside…" open={beside}/><button className="icon-button recovery-button" aria-label="Check recovery" title="Check recovery" onClick={()=>void rpc.call<typeof issues>('recovery.list').then(setIssues).catch(error)}><Icon name="recovery"/></button><button className="icon-button" aria-label="Settings" title="Settings" onClick={()=>setShowSettings(true)}><Icon name="settings"/></button></header>
    <div className="workspace" data-calendar-open={calendarOpen} inert={recovery||recyclingNote?true:undefined}><aside aria-label="Calendar navigation"><div className="navigation-caption"><span>Journal</span><button className="text-button" onClick={today}>Today</button></div><div className="month"><h2>{month.toLocaleDateString(undefined,{month:'long',year:'numeric'})}</h2><div><button className="icon-button" aria-label="Previous month" onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()-1,1))}>‹</button><button className="icon-button" aria-label="Next month" onClick={()=>setMonth(new Date(month.getFullYear(),month.getMonth()+1,1))}>›</button></div></div>
      {calendarGrid}
      {!import.meta.env.DEV&&<button className="native-date-button" onClick={()=>window.HybridWebView?.SendRawMessage('{"type":"show-native-calendar"}')}>Open date picker</button>}
      <div className="day-heading"><div><span className="section-caption">{search?'Search results':'Notes for'}</span><h3><time dateTime={date}>{selectedDate.toLocaleDateString(undefined,{month:'short',day:'numeric',weekday:'short'})}</time></h3></div><button className="new-note" title="New note" aria-label="New note" disabled={!workspaceRestored} onClick={()=>void create()}><Icon name="plus"/></button></div>{searchInput}{searchNotice}{!searchPending&&renderNotes(visibleNotes)}{!searchPending&&visibleNotes.length===0&&<p className="empty-notes">{search?'No notes match this search.':'No notes for this day yet.'}</p>}
    </aside><main onFocusCapture={event=>{const target=event.target as HTMLElement;if(target.closest('.editor-pane'))activePane.current=target.closest('.secondary-pane')?'secondary':'primary';}} id="writing-workspace" aria-label="Writing workspace" tabIndex={secondary?0:-1}>{tabsBar}
      {session?<section className="primary-pane" aria-label="First document pane"><div className="note-heading"><div className="page-title"><time dateTime={session.note.header.date}>{new Date(session.note.header.date+'T12:00:00').toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric',year:'numeric'})}</time><input aria-label="Note title" value={session.title} onChange={e=>session.rename(e.target.value)}/></div><div className="page-actions"><button className="icon-button" aria-label="Save" title="Save" onClick={()=>void flush().catch(error)}><Icon name="save"/></button>{canSaveMarkdown&&<button disabled={exporting} onClick={()=>void saveMarkdownAs()}>Save As</button>}<button className="mobile-optional icon-button" aria-label="Image" title="Insert image" onClick={()=>editor.current?.command('image')}><Icon name="image"/></button><NoteActions><label>Open beside<BesideOptions notes={notes} active={session?.note.header.id} label="Open beside in menu" placeholder="Choose a note…" open={beside}/></label><button onClick={()=>void copy('note')}>Copy note link</button><button onClick={()=>void copy('block')}>Block link</button><button onClick={()=>void copy('selection')}>Selection link</button><button onClick={()=>editor.current?.command('peek')}>Source peek</button><button onClick={()=>editor.current?.command('pasteImage')}>Paste image</button><button onClick={()=>void recycle(session.note.header.id)}>Move to trash</button></NoteActions></div></div>
      {desktopToolbar}
      <Suspense fallback={<div className="editor-loading" role="status">Loading editor…</div>}><Editor key={session.instanceId+':'+editorKey} session={session} settings={settings} handle={value=>{editor.current=value;if(value&&pendingNavigation.current){setMessage(value.navigate(pendingNavigation.current));pendingNavigation.current=null;}}} upload={upload} imageUrl={imageUrl} pasteImage={()=>rpc.call<string>('media.importClipboard')} pickImage={pickImage}/></Suspense></section>:<section className="primary-pane" aria-label="First document pane">{welcome}</section>}
      {secondary&&<section className="secondary-pane" aria-label="Second document pane"><div className="note-heading"><input aria-label="Second note title" value={secondary.title} onChange={e=>secondary.rename(e.target.value)}/><span role="status">Local: {secondary.state}</span><button className="secondary-bold" onClick={()=>secondaryEditor.current?.command('bold')}>Bold in second pane</button><button className="secondary-save" aria-label="Save second pane" onClick={()=>void secondary.flush().catch(error)}><Icon name="save"/><span>Save second pane</span></button><button className="secondary-close" aria-label="Close second pane" onClick={closeSecondary}><span>Close second pane</span><b aria-hidden="true">×</b></button></div><Suspense fallback={<div className="editor-loading" role="status">Loading editor…</div>}><Editor key={secondary.instanceId+':'+editorKey} session={secondary} settings={settings} handle={value=>{secondaryEditor.current=value;}} upload={upload} imageUrl={imageUrl} pasteImage={()=>rpc.call<string>('media.importClipboard')} pickImage={pickImage}/></Suspense></section>}
    </main></div>
    {!isMobile&&<footer><span className="local-state" data-state={session?.state??'Saved'} role="status">Local: {session?.state??'Saved'}</span><span className="git-state">Git: NotConfigured</span>{indexStatus&&<span role="status">{indexStatus}</span>}<span>{session?.error}</span></footer>}
  </>}
    {undoId&&<div className="trash-snackbar" role="status">Moved to trash<button onClick={()=>void restore(undoId)}>Undo</button></div>}
    {trash&&<Modal label="Trash" onClose={()=>{setTrash(null);setTrashError('');}}><h2>Trash</h2>{trashError&&<p role="alert" className="dialog-error">{trashError}</p>}{trash.length===0?<p>Trash is empty.</p>:trash.map(note=><div key={note.id} className="trash-entry"><strong>{note.title||'Untitled'}</strong><time dateTime={note.date}>{note.date}</time><button onClick={()=>void restore(note.id)}>Restore {note.title||'Untitled'}</button></div>)}<button onClick={()=>{setTrash(null);setTrashError('');}}>Close trash</button></Modal>}
    {message&&<div className="message" role="alert">{message}<button aria-label="Dismiss message" onClick={()=>setMessage('')}>×</button></div>}
    {repairSelection&&<section aria-label="Selection link repair"><p>Original quote: {session?.selections.find(a=>a.id===repairSelection)?.exact}. If the location needs repair, select the intended text in one paragraph and explicitly rebind this link.</p><button onMouseDown={e=>e.preventDefault()} onClick={()=>void(async()=>{try{if(!editor.current?.repairSelection(repairSelection))throw new Error('Select replacement text in one paragraph first');await flush();setRepairSelection(null);setMessage('Selection link repaired.');}catch(e){error(e);}})()}>Rebind link to selected text</button><button onClick={()=>setRepairSelection(null)}>Close repair</button></section>}
    {!isMobile&&issues.length>0&&<section aria-label="Recovery issues"><h2>Recovery</h2>{issues.map((issue,index)=><p key={index}>{issue.code} {issue.documentId}{issue.documentId&&<button onClick={()=>void rpc.call<Recovery>('recovery.inspect',{id:issue.documentId}).then(value=>{setRecovery(value);setRecoveryText(value.versions[0].markdown);}).catch(error)}>Compare retained versions</button>}</p>)}</section>}
    {recovery&&<Modal label="Reconcile external changes" onClose={()=>setRecovery(null)}><h2>Reconcile external changes</h2><p>All current and transaction versions are archived locally before applying. Existing block/selection links will require explicit repair. Keep the frontmatter document ID.</p>{recovery.versions.map(version=><details key={version.name}><summary>{version.name}</summary><pre>{version.markdown}</pre><pre>{version.sidecar}</pre><button onClick={()=>setRecoveryText(version.markdown)}>Use this Markdown as starting point</button></details>)}<details><summary>Open editor buffer (also archived)</summary><pre>{[sessionRef.current,secondaryRef.current].find(item=>item?.note.header.id===recovery.id)?.body??"No open buffer for this note"}</pre></details><label>Merged Markdown<textarea aria-label="Merged Markdown" value={recoveryText} onChange={e=>setRecoveryText(e.target.value)}/></label><button onClick={()=>void(async()=>{try{const buffered=[sessionRef.current,secondaryRef.current].find(item=>item?.note.header.id===recovery.id);await rpc.call('recovery.reconcile',{id:recovery.id,expectedFingerprint:recovery.fingerprint,markdown:recoveryText,buffer:buffered?{body:buffered.body,title:buffered.title,blocks:buffered.blocks,selections:buffered.selections}:null});if(sessionRef.current?.note.header.id===recovery.id){sessionRef.current.dispose();sessionRef.current=null;setSession(null);}if(secondaryRef.current?.note.header.id===recovery.id){secondaryRef.current.dispose();secondaryRef.current=null;setSecondary(null);}setRecovery(null);setIssues(await rpc.call('recovery.list'));await refresh();publishChange(['index']);await open(recovery.id);}catch(e){error(e);}})()}>Archive versions and apply</button><button onClick={()=>setRecovery(null)}>Cancel recovery</button></Modal>}
    {showSettings&&<Modal label="Settings" onClose={closeSettings}><h2>Settings</h2><p className="dialog-intro">Appearance, editing and extensions for this device.</p><h3>Appearance &amp; editing</h3><label>Theme<select aria-label="Theme" disabled={pendingPlugins.length>0} value={settings.theme} onChange={e=>setSettings({...settings,theme:e.target.value as Settings['theme']})}><option value="system">Use system setting</option><option value="light">Light</option><option value="dark">Dark</option></select></label><label><input type="checkbox" disabled={pendingPlugins.length>0} checked={settings.markdownPeek} onChange={e=>setSettings({...settings,markdownPeek:e.target.checked})}/>Markdown Peek</label><label><input type="checkbox" disabled={pendingPlugins.length>0} checked={settings.nativeWordSelection} onChange={e=>setSettings({...settings,nativeWordSelection:e.target.checked})}/>Native word selection</label><h3>Bundled plugins</h3><label><input type="checkbox" disabled={pendingPlugins.length>0} checked={enabled.toolbar} onChange={()=>void toggleBundle(toolbar)}/>Official toolbar</label><label><input type="checkbox" disabled={pendingPlugins.length>0} checked={enabled.stats} onChange={()=>void toggleBundle(stats)}/>Calendar statistics</label>{packagedPlugins.filter(plugin=>![toolbar.manifest.id,stats.manifest.id].includes(plugin.manifest.id)).map(plugin=><label key={plugin.manifest.id}><input type="checkbox" disabled={pendingPlugins.length>0} checked={!(settings.disabledPlugins??[]).includes(plugin.manifest.id)} onChange={()=>void toggleBundle(plugin)}/>{plugin.manifest.name}</label>)}{pendingPlugins.length>0&&<p role="status">Updating plugin…</p>}<button disabled={pendingPlugins.length>0} onClick={()=>void(async()=>{try{await flush();await rpc.call('settings.update',settings);setEditorKey(n=>n+1);setShowSettings(false);}catch(e){error(e);}})()}>Save settings</button><h3>Data &amp; Storage</h3><button onClick={()=>void rpc.call<Summary[]>('documents.trash').then(setTrash).catch(error)}>Trash</button><p>Only this app’s managed vault is eligible. External vaults are not supported.</p><button disabled={pendingPlugins.length>0} onClick={()=>{if(sessionRef.current?.dirty||secondaryRef.current?.dirty){error('Save all panes before clearing local data');return;}void rpc.call<Preview>('app.previewClear').then(setPreview).catch(error);}}>Clear Local GitPad+ Data</button><button disabled={pendingPlugins.length>0} onClick={closeSettings}>Close settings</button></Modal>}
    {preview&&<Modal label="Confirm clear local data" alert onClose={()=>setPreview(null)}><h2>Permanently clear this device?</h2><p>{preview.notes} notes; {preview.attachments} attachments ({preview.attachmentBytes} bytes); index {preview.indexBytes} bytes. Unsaved edits are blocked. Local trash is also removed.</p><p>This cannot be undone. No remote repositories or external directories are deleted.</p><button onClick={()=>void(async()=>{try{await host.dispose();await rpc.call('app.clearLocalData',{confirmation:preview.confirmation});sessionRef.current?.dispose();sessionRef.current=null;setSession(null);secondaryRef.current?.dispose();secondaryRef.current=null;setSecondary(null);setTabs([]);setPreview(null);setShowSettings(false);window.location.reload();}catch(e){error(e);}})()}>Confirm permanent deletion</button><button onClick={()=>setPreview(null)}>Cancel</button></Modal>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
