import type { JsonValue, OrcaWorkerApi } from 'orca/worker'
import type { AgentTaskItem, TrackingAction, TrackingView, TaskProgress } from './protocol'
import type { CliAgentEntry, OrcaCliCollector } from './orca-cli'
import { clean, context, digest, estimate, MODEL, RelayUnavailable } from './summary'
import { decodeLedger, encodeLedger, prune, type Card, type Ledger } from './ledger'
import { hostKey, needsAttention, normalizeSessionId } from './utils'

export const STORE = 'monitor.progress.v1'
export class TrackingError extends Error {}
type Job = { key: string; sourceHash: string; host: string; session: string; asked: string | null; said: string | null }
type Reader = NonNullable<OrcaCliCollector['readRecent']>
type Store = Pick<OrcaWorkerApi['storage'], 'get' | 'set'>

function cardOf(t: AgentTaskItem): Card {
  return { hostId: hostKey(t.hostId), sessionId: normalizeSessionId(t.sessionId),
    hostName: clean(t.hostName, 60), title: clean(t.title, 96) || '会话',
    workspaceName: clean(t.workspaceName, 64), projectName: clean(t.projectName, 64), updatedAt: t.updatedAt }
}

// Preserve a minimal, non-actionable row during disconnection. Never revive a stale terminal handle.
function offline(key: string, card: Card): AgentTaskItem {
  return {
    ...card, id: 'saved:' + key, source: 'cli', state: 'idle', outcome: null, isRemote: card.hostId !== 'local',
    workspaceId: null, workspaceKind: null, projectId: null, branch: null, pathShort: null, botName: null,
    terminalId: null, terminalTitle: null, paneKey: null, agent: null, taskTitle: null, startedAt: null,
    lastEventAt: null, silentMs: null, stalled: false, focused: false, unread: false, canFocus: false,
    canResume: false, messageCount: null, totalTokens: null, lastAsked: null, lastSaid: null,
    latestTool: null, progress: null, toolBreakdown: null
  }
}

function savedPlan(plan: TaskProgress): TaskProgress {
  return { ...plan, sourceTool: clean(plan.sourceTool, 40),
    currentStepTitle: clean(plan.currentStepTitle ?? '', 80) || null,
    steps: plan.steps.slice(0, 40).map(s => ({ title: clean(s.title, 80), status: s.status })) }
}

export class ProgressTracker {
  private ledger?: Ledger
  private lastSaved = ''
  private writes = Promise.resolve()
  private saveQueued = false
  private retrySaveAt = 0
  private relayFailures = 0
  private pausedUntil = 0
  private pausedByUser = false
  private pendingAction?: Promise<void>
  private readonly present = new Set<string>()
  private pending = new Map<string, Job>()
  private running = new Map<string, { job: Job; controller: AbortController }>()
  private failures = new Map<string, { hash: string; count: number; retry: number }>()
  private previousState = new Map<string, AgentTaskItem['state']>()
  private available = new Map<string, AgentTaskItem>()
  private closed = false
  storageError = false

  constructor(private store: Store, private changed: () => void, private read?: Reader,
    private summarize: typeof estimate = estimate,
    private prepare?: () => Promise<string>,
    private readerAvailable = () => Boolean(this.read)) {}

  get aiEnabled() { return !!this.ledger && !this.pausedByUser && this.ledger.aiEnabled !== false }

  private notify() {
    if (!this.closed) {
      try { this.changed() } catch { /* panel detached; next snapshot reads the cache */ }
    }
  }

  async load() {
    try {
      const value = await this.store.get(STORE)
      if (this.closed) return
      this.ledger = decodeLedger(value)
      this.lastSaved = JSON.stringify(value)
    } catch {
      this.storageError = true // Never overwrite an unreadable ledger with a fresh one.
    }
  }

