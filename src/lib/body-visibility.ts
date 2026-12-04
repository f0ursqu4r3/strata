import type { Node } from '@/types'

/** A body is every line after the first line of an item's text. */
export function hasBody(text: string): boolean {
  return text.includes('\n')
}

function bodyNodeIds(nodes: ReadonlyMap<string, Node>): string[] {
  const ids: string[] = []
  for (const node of nodes.values()) {
    if (!node.deleted && hasBody(node.text)) ids.push(node.id)
  }
  return ids
}

/**
 * Next hidden set for "hide/show all bodies": hide every body if any is still
 * visible, otherwise show them all.
 */
export function toggleAllBodies(
  nodes: ReadonlyMap<string, Node>,
  hidden: ReadonlySet<string>,
): Set<string> {
  const ids = bodyNodeIds(nodes)
  return ids.every((id) => hidden.has(id)) ? new Set() : new Set(ids)
}

/** Hidden ids whose node still exists, is not deleted, and still has a body. */
export function pruneHidden(
  nodes: ReadonlyMap<string, Node>,
  hidden: ReadonlySet<string>,
): string[] {
  return [...hidden].filter((id) => {
    const node = nodes.get(id)
    return node !== undefined && !node.deleted && hasBody(node.text)
  })
}
