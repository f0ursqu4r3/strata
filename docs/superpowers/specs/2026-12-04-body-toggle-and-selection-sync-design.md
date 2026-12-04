# Body toggle, selection sync, outline over-scroll

Date: 2026-12-04. Size: small change (three independent parts).

## Intent
Long item bodies (agent logs) bury the outline. The user needs to hide them,
find a selected item in the other pane, and scroll past the last row.

## Goals
1. Show/hide an item's body, per item and globally.
2. Selecting an item in the board scrolls it into view in the outline. Selecting
   in the outline scrolls it into view on the board.
3. The outline can scroll past its last row.

## Non-goals
- No change to the markdown file format, ops, undo, sync, or agent bridge.
- No body display on board cards.

## Approaches
- A. `bodyHidden` field on Node with a synced op. Undoable and synced, but
  touches ops, undo, serializers, agent bridge; makes a view preference part
  of document history. Rejected.
- B. Per-document view-state set of hidden-body node ids, stored next to
  `collapsed` in `lib/view-state.ts`. Local, never touches the file. **Chosen.**
- C. Global CSS flag only. Cannot hide one item. Rejected.

## Design
### 1. Body toggle
- `view-state.ts`: add `hiddenBodies: string[]` (optional on load for old data).
- Store (`doc.ts`): `hiddenBodyIds` ref (Set), `toggleBody(id)`,
  `toggleAllBodies()`, `isBodyHidden(id)`. Load and save with view state;
  prune ids of deleted nodes on save.
- `toggleAllBodies`: if any node with a body is visible, hide all bodies;
  otherwise show all.
- `OutlineRow.vue`: render only the first line when hidden, plus a small
  "…" marker that shows the body on click. Hover control on rows that have a
  body. Editing an item always shows its body.
- Entry points: row hover control, context-menu item, command-palette entries
  ("Toggle body", "Hide/show all bodies"), new shortcut actions `toggleBody`
  and `toggleAllBodies` in `lib/shortcuts.ts`. Key combos are my call and
  editable in settings.
- Row height changes are already handled by the virtual-scroll ResizeObserver.

### 2. Selection sync
- Board to outline: `OutlineView.vue` already scrolls on `selection.current`.
  When the node sits under a collapsed ancestor, behavior follows a new
  setting `outlineRevealMode` (`'nearest-parent'` default, or `'expand'`):
  - `nearest-parent`: scroll to the closest visible ancestor row. No state
    change.
  - `expand`: expand the collapsed ancestors (undoable `toggleCollapsed` ops),
    then scroll to the node.
  The setting lives in `stores/settings.ts` with a dropdown in
  `SettingsPanel.vue`. Verify the existing scroll path in the running app first.
- Outline to board: `KanbanBoard.vue` watches `selection.current`, then after
  `nextTick` finds `[data-card-id]` and calls
  `scrollIntoView({ block: 'nearest', inline: 'nearest' })`. This covers the
  column list and the horizontal strip. It is a no-op for a visible card, so
  board clicks do not jump.

### 3. Over-scroll
- `OutlineView.vue` container gets bottom padding of about one viewport minus
  one row (`calc(100% - 2rem)` or a measured `containerHeight`).
  `useVirtualScroll.scrollToIndex` already adds the top padding; check that
  bottom padding does not skew its math.

## Tests
- Unit: view-state round trip with `hiddenBodies`; `toggleAllBodies` rules;
  pruning deleted ids.
- Manual in app: split view, both scroll directions, collapsed parent,
  virtualized document (over the threshold), over-scroll at the end.

## Left to the builder
Exact icon, marker styling, shortcut combos, and padding formula.
