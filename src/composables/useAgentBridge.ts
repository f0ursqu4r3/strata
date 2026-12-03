import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { onMounted, onUnmounted, readonly, ref } from 'vue'
import { parseAgentCommand } from '@/lib/agent-protocol'
import { isTauri } from '@/lib/platform'
import { useDocStore } from '@/stores/doc'

interface Request {
  id: string
  content: string
}

const latestRequestTime = ref<number | null>(null)
export const lastAgentRequestAt = readonly(latestRequestTime)

export function isAgentBridgeWindow(): boolean {
  return isTauri() && getCurrentWindow().label === 'main'
}

export function useAgentBridge(isProjectOpen: () => boolean) {
  if (!isAgentBridgeWindow()) return
  const store = useDocStore()
  let timer: ReturnType<typeof setTimeout>
  let stopped = false

  async function poll() {
    try {
      const request = await invoke<Request | null>('take_agent_request')
      if (!request) return
      let response: unknown
      try {
        const envelope = JSON.parse(request.content)
        if (
          !Number.isSafeInteger(envelope?.deadline) ||
          Date.now() >= envelope.deadline ||
          stopped
        ) {
          throw new Error('The request expired before Strata could apply it.')
        }
        if (envelope.command?.action === 'ping') {
          response = { ok: true, result: { pong: true } }
        } else {
          latestRequestTime.value = Date.now()
          if (!isProjectOpen()) throw new Error('Open a project document in Strata first.')
          response = {
            ok: true,
            result: await store.runAgentCommand(parseAgentCommand(envelope.command)),
          }
        }
      } catch (error) {
        response = { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
      await invoke('answer_agent_request', { id: request.id, response })
    } catch (error) {
      console.warn('[strata] Agent bridge:', error)
    } finally {
      if (!stopped) timer = setTimeout(poll, 150)
    }
  }

  onMounted(poll)
  onUnmounted(() => {
    stopped = true
    clearTimeout(timer)
  })
}
