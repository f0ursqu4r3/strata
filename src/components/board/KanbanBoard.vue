<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import { Settings2, Calendar, Tag, ChevronsLeft, ChevronsRight } from 'lucide-vue-next'
import { useDocStore } from '@/stores/doc'
import { useSettingsStore } from '@/stores/settings'
import { renderInlineMarkdown } from '@/lib/inline-markdown'
import { dueDateUrgency, formatDueDate } from '@/lib/due-date'
import { getTitle } from '@/lib/text-utils'
import { getLastAgent } from '@/lib/agent-commands'
import type { Node } from '@/types'
import ContextMenu from '../shared/ContextMenu.vue'
import ColumnContextMenu from './ColumnContextMenu.vue'
import TagPicker from '../shared/TagPicker.vue'
import DatePicker from '../shared/DatePicker.vue'
import { useBoardDrag } from '@/composables/board/useBoardDrag'
import { useBoardEditing } from '@/composables/board/useBoardEditing'
import { tagStyle } from '@/lib/tag-colors'
import { TRANSITION_STATUS_FLASH } from '@/lib/constants'

const store = useDocStore()

const lastAgentByCard = computed(() => {
  const actors = new Map<string, string>()
  for (const node of store.kanbanNodes) {
    const actor = getLastAgent(node.text)
    if (actor) actors.set(node.id, actor)
  }
  return actors
})

const cardIndents = computed(() => {
  const indents = new Map<string, string>()
  for (const column of store.kanbanColumns) {
    const depths = new Map<string, number>()
    for (const node of column.nodes) {
      const parentDepth = node.parentId ? depths.get(node.parentId) : undefined
      const depth = parentDepth === undefined ? 0 : parentDepth + 1
      depths.set(node.id, depth)
      if (depth > 0) indents.set(node.id, `${depth * 0.75}rem`)
    }
  }
  return indents
})

const flashingCards = ref(new Set<string>())
const boardRef = ref<HTMLElement | null>(null)

const TITLE_CLAMP_CLASSES = { 1: 'line-clamp-1', 2: 'line-clamp-2', 3: 'line-clamp-3' } as const
const titleClampClass = computed(() => TITLE_CLAMP_CLASSES[settings.boardTitleLines])

// Keep the selected card in view, in its column list and in the horizontal strip
watch(
  () => store.selection.current,
  async (id) => {
    if (!id) return
    // A selected card must be visible, so open its column first.
    const status = store.nodes.get(id)?.status
    if (status && store.collapsedColumnIds.has(status)) store.toggleColumnCollapsed(status)
    await nextTick()
    for (const card of boardRef.value?.querySelectorAll<HTMLElement>('[data-card-id]') ?? []) {
      if (card.dataset.cardId === id) {
        card.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        return
      }
    }
  },
)
const flashTimeouts = new Map<string, ReturnType<typeof setTimeout>>()
const prevStatuses = new Map<string, string>()

// Lightweight status snapshot — only recalculates when kanbanColumns change (shallow)
const statusSnapshot = computed(() => {
  const map = new Map<string, string>()
  for (const col of store.kanbanColumns) {
    for (const node of col.nodes) {
      map.set(node.id, node.status)
    }
  }
  return map
})

watch(statusSnapshot, (current) => {
  for (const [id, status] of current) {
    const prev = prevStatuses.get(id)
    if (prev !== undefined && prev !== status) {
      const statusDef = store.statusDefs.find((s) => s.id === status)
      if (statusDef?.final) {
        const prevTimeout = flashTimeouts.get(id)
        if (prevTimeout) clearTimeout(prevTimeout)
        const next = new Set(flashingCards.value)
        next.add(id)
        flashingCards.value = next
        flashTimeouts.set(
          id,
          setTimeout(() => {
            const updated = new Set(flashingCards.value)
            updated.delete(id)
            flashingCards.value = updated
            flashTimeouts.delete(id)
          }, TRANSITION_STATUS_FLASH + 100),
        )
      }
    }
  }
  // Clean up flash timeouts for removed nodes
  for (const id of prevStatuses.keys()) {
    if (!current.has(id) && flashTimeouts.has(id)) {
      clearTimeout(flashTimeouts.get(id))
      flashTimeouts.delete(id)
      const updated = new Set(flashingCards.value)
      if (updated.delete(id)) flashingCards.value = updated
    }
  }
  // Update prev map
  prevStatuses.clear()
  for (const [id, status] of current) {
    prevStatuses.set(id, status)
  }
})

