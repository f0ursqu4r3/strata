// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  readFile: async (path: string) => files.get(path) ?? '',
  writeFile: async (path: string, text: string) => {
    await holdWrite?.()
    files.set(path, text)
  },
}))
vi.mock('@/lib/idb', () => ({ saveOp: vi.fn(async () => {}) }))

describe('agent tracker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    setActivePinia(createPinia())
    localStorage.clear()
    files.clear()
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
