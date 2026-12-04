import { describe, it, expect } from 'vitest'
import { resolveRevealTarget } from '@/lib/outline-reveal'
import type { Node } from '@/types'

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

function mapOf(...nodes: Node[]): Map<string, Node> {
  return new Map(nodes.map((n) => [n.id, n]))
}

describe('resolveRevealTarget', () => {
  it('returns the node itself when no ancestor is collapsed', () => {
    const nodes = mapOf(makeNode('root', null), makeNode('a', 'root'), makeNode('b', 'a'))
    expect(resolveRevealTarget(nodes, 'b', 'root')).toEqual({
      visibleId: 'b',
      collapsedAncestors: [],
    })
  })

  it('returns the outermost collapsed ancestor as the visible row', () => {
    const nodes = mapOf(
      makeNode('root', null),
      makeNode('a', 'root', { collapsed: true }),
      makeNode('b', 'a', { collapsed: true }),
      makeNode('c', 'b'),
    )
    expect(resolveRevealTarget(nodes, 'c', 'root')).toEqual({
      visibleId: 'a',
      collapsedAncestors: ['a', 'b'],
    })
  })

  it('does not count the node itself as its own collapsed ancestor', () => {
    const nodes = mapOf(makeNode('root', null), makeNode('a', 'root', { collapsed: true }))
    expect(resolveRevealTarget(nodes, 'a', 'root')).toEqual({
      visibleId: 'a',
      collapsedAncestors: [],
    })
  })

  it('returns null for a node outside the zoomed subtree', () => {
    const nodes = mapOf(
      makeNode('root', null),
      makeNode('zoom', 'root'),
      makeNode('inside', 'zoom'),
      makeNode('outside', 'root'),
    )
    expect(resolveRevealTarget(nodes, 'outside', 'zoom')).toBeNull()
    expect(resolveRevealTarget(nodes, 'inside', 'zoom')).toEqual({
      visibleId: 'inside',
      collapsedAncestors: [],
    })
  })

  it('returns null for a missing or deleted node', () => {
    const nodes = mapOf(makeNode('root', null), makeNode('gone', 'root', { deleted: true }))
    expect(resolveRevealTarget(nodes, 'missing', 'root')).toBeNull()
    expect(resolveRevealTarget(nodes, 'gone', 'root')).toBeNull()
  })

  it('ignores a collapsed zoom root', () => {
    const nodes = mapOf(
      makeNode('root', null),
      makeNode('zoom', 'root', { collapsed: true }),
      makeNode('a', 'zoom'),
    )
    expect(resolveRevealTarget(nodes, 'a', 'zoom')).toEqual({
      visibleId: 'a',
      collapsedAncestors: [],
    })
  })
})
