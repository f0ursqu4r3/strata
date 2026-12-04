<script setup lang="ts">
import { ref, watch, nextTick, computed } from 'vue'
import { useDocStore } from '@/stores/doc'
import { useDocumentsStore } from '@/stores/documents'
import { useSettingsStore } from '@/stores/settings'
import { isFileSystemMode, isTauri } from '@/lib/platform'
import { matchesCombo, type ShortcutAction } from '@/lib/shortcuts'
import { rankAfter, initialRank } from '@/lib/rank'
import { hasBody } from '@/lib/body-visibility'
import { resolveRevealTarget } from '@/lib/outline-reveal'
import { overscrollPadding } from '@/lib/row-offsets'
import { ROW_HEIGHT } from '@/lib/constants'
import { useVirtualScroll } from '@/composables/outline/useVirtualScroll'
import { useVimMode } from '@/composables/outline/useVimMode'
import { useDragReorder } from '@/composables/outline/useDragReorder'
import { useFileDrop } from '@/composables/outline/useFileDrop'
import OutlineRow from './OutlineRow.vue'
import ContextMenu from '../shared/ContextMenu.vue'
import BaseContextMenu from '../shared/BaseContextMenu.vue'
import { UiKbd, UiMenuItem } from '@/components/ui'
import { ClipboardPaste } from 'lucide-vue-next'
import NodeHistory from './NodeHistory.vue'

const emit = defineEmits<{
  openSearch: []
  moveToDoc: []
}>()

const store = useDocStore()

const filtersActive = computed(
  () => !!store.filters.search || !!store.filters.tag || store.filters.dueDate !== 'all',
)
function clearFilters() {
  store.filters.search = ''
  store.filters.tag = null
  store.filters.dueDate = 'all'
}
const modKey = isTauri() ? '⌘' : 'Ctrl'
const docsStore = useDocumentsStore()
const settings = useSettingsStore()
const containerRef = ref<HTMLElement | null>(null)
const dropTargetIdx = ref<number | null>(null)
const dropAsChildId = ref<string | null>(null)

// Context menu state
const ctxMenu = ref<{ nodeId: string; x: number; y: number } | null>(null)
const emptyCtxMenu = ref<{ x: number; y: number } | null>(null)
const historyNodeId = ref<string | null>(null)

function onRowContextMenu(nodeId: string, x: number, y: number) {
  ctxMenu.value = { nodeId, x, y }
}

function closeContextMenu() {
  ctxMenu.value = null
}

function onEmptyContextMenu(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target.closest('[data-row-idx]')) return
  e.preventDefault()
  emptyCtxMenu.value = { x: e.clientX, y: e.clientY }
}

function onEmptyPaste() {
  store.clearSelection()
  store.pasteNodes()
  emptyCtxMenu.value = null
}

/** If no document exists, auto-create one and load it. Returns true if a doc was created. */
async function ensureDocument(): Promise<boolean> {
  if (docsStore.documents.length > 0) return false
  if (isFileSystemMode()) return false
  const name = docsStore.nextUntitledName()
  const id = docsStore.createDocument(name)
  await docsStore.switchDocument(id)
  await store.loadDocument(id)
  return true
}

// ── Composables ──
const visibleRows = computed(() => store.visibleRows)

const {
  useVirtual,
  virtualRows,
  topSpacer,
  bottomSpacer,
  containerHeight,
  onScroll,
  scrollToIndex,
  vMeasure,
} = useVirtualScroll(visibleRows, containerRef)

const overscroll = computed(() => overscrollPadding(containerHeight.value, ROW_HEIGHT))

const { dragNodeId, isDragging, dragSubtreeIds, shiftedRowIndices, onRowPointerDown } =
  useDragReorder(containerRef, dropTargetIdx, dropAsChildId)

const { fileDragOver, onFileDragOver, onFileDragLeave, onFileDrop } = useFileDrop(dragNodeId)

const { handleVimKey } = useVimMode(emit, scrollSelectedIntoView)

// ── Keyboard ──
function findAction(e: KeyboardEvent, context: 'outline' | 'global'): ShortcutAction | null {
  for (const def of settings.resolvedShortcuts) {
    if (def.context !== context) continue
    if (matchesCombo(e, def.combo)) return def.action
  }
  return null
}