  private async persist(data: Ledger) {
    if (this.closed) throw new TrackingError('插件已更新')
    try {
      const value = encodeLedger(data)
      if (value !== this.lastSaved) {
        await this.store.set(STORE, JSON.parse(value) as JsonValue)
        this.lastSaved = value
      }
      this.storageError = false
      this.retrySaveAt = 0
    } catch {
      this.storageError = true
      this.retrySaveAt = Date.now() + 18000
      throw new TrackingError('未能保存，请检查插件存储')
    }
  }

  // Serialize at dequeue time. A background snapshot never captures a tentative action.
  private save() {
    if (this.closed || this.saveQueued || Date.now() < this.retrySaveAt) return this.writes
    this.saveQueued = true
    this.writes = this.writes.then(async () => {
      this.saveQueued = false
      if (this.closed || !this.ledger) return
      const wasError = this.storageError
      await this.persist(this.ledger).catch(() => {})
      if (wasError !== this.storageError) this.notify()
    })
    return this.writes
  }

  // Only commit the detached draft after storage succeeds. While waiting, render
  // from a disposable copy and let completed jobs wait for the transaction.
  private transact(edit: (draft: Ledger) => void) {
    if (this.closed || !this.ledger || this.pendingAction) return Promise.reject(new TrackingError('状态已变化，请刷新'))
    const work = this.writes.then(async () => {
      if (this.closed || !this.ledger) throw new TrackingError('插件已更新')
      const draft = JSON.parse(JSON.stringify(this.ledger)) as Ledger
      edit(draft)
      await this.persist(draft)
      if (this.closed) throw new TrackingError('插件已更新')
      this.ledger = draft
    })
    this.pendingAction = work.finally(() => { this.pendingAction = undefined })
    this.writes = this.pendingAction.catch(() => {})
    return this.pendingAction
  }

  async setAI(enabled: boolean) {
    if (typeof enabled !== 'boolean' || this.pendingAction) throw new TrackingError('请稍后重试')
    if (!enabled) {
      this.pausedByUser = true
      this.pending.clear()
      for (const work of this.running.values()) work.controller.abort()
    }
    await this.transact(data => { data.aiEnabled = enabled })
    this.pausedByUser = !enabled
    this.pausedUntil = this.relayFailures = 0
    this.failures.clear()
  }

