import { describe, it, expect } from 'vitest'
import { hasBody, toggleAllBodies, pruneHidden } from '@/lib/body-visibility'
import type { Node } from '@/types'

function makeNode(id: string, text: string, overrides: Partial<Node> = {}): Node {
  return {
    id,
    parentId: 'root',
    pos: id,
    text,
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

describe('hasBody', () => {
  it('is false for a single line', () => {
    expect(hasBody('a')).toBe(false)
  })

  it('is true when text has a second line', () => {
    expect(hasBody('a\nb')).toBe(true)
  })

  it('is false for empty text', () => {
    expect(hasBody('')).toBe(false)
  })
})

describe('toggleAllBodies', () => {
  const nodes = mapOf(makeNode('a', 'A\nbody'), makeNode('b', 'B\nbody'))

  it('hides every body when none are hidden', () => {
    expect(toggleAllBodies(nodes, new Set())).toEqual(new Set(['a', 'b']))
  })

  it('shows every body when all are hidden', () => {
    expect(toggleAllBodies(nodes, new Set(['a', 'b']))).toEqual(new Set())
  })

  it('hides every body when only some are hidden', () => {
    expect(toggleAllBodies(nodes, new Set(['a']))).toEqual(new Set(['a', 'b']))
  })

  it('ignores deleted nodes and nodes without a body', () => {
    const mixed = mapOf(
      makeNode('a', 'A\nbody'),
      makeNode('b', 'B'),
      makeNode('c', 'C\nbody', { deleted: true }),
    )
    expect(toggleAllBodies(mixed, new Set())).toEqual(new Set(['a']))
  })

  it('returns an empty set for an empty map', () => {
    expect(toggleAllBodies(new Map(), new Set())).toEqual(new Set())
  })

  it('returns an empty set when no node has a body', () => {
    expect(toggleAllBodies(mapOf(makeNode('a', 'A')), new Set())).toEqual(new Set())
  })
})

describe('pruneHidden', () => {
  it('keeps live nodes that still have a body', () => {
    const nodes = mapOf(makeNode('a', 'A\nbody'))
    expect(pruneHidden(nodes, new Set(['a']))).toEqual(['a'])
  })

  it('drops deleted nodes, missing nodes and nodes whose body was removed', () => {
    const nodes = mapOf(
      makeNode('deleted', 'D\nbody', { deleted: true }),
      makeNode('flat', 'F'),
      makeNode('live', 'L\nbody'),
    )
    expect(pruneHidden(nodes, new Set(['deleted', 'missing', 'flat', 'live']))).toEqual(['live'])
  })
})
