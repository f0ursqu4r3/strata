<script setup lang="ts">
import { useSettingsStore, type BoardTitleLines, type OutlineRevealMode } from '@/stores/settings'
import { themeRegistry } from '@/data/theme-registry'
import { UiModal, UiToggle } from '@/components/ui'
import { isAgentBridgeWindow } from '@/composables/useAgentBridge'
import McpSettings from './McpSettings.vue'

const emit = defineEmits<{ close: [] }>()
const settings = useSettingsStore()
</script>

<template>
  <UiModal title="Settings" max-width="md" @close="emit('close')">
    <div class="p-5 space-y-6">
      <section aria-labelledby="settings-theme-title">
        <h3
          id="settings-theme-title"
          class="mb-3 text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
        >
          Theme
        </h3>
        <div class="grid grid-cols-3 gap-2">
          <button
            type="button"
            v-for="t in themeRegistry"
            :key="t.key"
            class="flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-2 transition-colors"
            :class="
              settings.theme === t.key
                ? 'border-(--accent-500) ring-1 ring-(--accent-500)'
                : 'border-(--border-primary) hover:border-(--border-hover)'
            "
            :aria-pressed="settings.theme === t.key"
            @click="settings.setTheme(t.key)"
          >
            <div
              class="flex h-8 w-full items-center gap-1 rounded px-1.5"
              :style="{ backgroundColor: t.preview.bg }"
            >
              <div class="h-1.5 w-6 rounded-full" :style="{ backgroundColor: t.preview.fg }" />
              <div class="h-1.5 w-4 rounded-full" :style="{ backgroundColor: t.preview.accent }" />
            </div>
            <span class="text-xs font-medium text-(--text-tertiary)">{{ t.label }}</span>
          </button>
        </div>
      </section>

      <section aria-labelledby="settings-editor-title" class="space-y-4">
        <h3
          id="settings-editor-title"
          class="text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
        >
          Editor
        </h3>

        <div class="flex items-center justify-between gap-4">
          <label for="settings-font-size" class="min-w-0">
            <span class="block text-sm text-(--text-secondary)">Font size</span>
            <span class="block text-xs text-(--text-faint)">Outline rows and kanban cards</span>
          </label>
          <div class="flex shrink-0 items-center gap-3">
            <input
              id="settings-font-size"
              type="range"
              :min="11"
              :max="20"
              :value="settings.fontSize"
              class="w-32"
              style="accent-color: var(--accent-500)"
              @input="settings.setFontSize(Number(($event.target as HTMLInputElement).value))"
            />
            <span class="w-5 text-right font-mono text-sm text-(--text-tertiary)">
              {{ settings.fontSize }}
            </span>
          </div>
        </div>

        <label class="flex cursor-pointer items-center justify-between gap-4">
          <span class="min-w-0">
            <span class="block text-sm text-(--text-secondary)">Vim keyboard mode</span>
            <span class="block text-xs text-(--text-faint)">
              j/k move, i edit, dd delete, o add sibling
            </span>
          </span>
          <UiToggle
            :model-value="settings.vimMode"
            @update:model-value="settings.setVimMode($event)"
          />
        </label>

        <div class="flex items-center justify-between gap-4">
          <label for="settings-reveal-mode" class="min-w-0">
            <span class="block text-sm text-(--text-secondary)">Board selection in outline</span>
            <span class="block text-xs text-(--text-faint)">
              When the selected item is inside a collapsed parent
            </span>
          </label>
          <select
            id="settings-reveal-mode"
            class="w-56 shrink-0 rounded border border-(--border-primary) bg-(--bg-secondary) px-2 py-1 text-sm text-(--text-secondary)"
            :value="settings.outlineRevealMode"
            @change="
              settings.setOutlineRevealMode(
                ($event.target as HTMLSelectElement).value as OutlineRevealMode,
              )
            "
          >
            <option value="nearest-parent">Scroll to nearest visible parent</option>
            <option value="expand">Expand and scroll into view</option>
          </select>
        </div>

        <div class="flex items-center justify-between gap-4">
          <label for="settings-board-title-lines" class="min-w-0">
            <span class="block text-sm text-(--text-secondary)">Board card title lines</span>
            <span class="block text-xs text-(--text-faint)">
              Longer titles wrap, then truncate
            </span>
          </label>
          <select
            id="settings-board-title-lines"
            class="w-56 shrink-0 rounded border border-(--border-primary) bg-(--bg-secondary) px-2 py-1 text-sm text-(--text-secondary)"
            :value="settings.boardTitleLines"
            @change="
              settings.setBoardTitleLines(
                Number(($event.target as HTMLSelectElement).value) as BoardTitleLines,
              )
            "
          >
            <option :value="1">1 line</option>
            <option :value="2">2 lines</option>
            <option :value="3">3 lines</option>
          </select>
        </div>

        <label class="flex cursor-pointer items-center justify-between gap-4">
          <span class="text-sm text-(--text-secondary)">Show tags on rows</span>
          <UiToggle
            :model-value="settings.showTags"
            @update:model-value="settings.setShowTags($event)"
          />
        </label>
      </section>

      <McpSettings v-if="isAgentBridgeWindow()" />
    </div>
  </UiModal>
</template>
