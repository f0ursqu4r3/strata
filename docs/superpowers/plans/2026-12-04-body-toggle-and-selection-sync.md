# Body Toggle, Selection Sync, Outline Over-scroll Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let users hide item bodies (per item and globally), keep the selected item in view across outline and board, and scroll the outline past its last row.

**Architecture:** Hidden-body ids are per-document view state (a Set in the doc store, saved by `lib/view-state.ts` next to `collapsed`). Pure helpers in `lib/` hold the logic that needs tests; components stay thin. Selection sync adds a board watcher and extends the outline's existing `scrollSelectedIntoView`.

**Tech Stack:** Vue 3 + Pinia, Vitest + @vue/test-utils, Tailwind, lucide-vue-next, bun.

**Spec:** `docs/superpowers/specs/2026-12-04-body-toggle-and-selection-sync-design.md`

## Global Constraints

- Run tests with `bun run test:unit --run <file>`; type check with `bun run type-check`; format with `bun run format`.
- Hidden-body state never touches the markdown file, ops, undo, sync, or agent bridge.
- A body is every line after the first line of `node.text` (`text.includes('\n')`).
- An item being edited always shows its body.
- Setting `outlineRevealMode` is `'nearest-parent'` (default) or `'expand'`.
- Commit messages: plain conventional commits. Never add Claude attribution, `Co-Authored-By`, or "Generated with" lines (user rule overrides tool defaults).

## Review Focus

- Document loaded from old view-state (no `hiddenBodies` key): loads as empty set, no crash.
- Hidden id whose node was deleted: pruned on save, not persisted forever.
- Board selection of a node outside the current zoom subtree: outline does nothing, no error.
- Search/tag/due filter active: a node can be visible under collapsed ancestors; reveal must not expand or jump.
- Document with no bodies: "toggle all" does nothing and does not throw.

---

### Task 1: Hidden-body state (view-state, helpers, store)

**Files:**
- Create: `src/lib/body-visibility.ts`
- Modify: `src/lib/view-state.ts`, `src/stores/doc.ts` (save sites at ~529, ~773, ~794; restore sites at ~895 and ~1097; return object at ~1322)
- Test: `src/__tests__/body-visibility.spec.ts` (new), `src/__tests__/view-state.spec.ts`, `src/__tests__/doc-store.spec.ts`

**Interfaces:**
- Produces:
  - `hasBody(text: string): boolean`
  - `toggleAllBodies(nodes: ReadonlyMap<string, Node>, hidden: ReadonlySet<string>): Set<string>` — if any non-deleted node with a body is not in `hidden`, returns the set of all non-deleted nodes with a body; otherwise returns an empty set.
  - `pruneHidden(nodes: ReadonlyMap<string, Node>, hidden: ReadonlySet<string>): string[]` — ids in `hidden` whose node exists, is not deleted, and has a body.
  - `saveViewState(docId, collapsed, zoomId, hiddenBodies: string[] = [])`; `loadViewState` returns `{ collapsed, zoomId, hiddenBodies: string[] }` (`[]` when the stored entry lacks the key).
  - Store: `hiddenBodyIds: Ref<Set<string>>`, `isBodyHidden(id: string): boolean`, `toggleBody(id: string): void`, `toggleAllBodies(): void`.

- [ ] **Step 1: Write failing tests**

`body-visibility.spec.ts`: `hasBody('a')` false, `hasBody('a\nb')` true, `hasBody('')` false. `toggleAllBodies` with two body nodes and `hidden = {}` returns both ids; with `hidden = {both}` returns empty set; with one hidden returns both; ignores deleted nodes and nodes without bodies; empty map returns empty set. `pruneHidden` drops a deleted node, a missing node, and a node whose body was removed.

`view-state.spec.ts`: change the existing round-trip expectation to `{ collapsed: ['n-0','n-1-2'], zoomId: 'n-3', hiddenBodies: [] }`. Add: saving with `['n-4']` round-trips; an entry written without `hiddenBodies` (write raw JSON to `strata-view-state` localStorage) loads `hiddenBodies: []`.

`doc-store.spec.ts` (use `setupStore`, give `a` text `'A\nbody'`): `toggleBody('a')` makes `isBodyHidden('a')` true, again makes it false; `toggleAllBodies()` hides `a`, a second call shows it; after `toggleBody('a')`, `loadViewState(<current doc id>)` contains `'a'` in `hiddenBodies` (set `store.currentDocId` first if the harness needs it).

- [ ] **Step 2: Run tests, confirm they fail**

Run: `bun run test:unit --run src/__tests__/body-visibility.spec.ts src/__tests__/view-state.spec.ts src/__tests__/doc-store.spec.ts`
Expected: FAIL (missing module and functions).

