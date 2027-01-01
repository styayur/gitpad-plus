# GitPad+ — Temporal Writing Workspace / Calm Precision

## Intent and product world

A person returns to their own record of ordinary days, finds a date, and writes without managing a dashboard. Time is the index; Markdown is the durable page. The workspace should feel quiet, legible and exact, with visible save/recovery state.

Domain: days, month grids, journal pages, remembered moments, persistent anchors, parallel notes, local ownership. Color world: graphite pencil, the cool white of a writing sheet, pale graphite dividers, notebook index ink, a blue date bookmark, muted amber for attention. Signature: the **date track** — a circular selected day, small note-count markers, a selected-day heading and a compact date on each open tab. The calendar carries visual weight while browsing; the quiet page and its title take over while writing.

Use an open month grid, plain note rows and grouped actions. Keep one blue accent for dates. GitPad+ manages one local vault. Journal and Notes refer to views within it.

## Typography

Use `Segoe UI Variable Text`, `Segoe UI` or the platform sans-serif. Android uses its platform font. No remote fonts are needed.

- Desktop text uses 17px type with 1.8 line height. The 840px column includes 40px side insets, leaving up to 760px for mixed Chinese and Latin text.
- Desktop headings use 28px, 23px and 19px type with weight 600 and slightly tighter tracking. The page title uses 28px at weight 600. The mobile title input uses 17px and the mobile H1 uses 26px.
- Use 13px for chrome and control labels, with labels at weight 500. Metadata uses 12px at weight 400. Month and selected-day headings use 19px and 16px respectively at weight 600. Dates and counts use tabular numerals.

## Semantic vocabulary and tokens

Web primitives are defined once in `web/app/style.css`, consumed through semantic `--journal-*`, `--page-*`, `--ink-*`, `--date-*`, `--control-*`, `--line-*`, `--notice-*` tokens. Native window styling owns materials/title bar only; it communicates Windows accent/high contrast to the WebView without changing stored note/settings schemas.

| Role | Light | Dark |
|---|---|---|
| Journal canvas | #f5f6f8 | #202124 |
| Writing page | #ffffff | #27282c |
| Transient surface | #ffffff | #303136 |
| Primary ink | #24272e | #eceef3 |
| Secondary ink | #565e6b | #bac0cc |
| Metadata ink | #677180 | #a5adbb |
| Date accent fallback | #285fc4 | #a3c2ff |
| Input well | #edeff3 | #222327 |

Windows native accent is an optional input. Its actual RGB is used for a small selection marker/focus ring; accent-filled controls choose black or white text by luminance. Page text uses ink colors rather than accent. Other platforms keep the blue fallback. Color never stands alone for selected/error/save states. System light/dark follows media and native theme; explicit app light/dark overrides it. High contrast uses system Canvas, CanvasText, ButtonFace, ButtonText, Highlight, HighlightText and GrayText, no material/shadow. It applies even with explicit app dark/light selected.

## Space, surfaces and controls

Use a 4px grid with spacing of 4, 8, 12, 16, 20, 24, 32, 40 or 48px. Group commands tightly and leave room to write.

- The desktop sidebar starts at 288px and can shrink to 264px. Its maximum width is the smaller of 400px and 40% of the viewport. The header, tabs, commands and status bar are 56px, 44px, 48px and 28px high respectively.
- Allow at least 40px for primary commands, or 44px for touch. A typical desktop date target is 36px wide and 44px high. Mobile days share the available height with a 34px minimum so the full month fits.
- Use a 6px radius for controls, 8px for active note rows and 12px for dialogs and temporary surfaces. Mark the selected date with a circle.

Depth strategy: opaque surface steps for functional content. Only transient menus/dialogs use a restrained shadow/ring. Use one separator at structural boundaries, no repeated outlined cards. Mica Alt stays at the supported Windows window backdrop/title area; readable Web content is opaque. Native calendar flyout uses Acrylic with an opaque fallback; high contrast substitutes system surfaces. No blur on the editor, no gradient, no background animation. Respect reduced motion; commands never animate layout.

## Desktop components and hierarchy

- Header: quiet brand/Journal identity, calendar toggle, Open beside, recovery and settings. Icons have accessible names and native title hints; avoid tooltips as the only label.
- Calendar: month heading leads, Previous/Next and Today are secondary. Seven weekday columns, uncluttered date cells; ring for today, filled circle for selection, a small count/decoration below. Long plugin decoration labels clip visually with complete title text.
- Note list: selected date and New note, inset search, plain note rows with one selected surface/marker. Empty day/search state has plain actionable copy. Date/UUID metadata is subordinate.
- Tabs: compact date + title/tag, independent close target, selected page-toned surface and an accent marker. Tab titles retain full document ID for existing link/identity workflows. Arrow/Home/End keyboard navigation; close via explicit button.
- Page heading: date/context above an editable title. Save and Image are direct; links/source/paste/delete are grouped in an accessible native details menu. Never change serialization/title logic for styling.
- Formatting: plugin-owned commands remain plugin-owned. Visually grouped icon/short-label buttons, preserving original accessible names. Single horizontal scroll row on narrow displays, no multi-row wall of buttons.
- Second pane: own title/status and commands, visibly distinct boundary, independently scrollable page; no shared document state.
- From 761px to below 1100px, the second pane sits below the first. At 1100px and above, the panes share two equal columns. With a second document open, the workspace accepts keyboard focus. The status bar stays outside it.
- Status: one Web status bar, with native shell no duplicate. Saved/Saving/Unsaved/SaveError remain accurate; error text wraps. Git remains NotConfigured, never suggests active sync.
- Settings/recovery/clear: native HTML dialog manages modality and Escape, with explicit focus cycling at its keyboard boundaries; focus returns to trigger. Dialog scrolls within the viewport, settings are grouped by purpose, and destructive data actions are separated. Only the topmost dialog accepts focus. Confirmation and recovery semantics remain unchanged.

