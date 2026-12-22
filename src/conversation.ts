import type { JsonValue } from 'orca/host'
import type { AgentTaskItem, ConversationAgent, TaskProgress } from './protocol'
import { createIncrementalTaskState, normalizeStepStatus, parseProgressFromToolCall } from './progress-parser'
import { BATCH, SESSION, type JournalReader } from './journal-reader'
import { clean, digest } from './summary'
import { hostKey, normalizeSessionId } from './utils'

type Sample = { agents: ConversationAgent[]; plan: TaskProgress | null; partial: boolean; alias?: string }
const time = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n < 8640000000000000 ? n : null
const text = (s: unknown, limit = 120) => typeof s === 'string' ? clean(s, limit) : ''

function linkId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  return id.length > 512 || clean(id, 512) !== id ? 'sha256:' + digest(id) : id
}

export function parseJournal(raw: unknown, now: number): Sample | null {
  if (raw === null) return null
  const row = raw as Record<string, unknown>
  if (!row || !Array.isArray(row.agents) || !Array.isArray(row.calls) || !Array.isArray(row.plans)) {
    throw Error('unexpected journal schema')
  }
  const agents = new Map<string, ConversationAgent>()
  const references = new Map<string, string[]>()
  for (const child of row.agents) {
    const id = linkId(child?.id)
    if (!id) continue
    const state = text(child.state).toLowerCase()
    const status = normalizeStepStatus(state)
    const startedAt = time(child.startedAt)
    const settledAt = time(child.settledAt)
    references.set(id, Array.isArray(child.refs) ? child.refs.map(linkId).filter(Boolean) : [])
    agents.set(id, {
      id, title: text(child.label) || '未命名子 Agent',
      status: status === 'pending' && !['pending', 'queued'].includes(state) ? 'unknown' : status,
      summary: text(child.lastMessage, 240) || null, startedAt, settledAt,
      updatedAt: settledAt ?? time(child.updatedAt) ?? time(child.at) ?? startedAt
    })
  }
  // A completed invocation confirms launch only. Native rows are authoritative,
  // and a role can be used repeatedly, so match each row at most once.
  const unmatched = new Set(agents.keys())
  const fallback = []
  for (const call of row.calls) {
    const callId = linkId(call?.id)
    const itemId = linkId(call?.itemId)
    const linked = [...unmatched].find(id => id === callId ||
      references.get(id)?.some(ref => ref === callId || ref === itemId))
    if (linked) unmatched.delete(linked)
    else fallback.push(call)
  }
  // Resolve all exact references before allowing a same-name call to claim a row.
  for (const call of fallback) {
    const title = text(call?.label)
    const id = linkId(call?.id)
    if (!title || !id) continue
    const labels = new Set([title, ...(Array.isArray(call.labels) ? call.labels.map((s: unknown) => text(s)) : [])])
    const match = [...unmatched].find(key => labels.has(agents.get(key)!.title))
    if (match) {
      unmatched.delete(match)
      continue
    }
    const state = normalizeStepStatus(call.state)
    const at = time(call.at)
    agents.set('call:' + id, {
      id: 'call:' + id, title, status: state === 'failed' || state === 'skipped' || state === 'in_progress'
        ? state : 'unknown',
      summary: null, startedAt: null, settledAt: null, updatedAt: at
    })
  }
  let plan: TaskProgress | null = null
  const incrementalState = createIncrementalTaskState()
  for (const event of row.plans) {
    if (!event || typeof event.tool !== 'string' || !event.input) continue
    const parsed = parseProgressFromToolCall({ tool: event.tool, input: event.input as JsonValue,
      phase: 'after', incrementalState, now: time(event.at) ?? now })
    if (!parsed) {
      if (/^task_?update$/i.test(event.tool) && (event.input.taskId != null || event.input.id != null) &&
          /^(deleted|removed)$/i.test(String(event.input.status).trim())) plan = null
      continue
    }
    plan = {
      ...parsed,
      currentStepTitle: text(parsed.currentStepTitle) || null,
      steps: parsed.steps.map(step => ({ title: text(step.title), status: step.status }))
    }
  }
  return { agents: [...agents.values()], plan, partial: row.partial === true,
    ...(typeof row.alias === 'string' && SESSION.test(row.alias) ? { alias: row.alias } : {}) }
}

type Entry = { sample: Sample | null; at: number; question: string; version: number; running: boolean; failed?: boolean }
type Target = Pick<AgentTaskItem, 'sessionId' | 'hostId' | 'state' | 'tracking' | 'updatedAt' | 'progress' | 'conversation'>
type Request = { id: string; key: string; question: string; version: number; running: boolean }

// One in-flight read per allowed host. The caller only looks at memory while
// building snapshots, including on the first render and during SSH outages.
export class ConversationCache {
  private entries = new Map<string, Entry>()
  private firstCheck = new Map<string, number>()
  private busy = new Set<string>()
  private next = new Map<string, number>()
  private failures = new Map<string, number>()
  private tracked = new Set<string>()
  private aliases = new Map<string, string>()
  private controller = new AbortController()

  constructor(private reader: JournalReader, private changed: (host: string, failed: boolean) => void,
    private remoteAllowed: (host: string) => boolean = () => false) {}

  dispose() {
    this.controller.abort()
    this.entries.clear()
    this.firstCheck.clear()
    this.aliases.clear()
  }