const settings = useSettingsStore()
const emit = defineEmits<{ openStatusEditor: [] }>()

// Shared ref: drag needs to read editingCardId, editing needs to read isDragging
const editingCardId = ref<string | null>(null)

const { dragNodeId, dragOverColumn, isDragging, dropInsertIndex, onCardPointerDown, columnRefs } =
  useBoardDrag(editingCardId)

const {
  editInputRef,
  onCardClick,
  onCardDblClick,
  onCardInput,
  onCardEditBlur,
  onCardEditKeydown,
  ctxMenu,
  columnCtxMenu,
  onCardContextMenu,
  onColumnContextMenu,
  closeContextMenu,
  closeColumnContextMenu,
  editingTagsCardId,
  editingDateCardId,
  datePickerPos,
  tagPickerPos,
  onTagsClick,
  onDateClick,
} = useBoardEditing(isDragging, editingCardId)

function childCount(node: Node): number {
  return store.getChildren(node.id).length
}

function onDatePickerUpdate(nodeId: string, value: number | null) {
  store.setDueDate(nodeId, value)
  editingDateCardId.value = null
}
</script>

<template>
  <div ref="boardRef" class="flex flex-col h-full bg-(--bg-primary)">
    <!-- Kanban header with gear button -->
    <div class="flex items-center justify-end gap-1 px-3 pt-2 pb-0 shrink-0">
      <button
        type="button"
        class="p-1 rounded hover:bg-(--bg-hover) cursor-pointer"
        :class="
          settings.showBoardTags
            ? 'text-(--accent-500)'
            : 'text-(--text-faint) hover:text-(--text-tertiary)'
        "
        title="Toggle tags on cards"
        aria-label="Toggle tags on cards"
        :aria-pressed="settings.showBoardTags"
        @click="settings.setShowBoardTags(!settings.showBoardTags)"
      >
        <Tag class="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        class="p-1 rounded hover:bg-(--bg-hover) text-(--text-faint) hover:text-(--text-tertiary) cursor-pointer"
        title="Manage statuses"
        aria-label="Manage statuses"
        @click="emit('openStatusEditor')"
      >
        <Settings2 class="w-3.5 h-3.5" />
      </button>
    </div>

    <div
      class="flex-1 overflow-x-auto overflow-y-auto"
      role="region"
      aria-label="Kanban board"
      @contextmenu.prevent
    >
      <div class="flex flex-col justify-center sm:flex-row gap-3 p-3 pt-1 min-w-max min-h-full">
        <div
          v-for="col in store.kanbanColumns"
          :key="col.def.id"
          ref="columnRefs"
          :data-status-id="col.def.id"
          role="region"
          :aria-label="col.def.label + ' column'"
          class="bg-(--bg-tertiary) rounded-lg flex flex-col border-2 transition-colors"
          :class="[
            store.collapsedColumnIds.has(col.def.id)
              ? 'sm:w-11 sm:flex-none'
              : 'flex-1 min-w-0 sm:min-w-50 max-w-full sm:max-w-80',
            dragOverColumn === col.def.id &&
            dragOverColumn !== store.nodes.get(dragNodeId ?? '')?.status
              ? 'border-(--highlight-drag-border) bg-(--highlight-drag-bg)'
              : 'border-transparent',
          ]"
          @contextmenu="onColumnContextMenu($event, col.def.id)"
        >
          <!-- Collapsed column: a strip. Click to expand. Cards can still be dropped on it. -->
          <button
            v-if="store.collapsedColumnIds.has(col.def.id)"
            type="button"
            class="flex flex-1 items-center gap-2 px-3 py-2.5 sm:flex-col sm:gap-3 sm:px-0 sm:py-3 cursor-pointer rounded-md text-[13px] font-semibold text-(--text-tertiary) hover:bg-(--bg-hover)"
            :aria-label="`Expand ${col.def.label} column, ${col.nodes.length} cards`"
            aria-expanded="false"
            :title="`Expand ${col.def.label}`"
            @click="store.toggleColumnCollapsed(col.def.id)"
          >
            <!-- In the strip the count sits at the top, under the chevron, so it stays in view. -->
            <ChevronsRight
              class="w-3.5 h-3.5 shrink-0 text-(--text-faint) max-sm:rotate-90 sm:order-1"
            />
            <span
              data-strip-dot
              class="w-2.5 h-2.5 rounded-full shrink-0 sm:order-3"
              :style="{ backgroundColor: col.def.color }"
            />
            <span
              data-strip-label
              class="min-h-0 truncate sm:order-4 sm:[writing-mode:vertical-rl] sm:max-h-full sm:text-start"
            >
              {{ col.def.label }}
            </span>
            <span
              data-strip-count
              class="ml-auto sm:ml-0 sm:order-2 bg-(--bg-active) rounded-full px-2 py-px text-[11px] font-medium tabular-nums text-(--text-muted)"
            >
              {{ col.nodes.length }}
            </span>
          </button>
          <!-- Column header -->
          <div
            v-else
            class="flex items-center gap-2 px-3 pt-3 pb-0 text-[13px] font-semibold text-(--text-tertiary)"
          >
            <span
              class="w-2.5 h-2.5 rounded-full shrink-0"
              :style="{ backgroundColor: col.def.color }"
            />
            <span>{{ col.def.label }}</span>
            <span
              class="ml-auto bg-(--bg-active) rounded-full px-2 py-px text-[11px] font-medium tabular-nums text-(--text-muted)"
            >
              {{ col.nodes.length }}
            </span>
            <button
              type="button"
              class="p-0.5 -mr-1 rounded hover:bg-(--bg-hover) text-(--text-faint) hover:text-(--text-tertiary) cursor-pointer"
              :aria-label="`Collapse ${col.def.label} column`"
              aria-expanded="true"
              :title="`Collapse ${col.def.label}`"
              @click="store.toggleColumnCollapsed(col.def.id)"
            >
              <ChevronsLeft class="w-3.5 h-3.5 max-sm:rotate-90" />
            </button>
          </div>

          <!-- Cards -->
          <div
            v-if="!store.collapsedColumnIds.has(col.def.id)"
            class="flex-1 overflow-y-auto px-2 pt-2.5 pb-2 flex flex-col gap-1.5"
          >
            <TransitionGroup name="kanban-card" tag="div" class="flex flex-col gap-1.5">
              <div
                v-for="(node, nodeIdx) in col.nodes"
                :key="node.id"
                class="ms-[min(var(--card-indent,0px),25%)]"
                :style="{ '--card-indent': cardIndents.get(node.id) }"
              >
                <!-- Drop placeholder before this card -->
                <div
                  v-if="dragOverColumn === col.def.id && dropInsertIndex === nodeIdx"
                  class="border-2 border-dashed border-(--accent-400) rounded-md h-10 bg-(--accent-50) opacity-60 mb-1.5"
                />
                <div
                  :data-card-id="node.id"
                  class="group/card relative bg-(--bg-secondary) border rounded-md px-3 py-2.5 cursor-grab transition-[box-shadow,border-color,opacity] hover:border-(--border-hover) hover:shadow-sm active:cursor-grabbing select-none"
                  :class="{
                    'border-(--accent-500) shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent-500)_20%,transparent)]':
                      store.selection.current === node.id && dragNodeId !== node.id,
                    'opacity-30! border-dashed! border-(--border-secondary)! shadow-none! cursor-grabbing!':
                      dragNodeId === node.id,
                    'border-(--border-primary)':
                      store.selection.current !== node.id && dragNodeId !== node.id,
                  }"
                  :style="{
                    transition: 'background-color 300ms ease-out',
                    backgroundColor: flashingCards.has(node.id)
                      ? 'color-mix(in srgb, var(--status-done) 12%, transparent)'
                      : undefined,
                  }"
                  @pointerdown="onCardPointerDown($event, node)"
                  @click="onCardClick(node)"
                  @dblclick="onCardDblClick(node)"
                  @contextmenu="onCardContextMenu($event, node)"
                >
                  <!-- Actions overlay: floats over the card's top edge, like message reactions -->
                  <div
                    v-if="dragNodeId !== node.id && editingCardId !== node.id"
                    data-card-actions
                    class="absolute -top-2.5 right-2 z-10 flex items-center gap-0.5 rounded-md border border-(--border-primary) bg-(--bg-secondary) p-0.5 shadow-md opacity-0 transition-opacity group-hover/card:opacity-100 focus-within:opacity-100 touch-show"
                    :class="{
                      'opacity-100!':
                        editingDateCardId === node.id || editingTagsCardId === node.id,
                    }"
                    @pointerdown.stop
                    @dblclick.stop
                  >
                    <button
                      type="button"
                      class="p-1 rounded hover:bg-(--bg-hover) text-(--text-faint) hover:text-(--text-muted) cursor-pointer"
                      :title="node.dueDate ? 'Change due date' : 'Set due date'"
                      :aria-label="node.dueDate ? 'Change due date' : 'Set due date'"
                      @click.stop="onDateClick($event, node.id)"
                    >
                      <Calendar class="w-3 h-3" />
                    </button>
                    <button
                      v-if="settings.showBoardTags"
                      type="button"
                      class="p-1 rounded hover:bg-(--bg-hover) text-(--text-faint) hover:text-(--text-muted) cursor-pointer"
                      :title="node.tags?.length ? 'Edit tags' : 'Add tag'"
                      :aria-label="node.tags?.length ? 'Edit tags' : 'Add tag'"
                      @click.stop="onTagsClick($event, node.id)"
                    >
                      <Tag class="w-3 h-3" />
                    </button>
                  </div>
                  <div class="relative">
                    <!-- eslint-disable vue/no-v-html -->
                    <div
                      v-if="editingCardId !== node.id"
                      data-card-title
                      class="text-(--text-secondary) leading-snug wrap-break-word strata-text"
                      :class="titleClampClass"
                      v-html="renderInlineMarkdown(getTitle(node.text) || '(empty)')"
                    />
                    <textarea
                      v-else
                      ref="editInputRef"
                      rows="1"
                      class="m-0 block w-full resize-none overflow-hidden text-(--text-secondary) leading-snug border-none outline-none bg-(--bg-secondary) p-0 font-[inherit] strata-text focus-visible:ring-1 focus-visible:ring-(--accent-400) focus-visible:rounded"
                      :value="getTitle(node.text)"
                      @input="onCardInput($event, node)"
                      @blur="onCardEditBlur"
                      @keydown="onCardEditKeydown"
                      spellcheck="false"
                    />
                  </div>
                  <div class="flex gap-2 mt-1 text-[11px] text-(--text-faint)">
                    <span
                      v-if="store.breadcrumb(node.id)"
                      class="overflow-hidden text-ellipsis whitespace-nowrap"
                    >
                      {{ store.breadcrumb(node.id) }}
                    </span>
                    <span v-if="childCount(node) > 0"> {{ childCount(node) }} children </span>
                    <span
                      v-if="lastAgentByCard.has(node.id)"
                      class="truncate"
                      :title="`Last agent update: ${lastAgentByCard.get(node.id)}`"
                    >
                      {{ lastAgentByCard.get(node.id) }}
                    </span>
                  </div>
                  <!-- Due date -->
                  <div class="relative mt-1" v-if="node.dueDate || editingDateCardId === node.id">
                    <button
                      v-if="node.dueDate && editingDateCardId !== node.id"
                      type="button"
                      class="strata-due cursor-pointer hover:opacity-80"
                      :class="{
                        'strata-due--overdue': dueDateUrgency(node.dueDate) === 'overdue',
                        'strata-due--today': dueDateUrgency(node.dueDate) === 'today',
                        'strata-due--soon': dueDateUrgency(node.dueDate) === 'soon',
                      }"
                      :aria-label="'Due date: ' + formatDueDate(node.dueDate)"
                      @click="onDateClick($event, node.id)"
                    >
                      <Calendar class="w-2.5 h-2.5" />
                      {{ formatDueDate(node.dueDate) }}
                    </button>
                    <Teleport to="body">
                      <div
                        v-if="editingDateCardId === node.id"
                        data-date-picker
                        class="fixed z-50"
                        :style="datePickerPos"
                      >
                        <DatePicker
                          :model-value="node.dueDate ?? null"
                          @update:model-value="onDatePickerUpdate(node.id, $event)"
                        />
                      </div>
                    </Teleport>
                  </div>

                  <!-- Tags -->
                  <div
                    v-if="
                      settings.showBoardTags &&
                      (node.tags?.length > 0 || editingTagsCardId === node.id)
                    "
                    class="relative mt-1.5"
                  >
                    <div
                      v-if="editingTagsCardId !== node.id"
                      class="flex flex-wrap gap-1 cursor-pointer"
                      role="button"
                      tabindex="0"
                      aria-label="Edit tags"
                      @click="onTagsClick($event, node.id)"
                      @keydown.enter.stop="onTagsClick($event, node.id)"
                    >
                      <span
                        v-for="tag in node.tags?.slice(0, 3)"
                        :key="tag"
                        class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
                        :class="
                          tagStyle(tag, store.tagColors, settings.dark) ? '' : 'strata-tag-default'
                        "
                        :style="tagStyle(tag, store.tagColors, settings.dark) ?? {}"
                      >
                        {{ tag }}
                      </span>
                      <span
                        v-if="(node.tags?.length ?? 0) > 3"
                        class="text-[10px] text-(--text-faint)"
                      >
                        +{{ node.tags!.length - 3 }}
                      </span>
                    </div>
                    <Teleport to="body">
                      <div
                        v-if="editingTagsCardId === node.id"
                        data-tag-picker
                        class="strata-popup fixed z-50 p-2"
                        :style="tagPickerPos"
                      >
                        <TagPicker :node-id="node.id" :tags="node.tags ?? []" />
                      </div>
                    </Teleport>
                  </div>
                </div>
              </div>
            </TransitionGroup>

            <!-- Drop placeholder at end of column -->
            <div
              v-if="dragOverColumn === col.def.id && dropInsertIndex === col.nodes.length"
              class="border-2 border-dashed border-(--accent-400) rounded-md h-10 bg-(--accent-50) opacity-60"
            />

            <!-- Empty column state -->
            <div
              v-if="
                col.nodes.length === 0 &&
                !(dragNodeId && dragOverColumn === col.def.id && dropInsertIndex === 0)
              "
              class="text-center text-(--text-faint) text-xs py-5 rounded-md border border-dashed border-(--border-primary)"
            >
              Drag a card here
            </div>
          </div>
        </div>
      </div>
      <!-- Card context menu -->
      <ContextMenu
        v-if="ctxMenu"
        :node-id="ctxMenu.nodeId"
        :x="ctxMenu.x"
        :y="ctxMenu.y"
        @close="closeContextMenu"
      />
      <!-- Column context menu -->
      <ColumnContextMenu
        v-if="columnCtxMenu"
        :status-id="columnCtxMenu.statusId"
        :x="columnCtxMenu.x"
        :y="columnCtxMenu.y"
        @close="closeColumnContextMenu"
        @open-status-editor="emit('openStatusEditor')"
      />
    </div>
  </div>
</template>