async function onKeydown(e: KeyboardEvent) {
  const globalAction = findAction(e, 'global')
  if (globalAction === 'undo') {
    e.preventDefault()
    store.flushTextDebounce()
    store.undo()
    return
  }
  if (globalAction === 'redo') {
    e.preventDefault()
    store.flushTextDebounce()
    store.redo()
    return
  }

  if (store.editing.id) return

  // Cut/Copy/Paste (only when not editing — don't interfere with text selection)
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    if (e.key === 'c' && store.selection.current) {
      e.preventDefault()
      store.copyNodes()
      return
    }
    if (e.key === 'x' && store.selection.current) {
      e.preventDefault()
      store.flushTextDebounce()
      store.cutNodes()
      return
    }
    if (e.key === 'v' && store.hasClipboard()) {
      e.preventDefault()
      store.flushTextDebounce()
      store.pasteNodes()
      scrollSelectedIntoView()
      return
    }
  }

  if (e.key === 'Escape') {
    if (store.selection.ids.size > 1) {
      store.selectNode(store.selection.current)
    } else if (store.selection.current) {
      store.clearSelection()
    }
    e.preventDefault()
    return
  }

  if (handleVimKey(e)) return

  if ((e.ctrlKey || e.metaKey) && store.selection.current && e.key >= '1' && e.key <= '9') {
    const idx = parseInt(e.key) - 1
    const def = store.statusDefs[idx]
    if (def) {
      if (store.selection.ids.size > 1) {
        store.bulkSetStatus(def.id)
      } else {
        store.setStatus(store.selection.current, def.id)
      }
      e.preventDefault()
      return
    }
  }

  const action = findAction(e, 'outline')
  if (!action) return

  switch (action) {
    case 'moveUp':
      store.moveSelectionUp()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'moveDown':
      store.moveSelectionDown()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'startEditing':
      if (store.selection.current) {
        store.startEditing(store.selection.current, 'keyboard')
        e.preventDefault()
      } else if (store.visibleRows.length === 0) {
        e.preventDefault()
        await ensureDocument()
        const op = store.createNode(store.rootId, initialRank())
        const newId = (op.payload as { id: string }).id
        store.selectNode(newId)
        store.startEditing(newId, 'keyboard')
      }
      break
    case 'indent':
      store.indentNode()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'outdent':
      store.outdentNode()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'moveNodeUp':
      store.moveNodeUp()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'moveNodeDown':
      store.moveNodeDown()
      e.preventDefault()
      scrollSelectedIntoView()
      break
    case 'delete':
      if (store.selection.ids.size > 1) {
        store.bulkTombstone()
        e.preventDefault()
      } else if (store.selection.current) {
        const rows = store.visibleRows
        const idx = rows.findIndex((r) => r.node.id === store.selection.current)
        const nextId = rows[idx + 1]?.node.id ?? rows[idx - 1]?.node.id ?? null
        store.tombstone(store.selection.current)
        if (nextId) store.selectNode(nextId)
        e.preventDefault()
      }
      break
    case 'toggleCollapse':
      if (store.selection.current) {
        const node = store.nodes.get(store.selection.current)
        if (node && store.getChildren(node.id).length > 0) {
          store.toggleCollapsed(node.id)
          e.preventDefault()
        }
      }
      break
    case 'toggleBody':
      if (store.selection.current) {
        const node = store.nodes.get(store.selection.current)
        if (node && hasBody(node.text)) {
          store.toggleBody(node.id)
          e.preventDefault()
        }
      }
      break
    case 'toggleAllBodies':
      store.toggleAllBodies()
      e.preventDefault()
      break
    case 'zoomIn':
      if (store.selection.current) {
        store.zoomIn(store.selection.current)
        e.preventDefault()
      }
      break
    case 'zoomOut':
      store.zoomOut()
      e.preventDefault()
      break
  }
}

// ── Container interactions ──
function onContainerClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target.closest('[data-row-idx]')) return
  if (store.selection.current || store.selection.ids.size > 0) {
    store.clearSelection()
  }
}

async function onContainerDblClick(e: MouseEvent) {
  const target = e.target as HTMLElement
  if (target.closest('[data-row-idx]')) return

  await ensureDocument()

  const siblings = store.getChildren(store.effectiveZoomId)
  const lastSibling = siblings[siblings.length - 1]
  const pos = lastSibling ? rankAfter(lastSibling.pos) : initialRank()

  const op = store.createNode(store.effectiveZoomId, pos)
  const newId = (op.payload as { id: string }).id
  store.selectNode(newId)
  store.startEditing(newId, 'dblclick')
}

/** Scroll the row for `id` into view. Does nothing when the row is not in the outline. */
async function scrollRowIntoView(id: string) {
  const idx = store.visibleRows.findIndex((r) => r.node.id === id)
  if (idx < 0) return
  const rowEl = () => containerRef.value?.querySelector(`[data-row-idx="${idx}"]`)
  // Row not rendered (virtualized away): scroll by offset first, then align exactly
  if (!rowEl() && useVirtual.value) {
    scrollToIndex(idx)
    await nextTick()
  }
  rowEl()?.scrollIntoView({ block: 'nearest' })
}

function scrollSelectedIntoView() {
  nextTick(async () => {
    const id = store.selection.current
    if (!id) return
    // Rows already shown (including under an active filter) need no reveal
    if (store.visibleRows.some((r) => r.node.id === id)) {
      await scrollRowIntoView(id)
      return
    }
    // A search, tag or due filter hides the item; collapsing is not the cause
    const f = store.filters
    if (f.search.trim() || f.tag || f.dueDate !== 'all') return
    // Hidden under collapsed ancestors: follow the user's reveal setting
    const target = resolveRevealTarget(store.nodes, id, store.effectiveZoomId)
    if (!target || target.collapsedAncestors.length === 0) return
    if (settings.outlineRevealMode === 'expand') {
      store.expandNodes(target.collapsedAncestors)
      await nextTick()
      await scrollRowIntoView(id)
    } else {
      await scrollRowIntoView(target.visibleId)
    }
  })
}