  // Hide only saved or idle provider copies while the canonical card is present.
  // Keep independent terminals, CLI identities and live attention signals.
  visible(tasks: AgentTaskItem[], confirmed: Set<string>) {
    if (!this.aliases.size) return tasks
    const hidden = new Set<string>()
    for (const task of tasks) {
      if (!task.tracking || !confirmed.has(task.tracking.key) || task.tracking.unavailable ||
          hostKey(task.hostId) !== 'local') continue
      const alias = this.aliases.get(task.tracking.key)
      if (alias) hidden.add(alias)
    }
    return tasks.filter(t => {
      if (!t.tracking || !hidden.has(t.tracking.key) || confirmed.has(t.tracking.key)) return true
      return !t.tracking.unavailable && (t.state !== 'idle' || t.outcome === 'failure' ||
        Boolean(t.terminalId || t.terminalHandle || t.tracking.manualPin))
    })
  }

  attach(task: Target, now: number) {
    if (task.tracking?.status !== 'tracked') return
    const host = hostKey(task.hostId)
    const entry = this.entries.get(host + ':' + normalizeSessionId(task.sessionId))
    if (!entry?.sample || entry.question !== task.tracking.question) return
    const { agents, plan, partial } = entry.sample
    if (plan && (!task.progress || plan.updatedAt >= task.progress.updatedAt)) task.progress = plan
    if (agents.length || plan || partial) {
      const displayed = task.state === 'working' ? agents : agents.map(a =>
        a.id.startsWith('call:') && a.status === 'in_progress' ? { ...a, status: 'unknown' as const } : a)
      task.conversation = { agents: displayed, partial, sampledAt: entry.at,
        stale: Boolean(task.tracking.unavailable || entry.failed) || this.failures.has(host) ||
          now - entry.at > (task.state === 'working' ? 60_000 : 360_000) }
    }
  }

  // Let an initial, bounded journal read win the race with the optional AI
  // estimate. Neither a busy queue nor a failing host can suppress it forever.
  pending(task: Target, confirmed: Set<string>, now: number) {
    const host = hostKey(task.hostId)
    const id = normalizeSessionId(task.sessionId)
    const key = host + ':' + id
    if (!id || !SESSION.test(id) || (host !== 'local' && !this.remoteAllowed(host)) ||
        !confirmed.has(key) || this.failures.has(host) ||
        this.entries.get(key)?.question === task.tracking?.question) return false
    if (!this.firstCheck.has(key)) this.firstCheck.set(key, now)
    // Include the 12 s host throttle, next 18 s panel refresh and SSH timeout.
    return now - this.firstCheck.get(key)! < 37_000
  }

  refresh(tasks: Target[], confirmed: Set<string>, now: number) {
    if (this.controller.signal.aborted) return
    const batches = new Map<string, Request[]>()
    const keep = new Set<string>()
    for (const task of tasks) {
      const id = normalizeSessionId(task.sessionId)
      const host = hostKey(task.hostId)
      if (!id || !SESSION.test(id) || (host !== 'local' && !this.remoteAllowed(host)) ||
          task.tracking?.status !== 'tracked') continue
      const key = host + ':' + id
      const { question, unavailable } = task.tracking
      const entry = this.entries.get(key)
      const running = task.state === 'working'
      const same = entry?.question === question
      if (keep.has(key)) continue
      keep.add(key)
      if (unavailable || !confirmed.has(key) || this.busy.has(host) || now < (this.next.get(host) ?? 0)) continue
      if (same && entry.running === running && (running || entry.version === task.updatedAt) &&
          now - entry.at < (running || entry.failed ? 15_000 : 300_000)) continue
      const batch = batches.get(host) ?? []
      batch.push({ id, key, question, version: task.updatedAt, running })
      batches.set(host, batch)
    }
    this.tracked = keep
    for (const key of this.aliases.keys()) if (!confirmed.has(key)) this.aliases.delete(key)
    for (const host of this.failures.keys()) {
      if ([...keep].some(key => key.startsWith(host + ':'))) continue
      this.failures.delete(host)
      this.next.delete(host)
      queueMicrotask(() => {
        if (!this.controller.signal.aborted && !this.failures.has(host)) this.changed(host, false)
      })
    }
    for (const key of this.entries.keys()) if (!keep.has(key)) this.entries.delete(key)
    for (const key of this.firstCheck.keys()) if (!keep.has(key)) this.firstCheck.delete(key)
    for (const [host, batch] of batches) {
      batch.sort((a, b) => (this.entries.get(a.key)?.at ?? 0) - (this.entries.get(b.key)?.at ?? 0))
      void this.read(host, batch.slice(0, BATCH), now)
    }
  }

  private async read(host: string, batch: Request[], now: number) {
    this.busy.add(host)
    this.next.set(host, now + 12_000)
    const { signal } = this.controller
    try {
      const rows = await this.reader(host, batch.map(r => r.id), signal)
      if (signal.aborted) return
      for (const r of batch) {
        if (!this.tracked.has(r.key)) continue
        try {
          const sample = parseJournal(rows[r.id], now)
          this.entries.set(r.key, { ...r, sample, at: now })
          if (host === 'local' && sample?.alias && r.id !== sample.alias) this.aliases.set(r.key, 'local:' + sample.alias)
          else this.aliases.delete(r.key)
        } catch {
          const last = this.entries.get(r.key)
          this.entries.set(r.key, last?.question === r.question
            ? { ...last, failed: true }
            : { ...r, sample: { agents: [], plan: null, partial: true }, at: now, failed: true })
        }
        this.firstCheck.delete(r.key)
      }
      this.failures.delete(host)
    } catch {
      if (signal.aborted || !batch.some(r => this.tracked.has(r.key))) return
      const count = Math.min(4, (this.failures.get(host) ?? 0) + 1)
      this.failures.set(host, count)
      this.next.set(host, now + 15_000 * 2 ** count)
    } finally {
      this.busy.delete(host)
    }
    if (!signal.aborted) this.changed(host, this.failures.has(host))
  }
}
