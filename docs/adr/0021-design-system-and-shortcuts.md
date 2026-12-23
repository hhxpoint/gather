# ADR 0021: Design System Tokens, Reading Typography and Unified Command Dispatch

- Status: Accepted (2026-12-23, Gather 0.3.0)
- Supersedes: ad-hoc component styling and per-component `keydown` listeners from 0.2.x

## Context

Academic reading tools fail visually when marketing-style UI (gradients, glassmorphism, oversized rounded cards, coloured pill badges, heavy drop shadows, large bold headings, italic Chinese, emoji icons) competes with the page. They fail functionally when native menus, global keydown handlers and CodeMirror/input handlers all fire on the same keystroke (e.g. `Ctrl+W` closing both tab and window, `Ctrl+Z` undoing a library batch while typing in a note, or IME composition Enter submitting a search box).

## Decision

### Visual tokens and the 15 layout rules

- **Palette (CSS custom properties on `:root` and `[data-theme="dark"]`)**:
  - Light: `--bg-base #FAF8F4`, `--bg-panel #F2EFE9`, `--bg-hover #ECE8E0`, `--border #E3DFD6`, `--text-1 #1F1E1C`, `--text-2 #5C5852`, `--text-3 #8A857C`, `--accent #2B5C4F`, `--accent-hover #234B40`.
  - Dark: `--bg-base #1B1A18`, `--bg-panel #22211E`, `--bg-hover #2D2B27`, `--border #35332E`, `--text-1 #E5E1D8`, `--text-2 #A39E94`, `--text-3 #767168`, `--accent #7DB8A7`, `--accent-hover #8FC7B7`.
  - Selection uses `color-mix(in srgb, var(--accent) 8%, transparent)` (light) / `14%` (dark) with a 2px left accent bar. Accent occupies <3% of screen area; annotation colour dots are the only other colour.
- **Forbidden**: gradients, glows, `backdrop-filter` / glass blur, shadows on panels/lists/sidebars, nested cards, radii ≥12px, coloured pill badges, Chinese italics, all-caps English headings, emoji icons, decorative or non-functional buttons/toggles, horizontal scrolling in lists.
- **Geometry & elevation**: radii only `4px` and `8px` (plus circular colour dots); panels separated by 1px `--border`; shadows only on overlays (`0 4px 16px rgba(0,0,0,.08)` light, `rgba(0,0,0,.32)` dark). Spacing multiples of 4 (4/8/12/16/24/32). Interactive hit targets ≥28×28px.
- **Typography**: weights only 400 and 500. UI Chinese 13px/1.45, metadata 12px/1.45, reading body 14px/1.65. Font stack `"Segoe UI Variable Text","Noto Sans SC","Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif`; paper titles in `"Source Serif 4", Georgia, "Noto Serif SC", "Songti SC", serif`; numerals `tabular-nums`; code `"Cascadia Mono","Consolas",monospace`. Icons: Lucide 16×16, `strokeWidth={1.5}`.
- **Motion & focus**: hover changes background to `--bg-hover` in 120ms without shifting position or font weight; `:focus-visible` has a 2px accent outline; transitions respect `prefers-reduced-motion`.
- **Layout metrics**: tab strip 36px (first tab "文库" pinned); library toolbar 40px; list header 28px; rows 32px compact / 56px comfortable; left sidebar default 232px (180–320 draggable, `Ctrl+B` collapse); centre list ≥320px; right details default 320px (260–480 draggable, collapsible vertical sections); bottom status bar 24px. Splitter hit areas are 4–6px invisible handles on 1px borders.
- **Menus, toasts, overlays**: context menu width 240px, item height 28px, destructive item last in dark red `#B42318`. Undo toast bottom-centred 36px dark background with "撤销" action, 6s lifetime paused on hover, max 1 at a time. At most 1 toast and 1 non-modal popover at once. Skeletons appear only after >200ms loading. Drag-import overlay uses a 1.5px dashed accent inner frame with a light accent tint.
- **Reading surfaces (`.reading-prose`)** for notes preview, abstract/translation and AI/local overview text (never applied to the PDF canvas): Noto Serif SC / Source Serif serif at **14.25px, line-height 2.08, `text-align: justify`, warm ink `#3e3830`** (dark theme `#D6D0C4`), max measure ~700px, headings semibold and restrained (`h1 ≤ 28px`, `h2 20px`, `h3 16.5px`), headings/body/outline sharing one aligned column grid (~40px gutter, no hollow gap), native scrollbars hidden (`scrollbar-width: none`) with subtle top/bottom mask fade. Never set `overscroll-behavior: contain` on reading containers (wheel scrolling must not be trapped); never `align-items: start` on sidebar grids that rely on stretch for sticky positioning; TOC auto-scroll uses `scrollIntoView({ block: 'nearest' })` scoped to the TOC container only, never scrolling the page.

### Shortcut ownership and command dispatch

- `SHORTCUT_DEFS` (`src/shared/shortcuts.ts`) is the single source of truth; `ShortcutRegistry` rejects duplicate `scope::combo` registrations and forbids `Mod+Space` (IME conflict).
- `menuOwned: true` (`Mod+N`, `Mod+Shift+N`, `Mod+T`, `Mod+Shift+T`, `Mod+W`) is handled by native menu accelerators (`Ctrl+N`/`Ctrl+Shift+N` entirely in main, the rest sent as `menu-action`). Renderer `keydown` skips `menuOwned` entries unless `fromMenu` is passed. All other menu items have **no accelerator and no `role`** (except `minimize`), so they never double-fire with renderer keydown.
- Both native `menu-action` events and resolved `keydown` definitions call the **same `runCommand(id)` dispatcher**. Custom menu strings (`file.importPdf`, `file.importFolder`, `file.importIdentifier`, `file.importText`, `file.exportSelected`, `view.toggleTheme`, `view.toggleDensity`) are mapped into the same handler table.
- Guards evaluated in order before dispatching a keyboard match:
  1. `overlay.escape` (`Escape`) runs first when an overlay/menu/popover/bubble is open, unwinding one layer at a time.
  2. `isImeComposing(e)` (`isComposing || keyCode === 229 || key === 'Process'`) bails out; `Enter` within 10ms after `compositionend` is ignored for submit actions.
  3. `isEditableTarget(e.target)` skips non-`allowInInput` shortcuts. Single-key shortcuts (`[`, `]`, `T`, `?`, `Space`, `Delete`) only fire outside editable targets.
  4. `app.undo` (`Mod+Z`): inside editable targets (including `.cm-editor`) it returns **without** `preventDefault()`, preserving native text/CodeMirror undo; outside it calls `library.undo()` and shows the result toast.
- Modal dialogs trap `Tab` focus within the dialog, return focus to the invoker on close, and close on backdrop click unless a destructive confirmation is pending. `Esc` never triggers a destructive action.

## Consequences

- Light/dark themes are pure token swaps; no component hard-codes hex colours.
- Every keyboard shortcut, native menu item and context-menu command executes identical code with zero double-firing and zero IME interference.
- Reading views share the calm editorial typography without polluting PDF rendering fidelity.
