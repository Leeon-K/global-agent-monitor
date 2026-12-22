import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'

export type RemoteTarget = Readonly<{ alias: string; user: string }>
export type RemoteTargets = ReadonlyMap<string, RemoteTarget>

const token = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const alias = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/
const user = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/

export function validTarget(value: unknown): value is RemoteTarget {
  if (!value || typeof value !== 'object') return false
  const target = value as RemoteTarget
  return typeof target.alias === 'string' && alias.test(target.alias) &&
    typeof target.user === 'string' && user.test(target.user)
}

async function readConfig(path: string) {
  const limit = 16 * 1024
  // Don't follow a swapped link, and don't block on a FIFO before fstat.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !process.getuid || stat.uid !== process.getuid() ||
        (stat.mode & 0o022) !== 0 || stat.size > limit) throw Error('unsafe local configuration')
    const buffer = new Uint8Array(limit + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset > limit) throw Error('configuration too large')
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset))
  } finally {
    await file.close()
  }
}

// Activation-scoped allowlist. Never infer SSH destinations from Orca labels.
// A typo anywhere rejects the complete file rather than authorizing a subset.
export async function loadRemoteTargets(
  path = process.env.GLOBAL_AGENT_MONITOR_CONFIG,
  read = readConfig
): Promise<RemoteTargets | null> {
  try {
    if (!path?.trim()) path = homedir() + '/.orca/global-agent-monitor.local.json'
    if (!path.startsWith('/') || !path.endsWith('.json')) return null
    const config = JSON.parse(await read(path))
    if (!Array.isArray(config?.remotes) || Object.keys(config).length !== 1 || config.remotes.length > 16) return null
    const targets = new Map<string, RemoteTarget>()
    for (const entry of config.remotes) {
      const id = entry?.environmentId
      if (typeof id !== 'string' || !token.test(id) || id.toLowerCase() === 'local' || targets.has(id) ||
          !validTarget(entry) || Object.keys(entry).length !== 3) return null
      targets.set(id, { alias: entry.alias, user: entry.user })
    }
    return targets
  } catch (error) {
    return (error as { code?: string } | null)?.code === 'ENOENT' ? new Map() : null
  }
}
