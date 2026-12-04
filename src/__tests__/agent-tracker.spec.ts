// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SNAPSHOT_INTERVAL } from '@/lib/constants'
import { saveOp } from '@/lib/idb'
import { parseMarkdown } from '@/lib/markdown-parse'
import { reconcileParsed } from '@/lib/reconcile'
import { useDocStore } from '@/stores/doc'
import { useSettingsStore } from '@/stores/settings'

const document = '/workspace/Project.md'
const fixture = '---\ndoc-type: strata\n---\n\n- [ ] Release\n- [ ] Review\n'
const files = vi.hoisted(() => new Map<string, string>())
let holdWrite: (() => Promise<void>) | undefined

vi.mock('@/lib/platform', async (original) => ({
  ...(await original<typeof import('@/lib/platform')>()),
  isFileSystemMode: () => true,
}))
vi.mock('@/lib/fs', () => ({
  listWorkspaceFiles: async (workspace: string) =>
    [...files.keys()]
      .filter((path) => path.startsWith(`${workspace}/`))
      .map((path) => path.slice(workspace.length + 1)),
  readFile: async (path: string) => files.get(path) ?? '',
  writeFile: async (path: string, text: string) => {
    await holdWrite?.()
    files.set(path, text)
  },
}))
vi.mock('@/lib/idb', async (original) => ({
  ...(await original<typeof import('@/lib/idb')>()),
  saveOp: vi.fn(async () => {}),
}))

