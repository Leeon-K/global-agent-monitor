import { Buffer } from 'node:buffer'
import { gzipSync, gunzipSync } from 'node:zlib'
import type { AgentTaskItem, TaskProgress } from './protocol'
import type { Estimate } from './summary'

export type Card = Pick<AgentTaskItem, 'hostId' | 'hostName' | 'sessionId' | 'projectName' | 'workspaceName' | 'title' | 'updatedAt'>
type Tracked = { firstAt: number; manualPin: boolean; card: Card; plan?: TaskProgress }
type Anchor = { question: string; sourceHash: string; updatedAt: number; reply?: string }
export type Ledger = {
  initializedAt: number
  aiEnabled?: boolean
  seen: Record<string, Anchor>
  tracked: Record<string, Tracked>
  completed: Record<string, Anchor & Tracked & { completedAt: number }>
  aiSummaries: Record<string, Estimate & { generatedAt: number; model: string; sourceHash: string }>
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
}

export function decodeLedger(raw: unknown): Ledger {
  if (raw == null) return { initializedAt: 0, seen: {}, tracked: {}, completed: {}, aiSummaries: {} }
  if (record(raw) && typeof raw.gzip === 'string') {
    raw = JSON.parse(gunzipSync(Buffer.from(raw.gzip, 'base64'), { maxOutputLength: 5_000_000 }).toString('utf8'))
  }
  if (!record(raw) || !Number.isFinite(raw.initializedAt) ||
      ('aiEnabled' in raw && typeof raw.aiEnabled !== 'boolean') ||
      !record(raw.seen) || !record(raw.tracked) || !record(raw.completed) || !record(raw.aiSummaries)) throw Error()
  const data = raw as Ledger
  for (const [key, a] of Object.entries(data.seen)) {
    if (!key.includes(':') || !record(a) || typeof a.question !== 'string' ||
        typeof a.sourceHash !== 'string' || !Number.isFinite(a.updatedAt)) throw Error()
  }
  for (const [key, item] of [...Object.entries(data.tracked), ...Object.entries(data.completed)]) {
    const c = item?.card
    if (!Object.hasOwn(data.seen, key) || !record(c) || key !== c.hostId + ':' + c.sessionId ||
        ![c.sessionId, c.title, c.hostName, c.hostId, c.workspaceName, c.projectName].every(v => typeof v === 'string') ||
        !Number.isFinite(c.updatedAt) || !Number.isFinite(item.firstAt) || typeof item.manualPin !== 'boolean' ||
        (item.plan && (!Array.isArray(item.plan.steps) || item.plan.steps.some(s => typeof s?.title !== 'string')))) throw Error()
  }
  for (const [key, item] of Object.entries(data.completed)) {
    if (!Number.isFinite(item.completedAt) || data.tracked[key]) throw Error()
  }
  for (const [key, item] of Object.entries(data.aiSummaries)) {
    if (!item || !Number.isFinite(item.percent) || typeof item.stage !== 'string' || typeof item.summary !== 'string' ||
        !Number.isFinite(item.generatedAt) || !data.tracked[key]) delete data.aiSummaries[key]
  }
  return data
}

// The Orca host caps a storage value at 262144 UTF-8 bytes. Retain active sessions
// and visible completion anchors even under pressure. Never mark anything done for space.
export function prune(data: Ledger, present: Set<string>, now: number) {
  const closed = Object.keys(data.completed).sort((a, b) => data.completed[b].completedAt - data.completed[a].completedAt)
  for (const [i, key] of closed.entries()) {
    if (i >= 8) delete data.completed[key].plan
    if (!present.has(key) && (i >= 128 || now - data.completed[key].completedAt > 90 * 86400000)) {
      delete data.completed[key]
      delete data.seen[key]
    }
  }
  const gone = Object.keys(data.seen).filter(k => !present.has(k) && !data.tracked[k] && !data.completed[k])
    .sort((a, b) => data.seen[b].updatedAt - data.seen[a].updatedAt)
  for (const k of gone.slice(64)) delete data.seen[k]
  for (const [k, item] of Object.entries(data.aiSummaries)) {
    if (!data.tracked[k] || (!present.has(k) && now - item.generatedAt > 30 * 86400000)) delete data.aiSummaries[k]
  }
}

export function encodeLedger(data: Ledger) {
  const bytes = (s: string) => new TextEncoder().encode(s).length
  const plain = JSON.stringify(data)
  if (bytes(plain) <= 240_000) return plain
  const pack = (s: string) => JSON.stringify({ gzip: gzipSync(s).toString('base64') })
  const packed = bytes(plain) < 5_000_000 ? pack(plain) : ''
  if (packed && packed.length <= 250_000) return packed
  // At extreme sizes shed rebuildable details in the disk image only.
  const smaller = JSON.parse(plain) as Ledger
  smaller.aiSummaries = {}
  for (const item of [...Object.values(smaller.tracked), ...Object.values(smaller.completed)]) delete item.plan
  const compact = JSON.stringify(smaller)
  const body = pack(compact)
  if (body.length > 250_000 || bytes(compact) >= 5_000_000) throw Error('storage capacity')
  return body
}