  reconcile(tasks: AgentTaskItem[], rows: CliAgentEntry[], now: number,
            attachConversation?: (task: AgentTaskItem) => boolean) {
    if (!this.ledger || this.closed) return
    const staging = Boolean(this.pendingAction)
    const data: Ledger = staging ? JSON.parse(JSON.stringify(this.ledger)) : this.ledger
    const keyFor = (host: string, sid: string) => hostKey(host) + ':' + sid
    const cli = new Map(rows.filter(r => r.sessionId).map(r => [keyFor(r.hostId, normalizeSessionId(r.sessionId)!), r]))
    this.available.clear()
    this.present.clear()
    if (!staging) this.pending.clear()
    if (!data.initializedAt && tasks.some(t => t.state !== 'history' && t.sessionId)) data.initializedAt = now
    const jobs = new Set<string>()
    const visit = (t: AgentTaskItem, unavailable = false) => {
      const session = normalizeSessionId(t.sessionId)
      if (!session || t.state === 'history' || t.source === 'workspace') return
      const key = keyFor(t.hostId, session)
      if (this.available.has(key)) {
        t.tracking = this.available.get(key)!.tracking
        if (t.tracking?.status === 'tracked') attachConversation?.(t)
        return
      }
      this.available.set(key, t)
      if (!unavailable) this.present.add(key)
      const row = cli.get(key)
      const old = data.seen[key]
      const asked = row?.lastAsked ?? (t.source === 'cli' ? t.lastAsked : null)
      const said = row?.lastSaid ?? (t.source === 'cli' ? t.lastSaid : null)
      const updatedAt = row?.updatedAt ?? t.updatedAt
      const question = row?.questionHash || (asked ? digest(asked) : '')
      const fresh = !unavailable && (!old || updatedAt >= old.updatedAt)
      // A disappearing preview, a later reply, or a clock change is not a user turn.
      const completed = data.completed[key]
      const latePreview = completed && !old?.question && (row?.syntheticTime || updatedAt <= completed.completedAt)
      const newQuestion = fresh && question && old && question !== old.question && !latePreview &&
        (old.question || updatedAt > (completed?.completedAt ?? old.updatedAt))
      const reply = row?.replyHash || (said ? digest(said) : newQuestion ? '' : old?.reply ?? '')
      const effectiveQuestion = question || old?.question || ''
      const sourceHash = digest(JSON.stringify([effectiveQuestion, reply, effectiveQuestion || reply ? null : updatedAt]))
      const anchor = fresh && !latePreview && (asked || said || !old || (row && !row.syntheticTime && !old.question))
        ? { question: effectiveQuestion, reply, sourceHash, updatedAt } : old
      if (!anchor) return
      data.seen[key] = anchor
      const recent = !row?.syntheticTime && updatedAt >= now - 86_400_000
      if (newQuestion || (!completed && ((!old && recent) || t.state === 'working' || needsAttention(t)))) {
        delete data.completed[key]
        if (!data.tracked[key]) data.tracked[key] = { firstAt: now, manualPin: false, card: cardOf(t) }
        if (newQuestion) delete data.tracked[key].plan
      }
      const active = data.tracked[key]
      const view: TrackingView = { key, question: anchor.question, manualPin: active?.manualPin ?? false,
        status: active ? 'tracked' : data.completed[key] ? 'completed' : 'available', unavailable }
      t.tracking = view
      if (!active) return
      if (fresh) active.card = cardOf(t)
      if (t.state === 'working' && this.previousState.get(key) !== 'working') delete active.plan
      if (!staging) this.previousState.set(key, t.state)
      if (t.progress?.steps.length) active.plan = savedPlan(t.progress)
      else if (active.plan) t.progress = active.plan
      // Journal data is display-only. Never copy it to the ledger or the AI request.
      const awaitingPlan = attachConversation?.(t)
      if (t.progress?.steps.length || awaitingPlan) return
      // Streaming replies churn the preview every poll. Wait for a stable turn.
      if (t.state === 'working') return
      const cached = data.aiSummaries[key]
      if (cached?.model === MODEL && cached.sourceHash === anchor.sourceHash) {
        view.estimate = { stage: cached.stage, percent: cached.percent, summary: cached.summary }
        return
      }
      const failed = this.failures.get(key)
      if (failed && failed.hash !== anchor.sourceHash) this.failures.delete(key)
      if (this.aiEnabled && this.readerAvailable() && now >= this.pausedUntil && row && fresh && !unavailable && (asked || said || !row.syntheticTime) &&
          (!failed || failed.hash !== anchor.sourceHash || now >= failed.retry)) {
        jobs.add(key)
        view.pending = true
        const current = this.running.get(key)
        if (!staging && (current?.job.sourceHash !== anchor.sourceHash || current.controller.signal.aborted)) {
          this.pending.set(key, { key, host: hostKey(t.hostId), session, asked, said, sourceHash: anchor.sourceHash })
        }
      } else {
        view.fallback = clean(said || asked || '', 36) || (unavailable ? '等待重新连接' : '打开对话查看最近进展')
      }
    }
    // Prioritize what is visible on the dashboard, without changing the snapshot's order.
    const rank = (t: AgentTaskItem) => needsAttention(t) ? 0 : t.state === 'working' ? 1 :
      data.tracked[keyFor(t.hostId, normalizeSessionId(t.sessionId) ?? '')]?.manualPin ? 2 : 3
    for (const t of tasks.slice().sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)) visit(t)
    for (const [key, item] of Object.entries(data.tracked)) {
      if (this.available.has(key)) continue
      const missing = offline(key, item.card)
      visit(missing, true)
      tasks.push(missing)
    }
    if (staging) return
    prune(data, this.present, now)
    for (const map of [this.previousState, this.failures]) {
      for (const key of map.keys()) if (!this.present.has(key) || !data.tracked[key]) map.delete(key)
    }
    for (const [key, work] of this.running) {
      if (!jobs.has(key) || data.seen[key]?.sourceHash !== work.job.sourceHash) work.controller.abort()
    }
    void this.save()
    this.pump()
  }

  async act(key: string, action: TrackingAction, question: string, now: number) {
    await this.transact(data => {
      const task = this.available.get(key)
      const completed = data.completed[key]
      if (!Object.hasOwn(data.seen, key) || data.seen[key].question !== question ||
          (!task && !(action === 'undo' && completed))) throw new TrackingError('任务已变化，请刷新')
      const active = data.tracked[key]
      if (action === 'refresh' && active) {
        if (!this.aiEnabled) throw new TrackingError('请先在工具页启用 AI 总结')
        if (this.pausedUntil > now) throw new TrackingError('总结服务暂不可用，稍后自动重试')
        if (task?.progress || task?.state === 'working' || task?.tracking?.unavailable ||
            !this.readerAvailable() || this.running.has(key)) throw new TrackingError('当前无法刷新总结')
        delete data.aiSummaries[key]
      } else if (action === 'complete' && active) {
        if (task?.state !== 'idle' || task.outcome === 'failure') throw new TrackingError('请先处理运行或异常状态')
        data.completed[key] = { ...data.seen[key], completedAt: now, ...active }
        delete data.tracked[key]
        delete data.aiSummaries[key]
      } else if ((action === 'join' || (action === 'undo' && completed)) && !active) {
        data.tracked[key] = { firstAt: completed?.firstAt ?? now, plan: completed?.plan,
          manualPin: action === 'join' || Boolean(completed?.manualPin), card: task ? cardOf(task) : completed!.card }
        delete data.completed[key]
      } else throw new TrackingError('操作已失效，请刷新')
    })
    this.failures.delete(key)
    if (action === 'complete') {
      this.pending.delete(key)
      this.running.get(key)?.controller.abort()
    }
  }

  private pump() {
    if (this.closed || !this.read || !this.aiEnabled || Date.now() < this.pausedUntil) return
    for (const [key, job] of this.pending) {
      if (this.running.size >= 2) return
      if (this.running.has(key)) continue
      this.pending.delete(key)
      const controller = new AbortController()
      this.running.set(key, { job, controller })
      void this.run(job, controller.signal)
    }
  }

  private async run(job: Job, signal: AbortSignal) {
    const { key, sourceHash } = job
    let relay = true
    try {
      const token = this.prepare ? await this.prepare() : null
      signal.throwIfAborted()
      relay = false
      const entries = await this.read!(job.host, job.session, signal)
      signal.throwIfAborted()
      relay = true
      const result = await this.summarize(context(job.asked, job.said, entries), signal, undefined,
        token ? () => token : undefined)
      while (this.pendingAction) await this.pendingAction.catch(() => {})
      if (signal.aborted || this.closed || this.ledger?.seen[key]?.sourceHash !== sourceHash || !this.ledger.tracked[key]) return
      this.relayFailures = 0
      this.ledger.aiSummaries[key] = { ...result, sourceHash, generatedAt: Date.now(), model: MODEL }
      this.failures.delete(key)
      await this.save()
    } catch (error) {
      if (!signal.aborted && !this.closed) {
        if (relay && ((error instanceof RelayUnavailable && error.auth) || ++this.relayFailures >= 3)) {
          this.pausedUntil = Date.now() + 120000
          this.pending.clear()
        }
        const count = (this.failures.get(key)?.count ?? 0) + 1
        this.failures.set(key, { count, hash: sourceHash, retry: Date.now() + Math.min(1800000, 30000 * 2 ** (count - 1)) })
      }
    } finally {
      this.running.delete(key)
      if (!signal.aborted) this.notify()
      this.pump()
    }
  }

  dispose() {
    this.closed = true
    this.pending.clear()
    for (const work of this.running.values()) work.controller.abort()
  }
}
