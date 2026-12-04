import { describe, expect, it } from 'vitest'
import { createClosedDocuments, createDocumentFinder } from '@/lib/closed-document'
import { parseDocumentId, parseMarkdown } from '@/lib/markdown-parse'
import type { AgentCommand } from '@/lib/agent-protocol'
import { getTitle } from '@/lib/text-utils'

const ID_A = 'doc_00000000-0000-4000-8000-00000000000a'
const ID_B = 'doc_00000000-0000-4000-8000-00000000000b'
const WORKSPACE = '/ws'

function markdown(id: string | null, ...tasks: string[]) {
  const header = ['---', 'doc-type: strata', ...(id ? [`document-id: ${id}`] : []), '---', '']
  return [...header, ...tasks.map((task) => `- [ ] ${task}`), ''].join('\n')
}

interface TaskSummary {
  id: string
  parent: string | null
  title: string
  text: string
  status: string
}
interface CommandResult {
  tasks: TaskSummary[]
  task: TaskSummary
  documentId: string | null
}

function setup(initial: Record<string, string>) {
  const disk = new Map(Object.entries(initial))
  const loaded = new Set<string>()
  let writesAllowed = true
  const writes: string[] = []
  const reads = new Map<string, number>()
  const files = {
    list: async () => [...disk.keys()].sort(),
    read: async (path: string) => {
      const count = (reads.get(path) ?? 0) + 1
      reads.set(path, count)
      const content = disk.get(path)
      if (content === undefined) throw new Error('missing')
      return content
    },
    write: async (path: string, content: string) => {
      writes.push(path)
      disk.set(path, content)
    },
  }
  const closed = createClosedDocuments({
    files,
    isLoaded: (path) => loaded.has(path),
    isAllowedPath: (path) => path.startsWith(`${WORKSPACE}/`),
    allowWrites: () => writesAllowed,
  })
  return {
    disk,
    loaded,
    writes,
    reads,
    closed: {
      run: async (command: AgentCommand) => (await closed.run(command)) as unknown as CommandResult,
    },
    files,
    setWrites: (value: boolean) => (writesAllowed = value),
  }
}

const list = (documentId: string): AgentCommand => ({ action: 'list', documentId })
const add = (documentId: string, text: string, parent?: string): AgentCommand => ({
  action: 'add',
  documentId,
  actor: 'bot',
  text,
  parent,
})

function tasksOf(content: string) {
  const parsed = parseMarkdown(content)
  return [...parsed.nodes.values()].filter((node) => node.parentId !== null)
}

describe('parseDocumentId', () => {
  it('reads a valid ID and ignores missing or malformed ones', () => {
    expect(parseDocumentId(markdown(ID_A, 'x'))).toBe(ID_A)
    expect(parseDocumentId(markdown(null, 'x'))).toBeNull()
    expect(parseDocumentId('document-id: nope')).toBeNull()
    expect(parseDocumentId('---\ndocument-id: bad\n---\n')).toBeNull()
  })
})

describe('createDocumentFinder', () => {
  it('finds a file by ID and follows it after a rename', async () => {
    const { files, disk } = setup({
      '/ws/a.md': markdown(ID_A, 'one'),
      '/ws/b.md': markdown(ID_B, 'two'),
      '/ws/none.md': markdown(null, 'three'),
    })
    const finder = createDocumentFinder(files)
    expect(await finder.find(ID_A)).toBe('/ws/a.md')
    expect(await finder.find(ID_B)).toBe('/ws/b.md')
    disk.set('/ws/sub/renamed.md', disk.get('/ws/a.md')!)
    disk.delete('/ws/a.md')
    expect(await finder.find(ID_A)).toBe('/ws/sub/renamed.md')
  })

  it('returns null for an unknown ID', async () => {
    const { files } = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    expect(await createDocumentFinder(files).find(ID_B)).toBeNull()
  })
})