- [ ] **Step 3: Implement `src/lib/body-visibility.ts`** with the three signatures above.

- [ ] **Step 4: Implement view-state changes.** Add `hiddenBodies?: string[]` to the stored shape; `loadViewState` returns `entry.hiddenBodies ?? []`.

- [ ] **Step 5: Implement store changes in `doc.ts`.**
  - Add `hiddenBodyIds = ref(new Set<string>())`.
  - Replace the three duplicated collapsed-ids + `saveViewState(...)` blocks with one `persistViewState()` that builds `collapsedIds` and calls `saveViewState(currentDocId.value, collapsedIds, zoomId.value, pruneHidden(nodes.value, hiddenBodyIds.value))` (guard on `currentDocId.value`; keep each call site's existing `ready` guard).
  - At both restore sites, set `hiddenBodyIds.value = new Set(viewState.hiddenBodies)`; when no view state exists, reset it to an empty set. Reset it in `loadDocument` before restoring so one document's state never leaks into the next.
  - `toggleBody` replaces the Set (new `Set`) so Vue sees the change, then calls `persistViewState()`. `toggleAllBodies` assigns `toggleAllBodies(nodes.value, hiddenBodyIds.value)` from the helper (import it under an alias to avoid the name clash), then persists.
  - Return the four new members.

- [ ] **Step 6: Run tests, confirm they pass**

Run: `bun run test:unit --run src/__tests__/body-visibility.spec.ts src/__tests__/view-state.spec.ts src/__tests__/doc-store.spec.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/lib/body-visibility.ts src/lib/view-state.ts src/stores/doc.ts src/__tests__
git commit -m "feat: track hidden item bodies in per-document view state"
```

---

### Task 2: Body toggle UI (row, context menu, palette, shortcuts)

**Files:**
- Modify: `src/components/outline/OutlineRow.vue`, `src/components/shared/ContextMenu.vue`, `src/composables/overlays/useCommandPalette.ts`, `src/lib/shortcuts.ts`, `src/components/outline/OutlineView.vue` (keyboard switch)
- Test: `src/__tests__/outline-row-body.spec.ts` (new), `src/__tests__/shortcuts.spec.ts`

**Interfaces:**
- Consumes: `store.isBodyHidden`, `store.toggleBody`, `store.toggleAllBodies`, `hasBody` (Task 1).
- Produces: `ShortcutAction` members `'toggleBody'` and `'toggleAllBodies'`.

- [ ] **Step 1: Write failing tests**

`outline-row-body.spec.ts` (mount `OutlineRow` with pinia, node text `'Title\nthe body'`):
- body visible by default: `[data-body-display]` exists and contains `the body`.
- after `store.toggleBody(id)`: `[data-body-display]` is absent; the first line still renders; a `button[aria-label="Show body"]` marker exists.
- clicking the marker calls `toggleBody` (body visible again) and does not start editing.
- while `store.editing.id === id`, the textarea shows even when the body is hidden.
- a node without a body renders no marker and no hover toggle.

`shortcuts.spec.ts`: add a test that `DEFAULT_SHORTCUTS` has exactly one entry each for `toggleBody` and `toggleAllBodies`, and `findConflicts` reports none for the defaults.

- [ ] **Step 2: Run tests, confirm they fail**

Run: `bun run test:unit --run src/__tests__/outline-row-body.spec.ts src/__tests__/shortcuts.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Add shortcut defs** in `shortcuts.ts`: `toggleBody` = `{ key: 'b', ctrl: true }` label "Toggle body", `toggleAllBodies` = `{ key: 'B', ctrl: true, shift: true }` label "Hide/show all bodies"; category `'Navigation'`, context `'outline'`. Add both to the `ShortcutAction` union. Handle them in the `switch (action)` in `OutlineView.vue` `onKeydown`: `toggleBody` calls `store.toggleBody(store.selection.current)` when the selected node has a body; `toggleAllBodies` calls `store.toggleAllBodies()`; both `e.preventDefault()`.

- [ ] **Step 4: Render change in `OutlineRow.vue`.** Compute `bodyHidden = store.isBodyHidden(node.id) && !isEditing`. When `bodyHidden`, do not render the `[data-body-display]` block; render a small `<button aria-label="Show body">…</button>` marker instead (muted text, `@click.stop="store.toggleBody(node.id)"`). Add a hover icon button (lucide icon of your choice, `title` "Hide body"/"Show body") in the existing hover-actions group, shown only when `hasBody(localText)`. Hidden-body rows must keep the existing click-to-edit behavior everywhere except the marker.

- [ ] **Step 5: Context menu and palette.** `ContextMenu.vue`: add a `UiMenuItem` "Hide body"/"Show body" (single select and node has a body only) calling `store.toggleBody(props.nodeId)` then `emit('close')`. `useCommandPalette.ts`: add "Toggle Body" (Node category, `shortcut: shortcutMap.get('toggleBody')`, acts on the selected node when it has a body) and "Hide/Show All Bodies" (View category, `shortcutMap.get('toggleAllBodies')`).

- [ ] **Step 6: Run tests and type check**

Run: `bun run test:unit --run src/__tests__/outline-row-body.spec.ts src/__tests__/shortcuts.spec.ts && bun run type-check`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit**

```bash
git add src
git commit -m "feat: show/hide item body from row, menu, palette and shortcuts"
```

---

### Task 3: `outlineRevealMode` setting

**Files:**
- Modify: `src/stores/settings.ts` (PersistedSettings ~25-37, `loadSettings` return type and both default sites ~63-100, refs ~115, `persist` ~141, setters ~186, watch list ~255, return ~277), `src/components/settings/SettingsPanel.vue`
- Test: `src/__tests__/settings-store.spec.ts` (new)

**Interfaces:**
- Produces: `type OutlineRevealMode = 'nearest-parent' | 'expand'` (exported from `settings.ts`); store `outlineRevealMode: Ref<OutlineRevealMode>` and `setOutlineRevealMode(v: OutlineRevealMode): void`.

- [ ] **Step 1: Write failing tests** (`localStorage.clear()` in `beforeEach`, fresh pinia): default is `'nearest-parent'`; `setOutlineRevealMode('expand')` persists so a new store instance reads `'expand'`; a stored invalid value (`'bogus'`) falls back to `'nearest-parent'`; stored settings without the key load the default.

- [ ] **Step 2: Run, confirm fail.** `bun run test:unit --run src/__tests__/settings-store.spec.ts` → FAIL.

- [ ] **Step 3: Implement** the setting following the `showBoardTags` pattern in every listed place; validate the loaded value against the two allowed strings.

- [ ] **Step 4: Settings UI.** In `SettingsPanel.vue`, add a labelled select "When a board selection is hidden in the outline" with options "Scroll to nearest visible parent" and "Expand and scroll into view", bound to the store, styled like the other rows.

- [ ] **Step 5: Run tests and type check.** `bun run test:unit --run src/__tests__/settings-store.spec.ts && bun run type-check` → PASS.

- [ ] **Step 6: Commit**

```bash
git add src
git commit -m "feat: add outline reveal mode setting"
```

---

### Task 4: Outline reveal (board selection to outline)

**Files:**
- Create: `src/lib/outline-reveal.ts`
- Modify: `src/components/outline/OutlineView.vue` (`scrollSelectedIntoView`)
- Test: `src/__tests__/outline-reveal.spec.ts` (new)

**Interfaces:**
- Consumes: `store.outlineRevealMode` (Task 3), `store.toggleCollapsed`.
- Produces: `resolveRevealTarget(nodes: ReadonlyMap<string, Node>, id: string, rootId: string): { visibleId: string; collapsedAncestors: string[] } | null` — walks up from `id` to `rootId` (exclusive). Returns `null` if `id` is missing, deleted, or not a descendant of `rootId`. `collapsedAncestors` lists collapsed ancestors outermost first; `visibleId` is the outermost collapsed ancestor, or `id` when none.

- [ ] **Step 1: Write failing tests** for `resolveRevealTarget`: node with no collapsed ancestors returns `{ visibleId: id, collapsedAncestors: [] }`; chain root > a(collapsed) > b(collapsed) > c returns `visibleId: 'a'`, `collapsedAncestors: ['a','b']`; a collapsed node itself is not its own ancestor; node outside `rootId` subtree returns `null`; missing id returns `null`; deleted node returns `null`; `rootId` being collapsed is ignored.

- [ ] **Step 2: Run, confirm fail.** `bun run test:unit --run src/__tests__/outline-reveal.spec.ts` → FAIL.

- [ ] **Step 3: Implement `resolveRevealTarget`.**

- [ ] **Step 4: Extend `scrollSelectedIntoView`** in `OutlineView.vue`. After `nextTick`, look up the selected node's row index. If found, keep today's behavior. If not found: call `resolveRevealTarget(store.nodes, store.selection.current, store.effectiveZoomId)`; return when `null`. In `'expand'` mode, call `store.toggleCollapsed` for each id in `collapsedAncestors` (outermost first), `await nextTick()`, then scroll to the selected node. In `'nearest-parent'` mode, scroll to `visibleId` instead, with no state change. Do not touch collapse state when the node already has a row (search, tag and due filters show nodes under collapsed ancestors).

- [ ] **Step 5: Run tests, type check.** `bun run test:unit --run src/__tests__/outline-reveal.spec.ts && bun run type-check` → PASS.

- [ ] **Step 6: Verify in the running app** (`bun run tauri:dev` or `bun run dev`): split view, click a board card for a nested item with a collapsed parent. Default mode: outline scrolls to the parent row, parent stays collapsed. Expand mode: parent expands and the item scrolls into view. Click a card whose row is already visible: no jump. If the plain case (no collapsed parent) does not scroll, debug the existing watch before continuing.

- [ ] **Step 7: Commit**

```bash
git add src
git commit -m "feat: reveal board selection in the outline"
```

---

### Task 5: Board scroll (outline selection to board)

**Files:**
- Modify: `src/components/board/KanbanBoard.vue` (script: add watch; template: root ref)
- Test: `src/__tests__/kanban-board.spec.ts`

**Interfaces:**
- Consumes: `store.selection.current`; cards carry `data-card-id`.

- [ ] **Step 1: Write failing test** in `kanban-board.spec.ts` (reuse its `matchMedia` stub; stub `Element.prototype.scrollIntoView` with `vi.fn()` via `vi.stubGlobal`-style assignment and restore afterwards): mount with two nodes, set `store.selection.current = 'b'`, `await nextTick()` twice; expect `scrollIntoView` called once with `{ block: 'nearest', inline: 'nearest' }` and `this` (via `mock.contexts[0]`) being the element with `data-card-id="b"`. Second test: selecting an id with no card (e.g. a collapsed-away or empty id `''`) does not throw and does not call `scrollIntoView`.

- [ ] **Step 2: Run, confirm fail.** `bun run test:unit --run src/__tests__/kanban-board.spec.ts` → FAIL.

- [ ] **Step 3: Implement.** Add a template ref on the board's root element. Add `watch(() => store.selection.current, async (id) => { if (!id) return; await nextTick(); root.value?.querySelector(\`[data-card-id="${CSS.escape(id)}"]\`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) })`. If `CSS.escape` is missing in jsdom, use a small local escape or compare via `Array.from(querySelectorAll('[data-card-id]')).find(...)`.

- [ ] **Step 4: Run tests.** `bun run test:unit --run src/__tests__/kanban-board.spec.ts` → PASS.

- [ ] **Step 5: Verify in the running app:** split view, select a row far down the outline whose card is in a scrolled-out position (long column) and in an off-screen column; the board scrolls both axes to show it. Clicking a visible card causes no jump.

- [ ] **Step 6: Commit**

```bash
git add src
git commit -m "feat: scroll the board to the selected card"
```

---

### Task 6: Outline over-scroll and final verification

**Files:**
- Modify: `src/lib/row-offsets.ts`, `src/composables/outline/useVirtualScroll.ts` (return `containerHeight`), `src/components/outline/OutlineView.vue` (trailing spacer)
- Test: `src/__tests__/row-offsets.spec.ts`

**Interfaces:**
- Produces: `overscrollPadding(containerHeight: number, rowHeight: number): number` = `Math.max(0, containerHeight - rowHeight)`.

- [ ] **Step 1: Write failing tests** in `row-offsets.spec.ts`: `overscrollPadding(600, 32)` is `568`; `overscrollPadding(20, 32)` is `0`; `overscrollPadding(0, 32)` is `0`.

- [ ] **Step 2: Run, confirm fail.** `bun run test:unit --run src/__tests__/row-offsets.spec.ts` → FAIL.

- [ ] **Step 3: Implement** `overscrollPadding`; return `containerHeight` from `useVirtualScroll`; in `OutlineView.vue` add an `aria-hidden` spacer div after the rows (both virtual and normal modes, hidden when there are no rows) with `height = overscrollPadding(containerHeight, ROW_HEIGHT) + 'px'`. The spacer sits after the rows, so `scrollToIndex` offsets stay correct.

- [ ] **Step 4: Run the full checks.**

Run: `bun run test:unit --run && bun run type-check && bun run lint && bun run format`
Expected: all pass; `git status` shows only intended changes.

- [ ] **Step 5: Verify in the running app:** scroll to the bottom of a long outline; the last row can scroll up to near the top. Check a small document (spacer does not create a scrollbar jump) and a document above the virtual-scroll threshold. Toggle bodies on rows near the bottom; scroll position stays stable.

- [ ] **Step 6: Commit**

```bash
git add src
git commit -m "feat: allow the outline to scroll past the last row"
```
