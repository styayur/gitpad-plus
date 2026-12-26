// SPDX-License-Identifier: AGPL-3.0-only
import type { Anchor, Block, LocalState, Note, SaveRequest } from '../bridge/types';

type Snapshot = { body: string; blocks: Block[] };
type Capture = (previous: string) => Snapshot;

/** One writer per note. A capture holds an immutable editor state until a reader or writer needs Markdown. */
export class DocumentSession {
  readonly instanceId = crypto.randomUUID();
  private snapshot: Snapshot;
  private pending?: Capture;
  title: string;
  selections: Anchor[];
  state: LocalState = 'Saved';
  error: string | null = null;
  private version = 0;
  private savedVersion = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<void>;

  constructor(public note: Note, private persist: (request: SaveRequest) => Promise<Note>, private changed: () => void) {
    this.snapshot = {body:note.body, blocks:note.sidecar.blocks};
    this.title = note.header.title;
    this.selections = note.sidecar.selections;
  }

  materialize() {
    if (this.pending) {
      try {
        this.snapshot = this.pending(this.snapshot.body);
        this.pending = undefined;
      } catch (error) {
        this.state = 'SaveError';
        this.error = String(error);
        this.changed();
        throw error;
      }
    }
    return this.snapshot;
  }
  get body() { return this.materialize().body; }
  get blocks() { return this.materialize().blocks; }
  get dirty() { return this.version !== this.savedVersion; }

  defer(capture: Capture) {
    this.pending = capture;
    this.markDirty();
  }
  edit(body: string, blocks: Block[]) {
    this.pending = undefined;
    this.snapshot = {body, blocks};
    this.markDirty();
  }
  rename(title: string) {
    if (title === this.title) return;
    this.title = title;
    this.markDirty(true);
  }
  addSelection(anchor: Anchor) {
    this.selections = [...this.selections, anchor];
    this.markDirty(true);
  }
  private autoSave = () => { void this.flush().catch(() => {}); };
  private markDirty(redraw = false) {
    const notify = redraw || this.state !== 'Unsaved';
    this.version++;
    this.state = 'Unsaved';
    this.error = null;
    clearTimeout(this.timer);
    this.timer = setTimeout(this.autoSave, 600);
    // A busy writer drains newer edits on acknowledgement. Never start a second writer.
    this.deadline ??= setTimeout(this.autoSave, 3000);
    if (notify) this.changed();
  }
  private stopTimers() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }

  async flush(): Promise<void> {
    this.stopTimers();
    while (this.dirty) {
      if (this.inFlight) {
        await this.inFlight;
        continue;
      }
      const version = this.version;
      const {body, blocks} = this.materialize();
      const request: SaveRequest = {id:this.note.header.id, body, title:this.title, tags:[...this.note.header.tags],
        expectedRevision:this.note.sidecar.revision, expectedHash:this.note.sidecar.contentHash,
        blocks:structuredClone(blocks), selections:structuredClone(this.selections)};
      this.state = 'Saving';
      this.inFlight = this.save(request, version);
      this.changed();
      try { await this.inFlight; }
      finally { this.inFlight = undefined; this.changed(); }
      this.stopTimers();
    }
  }
  private async save(request: SaveRequest, version: number) {
    try {
      this.note = await this.persist(request);
      this.savedVersion = version;
      this.state = this.version === version ? 'Saved' : 'Unsaved';
      this.error = null;
    } catch (error) {
      this.state = 'SaveError';
      this.error = String(error);
      throw error;
    }
  }
  dispose() { this.stopTimers(); }
}
