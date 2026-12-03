export type AgentCommand =
  | { action: 'list' }
  | { action: 'add'; document: string; actor: string; parent?: string; text: string }
  | { action: 'status'; document: string; actor: string; task: string; status: string }
  | { action: 'note'; document: string; actor: string; task: string; text: string }

const ACTOR = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/

export function parseAgentCommand(value: unknown): AgentCommand {
  if (!value || typeof value !== 'object') throw new Error('Expected a command object.')
  const fields = value as Record<string, unknown>
  function required(key: string, limit = 4096) {
    const value = fields[key]
    if (typeof value !== 'string' || !value.trim() || value.length > limit) {
      throw new Error(`Invalid command field: ${key}`)
    }
    return value.trim()
  }
  if (fields.action === 'list') return { action: 'list' }
  const document = required('document')
  const actor = required('actor', 64)
  if (!ACTOR.test(actor))
    throw new Error('Use letters, digits, periods, underscores or dashes for the agent name.')
  switch (fields.action) {
    case 'add': {
      const text = required('text', 1000)
      if (/[\r\n]/.test(text)) throw new Error('Use a single line for the task title.')
      return {
        action: 'add',
        document,
        actor,
        text,
        parent: fields.parent === undefined ? undefined : required('parent'),
      }
    }
    case 'status':
      return {
        action: 'status',
        document,
        actor,
        task: required('task'),
        status: required('status'),
      }
    case 'note':
      return { action: 'note', document, actor, task: required('task'), text: required('text') }
    default:
      throw new Error('Unknown agent command.')
  }
}
