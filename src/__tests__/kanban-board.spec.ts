import { enableAutoUnmount, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import KanbanBoard from '@/components/board/KanbanBoard.vue'
import { useDocStore } from '@/stores/doc'
import { POPOVER_OFFSET } from '@/lib/constants'
import type { Node } from '@/types'

enableAutoUnmount(afterEach)
beforeEach(() => localStorage.clear())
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

describe('Kanban board selection scroll', () => {
  const scrollIntoView = vi.fn()

  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    scrollIntoView.mockClear()
  })

  function mountBoard() {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    Element.prototype.scrollIntoView = scrollIntoView
    const pinia = createPinia()
    const store = useDocStore(pinia)
    store.rootId = 'root'
    store.nodes = new Map(
      [makeNode('root', null), makeNode('a', 'root'), makeNode('b', 'root')].map((n) => [n.id, n]),
    )
    const board = mount(KanbanBoard, { global: { plugins: [pinia] } })
    return { store, board }
  }

  it('scrolls the selected card into view on both axes', async () => {
    const { store, board } = mountBoard()

    store.selectNode('b')
    await nextTick()
    await nextTick()

    expect(scrollIntoView).toHaveBeenCalledTimes(1)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(scrollIntoView.mock.contexts[0]).toBe(board.get('[data-card-id="b"]').element)
  })

  it('does nothing when the selected node has no card', async () => {
    const { store } = mountBoard()

    store.selectNode('root')
    await nextTick()
    await nextTick()
    store.clearSelection()
    await nextTick()
    await nextTick()

    expect(scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('Kanban board card actions overlay', () => {
  function mountBoard(nodes: Node[]) {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const pinia = createPinia()
    const store = useDocStore(pinia)
    store.rootId = 'root'
    store.nodes = new Map([makeNode('root', null), ...nodes].map((n) => [n.id, n]))
    return { store, board: mount(KanbanBoard, { global: { plugins: [pinia] } }) }
  }

  function actions(board: ReturnType<typeof mountBoard>['board'], id: string) {
    return board.get(`[data-card-id="${id}"] [data-card-actions]`)
  }

  it('puts the date and tag buttons in one overlay on every card', () => {
    const { board } = mountBoard([
      makeNode('plain', 'root'),
      makeNode('tagged', 'root', { tags: ['x'], dueDate: Date.now() + 86_400_000 * 30 }),
    ])

    for (const id of ['plain', 'tagged']) {
      const overlay = actions(board, id)
      expect(overlay.findAll('button')).toHaveLength(2)
    }
    expect(actions(board, 'plain').find('button[title="Set due date"]').exists()).toBe(true)
    expect(actions(board, 'plain').find('button[title="Add tag"]').exists()).toBe(true)
    expect(actions(board, 'tagged').find('button[title="Change due date"]').exists()).toBe(true)
    expect(actions(board, 'tagged').find('button[title="Edit tags"]').exists()).toBe(true)
  })

  it('leaves no action row inside the card body', () => {
    const { board } = mountBoard([makeNode('plain', 'root')])

    const card = board.get('[data-card-id="plain"]')
    const outside = card.findAll('button').filter((b) => !b.element.closest('[data-card-actions]'))
    expect(outside).toHaveLength(0)
  })

  it('hides the tag button when board tags are off', async () => {
    const { board } = mountBoard([makeNode('plain', 'root')])
    const { useSettingsStore } = await import('@/stores/settings')
    useSettingsStore().setShowBoardTags(false)
    await nextTick()

    expect(actions(board, 'plain').findAll('button')).toHaveLength(1)
  })
})

describe('Kanban board card titles', () => {
  async function mountBoard(text = 'A long title') {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const pinia = createPinia()
    const store = useDocStore(pinia)
    store.rootId = 'root'
    store.nodes = new Map(
      [makeNode('root', null), makeNode('a', 'root', { text })].map((n) => [n.id, n]),
    )
    const board = mount(KanbanBoard, { global: { plugins: [pinia] } })
    const { useSettingsStore } = await import('@/stores/settings')
    return { store, board, settings: useSettingsStore() }
  }

  const title = (board: Awaited<ReturnType<typeof mountBoard>>['board']) =>
    board.get('[data-card-id="a"] [data-card-title]')

  it('wraps the title and clamps it to three lines by default', async () => {
    const { board } = await mountBoard()

    expect(title(board).classes()).toContain('line-clamp-3')
    expect(title(board).classes()).not.toContain('whitespace-nowrap')
  })

  it.each([1, 2, 3] as const)('clamps to %i line(s) when the setting says so', async (lines) => {
    const { board, settings } = await mountBoard()

    settings.setBoardTitleLines(lines)
    await nextTick()

    expect(title(board).classes()).toContain(`line-clamp-${lines}`)
  })

  it('edits the title in a wrapping textarea and commits on Enter', async () => {
    const { board, store } = await mountBoard()

    await board.get('[data-card-id="a"]').trigger('dblclick')
    await nextTick()
    const field = board.get('[data-card-id="a"] textarea')
    expect(board.find('[data-card-id="a"] input').exists()).toBe(false)

    await field.setValue('first\nsecond')
    store.flushTextDebounce()
    expect(store.nodes.get('a')!.text).toBe('first second')

    await field.trigger('keydown', { key: 'Enter' })
    expect(board.find('[data-card-id="a"] textarea').exists()).toBe(false)
  })

  it('keeps the body of an item when its title is edited', async () => {
    const { board, store } = await mountBoard('Title\nbody line')

    await board.get('[data-card-id="a"]').trigger('dblclick')
    await nextTick()
    await board.get('[data-card-id="a"] textarea').setValue('New title')
    store.flushTextDebounce()

    expect(store.nodes.get('a')!.text).toBe('New title\nbody line')
  })
})

describe('Kanban board tag picker position', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('sits just below the card as it is after the picker opens, not as it was on click', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const pinia = createPinia()
    const store = useDocStore(pinia)
    store.rootId = 'root'
    store.nodes = new Map(
      [makeNode('root', null), makeNode('a', 'root', { tags: ['question'] })].map((n) => [n.id, n]),
    )
    const board = mount(KanbanBoard, { global: { plugins: [pinia] }, attachTo: document.body })
    const card = board.get('[data-card-id="a"]').element
    // The card shrinks once the tag chips give way to the picker
    card.getBoundingClientRect = () => {
      const open = document.querySelector('[data-tag-picker]') !== null
      return { top: 200, bottom: open ? 340 : 400, left: 100, right: 400, width: 300 } as DOMRect
    }

    await board
      .get('[data-card-id="a"] [data-card-actions] button[title="Edit tags"]')
      .trigger('click')
    await nextTick()
    await nextTick()

    const picker = document.querySelector<HTMLElement>('[data-tag-picker]')!
    expect(picker.style.top).toBe(`${340 + POPOVER_OFFSET}px`)
    expect(picker.style.left).toBe('100px')
    board.unmount()
  })
})

describe('Kanban board column collapse', () => {
  function mountBoard() {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    Element.prototype.scrollIntoView = vi.fn()
    const pinia = createPinia()
    const store = useDocStore(pinia)
    store.rootId = 'root'
    store.nodes = new Map(
      [
        makeNode('root', null),
        makeNode('a', 'root'),
        makeNode('b', 'root', { status: 'done' }),
        makeNode('c', 'root', { status: 'done' }),
      ].map((n) => [n.id, n]),
    )
    const board = mount(KanbanBoard, { global: { plugins: [pinia] } })
    return { store, board }
  }

  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
  })

  it('collapses a column into a strip that keeps its drop target and count', async () => {
    const { store, board } = mountBoard()
    await board.get('button[aria-label="Collapse Done column"]').trigger('click')

    const column = board.get('[data-status-id="done"]')
    expect(column.find('[data-card-id]').exists()).toBe(false)
    const strip = column.get('button[aria-label^="Expand Done column"]')
    expect(strip.attributes('aria-label')).toBe('Expand Done column, 2 cards')
    expect(strip.attributes('aria-expanded')).toBe('false')
    expect(store.collapsedColumnIds.has('done')).toBe(true)
    // Other columns are unaffected.
    expect(board.find('[data-status-id="todo"] [data-card-id="a"]').exists()).toBe(true)
  })

  it('puts the count at the top of the strip, above the dot and label', async () => {
    const { store, board } = mountBoard()
    store.toggleColumnCollapsed('done')
    await nextTick()
    const order = (selector: string) =>
      Number(
        board
          .get(`[data-status-id="done"] ${selector}`)
          .classes()
          .find((name) => name.startsWith('sm:order-'))
          ?.slice('sm:order-'.length),
      )
    expect(order('[data-strip-count]')).toBeLessThan(order('[data-strip-dot]'))
    expect(order('[data-strip-dot]')).toBeLessThan(order('[data-strip-label]'))
    // The label must not grow, or it pushes the count down the whole column.
    expect(board.get('[data-strip-label]').classes()).not.toContain('sm:flex-1')
    expect(board.get('[data-strip-count]').text()).toBe('2')
  })

  it('expands a collapsed column when its strip is clicked', async () => {
    const { store, board } = mountBoard()
    store.toggleColumnCollapsed('done')
    await nextTick()
    await board.get('button[aria-label^="Expand Done column"]').trigger('click')
    expect(store.collapsedColumnIds.has('done')).toBe(false)
    expect(board.find('[data-status-id="done"] [data-card-id="b"]').exists()).toBe(true)
  })

  it('opens a collapsed column when one of its cards is selected', async () => {
    const { store, board } = mountBoard()
    store.toggleColumnCollapsed('done')
    await nextTick()
    store.selectNode('b')
    await nextTick()
    await nextTick()
    expect(store.collapsedColumnIds.has('done')).toBe(false)
    expect(board.find('[data-card-id="b"]').exists()).toBe(true)
  })
})