describe('closed documents', () => {
  it('lists tasks from a closed file without writing', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one', 'two') })
    const result = await env.closed.run(list(ID_A))
    expect(result.tasks.map((task) => task.title)).toEqual(['one', 'two'])
    expect(result.documentId).toBe(ID_A)
    expect(env.writes).toEqual([])
  })

  it('adds a task and keeps the document ID and task IDs', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    const result = await env.closed.run(add(ID_A, 'new'))
    expect(result.task.title).toBe('new')
    const saved = env.disk.get('/ws/a.md')!
    expect(parseDocumentId(saved)).toBe(ID_A)
    expect(tasksOf(saved).map((task) => getTitle(task.text))).toEqual(['one', 'new'])
    expect(saved).toContain('strata-id')
  })

  it('adds a subtask, then moves it and adds a note', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    const parent = (await env.closed.run(list(ID_A))).tasks[0]!.id
    const child = (await env.closed.run(add(ID_A, 'child', parent))).task
    expect(child.parent).toBe(parent)
    await env.closed.run({
      action: 'status',
      documentId: ID_A,
      actor: 'bot',
      task: child.id,
      status: 'done',
    })
    await env.closed.run({
      action: 'note',
      documentId: ID_A,
      actor: 'bot',
      task: child.id,
      text: 'finished',
    })
    const tasks = (await env.closed.run(list(ID_A))).tasks
    const saved = tasks.find((task) => task.id === child.id)!
    expect(saved.status).toBe('done')
    expect(saved.text).toContain('Agent [bot]: finished')
  })

  it('rejects an unknown ID and unknown tasks', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    await expect(env.closed.run(list(ID_B))).rejects.toThrow('No document')
    await expect(
      env.closed.run({
        action: 'status',
        documentId: ID_A,
        actor: 'bot',
        task: 'nope',
        status: 'done',
      }),
    ).rejects.toThrow()
    expect(env.writes).toEqual([])
  })

  it('refuses writes when agent writes are paused, but still lists', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    env.setWrites(false)
    await expect(env.closed.run(add(ID_A, 'x'))).rejects.toThrow('paused')
    await expect(env.closed.run(list(ID_A))).resolves.toBeDefined()
    expect(env.writes).toEqual([])
  })

  it('does not touch a file the editor has open', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    env.loaded.add('/ws/a.md')
    await expect(env.closed.run(add(ID_A, 'x'))).rejects.toThrow('opening')
    expect(env.writes).toEqual([])
  })

  it('refuses to overwrite a file that changed after it was read', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    // Read 1 finds the ID, read 2 loads the content, read 3 is the check before the write.
    let calls = 0
    const original = env.files.read
    const files = {
      ...env.files,
      read: async (path: string) => {
        if (++calls === 3) env.disk.set(path, markdown(ID_A, 'one', 'edited by user'))
        return original(path)
      },
    }
    const closed = createClosedDocuments({
      files,
      isLoaded: () => false,
      isAllowedPath: () => true,
      allowWrites: () => true,
    })
    await expect(closed.run(add(ID_A, 'x'))).rejects.toThrow('changed while')
    expect(env.disk.get('/ws/a.md')).toContain('edited by user')
    expect(env.writes).toEqual([])
  })

  it('applies parallel commands to one file without losing any', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    await Promise.all(['a', 'b', 'c', 'd'].map((text) => env.closed.run(add(ID_A, text))))
    const texts = tasksOf(env.disk.get('/ws/a.md')!).map((task) => getTitle(task.text))
    expect(texts.sort()).toEqual(['a', 'b', 'c', 'd', 'one'])
  })

  it('keeps the queue working after a failed command', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    const failing = env.closed.run({
      action: 'status',
      documentId: ID_A,
      actor: 'bot',
      task: 'nope',
      status: 'done',
    })
    const ok = env.closed.run(add(ID_A, 'after'))
    await expect(failing).rejects.toThrow()
    await expect(ok).resolves.toBeDefined()
  })

  it('targets a file by path inside the workspace', async () => {
    const env = setup({ '/ws/a.md': markdown(ID_A, 'one') })
    const result = await env.closed.run({
      action: 'add',
      document: '/ws/a.md',
      actor: 'bot',
      text: 'by path',
    })
    expect(result.task.title).toBe('by path')
    expect(tasksOf(env.disk.get('/ws/a.md')!).map((task) => getTitle(task.text))).toContain(
      'by path',
    )
  })

  it('refuses a path outside the workspace', async () => {
    const env = setup({ '/other/b.md': markdown(ID_B, 'two') })
    await expect(
      env.closed.run({ action: 'add', document: '/other/b.md', actor: 'bot', text: 'x' }),
    ).rejects.toThrow('Open the requested document')
    expect(env.writes).toEqual([])
  })
})