## Responsive behavior and accessibility

At up to 760 CSS pixels wide, use the [mobile workspace](#mobile-workspace). The editor uses 16px text with 1.75 line height and 24px side padding. Layout uses dynamic viewport height and `interactive-widget=resizes-content` with Android AdjustResize. Keyboard-visible viewport retains scrollable editor and reachable toolbar, never hides commands permanently. Do not imitate software keyboard using an image or claim browser emulation as native Android evidence.

All controls: hover, pressed, focus-visible, disabled. Focus 2px with offset, visible in high contrast. Dialog semantics, form labels, real buttons/select/details. Calendar arrow keys move by day/week, Home/End within week, PageUp/PageDown month, Enter/Space select. Note selection uses aria-current. Overflow regions remain keyboard scrollable. Loading and errors remain textual/live; no fake status. Honor zoom and 320px widths; preserve usable editor line width at 1366/1920 screens and 100/125/150/200% browser scaling. Native DPI and software keyboard require actual native checks, separately documented from browser coverage.

Plugin preference writes serialize at the settings UI boundary. While a native plugin operation is pending, disable all editable preferences, Save settings and Clear data; show a textual status. This includes Theme, Markdown Peek and Native word selection: editing them during the awaited native write would otherwise be overwritten by its earlier settings snapshot. A later action must read the completed settings state. Keep errors visible and permit closing the dialog.

The empty-page display date (`.welcome-date > span`) is an intentional date-accent exception: on an empty day, time itself is the focal point. It does not color document prose. Fixed brand assets (application icon and splash) use the approved #285FC4 blue; native system accent remains an input for interactive date/focus states. The earlier #306C52 asset values were stale tokens, not a second brand palette.

Native Windows title text uses MAUI TitleBar.ForegroundColor, with caption buttons owned by AppWindow. Both follow effective app theme or high-contrast system colors. Startup window bounds are clamped once to the actual display work area using physical AppWindow coordinates. Do not change global DPI to compensate for application layout.

Android requires the application-level MAUI WindowSoftInputModeAdjust.Resize policy as well as Page and owning Grid SafeAreaEdges.All. MAUI's default application policy otherwise restores AdjustPan even if a window-level value requests Resize. Acceptance must observe the real viewport shrinking after WindowInsets reports IME visibility, then check toolbar/editor/status geometry and unchanged Markdown/anchors.

## Review discipline

Methodology: Dammyjay93/interface-design at 2f9be3206855bcb2d1d0af262c8bae25cba6658d; read SKILL.md plus design-review and design-deslop commands. It supplies the review lenses, not a dashboard template. Screenshots must be actual application output. Review focal point, typography/color, surface/depth, composition, states, and reuse independently; record findings and fixes, with untested/native limits explicit. No stock moodboard, decorative artwork or fabricated runtime screenshot is needed for this writing tool.

## Mobile workspace

Calendar, Write, Search and More share a fixed bottom bar. Calendar shows the full
month. Select a date, then choose Notes to see its entries. Write returns to an
open document or to Calendar if none is open. More opens settings, Trash and
recovery tools.

The writing header contains the editable title and Save. With two documents open,
A and B switch between editors. Only the selected editor is visible. Its local
save state appears beside the title unless it is Saved. The accessible status
also reports Git as `NotConfigured`. There is no separate mobile footer.

The formatting dock sits above navigation. Text and Block group plugin commands.
Insert offers Image and Paste image. View provides Source peek. Each group opens
a command panel. Android handles keyboard resizing through AdjustResize and
SafeArea.

The [UI v1.1 report](../GITPAD-PLUS-UI-V1.1-CLOSEOUT.md) documents the earlier
action row, stacked panes and keyboard checks. Those measurements apply to the
development probes identified there.

A note row reveals an 88px trash action after a leftward touch of at least 48px.
The first 24px at the screen edge is reserved for system navigation. Vertical
intent cancels the gesture. Recycling requires the explicit trash action.
Keyboard focus reveals the same action. Undo remains available for ten seconds,
and Settings exposes persistent Trash and Restore. The signed development probe
has passed actual Android touch reveal, short/vertical gesture protection, Undo
and persistent Trash restore with equal raw Markdown and sidecar hashes. This
qualifies the observed development probe, not a final release package.

Trash uses plain rows with a 600-weight title and a separate 12px metadata date,
4px apart. Restore failures appear inside the active dialog as a 13px live alert
using `--notice-danger`. The modal owns that feedback so its top layer cannot
hide a global toast; closing or retrying clears the local error. No extra cards
or new surface/color tokens are introduced.
