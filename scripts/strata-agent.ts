#!/usr/bin/env bun
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseAgentCommand } from '../src/lib/agent-protocol'

const usage = `Usage:
  bun run agent list
  bun run agent add --document PATH --actor NAME [--parent TASK_ID] --text TITLE
  bun run agent status --document PATH --actor NAME --task TASK_ID --status STATUS_ID
  bun run agent note --document PATH --actor NAME --task TASK_ID --text NOTE

Open the project in the Strata desktop app. Use list to get its path and IDs.`

function mailbox() {
  const home = homedir()
  const data =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : process.platform === 'win32'
        ? (process.env.APPDATA ?? join(home, 'AppData', 'Roaming'))
        : process.env.XDG_DATA_HOME || join(home, '.local', 'share')
  return join(data, 'dev.strata.app', 'agent-bridge')
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      document: { type: 'string' },
      actor: { type: 'string' },
      parent: { type: 'string' },
      task: { type: 'string' },
      status: { type: 'string' },
      text: { type: 'string' },
    },
  })
  if (values.help || !positionals.length) {
    console.log(usage)
    return
  }
  if (positionals.length !== 1) throw new Error(usage)
  const command = parseAgentCommand({ ...values, action: positionals[0] })

  const directory = mailbox()
  if (!(await stat(directory).catch(() => null))?.isDirectory()) {
    throw new Error('Start the Strata desktop app first.')
  }
  const base = join(directory, randomUUID().replaceAll('-', ''))
  const temporary = base + '.sending'
  const request = base + '.request'
  const response = base + '.response'
  const deadline = Date.now() + 15_000

  try {
    await writeFile(temporary, JSON.stringify({ deadline, command }), { flag: 'wx', mode: 0o600 })
    await rename(temporary, request)
    while (Date.now() < deadline) {
      const body = await readFile(response, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (body !== undefined) {
        const reply = JSON.parse(body)
        if (!reply.ok) throw new Error(reply.error)
        console.log(JSON.stringify(reply.result, null, 2))
        return
      }
      await Bun.sleep(100)
    }
    throw new Error('Strata did not respond in time. Check the board before retrying a change.')
  } finally {
    await Promise.all([temporary, request, response].map((path) => rm(path, { force: true })))
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