watch(
  () => store.selection.current,
  () => {
    scrollSelectedIntoView()
  },
)
</script>

<template>
  <div
    class="h-full overflow-y-auto outline-none py-2 outline-focus-target relative"
    :class="{ '[overflow-anchor:none]': useVirtual }"
    ref="containerRef"
    tabindex="0"
    role="tree"
    aria-label="Outline"
    @keydown="onKeydown"
    @scroll="onScroll"
    @click="onContainerClick"
    @dblclick="onContainerDblClick"
    @contextmenu="onEmptyContextMenu"
    @dragover="onFileDragOver"
    @dragleave="onFileDragLeave"
    @drop="onFileDrop"
  >
    <!-- Rows -->
    <div class="px-1">
      <!-- Virtualized mode -->
      <template v-if="useVirtual">
        <div :style="{ height: topSpacer + 'px' }" />
        <template v-for="row in virtualRows" :key="row.node.id">
          <div
            v-if="dropTargetIdx === row.globalIdx"
            class="h-1 bg-(--accent-500) rounded mx-2 my-px"
          />
          <div
            v-measure="row.node.id"
            :data-row-idx="row.globalIdx"
            :class="{
              'opacity-30': dragSubtreeIds.has(row.node.id),
              'ring-2 ring-(--accent-500) rounded': dropAsChildId === row.node.id,
            }"
          >
            <OutlineRow
              :node="row.node"
              :depth="row.depth"
              @contextmenu="onRowContextMenu"
              @row-pointerdown="onRowPointerDown"
            />
          </div>
        </template>
        <div :style="{ height: bottomSpacer + 'px' }" />
      </template>

      <!-- Normal mode with transitions (suppressed during external file refresh) -->
      <TransitionGroup v-else :name="store.suppressTransitions ? '' : 'outline-row'">
        <template v-for="(row, idx) in store.visibleRows" :key="row.node.id">
          <div
            :data-row-idx="idx"
            :class="{
              'opacity-30': dragSubtreeIds.has(row.node.id),
              'ring-2 ring-(--accent-500) rounded': dropAsChildId === row.node.id,
            }"
            :style="{
              transform: shiftedRowIndices.has(idx) ? 'translateY(32px)' : undefined,
              transition: isDragging ? 'transform 150ms ease-out' : undefined,
            }"
          >
            <OutlineRow
              :node="row.node"
              :depth="row.depth"
              @contextmenu="onRowContextMenu"
              @row-pointerdown="onRowPointerDown"
            />
          </div>
        </template>
      </TransitionGroup>
      <div
        v-if="store.visibleRows.length === 0"
        class="px-6 py-10 text-center text-sm text-(--text-faint)"
      >
        <template v-if="filtersActive">
          <p>No items match the current filters.</p>
          <button
            type="button"
            class="mt-2 text-(--accent-500) hover:text-(--accent-600) hover:underline cursor-pointer"
            @click="clearFilters"
          >
            Clear filters
          </button>
        </template>
        <template v-else>
          <p class="text-(--text-muted)">This outline is empty.</p>
          <p class="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1.5 text-xs">
            <UiKbd size="xs">Enter</UiKbd> add an item
            <span aria-hidden="true">·</span>
            <UiKbd size="xs">Tab</UiKbd> indent
            <span aria-hidden="true">·</span>
            <UiKbd size="xs">{{ modKey }}+K</UiKbd> commands
          </p>
        </template>
      </div>
    </div>

    <!-- Over-scroll: lets the last rows scroll up past the end of the list -->
    <div
      v-if="store.visibleRows.length > 0"
      aria-hidden="true"
      :style="{ height: overscroll + 'px' }"
    />

    <!-- Context menu -->
    <ContextMenu
      v-if="ctxMenu"
      :node-id="ctxMenu.nodeId"
      :x="ctxMenu.x"
      :y="ctxMenu.y"
      @close="closeContextMenu"
      @history="historyNodeId = $event"
      @moveToDoc="emit('moveToDoc')"
    />

    <!-- Empty-space context menu -->
    <BaseContextMenu
      v-if="emptyCtxMenu"
      :x="emptyCtxMenu.x"
      :y="emptyCtxMenu.y"
      aria-label="Outline actions"
      min-width="min-w-36"
      @close="emptyCtxMenu = null"
    >
      <UiMenuItem
        :icon="ClipboardPaste"
        shortcut="Ctrl+V"
        :disabled="!store.hasClipboard()"
        @click="onEmptyPaste"
      >
        Paste
      </UiMenuItem>
    </BaseContextMenu>

    <!-- Node history -->
    <NodeHistory v-if="historyNodeId" :node-id="historyNodeId" @close="historyNodeId = null" />

    <!-- File drop overlay -->
    <div
      v-if="fileDragOver"
      class="absolute inset-0 bg-(--accent-500)/10 border-2 border-dashed border-(--accent-500) rounded-lg flex items-center justify-center pointer-events-none z-40"
    >
      <span class="text-(--accent-600) font-medium text-sm">Drop files to import</span>
    </div>
  </div>
</template>