describe('agent tracker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    setActivePinia(createPinia())
    localStorage.clear()
    files.clear()
    vi.mocked(saveOp).mockClear()
    holdWrite = undefined
    files.set(document, fixture)
    useSettingsStore().setWorkspacePath('/workspace')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps parallel agent updates and a board edit through a reload', async () => {
    const store = useDocStore()
    await store.loadDocument('Project.md')
    const [release, review] = store.getChildren(store.rootId)
    const first = store.runAgentCommand({
      action: 'add',
      document,
      actor: 'docs',
      parent: release!.id,
      text: 'Write release notes',
    })
    const second = store.runAgentCommand({
      action: 'add',
      document,
      actor: 'test',
      parent: release!.id,
      text: 'Run smoke tests',
    })
    store.setStatus(review!.id, 'blocked')
    await Promise.all([first, second])

    const [notes, tests] = store.getChildren(release!.id)
    let releaseWrite!: () => void
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })
    const writes = vi.fn()
    holdWrite = async () => {
      writes()
      if (writes.mock.calls.length === 1) await writeGate
    }
    const updates = Promise.all([
      store.runAgentCommand({
        action: 'status',
        document,
        actor: 'docs',
        task: notes!.id,
        status: 'done',
      }),
      store.runAgentCommand({
        action: 'note',
        document,
        actor: 'test',
        task: tests!.id,
        text: 'Passed on macOS.',
      }),
    ])
    await vi.advanceTimersByTimeAsync(0)
    expect(writes).toHaveBeenCalledTimes(1)
    releaseWrite()
    await updates
    expect(store.kanbanColumns.find((column) => column.def.id === 'done')?.nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: notes!.id })]),
    )

    await store.loadDocument('Project.md')
    expect(store.getChildren(release!.id).map((node) => node.id)).toEqual([notes!.id, tests!.id])
    expect(store.nodes.get(notes!.id)?.status).toBe('done')
    expect(store.nodes.get(review!.id)?.status).toBe('blocked')
    expect(store.nodes.get(tests!.id)?.text).toContain('Agent [test]: Passed on macOS.')
  })

  it('rejects a change targeting another document', async () => {
    const store = useDocStore()
    await store.loadDocument('Project.md')
    await expect(
      store.runAgentCommand({
        action: 'add',
        document: '/other/Project.md',
        actor: 'lead',
        text: 'Create a task',
      }),
    ).rejects.toThrow('Open the requested document')
    expect(files.get(document)).toBe(fixture)
  })

  it('acknowledges a file-backed agent write at the IndexedDB snapshot threshold', async () => {
    const store = useDocStore()
    await store.loadDocument('Project.md')
    const documentId = await store.ensureDocumentId()
    const [parent] = store.getChildren(store.rootId)
    await store.importNodes(
      Array.from({ length: SNAPSHOT_INTERVAL - 1 }, (_, index) => ({
        id: `task-${index}`,
        parentId: store.rootId,
        pos: index.toString(36),
        text: `Task ${index}`,
        status: 'todo',
        tags: [],
      })),
    )

    await expect(
      store.runAgentCommand({
        action: 'add',
        documentId,
        actor: 'lead',
        parent: parent!.id,
        text: 'Publish release notes',
      }),
    ).resolves.toMatchObject({
      documentId,
      task: { parent: parent!.id, title: 'Publish release notes' },
    })
    await store.loadDocument('Project.md')
    expect(store.getChildren(parent!.id).map((node) => node.text)).toEqual([
      'Publish release notes\nAgent [lead]: Created task',
    ])
    expect(saveOp).not.toHaveBeenCalled()
  })

  it('pauses agent writes while keeping reads and board edits available', async () => {
    const store = useDocStore()
    await store.loadDocument('Project.md')
    const documentId = await store.ensureDocumentId()
    const [task] = store.getChildren(store.rootId)
    useSettingsStore().allowAgentWrites = false
    const update = {
      action: 'status',
      documentId,
      actor: 'lead',
      task: task!.id,
      status: 'done',
    } as const

    await expect(store.runAgentCommand({ action: 'list', documentId })).resolves.toMatchObject({
      documentId,
      tasks: expect.arrayContaining([expect.objectContaining({ id: task!.id, status: 'todo' })]),
    })
    await expect(store.runAgentCommand(update)).rejects.toThrow('Agent writes are paused')
    await expect(
      store.runAgentCommand({ ...update, document, documentId: undefined }),
    ).rejects.toThrow('Agent writes are paused')
    store.setStatus(task!.id, 'blocked')
    expect(store.nodes.get(task!.id)?.status).toBe('blocked')

    useSettingsStore().allowAgentWrites = true
    await store.runAgentCommand(update)
    expect(store.nodes.get(task!.id)?.status).toBe('done')
  })

  it('uses the same document ID after a move and edits that file while it is not open', async () => {
    const store = useDocStore()
    await store.loadDocument('Project.md')
    const documentId = await store.ensureDocumentId()
    expect(files.get(document)).toContain(`document-id: ${documentId}`)
    const moved = '/workspace/archive/Renamed.md'
    await store.renameDocumentFile('Project.md', 'archive/Renamed.md', async () => {
      files.set(moved, files.get(document)!)
      files.delete(document)
    })

    await expect(store.runAgentCommand({ action: 'list', documentId })).resolves.toMatchObject({
      document: moved,
      documentId,
    })
    await store.runAgentCommand({ action: 'add', documentId, actor: 'lead', text: 'Track release' })
    expect(files.get(moved)).toContain('Track release')
    expect(files.has(document)).toBe(false)
    await store.loadDocument('archive/Renamed.md')
    await expect(store.runAgentCommand({ action: 'list', documentId })).resolves.toMatchObject({
      document: moved,
      documentId,
    })

    files.set(document, fixture)
    await store.loadDocument('Project.md')
    // The ID belongs to the moved file. Another document is open, so Strata edits the file.
    await expect(store.runAgentCommand({ action: 'list', documentId })).resolves.toMatchObject({
      document: moved,
      documentId,
    })
    await store.runAgentCommand({ action: 'add', documentId, actor: 'lead', text: 'Closed edit' })
    expect(files.get(moved)).toContain('Closed edit')
    expect(files.get(document)).toBe(fixture)
    await expect(
      store.runAgentCommand({
        action: 'list',
        documentId: 'doc_00000000-0000-4000-8000-000000000000',
      }),
    ).rejects.toThrow('No document in the Strata workspace')
  })

  it('keeps persisted IDs when a task moves and its title changes in Markdown', () => {
    const original = parseMarkdown('- [ ] Parent\n  - [ ] Task  <!-- strata-id: task-id -->\n')
    const incoming = parseMarkdown('- [ ] Renamed  <!-- strata-id: task-id -->\n- [ ] Parent\n')
    const result = reconcileParsed(original.nodes, original.rootId, incoming)
    expect(result.nodes.get('task-id')).toMatchObject({
      text: 'Renamed',
      parentId: original.rootId,
    })
  })
})
