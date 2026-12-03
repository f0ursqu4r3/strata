<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Copy } from 'lucide-vue-next'
import { invoke } from '@tauri-apps/api/core'
import { lastAgentRequestAt } from '@/composables/useAgentBridge'
import { useSettingsStore } from '@/stores/settings'
import { UiButton, UiToggle } from '@/components/ui'

const settings = useSettingsStore()
const helperPath = ref('')
const pathError = ref('')
const status = ref('')
const testing = ref(false)

const setupCommand = computed(() => {
  const path = helperPath.value
  if (!path) return ''
  const escaped = navigator.userAgent.includes('Windows')
    ? path.replace(/'/g, "''")
    : path.replace(/'/g, "'\\''")
  return `codex mcp add strata -- '${escaped}'`
})

const lastRequestLabel = computed(() =>
  lastAgentRequestAt.value === null
    ? 'No agent requests this session.'
    : `Last agent request: ${new Date(lastAgentRequestAt.value).toLocaleString()}`,
)

onMounted(async () => {
  try {
    helperPath.value = await invoke<string>('mcp_helper_path')
  } catch (error) {
    pathError.value = String(error)
  }
})

async function copy(value: string, message: string) {
  try {
    await navigator.clipboard.writeText(value)
    status.value = message
  } catch {
    status.value = 'Select the text to copy it.'
  }
}

async function testConnection() {
  testing.value = true
  status.value = 'Testing connection…'
  try {
    await invoke('test_mcp_connection')
    status.value = 'The MCP helper reached Strata.'
  } catch (error) {
    status.value = `Connection failed. ${String(error)}`
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <section aria-labelledby="mcp-settings-title" class="space-y-4">
    <h3
      id="mcp-settings-title"
      class="text-xs font-semibold uppercase tracking-wide text-(--text-faint)"
    >
      MCP
    </h3>

    <label class="flex cursor-pointer items-center justify-between gap-4">
      <span class="min-w-0">
        <span class="block text-sm text-(--text-secondary)">Allow agent writes</span>
        <span id="agent-writes-help" class="block text-xs text-(--text-faint)">
          Agents can still read tasks when writes are paused.
        </span>
      </span>
      <UiToggle v-model="settings.allowAgentWrites" aria-describedby="agent-writes-help" />
    </label>

    <div v-if="setupCommand" class="space-y-2">
      <p class="text-sm text-(--text-secondary)">Run this command once to set up Codex.</p>
      <code
        class="block select-all whitespace-pre-wrap break-all rounded-md border border-(--border-primary) px-2 py-1.5 text-xs text-(--text-primary)"
        >{{ setupCommand }}</code
      >
      <details class="text-xs text-(--text-secondary)">
        <summary class="w-fit cursor-pointer">Other MCP clients</summary>
        <p class="mt-2">Use this executable as a stdio server.</p>
        <code class="mt-1 block select-all break-all text-(--text-primary)">{{ helperPath }}</code>
        <UiButton size="xs" class="mt-1" @click="copy(helperPath, 'Helper path copied.')">
          <Copy class="size-3" />
          Copy helper path
        </UiButton>
      </details>
    </div>
    <p v-else-if="pathError" role="status" class="text-xs text-(--text-secondary)">
      {{ pathError }}
    </p>

    <div class="flex flex-wrap items-center gap-2">
      <UiButton v-if="setupCommand" @click="copy(setupCommand, 'Setup command copied.')">
        <Copy class="size-3.5" />
        Copy command
      </UiButton>
      <UiButton :disabled="testing || !helperPath" @click="testConnection">
        Test connection
      </UiButton>
    </div>

    <p role="status" class="text-xs text-(--text-faint)">
      {{ status || lastRequestLabel }}
    </p>
  </section>
</template>
