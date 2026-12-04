import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { onMounted, onUnmounted, readonly, ref } from 'vue'
import { createIdempotencyCache } from '@/lib/agent-idempotency'
import { parseAgentCommand, parseRequestId } from '@/lib/agent-protocol'
import { isTauri } from '@/lib/platform'
import { useDocStore } from '@/stores/doc'

interface Request {
  id: string
  content: string
  error?: string | null
}

// The app also gets an `agent-request` event, so this timer is only a fallback.
const FALLBACK_POLL_MS = 1000

const latestRequestTime = ref<number | null>(null)
export const lastAgentRequestAt = readonly(latestRequestTime)

export function isAgentBridgeWindow(): boolean {
  return isTauri() && getCurrentWindow().label === 'main'
}

export function useAgentBridge(isProjectOpen: () => boolean) {
  if (!isAgentBridgeWindow()) return
  const store = useDocStore()
  const applied = createIdempotencyCache<unknown>()
  let timer: ReturnType<typeof setTimeout>
  let stopped = false
  let running = false
  let again = false
  let unlisten: (() => void) | undefined

  async function respond(request: Request): Promise<unknown> {
    try {
      if (request.error) throw new Error(request.error)
      const envelope = JSON.parse(request.content)
      if (
        !Number.isSafeInteger(envelope?.deadline) ||
        Date.now() >= envelope.deadline ||
        stopped
      ) {
        throw new Error('The request expired before Strata could apply it.')
      }
      if (envelope.command?.action === 'ping') return { ok: true, result: { pong: true } }
      latestRequestTime.value = Date.now()
      if (!isProjectOpen()) throw new Error('Open a project document in Strata first.')
      const command = parseAgentCommand(envelope.command)
      const requestId = parseRequestId(envelope.command)
      const key = requestId && `${requestId}:${JSON.stringify(envelope.command)}`
      return { ok: true, result: await applied.run(key, () => store.runAgentCommand(command)) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  async function drain() {
    if (running) {
      again = true
      return
    }
    running = true
    clearTimeout(timer)
    try {
      do {
        again = false
        while (!stopped) {
          const request = await invoke<Request | null>('take_agent_request')
          if (!request) break
          await invoke('answer_agent_request', { id: request.id, response: await respond(request) })
        }
      } while (again && !stopped)
    } catch (error) {
      console.warn('[strata] Agent bridge:', error)
    } finally {
      running = false
      if (!stopped) timer = setTimeout(drain, FALLBACK_POLL_MS)
    }
  }

  onMounted(() => {
    void drain()
    listen('agent-request', () => void drain())
      .then((off) => {
        if (stopped) off()
        else unlisten = off
      })
      .catch((error) => console.warn('[strata] Agent bridge:', error))
  })
  onUnmounted(() => {
    stopped = true
    clearTimeout(timer)
    unlisten?.()
  })
}
