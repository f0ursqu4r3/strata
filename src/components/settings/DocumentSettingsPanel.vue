<script setup lang="ts">
import { ref, computed } from 'vue'
import { OVERLAY_Z_INDEX } from '@/lib/constants'
import { Copy, Settings2 } from 'lucide-vue-next'
import { useSettingsStore } from '@/stores/settings'
import { useDocStore } from '@/stores/doc'
import { UiButton, UiModal } from '@/components/ui'
import { TAG_COLOR_PRESETS, TAG_COLOR_KEYS, tagStyle } from '@/lib/tag-colors'
import { useClickOutside } from '@/composables/useClickOutside'
import { useDropdownPosition } from '@/composables/useDropdownPosition'
import { isTauri } from '@/lib/platform'

const emit = defineEmits<{ close: []; openStatusEditor: [] }>()
const settings = useSettingsStore()
const store = useDocStore()
const copiedId = ref('')
const copyMessage = ref('')
const copyingId = ref(false)
const colorPickerTag = ref<string | null>(null)
const colorPickerRef = ref<HTMLElement | null>(null)
const { style: colorPickerPos, update: updateColorPickerPos } = useDropdownPosition({
  dropHeight: 40,
  dropWidth: 220,
})
const colorPickerStyle = computed(() => ({
  position: 'fixed' as const,
  ...colorPickerPos.value,
  zIndex: OVERLAY_Z_INDEX,
}))

useClickOutside(colorPickerRef, () => {
  colorPickerTag.value = null
})

function toggleColorPicker(tag: string, e: MouseEvent) {
  if (colorPickerTag.value === tag) {
    colorPickerTag.value = null
    return
  }
  const btn = e.currentTarget as HTMLElement
  updateColorPickerPos(btn)
  colorPickerTag.value = tag
}

function pickColor(tag: string, colorKey: string | null) {
  store.setTagColor(tag, colorKey)
  colorPickerTag.value = null
}

async function copyDocumentId() {
  copyingId.value = true
  copyMessage.value = ''
  const id = store.ensureDocumentId()
  try {
    const item = new ClipboardItem({
      'text/plain': id.then((value) => new Blob([value], { type: 'text/plain' })),
    })
    await navigator.clipboard.write([item])
    copyMessage.value = 'Document ID copied.'
  } catch {
    copyMessage.value = 'Select the document ID to copy it.'
  }
  try {
    copiedId.value = await id
  } catch {
    copiedId.value = ''
    copyMessage.value = 'Could not save the document ID.'
  } finally {
    copyingId.value = false
  }
}
</script>

<template>
  <UiModal title="Document Settings" max-width="md" @close="emit('close')">
    <div class="p-5 space-y-6">
      <section aria-labelledby="doc-statuses-title">
        <div class="flex items-center justify-between gap-4">
          <h3
            id="doc-statuses-title"
            class="text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
          >
            Statuses
          </h3>
          <UiButton @click="emit('openStatusEditor')">
            <Settings2 class="size-3.5" />
            Manage
          </UiButton>
        </div>
      </section>

      <section aria-labelledby="doc-tags-title">
        <h3
          id="doc-tags-title"
          class="mb-3 text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
        >
          Tags
        </h3>
        <div v-if="store.allTags.length > 0" class="space-y-2">
          <div class="flex flex-wrap gap-2">
            <button
              v-for="tag in store.allTags"
              :key="tag"
              type="button"
              class="inline-flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-xs font-medium transition-colors"
              :class="
                tagStyle(tag, store.tagColors, settings.dark)
                  ? 'border-transparent'
                  : 'border-transparent bg-(--accent-100) text-(--accent-700)'
              "
              :style="tagStyle(tag, store.tagColors, settings.dark) ?? {}"
              @click="toggleColorPicker(tag, $event)"
            >
              <span class="size-2.5 rounded-full border border-current opacity-60" />
              {{ tag }}
            </button>
          </div>
          <p class="text-xs text-(--text-faint)">Click a tag to change its color.</p>
        </div>
        <p v-else class="text-xs text-(--text-faint)">
          No tags yet. Add tags to nodes to manage them here.
        </p>
      </section>

      <section
        v-if="isTauri() && store.canShareDocument"
        aria-labelledby="doc-id-title"
        class="space-y-2"
      >
        <div class="flex items-center justify-between gap-4">
          <h3
            id="doc-id-title"
            class="text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
          >
            Document ID
          </h3>
          <UiButton :disabled="copyingId" @click="copyDocumentId">
            <Copy class="size-3.5" />
            Copy
          </UiButton>
        </div>
        <input
          v-if="copiedId"
          :value="copiedId"
          aria-label="Document ID"
          class="w-full rounded border border-(--border-primary) bg-(--bg-primary) px-2 py-1 font-mono text-xs text-(--text-primary)"
          readonly
          @focus="($event.target as HTMLInputElement).select()"
        />
        <p v-if="copyMessage" class="text-xs text-(--text-faint)" role="status">
          {{ copyMessage }}
        </p>
      </section>
    </div>
  </UiModal>

  <!-- Teleported color picker popover -->
  <Teleport to="body">
    <div
      v-if="colorPickerTag"
      ref="colorPickerRef"
      class="strata-popup p-2"
      :style="colorPickerStyle"
    >
      <div class="flex gap-1">
        <button
          type="button"
          class="w-5 h-5 rounded-full border-2 cursor-pointer bg-(--accent-100)"
          :class="
            !store.tagColors[colorPickerTag]
              ? 'border-(--accent-500)'
              : 'border-transparent hover:border-(--border-hover)'
          "
          title="Default"
          @click="pickColor(colorPickerTag!, null)"
        />
        <button
          type="button"
          v-for="key in TAG_COLOR_KEYS"
          :key="key"
          class="w-5 h-5 rounded-full border-2 cursor-pointer"
          :class="
            store.tagColors[colorPickerTag!] === key
              ? 'border-(--text-primary)'
              : 'border-transparent hover:border-(--border-hover)'
          "
          :style="{
            backgroundColor: settings.dark
              ? TAG_COLOR_PRESETS[key]!.darkBg
              : TAG_COLOR_PRESETS[key]!.lightBg,
          }"
          :title="TAG_COLOR_PRESETS[key]!.label"
          @click="pickColor(colorPickerTag!, key)"
        />
      </div>
    </div>
  </Teleport>
</template>
