import { makeOp } from '@/lib/ops'
import { initialRank, rankAfter } from '@/lib/rank'
import { getTitle } from '@/lib/text-utils'
import type { Node, Op, StatusDef } from '@/types'
import type { AgentCommand } from './agent-protocol'

interface CommandContext {
  nodes: Map<string, Node>
  rootId: string
  statuses: StatusDef[]
  editingId: string | null
  document: string
}

const AGENT_NOTE = /^Agent \[([\w.-]+)\]: /m

export function getLastAgent(text: string): string | undefined {
  const lines = text.split('\n')
  for (let index = lines.length - 1; index > 0; index--) {
    const actor = lines[index]?.match(AGENT_NOTE)?.[1]
    if (actor) return actor
  }
}

export function applyAgentCommand(command: AgentCommand, context: CommandContext) {
  const { nodes, rootId, statuses, document } = context
  const children = new Map<string, Node[]>()
  for (const node of nodes.values()) {
    if (node.deleted || node.parentId === null) continue
    const siblings = children.get(node.parentId)
    if (siblings) siblings.push(node)
    else children.set(node.parentId, [node])
  }

  const tasks = new Map<string, Node>()
  const pending = [rootId]
  while (pending.length) {
    const parent = pending.pop()!
    const siblings = children.get(parent) ?? []
    siblings.sort((a, b) => (a.pos < b.pos ? 1 : a.pos > b.pos ? -1 : 0))
    for (const node of siblings) pending.push(node.id)
    if (parent !== rootId) tasks.set(parent, nodes.get(parent)!)
  }

  const summarize = (node: Pick<Node, 'id' | 'parentId' | 'text' | 'status'>) => ({
    id: node.id,
    parent: node.parentId === rootId ? null : node.parentId,
    title: getTitle(node.text),
    text: node.text,
    status: node.status,
    agent: getLastAgent(node.text) ?? null,
  })
  const ops: Op[] = []
  if (command.action === 'list') {
    return {
      ops,
      result: { document, statuses, tasks: [...tasks.values()].map(summarize) },
    }
  }

  const note = (message: string) =>
    message
      .split(/\r?\n/)
      .map((line) => `Agent [${command.actor}]: ${line}`)
      .join('\n')
  if (command.action === 'add') {
    const parentId = command.parent ?? rootId
    if (command.parent && !tasks.has(parentId)) throw new Error('Parent task was not found.')
    const last = children.get(parentId)?.[0]
    const task = {
      id: crypto.randomUUID(),
      parentId,
      pos: last ? rankAfter(last.pos) : initialRank(),
      text: `${command.text}\n${note('Created task')}`,
      status: statuses[0]?.id ?? 'todo',
    }
    ops.push(makeOp('create', { type: 'create', ...task }))
    return { ops, result: { document, task: summarize(task) } }
  }

  const task = tasks.get(command.task)
  if (!task) throw new Error('Task was not found. Run list to get the current task IDs.')
  if (context.editingId === task.id)
    throw new Error('This task is open for editing. Retry after editing ends.')
  if (command.action === 'status') {
    const status = statuses.find((status) => status.id === command.status)
    if (!status) throw new Error('Unknown status ID. Run list to get the document statuses.')
    if (task.status === status.id) return { ops, result: { document, task: summarize(task) } }
    const text = `${task.text}\n${note(`Moved to ${status.label}`)}`
    ops.push(makeOp('setStatus', { type: 'setStatus', id: task.id, status: status.id }))
    ops.push(makeOp('updateText', { type: 'updateText', id: task.id, text }))
    return { ops, result: { document, task: summarize({ ...task, status: status.id, text }) } }
  }

  const text = `${task.text}\n${note(command.text)}`
  ops.push(makeOp('updateText', { type: 'updateText', id: task.id, text }))
  return { ops, result: { document, task: summarize({ ...task, text }) } }
}
