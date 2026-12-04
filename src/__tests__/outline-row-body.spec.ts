import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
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
import OutlineRow from '@/components/outline/OutlineRow.vue'

function makeNode(overrides: Partial<Node>): Node {
  return {
    id: 'a',
    parentId: 'root',
    pos: 'n',
    text: 'Title\nthe body',
    collapsed: false,
    status: 'todo',
    deleted: false,
    tags: [],
    ...overrides,
  }
}

function mountRow(node: Node): { wrapper: VueWrapper; store: ReturnType<typeof useDocStore> } {
  const store = useDocStore()
  store.rootId = 'root'
  store.nodes = new Map<string, Node>([
    ['root', makeNode({ id: 'root', parentId: null, text: 'Root' })],
    [node.id, node],
  ])
  const wrapper = mount(OutlineRow, { props: { node, depth: 0 } })
  return { wrapper, store }
}

describe('OutlineRow body toggle', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the body by default', () => {
    const { wrapper } = mountRow(makeNode({}))
    expect(wrapper.find('[data-body-display]').text()).toContain('the body')
  })

  it('hides the body and shows a marker after toggling', async () => {
    const { wrapper, store } = mountRow(makeNode({}))

    store.toggleBody('a')
    await nextTick()

    expect(wrapper.find('[data-body-display]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Title')
    expect(wrapper.find('button[aria-label="Show body"]').exists()).toBe(true)
  })

  it('shows the body again when the marker is clicked, without starting an edit', async () => {
    const { wrapper, store } = mountRow(makeNode({}))
    store.toggleBody('a')
    await nextTick()

    await wrapper.get('button[aria-label="Show body"]').trigger('click')

    expect(store.isBodyHidden('a')).toBe(false)
    expect(store.editing.id).toBeNull()
    expect(wrapper.find('[data-body-display]').exists()).toBe(true)
  })

  it('shows the body textarea while editing, even when the body is hidden', async () => {
    const { wrapper, store } = mountRow(makeNode({}))
    store.toggleBody('a')
    store.startEditing('a', 'click')
    await nextTick()
    await nextTick()

    expect(wrapper.find('textarea').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="Show body"]').exists()).toBe(false)
  })

  it('has no marker and no toggle for an item without a body', () => {
    const { wrapper } = mountRow(makeNode({ text: 'Title only' }))
    expect(wrapper.find('button[aria-label="Show body"]').exists()).toBe(false)
    expect(wrapper.find('button[title="Hide body"]').exists()).toBe(false)
  })

  it('has a hover toggle that hides the body', async () => {
    const { wrapper, store } = mountRow(makeNode({}))

    await wrapper.get('button[title="Hide body"]').trigger('click')

    expect(store.isBodyHidden('a')).toBe(true)
  })
})
