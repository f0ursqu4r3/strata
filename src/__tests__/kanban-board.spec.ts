import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import KanbanBoard from '@/components/board/KanbanBoard.vue'
import { useDocStore } from '@/stores/doc'
import type { Node } from '@/types'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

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

describe('Kanban board card indentation', () => {
  it('indents each level under its visible parent in the same column', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const pinia = createPinia()
    const store = useDocStore(pinia)
    const parent = makeNode('parent', 'root')
    const nodes = [
      makeNode('root', null),
      parent,
      makeNode('child', 'parent', { tags: ['keep'] }),
      makeNode('grandchild', 'child', { tags: ['keep'] }),
      makeNode('other-column', 'parent', { status: 'in_progress' }),
    ]
    store.rootId = 'root'
    store.nodes = new Map(nodes.map((node) => [node.id, node]))

    const board = mount(KanbanBoard, { global: { plugins: [pinia] } })
    const indent = (id: string) =>
      board
        .get(`[data-card-id="${id}"]`)
        .element.parentElement!.style.getPropertyValue('--card-indent')

    expect(indent('parent')).toBe('')
    expect(indent('child')).toBe('0.75rem')
    expect(indent('grandchild')).toBe('1.5rem')
    expect(indent('other-column')).toBe('')

    store.nodes = new Map(store.nodes).set('parent', { ...parent, status: 'in_progress' })
    await nextTick()
    expect(indent('child')).toBe('')
    expect(indent('grandchild')).toBe('0.75rem')
    expect(indent('other-column')).toBe('0.75rem')

    store.nodes = new Map(store.nodes).set('parent', parent)
    store.filters.tag = 'keep'
    await nextTick()
    expect(board.find('[data-card-id="parent"]').exists()).toBe(false)
    expect(indent('child')).toBe('')
    expect(indent('grandchild')).toBe('0.75rem')
  })
})
