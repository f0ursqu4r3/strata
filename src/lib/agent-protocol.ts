type DocumentTarget =
  | { document: string; documentId?: never }
  | { documentId: string; document?: never }

export type AgentCommand =
  | { action: 'list'; documentId?: string; document?: undefined }
  | (DocumentTarget & { action: 'add'; actor: string; parent?: string; text: string })
  | (DocumentTarget & { action: 'status'; actor: string; task: string; status: string })
  | (DocumentTarget & { action: 'note'; actor: string; task: string; text: string })

const ACTOR = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/
const DOCUMENT_ID = /^doc_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const REQUEST_ID = /^[A-Za-z0-9_.-]{1,64}$/

/** Read the optional retry key of a command. */
export function parseRequestId(value: unknown): string | undefined {
  const requestId = (value as Record<string, unknown> | null | undefined)?.requestId
  if (requestId === undefined) return undefined
  if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))
    throw new Error('Invalid command field: requestId')
  return requestId
}

export function isDocumentId(value: string): boolean {
  return DOCUMENT_ID.test(value)
}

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
  const documentId = fields.documentId === undefined ? undefined : required('documentId', 40)
  if (documentId !== undefined && !isDocumentId(documentId))
    throw new Error('Use the ID from Copy document ID in Strata.')
  if (fields.action === 'list') return { action: 'list', documentId }
  const target: DocumentTarget = documentId ? { documentId } : { document: required('document') }
  const actor = required('actor', 64)
  if (!ACTOR.test(actor))
    throw new Error('Use letters, digits, periods, underscores or dashes for the agent name.')
  switch (fields.action) {
    case 'add': {
      const text = required('text', 1000)
      if (/[\r\n]/.test(text)) throw new Error('Use a single line for the task title.')
      return {
        action: 'add',
        ...target,
        actor,
        text,
        parent: fields.parent === undefined ? undefined : required('parent'),
      }
    }
    case 'status':
      return {
        action: 'status',
        ...target,
        actor,
        task: required('task'),
        status: required('status'),
      }
    case 'note':
      return { action: 'note', ...target, actor, task: required('task'), text: required('text') }
    default:
      throw new Error('Unknown agent command.')
  }
}
