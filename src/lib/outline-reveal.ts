import type { Node } from '@/types'

export interface RevealTarget {
  /** Row to scroll to: the outermost collapsed ancestor, or the node itself. */
  visibleId: string
  /** Collapsed ancestors between the zoom root and the node, outermost first. */
  collapsedAncestors: string[]
}

/**
 * Work out how to bring a node into view in the outline. Returns null when the
 * node cannot appear there: missing, deleted, the zoom root, or outside it.
 */
export function resolveRevealTarget(
  nodes: ReadonlyMap<string, Node>,
  id: string,
  rootId: string,
): RevealTarget | null {
  const node = nodes.get(id)
  if (!node || node.deleted || id === rootId) return null

  const collapsedInnerFirst: string[] = []
  let parentId = node.parentId
  while (parentId !== rootId) {
    const parent = parentId ? nodes.get(parentId) : undefined
    if (!parent) return null
    if (parent.collapsed) collapsedInnerFirst.push(parent.id)
    parentId = parent.parentId
  }

  const collapsedAncestors = collapsedInnerFirst.reverse()
  return { visibleId: collapsedAncestors[0] ?? id, collapsedAncestors }
}
