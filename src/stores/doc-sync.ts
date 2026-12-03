import { type Ref, type ShallowRef } from 'vue'
import type { Node, StatusDef } from '@/types'
import { FILE_SAVE_DELAY, WRITE_COOLDOWN, INDEX_UPDATE_DELAY } from '@/lib/constants'
import { updateIndexForDoc } from '@/lib/search-index'
import { isFileSystemMode, isSingleFileMode } from '@/lib/platform'
import { serializeToMarkdown } from '@/lib/markdown-serialize'
import { useSettingsStore } from '@/stores/settings'

interface DocSyncDeps {
  nodes: ShallowRef<Map<string, Node>>
  rootId: Ref<string>
  statusConfig: Ref<StatusDef[]>
  tagColors: Ref<Record<string, string>>
  currentDocId: Ref<string>
  documentId: Ref<string | null>
  flushTextDebounce: () => void
}

export function useDocSync(deps: DocSyncDeps) {
  let _fileSaveTimer: ReturnType<typeof setTimeout> | null = null
  let _lastWriteAt = 0
  let _indexTimer: ReturnType<typeof setTimeout> | null = null
  let pendingWrite: Promise<void> | null = null

  function scheduleIndexUpdate() {
    if (_indexTimer) clearTimeout(_indexTimer)
    _indexTimer = setTimeout(() => {
      _indexTimer = null
      if (deps.currentDocId.value) {
        updateIndexForDoc(deps.currentDocId.value, deps.nodes.value)
      }
    }, INDEX_UPDATE_DELAY)
  }

  function scheduleFileSave() {
    if (!isFileSystemMode() || deps.currentDocId.value === '__inbox__') return
    if (_fileSaveTimer) clearTimeout(_fileSaveTimer)
    _fileSaveTimer = setTimeout(() => {
      _fileSaveTimer = null
      saveToFile().catch((error) => console.error('[strata] Could not save document:', error))
    }, FILE_SAVE_DELAY)
  }

  function hasUnsavedChanges(): boolean {
    return _fileSaveTimer !== null || pendingWrite !== null
  }

  function recentlyWritten(): boolean {
    return Date.now() - _lastWriteAt < WRITE_COOLDOWN
  }

  function getFilePath(): string | null {
    const settings = useSettingsStore()
    if (isSingleFileMode()) {
      return settings.singleFilePath || null
    }
    if (!settings.workspacePath || !deps.currentDocId.value) return null
    return `${settings.workspacePath}/${deps.currentDocId.value}`
  }

  async function saveToFile() {
    if (!isFileSystemMode() || !deps.currentDocId.value || deps.currentDocId.value === '__inbox__')
      return
    deps.flushTextDebounce()
    const filePath = getFilePath()
    if (!filePath) return
    if (_fileSaveTimer) {
      clearTimeout(_fileSaveTimer)
      _fileSaveTimer = null
    }
    const content = serializeToMarkdown({
      nodes: deps.nodes.value,
      rootId: deps.rootId.value,
      statusConfig: deps.statusConfig.value,
      tagColors: deps.tagColors.value,
      includeTaskIds: true,
      documentId: deps.documentId.value,
    })
    const write = (pendingWrite?.catch(() => {}) ?? Promise.resolve()).then(async () => {
      const { writeFile } = await import('@/lib/fs')
      await writeFile(filePath, content)
      _lastWriteAt = Date.now()
    })
    pendingWrite = write
    try {
      await write
    } finally {
      if (pendingWrite === write) pendingWrite = null
    }
  }

  /** Cancel any pending debounced save and write immediately. */
  async function flushPendingSave() {
    if (_fileSaveTimer) {
      await saveToFile()
    } else {
      await pendingWrite
    }
  }

  return {
    getFilePath,
    saveToFile,
    scheduleFileSave,
    scheduleIndexUpdate,
    hasUnsavedChanges,
    recentlyWritten,
    flushPendingSave,
  }
}
