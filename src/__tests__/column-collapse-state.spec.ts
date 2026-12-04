// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadViewState } from '@/lib/view-state'
import { useDocStore } from '@/stores/doc'
import { useSettingsStore } from '@/stores/settings'

const files = vi.hoisted(() => new Map<string, string>())
const fixture = '---\ndoc-type: strata\n---\n\n- [ ] One\n'

vi.mock('@/lib/platform', async (original) => ({
  ...(await original<typeof import('@/lib/platform')>()),
  isFileSystemMode: () => true,
}))
vi.mock('@/lib/fs', () => ({
  readFile: async (path: string) => files.get(path) ?? '',
  writeFile: async (path: string, text: string) => {
    files.set(path, text)
  },
}))

describe('collapsed board columns', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    setActivePinia(createPinia())
    localStorage.clear()
    files.clear()
    files.set('/workspace/A.md', fixture)
    files.set('/workspace/B.md', fixture)
    useSettingsStore().setWorkspacePath('/workspace')
  })

  it('toggles a column and saves it with the document view state', async () => {
    const store = useDocStore()
    await store.loadDocument('A.md')
    expect(store.collapsedColumnIds.size).toBe(0)
    store.toggleColumnCollapsed('done')
    expect([...store.collapsedColumnIds]).toEqual(['done'])
    expect(loadViewState('A.md')!.collapsedColumns).toEqual(['done'])
    store.toggleColumnCollapsed('done')
    expect(store.collapsedColumnIds.size).toBe(0)
    expect(loadViewState('A.md')!.collapsedColumns).toEqual([])
  })

  it('keeps collapsed columns per document across switches', async () => {
    const store = useDocStore()
    await store.loadDocument('A.md')
    store.toggleColumnCollapsed('blocked')
    await store.loadDocument('B.md')
    expect(store.collapsedColumnIds.size).toBe(0)
    store.toggleColumnCollapsed('done')
    await store.loadDocument('A.md')
    expect([...store.collapsedColumnIds]).toEqual(['blocked'])
    await store.loadDocument('B.md')
    expect([...store.collapsedColumnIds]).toEqual(['done'])
  })

  it('does not save a status that the document no longer has', async () => {
    const store = useDocStore()
    await store.loadDocument('A.md')
    store.toggleColumnCollapsed('gone')
    store.toggleColumnCollapsed('done')
    expect(loadViewState('A.md')!.collapsedColumns).toEqual(['done'])
  })
})
