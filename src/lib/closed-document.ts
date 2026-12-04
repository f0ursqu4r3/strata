import { applyAgentCommand } from '@/lib/agent-commands'
import type { AgentCommand } from '@/lib/agent-protocol'
import { parseDocumentId, parseMarkdown } from '@/lib/markdown-parse'
import { serializeToMarkdown } from '@/lib/markdown-serialize'
import { applyOp } from '@/lib/ops'

/** File access for documents that are not open in the editor. Paths are absolute. */
export interface DocumentFiles {
  list(): Promise<string[]>
  read(path: string): Promise<string>
  write(path: string, content: string): Promise<void>
}

export interface ClosedDocumentDeps {
  files: DocumentFiles
  /** True when the editor has this file open. The editor then owns all changes. */
  isLoaded(path: string): boolean
  /** True when an agent may target this path directly, without a document ID. */
  isAllowedPath(path: string): boolean
  allowWrites(): boolean
}

/** Find a document file by the ID in its frontmatter. */
export function createDocumentFinder(files: DocumentFiles) {
  const known = new Map<string, string>()

  async function find(id: string): Promise<string | null> {
    const cached = known.get(id)
    if (cached) {
      const stillThere = await files
        .read(cached)
        .then((content) => parseDocumentId(content) === id)
        .catch(() => false)
      if (stillThere) return cached
      known.delete(id)
    }
    for (const path of await files.list()) {
      const found = await files
        .read(path)
        .then(parseDocumentId)
        .catch(() => null)
      if (found) known.set(found, path)
    }
    return known.get(id) ?? null
  }

  return { find }
}

/**
 * Run an agent command on a document file that the editor has not opened.
 * Commands for the same file run one at a time, so parallel agents do not lose changes.
 */
export function createClosedDocuments(deps: ClosedDocumentDeps) {
  const finder = createDocumentFinder(deps.files)
  const queues = new Map<string, Promise<unknown>>()

  async function resolve(command: AgentCommand): Promise<string> {
    if (command.documentId !== undefined) {
      const path = await finder.find(command.documentId)
      if (!path) {
        throw new Error('No document in the Strata workspace has that ID. Copy the ID again.')
      }
      return path
    }
    if (command.document !== undefined && deps.isAllowedPath(command.document)) {
      return command.document
    }
    throw new Error('Open the requested document in Strata.')
  }

  async function apply(command: AgentCommand, path: string) {
    if (deps.isLoaded(path)) {
      throw new Error('Strata is opening that document. Try again.')
    }
    const content = await deps.files.read(path)
    const parsed = parseMarkdown(content)
    const { ops, result } = applyAgentCommand(command, {
      nodes: parsed.nodes,
      rootId: parsed.rootId,
      statuses: parsed.statusConfig,
      editingId: null,
      document: path,
    })
    const done = { ...result, documentId: parsed.documentId }
    if (command.action === 'list' || ops.length === 0) return done
    if (!deps.allowWrites()) {
      throw new Error('Agent writes are paused in Strata. Enable them in Settings → MCP.')
    }
    for (const op of ops) applyOp(parsed.nodes, op)
    const output = serializeToMarkdown({
      nodes: parsed.nodes,
      rootId: parsed.rootId,
      statusConfig: parsed.statusConfig,
      tagColors: parsed.tagColors,
      includeTaskIds: true,
      documentId: parsed.documentId,
    })
    // Do not overwrite a change made after the read, such as the user opening the file.
    if (deps.isLoaded(path) || (await deps.files.read(path)) !== content) {
      throw new Error('The document changed while Strata updated it. Retry the change.')
    }
    await deps.files.write(path, output)
    return done
  }

  async function run(command: AgentCommand) {
    const path = await resolve(command)
    const previous = queues.get(path) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(() => apply(command, path))
    const tail = next.catch(() => {})
    queues.set(path, tail)
    try {
      return await next
    } finally {
      if (queues.get(path) === tail) queues.delete(path)
    }
  }

  return { run }
}
