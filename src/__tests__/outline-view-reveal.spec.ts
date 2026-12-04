import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount, enableAutoUnmount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import type { Node } from '@/types'

vi.mock('@/stores/doc-sync', () => ({
  useDocSync: () => ({
    getFilePath: vi.fn(async () => null),
    saveToFile: vi.fn(async () => {}),
    scheduleFileSave: vi.fn(),
    scheduleIndexUpdate: vi.fn(),
    hasUnsavedChanges: vi.fn(() => false),
    recentlyWritten: vi.fn(() => false),
    flushPendingSave: vi.fn(async () => {}),
  }),
}))

vi.mock('@/lib/idb', () => ({
  saveOp: vi.fn(async () => {}),
  saveOps: vi.fn(async () => {}),
  saveSnapshot: vi.fn(async () => {}),
  flushOpBuffer: vi.fn(async () => {}),
}))

import { useDocStore } from '@/stores/doc'
import { useSettingsStore } from '@/stores/settings'
import OutlineView from '@/components/outline/OutlineView.vue'

enableAutoUnmount(afterEach)

function makeNode(id: string, parentId: string | null, overrides: Partial<Node> = {}): Node {
  return {
    id,
    parentId,
    pos: id,
    text: id,
    collapsed: false,
    status: 'todo',
    deleted: false,
    tags: [],
    ...overrides,
  }
}

async function setup() {
  const store = useDocStore()
  const settings = useSettingsStore()
  store.rootId = 'root'
  store.nodes = new Map<string, Node>([
    ['root', makeNode('root', null)],
    ['p', makeNode('p', 'root', { collapsed: true, pos: 'a' })],
    ['c', makeNode('c', 'p')],
    ['other', makeNode('other', 'root', { pos: 'b' })],
  ])
  const scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  mount(OutlineView)
  await nextTick()
  return { store, settings, scrollIntoView }
}

async function settle() {
  for (let i = 0; i < 4; i++) await nextTick()
}

function scrolledRowIndexes(scrollIntoView: ReturnType<typeof vi.fn>): string[] {
  return scrollIntoView.mock.contexts.map((el) => (el as HTMLElement).dataset.rowIdx ?? '')
}

describe('OutlineView reveal of a hidden selection', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('nearest-parent mode scrolls to the collapsed parent and leaves it collapsed', async () => {
    const { store, scrollIntoView } = await setup()

    store.selectNode('c')
    await settle()

    expect(store.nodes.get('p')!.collapsed).toBe(true)
    expect(scrolledRowIndexes(scrollIntoView)).toEqual(['0'])
  })

  it('expand mode expands the parent and scrolls to the item', async () => {
    const { store, settings, scrollIntoView } = await setup()
    settings.setOutlineRevealMode('expand')

    store.selectNode('c')
    await settle()

    expect(store.nodes.get('p')!.collapsed).toBe(false)
    expect(scrolledRowIndexes(scrollIntoView)).toEqual(['1'])
  })

  it('does not touch collapse state when the item already has a row', async () => {
    const { store, settings, scrollIntoView } = await setup()
    settings.setOutlineRevealMode('expand')

    store.selectNode('other')
    await settle()

    expect(store.nodes.get('p')!.collapsed).toBe(true)
    expect(scrolledRowIndexes(scrollIntoView)).toEqual(['1'])
  })

  it('does nothing for an item outside the zoomed subtree', async () => {
    const { store, settings, scrollIntoView } = await setup()
    settings.setOutlineRevealMode('expand')
    store.zoomIn('other')
    await settle()
    scrollIntoView.mockClear()

    store.selectNode('c')
    await settle()

    expect(store.nodes.get('p')!.collapsed).toBe(true)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not expand or scroll when a filter hides the item', async () => {
    const { store, settings, scrollIntoView } = await setup()
    settings.setOutlineRevealMode('expand')
    store.filters.search = 'other'
    await settle()
    scrollIntoView.mockClear()

    store.selectNode('c')
    await settle()

    expect(store.nodes.get('p')!.collapsed).toBe(true)
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not clear the redo history when expand mode reveals the item', async () => {
    const { store, settings } = await setup()
    settings.setOutlineRevealMode('expand')
    store.setStatus('other', 'done')
    store.undo()
    expect(store.nodes.get('other')!.status).toBe('todo')

    store.selectNode('c')
    await settle()
    store.redo()

    expect(store.nodes.get('other')!.status).toBe('done')
  })
})
