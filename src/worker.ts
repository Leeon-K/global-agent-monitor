import { ProgressTracker, TrackingError } from './tracking'
import { loadRemoteTargets, type RemoteTargets } from './journal-config'
import { ConversationCache } from './conversation'
import { clean, digest, relayConfig } from './summary'
import { localJournal, readJournal } from './journal-reader'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import {
  getActiveOrcaCliCollector,
  type BotItemShowDetail,
  type BotWorkEntry,
  type CliAgentEntry,
  type CliRepoEntry
} from './orca-cli'
import {
  computeBotItemProgress,
  createEmptyToolBreakdown,
  createIncrementalTaskState,
  parseProgressFromToolCall,
  recordToolInBreakdown,
  type IncrementalTaskState
} from './progress-parser'
import type {
  AgentOutcome,
  AgentState,
  AgentTaskItem,
  AutomationItem,
  BotItem,
  ConversationAgent,
  HostProject,
  HostStatus,
  LinkedAgentInfo,
  MonitorCounts,
  MonitorSnapshot,
  ProjectSummary,
  TaskDetailEvent,
  TaskDetailPayload,
  TaskProgress,
  TaskToolPreview,
  ToolActivityItem,
  ToolBreakdown,
  WorkspaceStatusState,
  WorkspaceSummary
} from './protocol'
import {
  basenameFromPath,
  buildStatusBarSummary,
  compareBotItems,
  compareTasks,
  extractPaneSessionIds,
  hostKey,
  isResumableAgent,
  isToolOutputError,
  mapRawAgentState,
  MAX_TOOL_ACTIVITIES,
  needsAttention as agentNeedsAttention,
  normalizeBranchName,
  normalizePathForMatch,
  normalizeSessionId,
  normalizeTerminalId,
  normalizeTitleForMatch,
  shortenPath,
  STALL_THRESHOLD_MS,
  summarizeToolPayload,
  titlesMatch,
  terminalHandleOf,
  truncateText
} from './utils'

const STATUS_BAR_ITEM_ID = 'monitor-summary'
const OPEN_COMMAND_ID = 'global-agent-monitor.open'
const MAX_QUERIED_WORKSPACES = 24
const MAX_HISTORY_SESSIONS = 25
const QUERY_BATCH_SIZE = 6
const CLI_REFRESH_INTERVAL_MS = 18_000
const TASK_DETAIL_CACHE_TTL_MS = 15_000
const MAX_PREFETCH_BOT_ITEMS = 6
const PREFETCH_CONCURRENCY = 3
const PREFETCH_TIMEOUT_MS = 3_000
const RECENT_PROGRESS_TTL_MS = 30 * 60 * 1000

interface CachedAgentProgress {
  progress: TaskProgress
  terminalId: string | null
  workspaceId: string | null
  agent: string | null
  sessionId: string | null
  title: string | null
  botName: string | null
  updatedAt: number
}

interface CachedTaskDetail {
  detail: BotItemShowDetail
  fetchedAt: number
}

interface LiveAgentRecord {
  key: string
  workspaceId: string | null
  terminalId: string | null
  paneKey: string | null
  title: string | null
  agent: string | null
  state: AgentState
  outcome: AgentOutcome | null
  startedAt: number | null
  updatedAt: number
  lastEventAt: number
  sessionId: string | null
  taskTitle: string | null
}

interface SessionRecord {
  sessionId: string
  agent: string
  title: string
  workspaceId: string | null
  hostId: string
  branch: string | null
  createdAt: number | null
  updatedAt: number
  messageCount: number
  totalTokens: number
  running: boolean
}

let activeDisposables: Disposable[] = []
let activeRefreshTimer: ReturnType<typeof setInterval> | null = null

function errorCodeOf(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return 'action_failed'
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function isUnavailableError(code: string): boolean {
  return (
    code === 'unknown_method' ||
    code === 'capability_denied' ||
    code === 'not_permitted' ||
    code === 'unavailable'
  )
}

async function runInBatches<T>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize)
    await Promise.all(slice.map((item) => worker(item)))
  }
}

function mapWorkspaceStatusToAgentState(status: WorkspaceStatusState | null): AgentState | null {
  switch (status) {
    case 'permission':
      return 'waiting'
    case 'working':
      return 'working'
    case 'done':
      // Turn ended -> idle standby, NEVER labelled "已完成"
      return 'idle'
    default:
      return null
  }
}

function mapAgentStateToWorkspaceStatus(state: AgentState): WorkspaceStatusState {
  switch (state) {
    case 'blocked':
    case 'waiting':
      return 'permission'
    case 'working':
      return 'working'
    case 'idle':
    case 'history':
      return 'done'
  }
}

function buildTargetKeys(
  terminalId: string | null | undefined,
  workspaceId: string | null | undefined,
  agent: string | null | undefined
): string[] {
  const keys: string[] = []
  if (terminalId) keys.push(`terminal:${terminalId}`)
  if (workspaceId && agent) keys.push(`ws:${workspaceId}:agent:${agent}`)
  if (workspaceId) keys.push(`ws:${workspaceId}`)
  return keys
}

function isGenericSessionTitle(title: string | null | undefined): boolean {
  const norm = normalizeTitleForMatch(title)
  if (!norm) return true
  if (norm === '未命名 agent 会话') return true
  if (norm.endsWith(' 会话') || norm.endsWith(' agent') || norm.endsWith(' 任务会话')) {
    return norm.length <= 24
  }
  return false
}

function workingTaskScore(task: AgentTaskItem): number {
  let score = 0
  if (task.latestTool?.status === 'running') score += 100
  else if (task.latestTool) score += 40
  if (task.progress) score += 50
  if (task.unread) score += 20
  if (task.source === 'agent') score += 15
  else if (task.source === 'cli') score += 10
  if (task.terminalId) score += 5
  return score
}

function maxNullableNumber(a: number | null, b: number | null): number | null {
  if (a === null) return b
  if (b === null) return a
  return Math.max(a, b)
}

/**
 * Gently fuse duplicate `working` cards for the same restarted conversation
 * (same hostId + same normalized workspace path / workspaceId + same agent + same non-empty non-generic title,
 * even when Orca assigned a new sessionId after reconnect/restart).
 */
function deduplicateWorkingTasks(
  tasks: AgentTaskItem[],
  workspaces: Map<string, WorkspaceSummary>,
  confirmed: Set<string>
): AgentTaskItem[] {
  const result: AgentTaskItem[] = []

  const getNormPath = (task: AgentTaskItem): string | null => {
    if (task.workspaceId) {
      const ws = workspaces.get(task.workspaceId)
      if (ws?.path) return normalizePathForMatch(ws.path)
    }
    return normalizePathForMatch(task.pathShort)
  }

  const sameWorkspace = (a: AgentTaskItem, b: AgentTaskItem): boolean => {
    if (a.workspaceId && b.workspaceId) return a.workspaceId === b.workspaceId
    const pa = getNormPath(a)
    const pb = getNormPath(b)
    if (pa && pb && pa === pb) return true
    return false
  }

  const sameAgent = (a: string | null, b: string | null): boolean => {
    if (!a || !b) return false
    return a.trim().toLowerCase() === b.trim().toLowerCase()
  }

  const mergePair = (primary: AgentTaskItem, secondary: AgentTaskItem): AgentTaskItem => {
    const updatedAt = Math.max(primary.updatedAt, secondary.updatedAt)
    const lastEventAt = maxNullableNumber(primary.lastEventAt, secondary.lastEventAt)
    return {
      ...primary,
      workspaceId: primary.workspaceId ?? secondary.workspaceId,
      terminalId: primary.terminalId ?? secondary.terminalId,
      terminalHandle: primary.terminalHandle ?? secondary.terminalHandle ?? null,
      terminalTitle: primary.terminalTitle ?? secondary.terminalTitle,
      paneKey: primary.paneKey ?? secondary.paneKey,
      sessionId: primary.sessionId ?? secondary.sessionId,
      botName: primary.botName ?? secondary.botName,
      branch: primary.branch ?? secondary.branch,
      taskTitle: primary.taskTitle ?? secondary.taskTitle,
      startedAt:
        primary.startedAt !== null && secondary.startedAt !== null
          ? Math.min(primary.startedAt, secondary.startedAt)
          : (primary.startedAt ?? secondary.startedAt),
      updatedAt,
      lastEventAt,
      silentMs:
        primary.silentMs !== null && secondary.silentMs !== null
          ? Math.min(primary.silentMs, secondary.silentMs)
          : (primary.silentMs ?? secondary.silentMs),
      stalled: primary.stalled && secondary.stalled,
      focused: primary.focused || secondary.focused,
      unread: primary.unread || secondary.unread,
      canFocus: primary.canFocus || secondary.canFocus,
      messageCount: maxNullableNumber(primary.messageCount, secondary.messageCount),
      totalTokens: maxNullableNumber(primary.totalTokens, secondary.totalTokens),
      lastAsked: primary.lastAsked ?? secondary.lastAsked,
      lastSaid: primary.lastSaid ?? secondary.lastSaid,
      latestTool: primary.latestTool ?? secondary.latestTool,
      progress: primary.progress ?? secondary.progress,
      toolBreakdown: primary.toolBreakdown ?? secondary.toolBreakdown
    }
  }

  for (const task of tasks) {
    if (task.state !== 'working' || isGenericSessionTitle(task.title)) {
      result.push(task)
      continue
    }

    const matchIdx = result.findIndex((existing) => {
      if (existing.state !== 'working') return false
      if (hostKey(existing.hostId) !== hostKey(task.hostId)) return false
      // Two simultaneous CLI sessions are distinct even if their generated titles match.
      if (normalizeSessionId(existing.sessionId) !== normalizeSessionId(task.sessionId) &&
          confirmed.has(hostKey(existing.hostId) + ':' + normalizeSessionId(existing.sessionId)) &&
          confirmed.has(hostKey(task.hostId) + ':' + normalizeSessionId(task.sessionId))) return false
      if (!sameAgent(existing.agent, task.agent)) return false
      if (!sameWorkspace(existing, task)) return false
      if (isGenericSessionTitle(existing.title)) return false
      return titlesMatch(existing.title, task.title)
    })

    if (matchIdx === -1) {
      result.push(task)
      continue
    }

    const existing = result[matchIdx]
    const existingScore = workingTaskScore(existing)
    const incomingScore = workingTaskScore(task)
    const incomingWins =
      incomingScore > existingScore ||
      (incomingScore === existingScore && task.updatedAt > existing.updatedAt)

    result[matchIdx] = incomingWins
      ? mergePair(task, existing)
      : mergePair(existing, task)
  }

  return result
}

// Orca validates the structured clone before JSON serialization. Omit optional
// undefined fields at every depth, without mutating shared CLI/host records.
function panelJson<T>(payload: T): T {
  return JSON.parse(JSON.stringify(payload))
}

export default function activate(orca: OrcaWorkerApi): void {
  function handlePanel<K extends keyof PluginRequests>(
    name: K,
    handler: (input: PluginRequestInput<K>) => Promise<PluginRequestOutput<K>>
  ): Disposable {
    return orca.panels.handle(name, async input => panelJson(await handler(input)))
  }

  function postSnapshot(snapshot: MonitorSnapshot) {
    orca.panels.post('monitor.snapshot', panelJson(snapshot))
  }

  const disposables: Disposable[] = []
  activeDisposables = disposables
  let disposed = false
  let jumping = false
  disposables.push({ dispose: () => { disposed = true } })

  const tracker = new ProgressTracker(orca.storage, () => {
    if (!disposed && initialized) broadcastSnapshot()
  }, (host, session, signal) => {
    const collector = getActiveOrcaCliCollector()
    if (!collector.readRecent) throw Error('history unavailable')
    return collector.readRecent(host, session, signal)
  }, undefined, relayConfig, () => Boolean(getActiveOrcaCliCollector().readRecent))
  const trackingReady = tracker.load()
  disposables.push(tracker)
  let remoteTargets: RemoteTargets = new Map()
  const conversations = new ConversationCache((host, ids, signal) => {
    const reader = getActiveOrcaCliCollector().readJournal
    if (!reader) throw Error('journal unavailable')
    return reader(host, ids, signal, remoteTargets)
  }, (host, failed) => {
    if (disposed || !initialized) return
    const key = digest(host).slice(0, 12)
    const source = host === 'local' ? 'journal.local' : 'journal.remote.' + key
    if (failed) {
      const name = clean(cliHosts.find(row => row.id === host)?.name ?? '', 60)
      const label = host === 'local' ? '本机' : name || '远端 ' + key
      recordDegraded(source, label + ' 的对话拆解暂不可用，稍后自动重试')
    } else clearDegraded(source)
    broadcastSnapshot()
  }, host => remoteTargets.has(host))
  disposables.push(conversations)

  const projects = new Map<string, ProjectSummary>()
  const workspaces = new Map<string, WorkspaceSummary>()
  const workspaceAliases = new Map<string, string>()
  const pathToWorkspace = new Map<string, string>()
  const terminalsByWorkspace = new Map<string, Map<string, string>>()
  const terminalToWorkspace = new Map<string, string>()
  const liveAgents = new Map<string, LiveAgentRecord>()
  const sessions = new Map<string, SessionRecord>()

  // Telemetry & progress tracking (bound by terminalId / workspaceId+agent / workspaceId)
  const progressByTarget = new Map<string, TaskProgress>()
  const incrementalTasksByTarget = new Map<string, IncrementalTaskState>()
  const toolBreakdownByTarget = new Map<string, ToolBreakdown>()
  const lastToolEventByTarget = new Map<string, number>()

  // Persistent in-memory Agent progress index (survives turn end so Bot task cards & detail view retain latest todo list)
  const recentProgressIndex = new Map<string, CachedAgentProgress>()

  // Cross-host & Bot Items state collected from `orca` CLI
  let cliAgents: CliAgentEntry[] = []
  let cliRepos: CliRepoEntry[] = []
  let cliBotItems: BotItem[] = []
  let cliBotWorks: BotWorkEntry[] = []
  const taskDetailCache = new Map<string, CachedTaskDetail>()
  let cliHosts: HostStatus[] = [
    {
      id: 'local',
      name: '本机',
      isLocal: true,
      reachable: true,
      error: null,
      agentCount: 0,
      workingCount: 0,
      projectCount: 0
    }
  ]
  let cliAvailable = true
  let cliUpdatedAt: number | null = null

  let automations: AutomationItem[] = []
  let toolActivities: ToolActivityItem[] = []
  let focusedWorkspaceId: string | null = null
  const degradedMap = new Map<string, string>()

  let initialized = false
  let refreshPromise: Promise<MonitorSnapshot> | null = null
  let cliRefreshPromise: Promise<void> | null = null
  let toolSeq = 0

  const supportsMinor = (minMinor: number): boolean =>
    orca.api.major > 1 || (orca.api.major === 1 && orca.api.minor >= minMinor)

  const recordDegraded = (feature: string, reason: string): void => {
    degradedMap.set(feature, reason)
  }

  const clearDegraded = (feature: string): void => {
    degradedMap.delete(feature)
  }

  // Resolve the allowlist before tracking can schedule the first AI estimate.
  // A stalled filesystem must not hold the first snapshot indefinitely.
  const journalReady = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const targets = await Promise.race([
        loadRemoteTargets(),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1500) })
      ])
      if (!targets) throw Error('invalid journal configuration')
      remoteTargets = targets
    } catch {
      recordDegraded('journal.config', '远端映射配置无效或读取超时，已停用远端会话库采集')
    } finally {
      clearTimeout(timer)
    }
  })()

  const resolveWorkspaceId = (rawId: string | null | undefined, path?: string | null): string | null => {
    if (rawId) {
      if (workspaces.has(rawId)) return rawId
      const aliased = workspaceAliases.get(rawId)
      if (aliased && workspaces.has(aliased)) return aliased
    }
    const normPath = normalizePathForMatch(path)
    if (normPath) {
      const byPath = pathToWorkspace.get(normPath)
      if (byPath && workspaces.has(byPath)) return byPath
    }
    return rawId ?? null
  }

  const findProjectForPath = (wsPath: string): ProjectSummary | null => {
    let best: ProjectSummary | null = null
    for (const project of projects.values()) {
      if (!project.path) continue
      if (
        wsPath === project.path ||
        wsPath.startsWith(`${project.path}/`) ||
        wsPath.startsWith(`${project.path}\\`)
      ) {
        if (!best || project.path.length > best.path.length) {
          best = project
        }
      }
    }
    return best
  }

  const lookupTelemetry = <T>(
    map: Map<string, T>,
    terminalId: string | null,
    workspaceId: string | null,
    agent: string | null
  ): T | null => {
    for (const key of buildTargetKeys(terminalId, workspaceId, agent)) {
      const found = map.get(key)
      if (found !== undefined) return found
    }
    return null
  }

  const clearTurnTelemetry = (
    terminalId: string | null,
    workspaceId: string | null,
    agent: string | null
  ): void => {
    for (const key of buildTargetKeys(terminalId, workspaceId, agent)) {
      toolBreakdownByTarget.delete(key)
      progressByTarget.delete(key)
      incrementalTasksByTarget.delete(key)
    }
  }

  const findLatestToolForTask = (
    terminalId: string | null,
    workspaceId: string | null,
    agent: string | null
  ): TaskToolPreview | null => {
    let fallback: ToolActivityItem | null = null
    for (const item of toolActivities) {
      if (terminalId && item.terminalId === terminalId) {
        return {
          tool: item.tool,
          status: item.status,
          inputSummary: item.inputSummary,
          durationMs: item.durationMs,
          startedAt: item.startedAt
        }
      }
      if (!fallback && workspaceId && item.workspaceId === workspaceId) {
        if (!agent || item.agent === agent) {
          fallback = item
        }
      }
    }
    if (!fallback) return null
    return {
      tool: fallback.tool,
      status: fallback.status,
      inputSummary: fallback.inputSummary,
      durationMs: fallback.durationMs,
      startedAt: fallback.startedAt
    }
  }

  const computeStallInfo = (
    state: AgentState,
    lastEventAt: number | null,
    now: number
  ): { silentMs: number | null; stalled: boolean } => {
    if (state !== 'working' || lastEventAt === null) {
      return { silentMs: null, stalled: false }
    }
    const silentMs = Math.max(0, now - lastEventAt)
    return {
      silentMs,
      stalled: silentMs >= STALL_THRESHOLD_MS
    }
  }

  // The list owns lifecycle state. A detail from a previous revision must not
  // resurrect a closed task, even if it is within the normal prefetch TTL.
  const matchesList = (item: BotItem, detail: BotItemShowDetail): boolean =>
    item.uid === detail.item.uid && item.status === detail.item.status &&
    item.updatedAt <= detail.item.updatedAt

  const getCachedDetailForItem = (item: BotItem): CachedTaskDetail | null => {
    const cached = taskDetailCache.get(`uid:${item.uid}`)
    return cached && matchesList(item, cached.detail) ? cached : null
  }

  const storeTaskDetailCache = (detail: BotItemShowDetail, fetchedAt: number): void => {
    const current = cliBotItems.find(item => item.uid === detail.item.uid)
    if (current && !matchesList(current, detail)) return
    const entry: CachedTaskDetail = { detail, fetchedAt }
    taskDetailCache.set(`uid:${detail.item.uid}`, entry)
    if (detail.item.number !== null) {
      taskDetailCache.set(`num:${detail.item.number}`, entry)
    }
  }

  const prefetchActiveBotItemDetails = async (items: readonly BotItem[]): Promise<void> => {
    const collector = getActiveOrcaCliCollector()
    if (!collector.showBotItem) return
    const now = Date.now()
    const candidates = items
      .filter(
        (item) =>
          (item.status === 'needs_you' || item.status === 'in_progress' || item.status === 'waiting') &&
          item.number !== null
      )
      .filter((item) => {
        const cached = getCachedDetailForItem(item)
        return !cached || now - cached.fetchedAt >= TASK_DETAIL_CACHE_TTL_MS
      })
      .slice(0, MAX_PREFETCH_BOT_ITEMS)

    if (candidates.length === 0) return

    await runInBatches(candidates, PREFETCH_CONCURRENCY, async (item) => {
      try {
        const res = await collector.showBotItem!(item.number!, { timeoutMs: PREFETCH_TIMEOUT_MS })
        if (res.ok && res.detail) {
          storeTaskDetailCache(res.detail, Date.now())
        }
      } catch {
        // Prefetch is best-effort and must never disrupt snapshot refresh
      }
    })
  }

  const refreshCliData = async (force: boolean): Promise<void> => {
    const now = Date.now()
    if (!force && cliUpdatedAt !== null && now - cliUpdatedAt < CLI_REFRESH_INTERVAL_MS) {
      return
    }
    if (cliRefreshPromise) return cliRefreshPromise

    cliRefreshPromise = (async () => {
      try {
        const collector = getActiveOrcaCliCollector()
        const result = await collector.collect()
        cliAvailable = result.available
        cliUpdatedAt = result.collectedAt
        if (result.available) {
          clearDegraded('orca.cli')
          cliAgents = result.agents.map(row => ({ ...row, hostId: hostKey(row.hostId) }))
          cliRepos = (result.repos ?? []).map(repo => ({ ...repo, hostId: hostKey(repo.hostId) }))
          cliBotItems = result.botItems
          const byUid = new Map(cliBotItems.map(item => [item.uid, item]))
          for (const [key, cached] of taskDetailCache) {
            const item = byUid.get(cached.detail.item.uid)
            if (!item || !matchesList(item, cached.detail)) taskDetailCache.delete(key)
          }
          cliBotWorks = result.botWorks ?? []
          cliHosts = result.hosts.map(host => ({ ...host, id: hostKey(host.id) }))
          await prefetchActiveBotItemDetails(cliBotItems)
        } else {
          cliAgents = []
          cliRepos = []
          cliBotItems = []
          cliBotWorks = []
          cliHosts = result.hosts
          if (result.degradedReason) {
            recordDegraded('orca.cli', result.degradedReason)
          }
        }
      } catch (err: unknown) {
        cliAvailable = false
        recordDegraded(
          'orca.cli',
          `orca CLI 采集异常（${errorMessageOf(err)}），已降级为纯本机 Host API 模式`
        )
      }
    })()

    try {
      await cliRefreshPromise
    } finally {
      cliRefreshPromise = null
    }
  }

  const indexRecentProgress = (
    progress: TaskProgress,
    terminalId: string | null,
    workspaceId: string | null,
    agent: string | null,
    now: number
  ): void => {
    // Resolve matching session/title/bot metadata from liveAgents or cliAgents
    let sessionId: string | null = null
    let title: string | null = null
    let botName: string | null = null

    for (const rec of liveAgents.values()) {
      if (
        (terminalId && rec.terminalId === terminalId) ||
        (workspaceId && rec.workspaceId === workspaceId && (!agent || !rec.agent || rec.agent === agent))
      ) {
        sessionId = rec.sessionId ?? sessionId
        title = rec.taskTitle ?? rec.title ?? title
        if (rec.terminalId === terminalId) break
      }
    }

    for (const cli of cliAgents) {
      if (cli.isRemote) continue
      const cliWsId = resolveWorkspaceId(cli.worktreeId, cli.path)
      if (
        (terminalId && cli.terminalId === terminalId) ||
        (sessionId && normalizeSessionId(cli.sessionId) === normalizeSessionId(sessionId)) ||
        (workspaceId && cliWsId === workspaceId && (!agent || !cli.agent || cli.agent === agent))
      ) {
        sessionId = sessionId ?? cli.sessionId
        title = title ?? cli.taskTitle ?? cli.title
        botName = botName ?? cli.botName
        break
      }
    }

    const entry: CachedAgentProgress = {
      progress,
      terminalId,
      workspaceId,
      agent,
      sessionId,
      title,
      botName,
      updatedAt: now
    }

    if (terminalId) recentProgressIndex.set(`terminal:${terminalId}`, entry)
    if (workspaceId && agent) recentProgressIndex.set(`ws:${workspaceId}:agent:${agent}`, entry)
    if (workspaceId) recentProgressIndex.set(`ws:${workspaceId}`, entry)
    const normSess = normalizeSessionId(sessionId)
    if (normSess) recentProgressIndex.set(`session:${normSess}`, entry)
    const normTitle = normalizeTitleForMatch(title)
    if (normTitle && !isGenericSessionTitle(title)) {
      recentProgressIndex.set(`title:${normTitle}`, entry)
    }
    if (botName) {
      recentProgressIndex.set(`bot:${botName.toLowerCase()}`, entry)
    }
  }

  const lookupRecentProgress = (
    keys: readonly string[],
    now: number
  ): TaskProgress | null => {
    let best: CachedAgentProgress | null = null
    for (const key of keys) {
      const entry = recentProgressIndex.get(key)
      if (!entry) continue
      if (now - entry.updatedAt > RECENT_PROGRESS_TTL_MS) continue
      if (!best || entry.updatedAt > best.updatedAt) {
        best = entry
      }
    }
    return best ? best.progress : null
  }

  const enrichBotItem = (
    rawItem: BotItem,
    tasks: readonly AgentTaskItem[],
    detail: BotItemShowDetail | null,
    now: number
  ): {
    item: BotItem
    linkedAgents: LinkedAgentInfo[]
    recentTools: ToolActivityItem[]
  } => {
    const baseItem: BotItem = detail
      ? {
          ...detail.item,
          ...rawItem,
          botName: rawItem.botName || detail.item.botName,
          botId: rawItem.botId ?? detail.item.botId,
          chatId: rawItem.chatId ?? detail.item.chatId,
          chatKind: rawItem.chatKind ?? detail.item.chatKind,
          chatHandle: rawItem.chatHandle ?? detail.item.chatHandle,
          chatTitle: rawItem.chatTitle ?? detail.item.chatTitle,
          links: detail.item.links.length ? detail.item.links : rawItem.links
        }
      : rawItem

    const isOpenItem =
      baseItem.status === 'in_progress' ||
      baseItem.status === 'needs_you' ||
      baseItem.status === 'waiting'

    // Build lookup of bot work entries matching this item's dispatches
    const dispatchRefs = new Set<string>()
    const dispatchLinks = baseItem.links.filter(
      (l) => l.kind === 'dispatch' || l.kind === 'worker'
    )
    for (const link of dispatchLinks) {
      if (link.ref) dispatchRefs.add(link.ref)
      if (link.latest) dispatchRefs.add(link.latest)
    }
    const matchedWorks = cliBotWorks.filter((w) => dispatchRefs.has(w.dispatchId))
    const workWorkspaces = new Set(
      matchedWorks
        .map((w) => w.workspace?.trim().toLowerCase())
        .filter((v): v is string => Boolean(v))
    )

    const normChatId = normalizeSessionId(baseItem.chatId)
    const matchedTaskMap = new Map<string, AgentTaskItem>()

    const sameAgentKind = (a: string | null | undefined, b: string | null | undefined): boolean => {
      if (!a || !b) return true
      return a.trim().toLowerCase() === b.trim().toLowerCase()
    }

    for (const task of tasks) {
      if (task.state === 'history') continue

      // Match 1: Direct dispatch title / bot-work workspace match
      const matchesDispatch = dispatchLinks.some((link) => {
        if (!sameAgentKind(link.agent, task.agent)) return false
        if (link.title && (titlesMatch(link.title, task.title) || titlesMatch(link.title, task.taskTitle))) {
          return true
        }
        return false
      })
      const matchesWork = matchedWorks.some((w) => {
        if (!sameAgentKind(w.agent, task.agent)) return false
        if (w.title && (titlesMatch(w.title, task.title) || titlesMatch(w.title, task.taskTitle))) {
          return true
        }
        if (
          w.workspace &&
          (task.workspaceName.toLowerCase() === w.workspace.toLowerCase() ||
            task.branch?.toLowerCase() === w.workspace.toLowerCase()) &&
          task.state === 'working' &&
          w.state === 'working'
        ) {
          return true
        }
        return false
      })

      if (matchesDispatch || matchesWork) {
        matchedTaskMap.set(task.id, task)
        continue
      }

      // Match 2: Open item match by chatId, item title, or non-generic chatTitle
      if (isOpenItem) {
        const taskNormSess = normalizeSessionId(task.sessionId)
        const taskPaneIds = extractPaneSessionIds(task.paneKey)
        const matchesChatId = Boolean(
          normChatId && (taskNormSess === normChatId || taskPaneIds.includes(normChatId))
        )
        const matchesItemTitle =
          titlesMatch(baseItem.title, task.title) || titlesMatch(baseItem.title, task.taskTitle)
        const matchesChatTitle = Boolean(
          baseItem.chatTitle &&
            baseItem.chatTitle.toLowerCase() !== 'home' &&
            titlesMatch(baseItem.chatTitle, task.title) &&
            (!task.botName || task.botName.toLowerCase() === baseItem.botName.toLowerCase())
        )
        if (matchesChatId || matchesItemTitle || matchesChatTitle) {
          matchedTaskMap.set(task.id, task)
        }
      }
    }

    // Match 3: Fallback for in_progress item with no matches yet -> working agent in same bot workspace
    if (isOpenItem && matchedTaskMap.size === 0) {
      for (const task of tasks) {
        if (
          task.state === 'working' &&
          task.botName &&
          task.botName.toLowerCase() === baseItem.botName.toLowerCase()
        ) {
          matchedTaskMap.set(task.id, task)
        }
      }
    }

    const matchedTasks = Array.from(matchedTaskMap.values()).sort(compareTasks)

    // Priority 1 progress lookup: live matched task progress -> cached recentProgressIndex
    let agentProgress: TaskProgress | null = null
    for (const task of matchedTasks) {
      if (task.progress && task.progress.steps.length > 0) {
        if (
          !agentProgress ||
          (task.state === 'working' && task.progress.updatedAt >= agentProgress.updatedAt) ||
          task.progress.updatedAt > agentProgress.updatedAt
        ) {
          agentProgress = task.progress
        }
      }
    }

    if (!agentProgress) {
      const lookupKeys: string[] = []
      for (const task of matchedTasks) {
        if (task.terminalId) lookupKeys.push(`terminal:${task.terminalId}`)
        const tNormSess = normalizeSessionId(task.sessionId)
        if (tNormSess) lookupKeys.push(`session:${tNormSess}`)
        if (task.workspaceId && task.agent) {
          lookupKeys.push(`ws:${task.workspaceId}:agent:${task.agent}`)
        }
        if (task.workspaceId) lookupKeys.push(`ws:${task.workspaceId}`)
        const tNormTitle = normalizeTitleForMatch(task.title)
        if (tNormTitle) lookupKeys.push(`title:${tNormTitle}`)
      }
      if (isOpenItem) {
        if (normChatId) lookupKeys.push(`session:${normChatId}`)
        const itemNormTitle = normalizeTitleForMatch(baseItem.title)
        if (itemNormTitle) lookupKeys.push(`title:${itemNormTitle}`)
        for (const link of dispatchLinks) {
          const linkNormTitle = normalizeTitleForMatch(link.title)
          if (linkNormTitle) lookupKeys.push(`title:${linkNormTitle}`)
        }
        if (matchedTasks.length === 0 && baseItem.botName) {
          lookupKeys.push(`bot:${baseItem.botName.toLowerCase()}`)
        }
      }
      agentProgress = lookupRecentProgress(lookupKeys, now)
    }

    // Active agent tool for Priority 4 `in_progress` label enrichment
    let activeAgentTool: TaskToolPreview | null = null
    for (const task of matchedTasks) {
      if (task.state === 'working' && task.latestTool) {
        if (!activeAgentTool || task.latestTool.status === 'running') {
          activeAgentTool = task.latestTool
          if (task.latestTool.status === 'running') break
        }
      }
    }

    // Priority 2 checklist texts (ordered oldest -> newest so newer comments override status)
    const checklistTexts: (string | null | undefined)[] = [
      detail?.fullDescription ?? baseItem.description,
      detail?.fullDoneMeans ?? baseItem.doneMeans
    ]
    if (detail?.events && detail.events.length > 0) {
      const chronological = detail.events.slice().sort((a, b) => a.at - b.at)
      for (const ev of chronological) {
        if (ev.body) checklistTexts.push(ev.body)
      }
    }
    for (const link of baseItem.links) {
      if (link.reportBody) checklistTexts.push(link.reportBody)
    }

    const progress = computeBotItemProgress({
      status: baseItem.status,
      waitReason: detail?.fullWaitReason ?? baseItem.waitReason,
      links: baseItem.links,
      agentProgress,
      activeAgentTool,
      checklistTexts,
      updatedAt: baseItem.updatedAt
    })

    const linkedAgents: LinkedAgentInfo[] = matchedTasks.map((t) => ({
      id: t.id,
      title: t.title,
      agent: t.agent,
      state: t.state,
      hostId: t.hostId,
      hostName: t.hostName,
      isRemote: t.isRemote,
      workspaceId: t.workspaceId,
      workspaceName: t.workspaceName,
      terminalId: t.terminalId,
      terminalHandle: terminalHandleOf(t.terminalHandle, t.terminalId),
      sessionId: t.sessionId,
      canFocus: t.canFocus,
      latestTool: t.latestTool,
      progress: t.progress,
      ...(t.conversation ? { conversation: t.conversation } : {}),
      updatedAt: t.updatedAt
    }))

    // Related recent tool activities
    const relatedTerminals = new Set(
      matchedTasks.map((t) => t.terminalId).filter((v): v is string => Boolean(v))
    )
    const relatedWorkspaces = new Set(
      matchedTasks.map((t) => t.workspaceId).filter((v): v is string => Boolean(v))
    )
    const recentTools = toolActivities
      .filter((act) => {
        if (act.terminalId && relatedTerminals.has(act.terminalId)) return true
        if (act.workspaceId && relatedWorkspaces.has(act.workspaceId)) return true
        if (act.workspaceName && workWorkspaces.has(act.workspaceName.toLowerCase())) return true
        return false
      })
      .slice(0, 20)

    // Resolve target workspace for Bot task card ("打开工作区"):
    // Priority 1: linked active/recent dispatch -> project worktree/workspace from matchedTasks or botWork
    // Priority 2: fallback to the owning Bot's local folder workspace (`workspace.list` / `~/.orca/bots/...`)
    let resolvedWorkspace: {
      workspaceId: string | null
      workspaceName: string | null
      workspaceHostId: string | null
      workspaceHostName: string | null
      workspaceIsRemote: boolean
      workspacePath: string | null
      workspaceTerminalHandle: string | null
    } = {
      workspaceId: baseItem.workspaceId ?? null,
      workspaceName: baseItem.workspaceName ?? null,
      workspaceHostId: baseItem.workspaceHostId ?? null,
      workspaceHostName: baseItem.workspaceHostName ?? null,
      workspaceIsRemote: Boolean(baseItem.workspaceIsRemote),
      workspacePath: baseItem.workspacePath ?? null,
      workspaceTerminalHandle: baseItem.workspaceTerminalHandle ?? null
    }

    const pickFromTask = (t: AgentTaskItem): typeof resolvedWorkspace => ({
      workspaceId: t.workspaceId,
      workspaceName: t.workspaceName,
      workspaceHostId: t.hostId,
      workspaceHostName: t.hostName,
      workspaceIsRemote: t.isRemote,
      workspacePath: t.pathShort,
      workspaceTerminalHandle: terminalHandleOf(t.terminalHandle, t.terminalId)
    })

    if (!resolvedWorkspace.workspaceId && !resolvedWorkspace.workspaceIsRemote) {
      // 1a. Prefer non-bot project worktree/workspace from matchedTasks (working first)
      const projectTask = matchedTasks.find(
        (t) =>
          (t.workspaceId || t.isRemote) &&
          (!t.botName || t.workspaceKind === 'worktree')
      )
      if (projectTask) {
        resolvedWorkspace = pickFromTask(projectTask)
      }
    }

    if (!resolvedWorkspace.workspaceId && !resolvedWorkspace.workspaceIsRemote && matchedWorks.length > 0) {
      // 1b. Resolve from `bot work list` entries (local workspace match or remote server info)
      const orderedWorks = matchedWorks.slice().sort((a, b) => {
        const aw = a.state === 'working' ? 0 : 1
        const bw = b.state === 'working' ? 0 : 1
        if (aw !== bw) return aw - bw
        return (b.startedAt ?? 0) - (a.startedAt ?? 0)
      })
      for (const work of orderedWorks) {
        if (work.server && hostKey(work.server) !== 'local') {
          const name = work.workspace?.toLowerCase()
          const candidates = cliAgents.filter(c => c.isRemote && c.worktreeId && name &&
            (c.hostName === work.server || c.hostId === hostKey(work.server)) &&
            (c.workspaceName.toLowerCase() === name || c.branch?.toLowerCase() === name))
          const remoteCli = new Set(candidates.map(row => row.worktreeId)).size === 1 ? candidates[0] : undefined
          resolvedWorkspace = {
            workspaceId: remoteCli?.worktreeId ?? null,
            workspaceName: remoteCli?.workspaceName ?? work.workspace ?? work.server,
            workspaceHostId: remoteCli?.hostId ?? work.server,
            workspaceHostName: remoteCli?.hostName ?? work.server,
            workspaceIsRemote: true,
            workspacePath: shortenPath(remoteCli?.path ?? work.workspace),
            workspaceTerminalHandle: terminalHandleOf(remoteCli?.terminalHandle, remoteCli?.terminalId)
          }
          break
        }
        if (work.workspace) {
          const targetLower = work.workspace.toLowerCase()
          const matchedLocalWs = Array.from(workspaces.values()).find(
            (ws) =>
              ws.id === work.workspace ||
              ws.name.toLowerCase() === targetLower ||
              ws.branch?.toLowerCase() === targetLower
          )
          if (matchedLocalWs) {
            resolvedWorkspace = {
              workspaceId: matchedLocalWs.id,
              workspaceName: matchedLocalWs.name,
              workspaceHostId: hostKey(matchedLocalWs.hostId),
              workspaceHostName:
                hostKey(matchedLocalWs.hostId) !== 'local'
                  ? matchedLocalWs.hostId
                  : '本机',
              workspaceIsRemote: Boolean(hostKey(matchedLocalWs.hostId) !== 'local'),
              workspacePath: shortenPath(matchedLocalWs.path),
              workspaceTerminalHandle: null
            }
            break
          }
        }
      }
    }

    if (!resolvedWorkspace.workspaceId && !resolvedWorkspace.workspaceIsRemote) {
      // 1c. Any remaining matchedTask with a workspaceId (e.g. bot home chat session)
      const anyTaskWithWs = matchedTasks.find((t) => Boolean(t.workspaceId))
      if (anyTaskWithWs) {
        resolvedWorkspace = pickFromTask(anyTaskWithWs)
      }
    }

    if (!resolvedWorkspace.workspaceId && !resolvedWorkspace.workspaceIsRemote && baseItem.botName) {
      // 2. Fallback to the Bot's local folder workspace (`workspace.list` name or `~/.orca/bots/...` path or CLI bot worktree)
      const botLower = baseItem.botName.trim().toLowerCase()
      const botWsFromList =
        Array.from(workspaces.values()).find(
          (ws) =>
            (hostKey(ws.hostId) === 'local') &&
            ws.name.trim().toLowerCase() === botLower
        ) ??
        Array.from(workspaces.values()).find((ws) => {
          if (hostKey(ws.hostId) !== 'local') return false
          const normPath = normalizePathForMatch(ws.path)?.toLowerCase() ?? ''
          if (!normPath.includes('/.orca/bots/') && !normPath.includes('\\.orca\\bots\\')) {
            return false
          }
          return basenameFromPath(normPath).toLowerCase() === botLower
        })

      if (botWsFromList) {
        resolvedWorkspace = {
          workspaceId: botWsFromList.id,
          workspaceName: botWsFromList.name,
          workspaceHostId: 'local',
          workspaceHostName: '本机',
          workspaceIsRemote: false,
          workspacePath: shortenPath(botWsFromList.path),
          workspaceTerminalHandle: null
        }
      } else {
        const botCli = cliAgents.find(
          (c) => !c.isRemote && c.botName && c.botName.trim().toLowerCase() === botLower
        )
        if (botCli) {
          const cliWsId = resolveWorkspaceId(botCli.worktreeId, botCli.path)
          const wsObj = cliWsId ? workspaces.get(cliWsId) : undefined
          if (wsObj || cliWsId) {
            resolvedWorkspace = {
              workspaceId: wsObj?.id ?? cliWsId,
              workspaceName: wsObj?.name ?? botCli.workspaceName,
              workspaceHostId: 'local',
              workspaceHostName: '本机',
              workspaceIsRemote: false,
              workspacePath: shortenPath(wsObj?.path ?? botCli.path),
              workspaceTerminalHandle: null
            }
          }
        }
      }
    }

    const children = new Map<string, Pick<ConversationAgent, 'title' | 'status'>>()
    for (const task of matchedTasks) {
      for (const child of task.conversation?.agents ?? []) {
        children.set(task.hostId + ':' + task.sessionId + ':' + child.id, { title: child.title, status: child.status })
      }
    }
    return {
      item: {
        ...baseItem,
        ...resolvedWorkspace,
        ...(progress.source === 'agent-todo' && agentProgress
          ? { progressAgentId: matchedTasks.find(t => t.progress === agentProgress)?.id } : {}),
        ...(children.size ? { childAgents: Array.from(children.values()) } : {}),
        progress
      },
      linkedAgents,
      recentTools
    }
  }

  const buildSnapshot = (): MonitorSnapshot => {
    const now = Date.now()
    const canResumeCap = orca.host.has('agent.resume')
    const canFocusWorkspace = orca.host.has('workspace.open')
    const canFocusTerminal = cliAvailable
    const tasks: AgentTaskItem[] = []
    const workspacesWithLiveAgents = new Set<string>()
    const representedSessionIds = new Set<string>()
    const representedSignatures: {
      wsId: string | null
      path: string | null
      agent: string | null
      titles: string[]
    }[] = []
    const consumedCliKeys = new Set<string>()

    const recordRepresentedIds = (
      sessionId: string | null | undefined,
      paneKey: string | null | undefined
    ): void => {
      const norm = normalizeSessionId(sessionId)
      if (norm) representedSessionIds.add(norm)
      for (const paneId of extractPaneSessionIds(paneKey)) {
        representedSessionIds.add(paneId)
      }
    }

    const agentsCompatible = (a: string | null | undefined, b: string | null | undefined): boolean => {
      if (!a || !b) return true
      return a.trim().toLowerCase() === b.trim().toLowerCase()
    }

    const workspacesMatch = (
      wsIdA: string | null,
      pathA: string | null,
      wsIdB: string | null,
      pathB: string | null
    ): boolean => {
      if (wsIdA && wsIdB && wsIdA === wsIdB) return true
      const normA = normalizePathForMatch(pathA)
      const normB = normalizePathForMatch(pathB)
      if (normA && normB && normA === normB) return true
      return false
    }

    const matchesRepresentedSignature = (
      wsId: string | null,
      wsPath: string | null,
      agent: string | null,
      candidateTitles: readonly (string | null | undefined)[]
    ): boolean => {
      return representedSignatures.some((sig) => {
        if (!workspacesMatch(wsId, wsPath, sig.wsId, sig.path)) return false
        if (!agentsCompatible(agent, sig.agent)) return false
        return candidateTitles.some((cand) => sig.titles.some((existing) => titlesMatch(cand, existing)))
      })
    }

    // Index `agent.listSessions` by normalized session ID for cross-source enrichment & dedup
    const sessionsByNormId = new Map<string, SessionRecord>()
    for (const s of sessions.values()) {
      const norm = normalizeSessionId(s.sessionId)
      if (norm) sessionsByNormId.set(norm, s)
    }

    const findMatchingSession = (
      sessionId: string | null | undefined,
      paneKey: string | null | undefined,
      wsId: string | null,
      wsPath: string | null,
      agent: string | null,
      candidateTitles: readonly (string | null | undefined)[]
    ): SessionRecord | undefined => {
      const norm = normalizeSessionId(sessionId)
      if (norm && sessionsByNormId.has(norm)) return sessionsByNormId.get(norm)
      for (const paneId of extractPaneSessionIds(paneKey)) {
        if (sessionsByNormId.has(paneId)) return sessionsByNormId.get(paneId)
      }
      // Fallback match by normalized workspacePath/workspaceId + agent + title
      for (const s of sessions.values()) {
        const sNorm = normalizeSessionId(s.sessionId)
        if (sNorm && representedSessionIds.has(sNorm)) continue
        const sWsId = resolveWorkspaceId(s.workspaceId)
        const sWsPath = sWsId ? (workspaces.get(sWsId)?.path ?? null) : null
        if (!workspacesMatch(wsId, wsPath, sWsId, sWsPath)) continue
        if (!agentsCompatible(agent, s.agent)) continue
        if (candidateTitles.some((t) => titlesMatch(t, s.title))) {
          return s
        }
      }
      return undefined
    }

    // Index local CLI agents by normalized sessionId, paneKey UUIDs, terminalId, and paneKey
    const localCliAgents: CliAgentEntry[] = []
    const localCliBySession = new Map<string, CliAgentEntry>()
    const localCliByTerminal = new Map<string, CliAgentEntry>()
    const localCliByPane = new Map<string, CliAgentEntry>()
    for (const cli of cliAgents) {
      if (cli.isRemote) continue
      localCliAgents.push(cli)
      const normSess = normalizeSessionId(cli.sessionId)
      if (normSess) localCliBySession.set(normSess, cli)
      for (const paneId of extractPaneSessionIds(cli.paneKey)) {
        if (!localCliBySession.has(paneId)) {
          localCliBySession.set(paneId, cli)
        }
      }
      const normTerm = normalizeTerminalId(cli.terminalId)
      if (normTerm) localCliByTerminal.set(normTerm, cli)
      if (cli.paneKey) localCliByPane.set(cli.paneKey, cli)
    }

    const findMatchingLocalCli = (
      record: LiveAgentRecord,
      wsId: string | null,
      wsPath: string | null,
      candidateTitles: readonly (string | null | undefined)[]
    ): CliAgentEntry | undefined => {
      const tryCandidate = (cli: CliAgentEntry | undefined): CliAgentEntry | undefined =>
        cli && !consumedCliKeys.has(cli.key) ? cli : undefined

      const normTerm = normalizeTerminalId(record.terminalId)
      if (normTerm) {
        const byTerm = tryCandidate(localCliByTerminal.get(normTerm))
        if (byTerm) return byTerm
      }
      if (record.paneKey) {
        const byPane = tryCandidate(localCliByPane.get(record.paneKey))
        if (byPane) return byPane
      }
      const normSess = normalizeSessionId(record.sessionId)
      if (normSess) {
        const bySess = tryCandidate(localCliBySession.get(normSess))
        if (bySess) return bySess
      }
      for (const paneId of extractPaneSessionIds(record.paneKey)) {
        const byPaneId = tryCandidate(localCliBySession.get(paneId))
        if (byPaneId) return byPaneId
      }

      // Fallback when IDs are missing/mismatched: match by normalized workspacePath/wsId + agent + title
      for (const cli of localCliAgents) {
        if (consumedCliKeys.has(cli.key)) continue
        const cliWsId = resolveWorkspaceId(cli.worktreeId, cli.path)
        if (!workspacesMatch(wsId, wsPath, cliWsId, cli.path)) continue
        if (!agentsCompatible(record.agent, cli.agent)) continue
        const cliTitles = cli.alternateTitles?.length
          ? cli.alternateTitles
          : [cli.title, cli.taskTitle]
        const titleMatched = candidateTitles.some((cand) =>
          cliTitles.some((ct) => titlesMatch(cand, ct))
        )
        if (titleMatched) return cli
      }

      return undefined
    }

    // Merge local Host API projects + CLI repos from local and all reachable remote hosts
    const cliHostNameById = new Map<string, string>()
    for (const h of cliHosts) {
      cliHostNameById.set(hostKey(h.id), h.name)
    }

    const hostProjects: HostProject[] = []
    const hiddenLocalProjects: ProjectSummary[] = []
    const hostProjectLookup = new Map<string, HostProject[]>()

    const upsertHostProject = (candidate: HostProject): void => {
      const list = hostProjectLookup.get(candidate.hostId) ?? []
      const candNormPath = normalizePathForMatch(candidate.path)?.toLowerCase() ?? null
      const candLowerName = candidate.displayName.trim().toLowerCase()

      const existing = list.find((item) => {
        if (item.repoId && candidate.repoId && item.repoId === candidate.repoId) return true
        const itemNormPath = normalizePathForMatch(item.path)?.toLowerCase() ?? null
        if (candNormPath && itemNormPath && candNormPath === itemNormPath) return true
        if (candLowerName && item.displayName.trim().toLowerCase() === candLowerName) return true
        return false
      })

      if (existing) {
        if (!existing.path && candidate.path) existing.path = candidate.path
        if (!existing.repoId && candidate.repoId) existing.repoId = candidate.repoId
        return
      }

      hostProjects.push(candidate)
      list.push(candidate)
      hostProjectLookup.set(candidate.hostId, list)
    }

    for (const p of projects.values()) {
      if (p.hidden) {
        hiddenLocalProjects.push(p)
        continue
      }
      const hostId = hostKey(p.hostId)
      const isRemote = hostId !== 'local'
      const hostLabel = isRemote ? (cliHostNameById.get(hostId) ?? hostId) : '本机'
      upsertHostProject({
        id: isRemote ? `${hostId}:${p.id}` : p.id,
        repoId: p.id,
        displayName: p.name,
        path: p.path,
        kind: p.kind,
        hostId,
        hostLabel,
        isRemote
      })
    }

    for (const repo of cliRepos) {
      upsertHostProject({
        id: repo.isRemote ? `${repo.hostId}:${repo.repoId}` : repo.repoId,
        repoId: repo.repoId,
        displayName: repo.displayName,
        path: repo.path,
        kind: repo.kind,
        hostId: repo.hostId,
        hostLabel: repo.hostLabel,
        isRemote: repo.isRemote
      })
    }

    const findMatchingHostProject = (
      hostId: string,
      repoId: string | null | undefined,
      wsPath: string | null | undefined,
      repoName: string | null | undefined
    ): HostProject | undefined => {
      const list = hostProjectLookup.get(hostId)
      if (!list || list.length === 0) return undefined
      if (repoId) {
        const byId = list.find((p) => p.repoId === repoId)
        if (byId) return byId
      }
      const normPath = normalizePathForMatch(wsPath)?.toLowerCase()
      if (normPath) {
        let bestPathMatch: HostProject | undefined
        for (const p of list) {
          const pNorm = normalizePathForMatch(p.path)?.toLowerCase()
          if (!pNorm) continue
          if (normPath === pNorm || normPath.startsWith(`${pNorm}/`) || normPath.startsWith(`${pNorm}\\`)) {
            if (!bestPathMatch || pNorm.length > (normalizePathForMatch(bestPathMatch.path)?.length ?? 0)) {
              bestPathMatch = p
            }
          }
        }
        if (bestPathMatch) return bestPathMatch
      }
      if (repoName) {
        const lowerName = repoName.trim().toLowerCase()
        const byName = list.find((p) => p.displayName.trim().toLowerCase() === lowerName)
        if (byName) return byName
      }
      return undefined
    }

    // A workspace may host many same-agent chats. Only attribute workspace hooks
    // when the target is unambiguous, never persist a neighbor's plan on idle chats.
    const sessionsByWorkspace = new Map<string, Set<string>>()
    const countSession = (workspace: string | null, id: string | null, fallback: string) => {
      if (!workspace) return
      const ids = sessionsByWorkspace.get(workspace) ?? new Set<string>()
      ids.add(normalizeSessionId(id) ?? fallback)
      sessionsByWorkspace.set(workspace, ids)
    }
    for (const c of localCliAgents) countSession(resolveWorkspaceId(c.worktreeId, c.path), c.sessionId, c.terminalId ?? c.key)
    for (const a of liveAgents.values()) countSession(resolveWorkspaceId(a.workspaceId), a.sessionId, a.terminalId ?? a.key)
    const sessionPlan = (term: string | null, wsId: string | null, agent: string | null) => {
      const exact = term && progressByTarget.get('terminal:' + term)
      if (exact) return exact
      if (!wsId || (sessionsByWorkspace.get(wsId)?.size ?? 0) > 1) return null
      return lookupTelemetry(progressByTarget, term, wsId, agent)
    }

    // 1. Live agents from Host API (`agents.list` and `agent.status.changed`)
    for (const record of liveAgents.values()) {
      const wsId = resolveWorkspaceId(record.workspaceId)
      const ws = wsId ? workspaces.get(wsId) : undefined
      const project = ws?.projectId ? projects.get(ws.projectId) : undefined

      const recordTitles = [record.taskTitle, record.title]
      const matchedCli = hostKey(ws?.hostId) === 'local'
        ? findMatchingLocalCli(record, wsId, ws?.path ?? null, recordTitles)
        : undefined
      if (matchedCli) consumedCliKeys.add(matchedCli.key)

      const mergedTitles = [
        record.taskTitle,
        matchedCli?.taskTitle,
        record.title,
        matchedCli?.title,
        ...(matchedCli?.alternateTitles ?? [])
      ]
      const session = findMatchingSession(
        record.sessionId ?? matchedCli?.sessionId,
        record.paneKey ?? matchedCli?.paneKey,
        wsId,
        ws?.path ?? matchedCli?.path ?? null,
        record.agent ?? matchedCli?.agent ?? null,
        mergedTitles
      )
      const cliSession =
        matchedCli &&
        (matchedCli.sessionId || matchedCli.paneKey) &&
        normalizeSessionId(matchedCli.sessionId) !== normalizeSessionId(session?.sessionId)
          ? findMatchingSession(
              matchedCli.sessionId,
              matchedCli.paneKey,
              wsId,
              matchedCli.path ?? ws?.path ?? null,
              matchedCli.agent ?? record.agent ?? null,
              []
            )
          : undefined

      if (wsId) workspacesWithLiveAgents.add(wsId)
      recordRepresentedIds(record.sessionId, record.paneKey)
      recordRepresentedIds(matchedCli?.sessionId, matchedCli?.paneKey)
      if (session) recordRepresentedIds(session.sessionId, null)
      if (cliSession) recordRepresentedIds(cliSession.sessionId, null)

      const termTitle =
        record.terminalId && wsId
          ? (terminalsByWorkspace.get(wsId)?.get(record.terminalId) ?? null)
          : null

      const agentName = record.agent ?? matchedCli?.agent ?? session?.agent ?? null
      const title =
        record.taskTitle ||
        matchedCli?.taskTitle ||
        record.title ||
        matchedCli?.title ||
        session?.title ||
        termTitle ||
        (agentName ? `${agentName} 会话` : ws ? `${ws.name} Agent` : '未命名 Agent 会话')

      // When CLI and Host API both have this session, trust whichever timestamp is fresher for state
      const effectiveState: AgentState =
        matchedCli && matchedCli.updatedAt > record.updatedAt
          ? matchedCli.state
          : record.state

      representedSignatures.push({
        wsId,
        path: normalizePathForMatch(ws?.path ?? matchedCli?.path),
        agent: agentName,
        titles: Array.from(
          new Set(
            [...mergedTitles, session?.title, title].filter((t): t is string => Boolean(t && t.trim()))
          )
        )
      })

      const progress = sessionPlan(record.terminalId, wsId, agentName)
      const toolBreakdown = lookupTelemetry(toolBreakdownByTarget, record.terminalId, wsId, agentName)
      const hookLastEvent = lookupTelemetry(lastToolEventByTarget, record.terminalId, wsId, agentName)

      const latestTool =
        findLatestToolForTask(record.terminalId, wsId, agentName) ??
        (matchedCli?.toolName
          ? {
              tool: matchedCli.toolName,
              status: effectiveState === 'working' ? ('running' as const) : ('completed' as const),
              inputSummary: matchedCli.toolInputSummary ?? '无参数',
              durationMs: null,
              startedAt: matchedCli.updatedAt
            }
          : null)

      const lastEventAt = Math.max(
        hookLastEvent ?? 0,
        record.lastEventAt,
        record.updatedAt,
        matchedCli?.updatedAt ?? 0,
        record.startedAt ?? 0
      ) || null
      const { silentMs, stalled } = computeStallInfo(effectiveState, lastEventAt, now)

      // A title match can enrich the card, but cannot redirect its live session or terminal.
      const rawId = normalizeSessionId(record.sessionId)
      const exactPane = matchedCli && (Boolean(record.paneKey && record.paneKey === matchedCli.paneKey) ||
        Boolean(rawId && extractPaneSessionIds(matchedCli.paneKey).includes(rawId)))
      const mergedSessionId = (exactPane ? matchedCli?.sessionId : null) ??
        record.sessionId ?? matchedCli?.sessionId ?? session?.sessionId ?? null
      const sameTarget = !record.sessionId ||
        normalizeSessionId(record.sessionId) === normalizeSessionId(matchedCli?.sessionId) ||
        Boolean(record.terminalId && record.terminalId === matchedCli?.terminalId)
      const mergedTerminalId = record.terminalId ?? (sameTarget ? matchedCli?.terminalId : null) ?? null
      const mergedTerminalHandle = terminalHandleOf(mergedTerminalId, sameTarget ? matchedCli?.terminalHandle : null)
      const agentHost = hostKey(ws?.hostId)

      tasks.push({
        id: record.key,
        source: 'agent',
        workspaceId: wsId,
        workspaceName: ws?.name ?? matchedCli?.workspaceName ?? (wsId ? wsId : '未关联工作区'),
        workspaceKind: ws?.kind ?? matchedCli?.workspaceKind ?? null,
        projectId: ws?.projectId ?? null,
        projectName: project?.name ?? ws?.projectName ?? matchedCli?.repoName ?? '未分组项目',
        branch: normalizeBranchName(ws?.branch ?? matchedCli?.branch ?? session?.branch),
        pathShort: shortenPath(ws?.path ?? matchedCli?.path),
        hostId: agentHost,
        hostName: cliHostNameById.get(agentHost) ?? (agentHost === 'local' ? '本机' : '远端主机'),
        isRemote: agentHost !== 'local',
        botName: matchedCli?.botName ?? null,
        terminalId: mergedTerminalId,
        terminalHandle: mergedTerminalHandle,
        terminalTitle: termTitle,
        paneKey: record.paneKey ?? matchedCli?.paneKey ?? null,
        sessionId: mergedSessionId,
        agent: agentName,
        title,
        taskTitle: record.taskTitle ?? matchedCli?.taskTitle ?? null,
        state: effectiveState,
        outcome: record.outcome ?? matchedCli?.outcome ?? null,
        startedAt: record.startedAt ?? matchedCli?.startedAt ?? null,
        updatedAt: Math.max(record.updatedAt, matchedCli?.updatedAt ?? 0),
        lastEventAt,
        silentMs,
        stalled,
        focused: Boolean(wsId && wsId === focusedWorkspaceId),
        unread: Boolean(ws?.unread || matchedCli?.unread),
        canFocus: mergedTerminalHandle ? canFocusTerminal : Boolean(agentHost === 'local' && wsId && canFocusWorkspace),
        canResume: false,
        messageCount: maxNullableNumber(
          session?.messageCount ?? null,
          cliSession?.messageCount ?? null
        ),
        totalTokens: maxNullableNumber(
          session?.totalTokens ?? null,
          cliSession?.totalTokens ?? null
        ),
        lastAsked: matchedCli?.lastAsked ?? null,
        lastSaid: matchedCli?.lastSaid ?? null,
        latestTool,
        progress: progress ?? (sameTarget || exactPane ? matchedCli?.nativeProgress ?? null : null),
        toolBreakdown
      })
    }

    // 2. Remaining CLI agents (local structured sessions like Antigravity/Bot chats + all remote agents)
    for (const cli of cliAgents) {
      if (consumedCliKeys.has(cli.key)) continue

      const resolvedLocalWsId = !cli.isRemote
        ? resolveWorkspaceId(cli.worktreeId, cli.path)
        : null
      const localWs = resolvedLocalWsId ? workspaces.get(resolvedLocalWsId) : undefined
      const localProject = localWs?.projectId ? projects.get(localWs.projectId) : undefined
      const cliTitles = cli.alternateTitles?.length
        ? cli.alternateTitles
        : [cli.title, cli.taskTitle]
      const session = !cli.isRemote
        ? findMatchingSession(
            cli.sessionId,
            cli.paneKey,
            resolvedLocalWsId,
            cli.path ?? localWs?.path ?? null,
            cli.agent,
            cliTitles
          )
        : undefined

      if (localWs) workspacesWithLiveAgents.add(localWs.id)
      if (!cli.isRemote) {
        recordRepresentedIds(cli.sessionId, cli.paneKey)
        if (session) recordRepresentedIds(session.sessionId, null)
        representedSignatures.push({
          wsId: resolvedLocalWsId,
          path: normalizePathForMatch(cli.path ?? localWs?.path),
          agent: cli.agent,
          titles: Array.from(
            new Set(
              [...cliTitles, session?.title].filter((t): t is string => Boolean(t && t.trim()))
            )
          )
        })
      }

      const progress = (cli.isRemote ? null : sessionPlan(cli.terminalId, resolvedLocalWsId, cli.agent))
        ?? cli.nativeProgress ?? null
      const toolBreakdown = !cli.isRemote
        ? lookupTelemetry(toolBreakdownByTarget, cli.terminalId, resolvedLocalWsId, cli.agent)
        : null
      const hookLastEvent = !cli.isRemote
        ? lookupTelemetry(lastToolEventByTarget, cli.terminalId, resolvedLocalWsId, cli.agent)
        : null

      const hookLatestTool = !cli.isRemote
        ? findLatestToolForTask(cli.terminalId, resolvedLocalWsId, cli.agent)
        : null
      const latestTool: TaskToolPreview | null =
        hookLatestTool ??
        (cli.toolName
          ? {
              tool: cli.toolName,
              status: cli.state === 'working' ? 'running' : 'completed',
              inputSummary: cli.toolInputSummary ?? '无参数',
              durationMs: null,
              startedAt: cli.updatedAt
            }
          : null)

      const lastEventAt =
        Math.max(hookLastEvent ?? 0, cli.updatedAt, cli.startedAt ?? 0) || null
      const { silentMs, stalled } = computeStallInfo(cli.state, lastEventAt, now)

      const wsIdForTask = localWs?.id ?? cli.worktreeId
      const cliTerminalHandle =
        terminalHandleOf(cli.terminalHandle, cli.terminalId)
      const matchedHostProject = findMatchingHostProject(
        cli.hostId,
        cli.repoId,
        cli.path ?? localWs?.path,
        cli.repoName
      )

      tasks.push({
        id: cli.key,
        source: 'cli',
        workspaceId: wsIdForTask,
        workspaceName: localWs?.name ?? cli.workspaceName,
        workspaceKind: localWs?.kind ?? cli.workspaceKind,
        projectId: localWs?.projectId ?? matchedHostProject?.id ?? cli.repoId ?? null,
        projectName:
          localProject?.name ??
          localWs?.projectName ??
          matchedHostProject?.displayName ??
          cli.repoName,
        branch: normalizeBranchName(cli.branch ?? localWs?.branch ?? session?.branch),
        pathShort: shortenPath(cli.path ?? localWs?.path),
        hostId: cli.hostId,
        hostName: cli.hostName,
        isRemote: cli.isRemote,
        botName: cli.botName,
        terminalId: cli.terminalId,
        terminalHandle: cliTerminalHandle,
        terminalTitle:
          cli.terminalId && localWs
            ? (terminalsByWorkspace.get(localWs.id)?.get(cli.terminalId) ?? null)
            : null,
        paneKey: cli.paneKey,
        sessionId: cli.sessionId,
        agent: cli.agent,
        title: cli.title,
        taskTitle: cli.taskTitle,
        state: cli.state,
        outcome: cli.outcome,
        startedAt: cli.startedAt,
        updatedAt: cli.updatedAt,
        lastEventAt,
        silentMs,
        stalled,
        focused: Boolean(!cli.isRemote && localWs && localWs.id === focusedWorkspaceId),
        unread: cli.unread,
        canFocus: cliTerminalHandle ? canFocusTerminal : Boolean(!cli.isRemote && wsIdForTask && canFocusWorkspace),
        canResume: false,
        messageCount: session?.messageCount ?? null,
        totalTokens: session?.totalTokens ?? null,
        lastAsked: cli.lastAsked,
        lastSaid: cli.lastSaid,
        latestTool,
        progress,
        toolBreakdown
      })
    }

    // 3. Fallback synthesis from workspace.list({ includeStatus: true }) for workspaces without live/CLI agent rows
    for (const ws of workspaces.values()) {
      if (workspacesWithLiveAgents.has(ws.id)) continue
      const mappedState = mapWorkspaceStatusToAgentState(ws.statusState)
      if (!mappedState) continue

      const wsTerms = terminalsByWorkspace.get(ws.id)
      let firstTerminalId: string | null = null
      let firstTerminalTitle: string | null = null
      if (wsTerms && wsTerms.size > 0) {
        const firstEntry = wsTerms.entries().next().value
        if (firstEntry) {
          firstTerminalId = firstEntry[0]
          firstTerminalTitle = firstEntry[1] || null
        }
      }

      const progress = lookupTelemetry(progressByTarget, firstTerminalId, ws.id, null)
      const toolBreakdown = lookupTelemetry(toolBreakdownByTarget, firstTerminalId, ws.id, null)
      const hookLastEvent = lookupTelemetry(lastToolEventByTarget, firstTerminalId, ws.id, null)
      const lastEventAt = Math.max(hookLastEvent ?? 0, ws.lastActivityAt ?? 0) || null
      const { silentMs, stalled } = computeStallInfo(mappedState, lastEventAt, now)

      tasks.push({
        id: `workspace:${ws.id}`,
        source: 'workspace',
        workspaceId: ws.id,
        workspaceName: ws.name,
        workspaceKind: ws.kind,
        projectId: ws.projectId,
        projectName: ws.projectName,
        branch: normalizeBranchName(ws.branch),
        pathShort: shortenPath(ws.path),
        hostId: hostKey(ws.hostId),
        hostName: cliHostNameById.get(hostKey(ws.hostId)) ?? (hostKey(ws.hostId) !== 'local' ? '远端主机' : '本机'),
        isRemote: Boolean(hostKey(ws.hostId) !== 'local'),
        botName: null,
        terminalId: firstTerminalId,
        terminalHandle: terminalHandleOf(firstTerminalId),
        terminalTitle: firstTerminalTitle,
        paneKey: null,
        sessionId: null,
        agent: null,
        title: firstTerminalTitle || `${ws.name} 任务会话`,
        taskTitle: null,
        state: mappedState,
        outcome: null,
        startedAt: ws.lastActivityAt,
        updatedAt: ws.lastActivityAt ?? now,
        lastEventAt,
        silentMs,
        stalled,
        focused: ws.id === focusedWorkspaceId,
        unread: ws.unread,
        canFocus: terminalHandleOf(firstTerminalId) ? canFocusTerminal : Boolean(hostKey(ws.hostId) === 'local' && canFocusWorkspace),
        canResume: false,
        messageCount: null,
        totalTokens: null,
        lastAsked: null,
        lastSaid: null,
        latestTool: findLatestToolForTask(firstTerminalId, ws.id, null),
        progress,
        toolBreakdown
      })
    }

    // 4. Historical sessions from `agent.listSessions` not already represented above
    const hasRealtimeLocalSource =
      (orca.host.has('agents.list') && !degradedMap.has('agents.list')) || cliAvailable

    const sortedSessions = Array.from(sessions.values())
      .filter((s) => {
        const normId = normalizeSessionId(s.sessionId)
        if (normId && representedSessionIds.has(normId)) return false
        const sWsId = resolveWorkspaceId(s.workspaceId)
        const sWsPath = sWsId ? (workspaces.get(sWsId)?.path ?? null) : null
        if (matchesRepresentedSignature(sWsId, sWsPath, s.agent, [s.title])) {
          return false
        }
        return true
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_HISTORY_SESSIONS)

    for (const session of sortedSessions) {
      const wsId = resolveWorkspaceId(session.workspaceId)
      const ws = wsId ? workspaces.get(wsId) : undefined
      const project = ws?.projectId ? projects.get(ws.projectId) : undefined
      const sessionHost = hostKey(session.hostId || ws?.hostId)
      const historyBot = wsId && ws?.kind === 'folder' && cliAgents.find(row =>
        row.botHome && !row.isRemote && row.worktreeId && resolveWorkspaceId(row.worktreeId, row.path) === wsId)
      const isLocalSession = sessionHost === 'local' && hostKey(ws?.hostId) === 'local'
      // Never promote stale `listSessions` running:true to 'working' when real-time local sources
      // (`agents.list` or `orca worktree ps`) are active and did not report this session as working.
      const state: AgentState =
        session.running && !(isLocalSession && hasRealtimeLocalSource) ? 'working' : 'history'
      const lastEventAt = state === 'working' ? session.updatedAt : null
      const { silentMs, stalled } = computeStallInfo(state, lastEventAt, now)

      tasks.push({
        id: `session:${session.sessionId}`,
        source: 'session',
        workspaceId: wsId,
        workspaceName: ws?.name ?? (wsId ? wsId : '历史工作区'),
        workspaceKind: ws?.kind ?? null,
        projectId: ws?.projectId ?? null,
        projectName: project?.name ?? ws?.projectName ?? '历史会话',
        branch: normalizeBranchName(session.branch ?? ws?.branch),
        pathShort: shortenPath(ws?.path),
        hostId: sessionHost,
        hostName: cliHostNameById.get(sessionHost) ?? (isLocalSession ? '本机' : '远端主机'),
        isRemote: !isLocalSession,
        botName: historyBot ? historyBot.botName : null,
        terminalId: null,
        terminalHandle: null,
        terminalTitle: null,
        paneKey: null,
        sessionId: session.sessionId,
        agent: session.agent,
        title: session.title || `${session.agent} 会话`,
        taskTitle: null,
        state,
        outcome: null,
        startedAt: session.createdAt,
        updatedAt: session.updatedAt,
        lastEventAt,
        silentMs,
        stalled,
        focused: Boolean(wsId && wsId === focusedWorkspaceId),
        unread: false,
        canFocus: false,
        canResume: Boolean(
          isLocalSession && canResumeCap && state !== 'working' && wsId && isResumableAgent(session.agent)
        ),
        messageCount: session.messageCount,
        totalTokens: session.totalTokens,
        lastAsked: null,
        lastSaid: null,
        latestTool: null,
        progress: null,
        toolBreakdown: null
      })
    }

    const confirmed = new Set(cliAgents.filter(a => a.sessionId).map(a => hostKey(a.hostId) + ':' + normalizeSessionId(a.sessionId)))
    let dedupedTasks = deduplicateWorkingTasks(tasks, workspaces, confirmed)
    dedupedTasks.sort(compareTasks)
    if (initialized && !disposed) {
      const reader = getActiveOrcaCliCollector().readJournal
      const journalEnabled = Boolean(reader)
      const localDisabled = reader === readJournal && localJournal.reason
      if (localDisabled) recordDegraded('journal.platform', localDisabled)
      else clearDegraded('journal.platform')
      const reachable = new Set<string>()
      if (cliAvailable && journalEnabled) {
        for (const agent of cliAgents) {
          const host = agent.hostId
          if (!agent.sessionId || (agent.isRemote
            ? host !== agent.pairedEnvironmentId || !remoteTargets.has(host)
            : host !== 'local' || localDisabled)) continue
          reachable.add(host + ':' + normalizeSessionId(agent.sessionId))
        }
      }
      tracker.reconcile(dedupedTasks, cliAgents, now, task => {
        if (!journalEnabled) return false
        conversations.attach(task, now)
        return conversations.pending(task, reachable, now)
      })
      conversations.refresh(journalEnabled ? dedupedTasks : [], reachable, now)
      dedupedTasks = conversations.visible(dedupedTasks, reachable)
      if (tracker.storageError) recordDegraded('storage', '未能保存进度，请检查插件存储权限')
      else clearDegraded('storage')
    }

    // Reconcile per-host counts from merged tasks & hostProjects (excluding history sessions)
    const hostMap = new Map<string, HostStatus>()
    for (const h of cliHosts) {
      hostMap.set(h.id, { ...h, agentCount: 0, workingCount: 0, projectCount: 0 })
    }
    if (!hostMap.has('local')) {
      hostMap.set('local', {
        id: 'local',
        name: '本机',
        isLocal: true,
        reachable: true,
        error: null,
        agentCount: 0,
        workingCount: 0,
        projectCount: 0
      })
    }

    for (const hp of hostProjects) {
      let hostEntry = hostMap.get(hp.hostId)
      if (!hostEntry) {
        hostEntry = {
          id: hp.hostId,
          name: hp.hostLabel,
          isLocal: !hp.isRemote,
          reachable: true,
          error: null,
          agentCount: 0,
          workingCount: 0,
          projectCount: 0
        }
        hostMap.set(hp.hostId, hostEntry)
      }
      hostEntry.projectCount = (hostEntry.projectCount ?? 0) + 1
    }

    let working = 0
    let blocked = 0
    let waiting = 0
    let idle = 0
    let history = 0
    let unread = 0
    let unreadOrIdle = 0

    for (const task of dedupedTasks) {
      if (task.tracking?.unavailable ||
          (task.tracking?.status === 'completed' && task.state === 'idle' && !agentNeedsAttention(task))) continue
      if (task.state === 'working') working++
      else if (task.state === 'blocked') blocked++
      else if (task.state === 'waiting') waiting++
      else if (task.state === 'idle') idle++
      else history++

      if (task.unread) unread++
      if (task.state === 'idle' || task.unread) unreadOrIdle++

      if (task.state !== 'history') {
        let hostEntry = hostMap.get(task.hostId)
        if (!hostEntry) {
          hostEntry = {
            id: task.hostId,
            name: task.hostName,
            isLocal: !task.isRemote,
            reachable: true,
            error: null,
            agentCount: 0,
            workingCount: 0
          }
          hostMap.set(task.hostId, hostEntry)
        }
        hostEntry.agentCount += 1
        if (task.state === 'working') hostEntry.workingCount += 1
      }
    }

    const enrichedBotItems = cliBotItems
      .map((item) => enrichBotItem(item, dedupedTasks, getCachedDetailForItem(item)?.detail ?? null, now).item)
      .sort(compareBotItems)
    let botNeedsYou = 0
    let botInProgress = 0
    let botWaiting = 0
    let botPlanned = 0
    let botDone = 0
    for (const item of enrichedBotItems) {
      if (item.status === 'needs_you') botNeedsYou++
      else if (item.status === 'in_progress') botInProgress++
      else if (item.status === 'waiting') botWaiting++
      else if (item.status === 'planned') botPlanned++
      else botDone++
    }

    const hosts = Array.from(hostMap.values()).sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1
      if (a.reachable !== b.reachable) return a.reachable ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    const agentAttention = dedupedTasks.filter(t => !t.tracking?.unavailable && agentNeedsAttention(t)).length
    const needsAttention = agentAttention + botNeedsYou
    const activeBotItems = botInProgress + botWaiting
    const offlineHosts = hosts.filter((h) => !h.reachable).length

    const counts: MonitorCounts = {
      total: dedupedTasks.length,
      working,
      needsAttention,
      agentAttention,
      blocked,
      waiting,
      idle,
      history,
      unread,
      unreadOrIdle,
      activeBotItems,
      botNeedsYou,
      botInProgress,
      botWaiting,
      botPlanned,
      botDone,
      botTotal: enrichedBotItems.length,
      automations: automations.length,
      enabledAutomations: automations.filter((item) => item.enabled).length,
      toolsRunning: toolActivities.filter((item) => item.status === 'running').length,
      toolsTotal: toolActivities.length,
      offlineHosts
    }

    // Aggregate host lists per project name so UI can show host ownership & cross-filter
    const hostIdsByProjectName = new Map<string, Set<string>>()
    const hostNamesByProjectName = new Map<string, Set<string>>()
    const recordProjectHost = (projectName: string, hostId: string, hostLabel: string): void => {
      const ids = hostIdsByProjectName.get(projectName) ?? new Set<string>()
      ids.add(hostId)
      hostIdsByProjectName.set(projectName, ids)
      const names = hostNamesByProjectName.get(projectName) ?? new Set<string>()
      names.add(hostLabel)
      hostNamesByProjectName.set(projectName, names)
    }

    for (const hp of hostProjects) {
      recordProjectHost(hp.displayName, hp.hostId, hp.hostLabel)
    }

    const sortedHostProjects = hostProjects.slice().sort((a, b) => {
      if (a.isRemote !== b.isRemote) return a.isRemote ? -1 : 1
      const hostDiff = a.hostLabel.localeCompare(b.hostLabel)
      if (hostDiff !== 0) return hostDiff
      return a.displayName.localeCompare(b.displayName)
    })

    const projectList: ProjectSummary[] = [
      ...sortedHostProjects.map((hp) => ({
        id: hp.id,
        name: hp.displayName,
        kind: hp.kind,
        hostId: hp.hostId,
        hostName: hp.hostLabel,
        isRemote: hp.isRemote,
        hostIds: Array.from(hostIdsByProjectName.get(hp.displayName) ?? [hp.hostId]),
        hostNames: Array.from(hostNamesByProjectName.get(hp.displayName) ?? [hp.hostLabel]),
        path: hp.path,
        hidden: false
      })),
      ...hiddenLocalProjects.map((p) => ({
        ...p,
        hostName: hostKey(p.hostId) !== 'local' ? (cliHostNameById.get(hostKey(p.hostId)) ?? hostKey(p.hostId)) : '本机',
        isRemote: Boolean(hostKey(p.hostId) !== 'local'),
        hostIds: [hostKey(p.hostId)],
        hostNames: [hostKey(p.hostId) !== 'local' ? (cliHostNameById.get(hostKey(p.hostId)) ?? hostKey(p.hostId)) : '本机']
      }))
    ].sort((a, b) => {
      const nameDiff = a.name.localeCompare(b.name)
      if (nameDiff !== 0) return nameDiff
      return (a.hostName ?? '').localeCompare(b.hostName ?? '')
    })
    const workspaceList = Array.from(workspaces.values()).sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    return {
      updatedAt: now,
      aiEnabled: tracker.aiEnabled,
      cliUpdatedAt,
      focusedWorkspaceId,
      hosts,
      hostProjects: sortedHostProjects,
      projects: projectList,
      workspaces: workspaceList,
      tasks: dedupedTasks,
      botItems: enrichedBotItems,
      toolActivities: toolActivities.slice(0, MAX_TOOL_ACTIVITIES),
      automations: automations.slice(),
      counts,
      degraded: Array.from(degradedMap.entries()).map(([feature, reason]) => ({ feature, reason })),
      capabilities: {
        canResume: canResumeCap,
        canFocusWorkspace,
        canFocusTerminal,
        hasAutomations: orca.host.has('automation.list') && !degradedMap.has('automation.list'),
        hasSessions: orca.host.has('agent.listSessions') && !degradedMap.has('agent.listSessions'),
        hasCli: cliAvailable
      }
    }
  }

  const syncStatusBar = (snapshot: MonitorSnapshot): void => {
    if (!orca.host.has('statusBar.update')) return
    const summary = buildStatusBarSummary(snapshot.counts)
    void orca.host
      .call('statusBar.update', {
        id: STATUS_BAR_ITEM_ID,
        text: summary.text,
        icon: summary.icon,
        tone: summary.tone,
        tooltip: summary.tooltip,
        visible: true
      })
      .catch((error: unknown) => {
        const code = errorCodeOf(error)
        if (!isUnavailableError(code)) {
          orca.log(`statusBar.update 失败: ${errorMessageOf(error)}`)
        }
      })
  }

  const broadcastSnapshot = (): MonitorSnapshot => {
    const snapshot = buildSnapshot()
    syncStatusBar(snapshot)
    postSnapshot(snapshot)
    return snapshot
  }

  const refreshAll = async (options?: { forceCli?: boolean }): Promise<MonitorSnapshot> => {
    if (refreshPromise) return refreshPromise

    refreshPromise = (async () => {
      if (!initialized) await journalReady
      const cliTask = refreshCliData(Boolean(options?.forceCli))

      const projectsTask = orca.host.has('project.list')
        ? orca.host
            .call('project.list')
            .then((res) => {
              clearDegraded('project.list')
              return res
            })
            .catch((err: unknown) => {
              const code = errorCodeOf(err)
              if (isUnavailableError(code)) {
                recordDegraded('project.list', '当前宿主暂不支持项目列表，已按工作区名称展示')
              }
              return null
            })
        : Promise.resolve(
            (recordDegraded('project.list', '当前宿主暂不支持项目列表，已按工作区名称展示'), null)
          )

      const workspacesTask = orca.host.has('workspace.list')
        ? (supportsMinor(7)
            ? orca.host.call('workspace.list', { includeStatus: true })
            : orca.host.call('workspace.list')
          )
            .then((res) => {
              clearDegraded('workspace.list')
              return res
            })
            .catch(async (err: unknown) => {
              const code = errorCodeOf(err)
              if (code === 'invalid_params') {
                return orca.host.call('workspace.list').catch(() => null)
              }
              if (isUnavailableError(code)) {
                recordDegraded('workspace.list', '当前宿主暂不支持全局工作区枚举，仅展示当前焦点上下文')
              }
              return null
            })
        : Promise.resolve(
            (recordDegraded('workspace.list', '当前宿主暂不支持全局工作区枚举，仅展示当前焦点上下文'),
            null)
          )

      const contextTask = orca.host.has('workspace.readContext')
        ? orca.host.call('workspace.readContext').catch(() => null)
        : Promise.resolve(null)

      const sessionsTask = orca.host.has('agent.listSessions')
        ? orca.host
            .call('agent.listSessions', { limit: 30 })
            .then((res) => {
              clearDegraded('agent.listSessions')
              return res
            })
            .catch((err: unknown) => {
              const code = errorCodeOf(err)
              if (isUnavailableError(code)) {
                recordDegraded('agent.listSessions', '当前宿主不支持历史会话列表，仅展示活跃 Agent')
              }
              return null
            })
        : Promise.resolve(
            (recordDegraded('agent.listSessions', '当前宿主不支持历史会话列表，仅展示活跃 Agent'),
            null)
          )

      const automationsTask = orca.host.has('automation.list')
        ? orca.host
            .call('automation.list')
            .then((res) => {
              clearDegraded('automation.list')
              return res
            })
            .catch((err: unknown) => {
              const code = errorCodeOf(err)
              if (isUnavailableError(code)) {
                recordDegraded('automation.list', '当前宿主不支持读取自动化任务列表')
              }
              return null
            })
        : Promise.resolve(
            (recordDegraded('automation.list', '当前宿主不支持读取自动化任务列表'), null)
          )

      const [projectsRes, workspacesRes, contextRes, sessionsRes, automationsRes] =
        await Promise.all([
          projectsTask,
          workspacesTask,
          contextTask,
          sessionsTask,
          automationsTask
        ])

      // Populate projects
      projects.clear()
      if (projectsRes) {
        for (const p of projectsRes.projects) {
          projects.set(p.id, {
            id: p.id,
            name: p.name,
            kind: p.kind,
            hostId: hostKey(p.hostId),
            path: p.path,
            hidden: Boolean(p.hidden)
          })
        }
      }

      // Populate workspaces & focused context
      focusedWorkspaceId = contextRes?.workspaceId ?? null
      workspaces.clear()
      pathToWorkspace.clear()
      terminalsByWorkspace.clear()
      terminalToWorkspace.clear()

      if (workspacesRes) {
        for (const w of workspacesRes.workspaces) {
          const project = w.projectId ? projects.get(w.projectId) : undefined
          const projectName = project?.name ?? w.project ?? '未分组项目'
          const summary: WorkspaceSummary = {
            id: w.id,
            kind: w.kind,
            name: w.name || basenameFromPath(w.path),
            projectId: w.projectId ?? null,
            projectName,
            path: w.path,
            branch: normalizeBranchName(w.branch),
            hostId: hostKey(w.hostId),
            focused: w.id === focusedWorkspaceId,
            terminalCount: w.status?.terminalCount ?? 0,
            statusState: w.status?.state ?? null,
            unread: Boolean(w.status?.unread),
            lastActivityAt: w.status?.lastActivityAt ?? null
          }
          workspaces.set(w.id, summary)
          const normPath = normalizePathForMatch(w.path)
          if (normPath) pathToWorkspace.set(normPath, w.id)
        }
      }

      if (contextRes?.workspaceId) {
        const ctxWsId = contextRes.workspaceId
        if (!workspaces.has(ctxWsId)) {
          workspaces.set(ctxWsId, {
            id: ctxWsId,
            kind: 'worktree',
            name: contextRes.displayName || ctxWsId,
            projectId: null,
            projectName: '当前工作区',
            path: '',
            branch: normalizeBranchName(contextRes.branch),
            hostId: 'local',
            focused: true,
            terminalCount: contextRes.terminals.length,
            statusState: null,
            unread: false,
            lastActivityAt: null
          })
        } else {
          const existing = workspaces.get(ctxWsId)!
          existing.focused = true
          if (contextRes.terminals.length > existing.terminalCount) {
            existing.terminalCount = contextRes.terminals.length
          }
        }
        const termMap = new Map<string, string>()
        for (const term of contextRes.terminals) {
          termMap.set(term.id, term.title ?? '')
          terminalToWorkspace.set(term.id, ctxWsId)
        }
        terminalsByWorkspace.set(ctxWsId, termMap)
      }

      // Populate sessions
      sessions.clear()
      if (sessionsRes) {
        for (const s of sessionsRes.sessions) {
          sessions.set(s.sessionId, {
            sessionId: s.sessionId,
            agent: s.agent,
            title: s.title,
            workspaceId: s.workspaceId,
            hostId: s.hostId,
            branch: normalizeBranchName(s.branch),
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            messageCount: s.messageCount,
            totalTokens: s.totalTokens,
            running: s.running
          })
        }
      }

      // Populate automations
      if (automationsRes) {
        automations = automationsRes.automations.map((a) => {
          const project = a.projectId ? projects.get(a.projectId) : undefined
          const ws = a.workspaceId ? workspaces.get(a.workspaceId) : undefined
          return {
            id: a.id,
            name: a.name,
            agent: a.agent,
            promptPreview: truncateText(a.prompt, 140),
            projectId: a.projectId,
            projectName: project?.name ?? ws?.projectName ?? null,
            workspaceId: a.workspaceId,
            workspaceName: ws?.name ?? null,
            workspaceMode: a.workspaceMode,
            schedule: a.schedule,
            timezone: a.timezone,
            enabled: a.enabled,
            nextRunAt: a.nextRunAt,
            lastRunAt: a.lastRunAt,
            createdByThisPlugin: a.createdByThisPlugin
          }
        })
      } else {
        automations = []
      }

      // Query terminal.list for active/focused workspaces
      const activeWorkspaces = Array.from(workspaces.values())
        .filter(
          (w) =>
            w.focused ||
            w.terminalCount > 0 ||
            (w.statusState !== null && w.statusState !== 'inactive') ||
            w.statusState === null
        )
        .sort((a, b) => {
          if (a.focused !== b.focused) return a.focused ? -1 : 1
          return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
        })
        .slice(0, MAX_QUERIED_WORKSPACES)

      if (orca.host.has('terminal.list') && activeWorkspaces.length > 0) {
        await runInBatches(activeWorkspaces, QUERY_BATCH_SIZE, async (ws) => {
          if (terminalsByWorkspace.has(ws.id) && ws.focused) return
          try {
            const res = await orca.host.call('terminal.list', { workspaceId: ws.id })
            const termMap = new Map<string, string>()
            for (const term of res.terminals) {
              if (terminalToWorkspace.has(term.id) && terminalToWorkspace.get(term.id) !== ws.id) {
                continue
              }
              termMap.set(term.id, term.title ?? '')
              terminalToWorkspace.set(term.id, ws.id)
            }
            terminalsByWorkspace.set(ws.id, termMap)
            if (termMap.size > ws.terminalCount) {
              ws.terminalCount = termMap.size
            }
          } catch (err: unknown) {
            const code = errorCodeOf(err)
            if (isUnavailableError(code)) {
              recordDegraded('terminal.list', '当前宿主不支持枚举工作区终端')
            }
          }
        })
      }

      // Query agents.list across workspaces
      const previousLive = new Map(liveAgents)
      liveAgents.clear()

      if (orca.host.has('agents.list')) {
        const seenTerminals = new Set<string>()
        const seenSessions = new Set<string>()
        let fallbackFocusedOnly = !supportsMinor(10) || activeWorkspaces.length === 0

        const upsertFromList = (
          wsId: string | null,
          list: {
            terminalId: string | null
            title: string | null
            agent: string | null
            state: 'working' | 'blocked' | 'waiting' | 'done'
            stateStartedAt: number
            sessionId?: string | null
            task?: { title: string } | null
          }[]
        ): void => {
          list.forEach((item, index) => {
            const normTerm = normalizeTerminalId(item.terminalId)
            const normSess = normalizeSessionId(item.sessionId)
            const ownedWs = item.terminalId ? terminalToWorkspace.get(item.terminalId) : undefined
            if (ownedWs && wsId && ownedWs !== wsId) {
              return
            }
            if (normTerm) {
              if (seenTerminals.has(normTerm)) return
              seenTerminals.add(normTerm)
            }
            if (normSess) {
              if (seenSessions.has(normSess)) return
              seenSessions.add(normSess)
            }
            const resolvedWsId = ownedWs ?? wsId
            const key = normTerm
              ? `terminal:${normTerm}`
              : normSess
                ? `session-agent:${normSess}`
                : `agent:${resolvedWsId ?? 'focused'}:${index}`

            const prev = previousLive.get(key)
            const mappedState = mapRawAgentState(item.state)
            liveAgents.set(key, {
              key,
              workspaceId: resolvedWsId,
              terminalId: item.terminalId,
              paneKey: prev?.paneKey ?? null,
              title: item.title,
              agent: item.agent,
              state: mappedState,
              outcome: prev?.outcome ?? null,
              startedAt: item.stateStartedAt,
              updatedAt: Math.max(item.stateStartedAt, prev?.updatedAt ?? 0),
              lastEventAt: Math.max(item.stateStartedAt, prev?.lastEventAt ?? 0),
              sessionId: item.sessionId ?? prev?.sessionId ?? null,
              taskTitle: item.task?.title ?? null
            })
          })
        }

        if (!fallbackFocusedOnly) {
          await runInBatches(activeWorkspaces, QUERY_BATCH_SIZE, async (ws) => {
            if (fallbackFocusedOnly) return
            try {
              const res = await orca.host.call('agents.list', { workspaceId: ws.id })
              clearDegraded('agents.list')
              upsertFromList(ws.id, res.agents)
            } catch (err: unknown) {
              const code = errorCodeOf(err)
              if (code === 'invalid_params') {
                fallbackFocusedOnly = true
              } else if (isUnavailableError(code)) {
                recordDegraded('agents.list', '无法读取活跃 Agent 状态')
              }
            }
          })
        }

        if (fallbackFocusedOnly) {
          try {
            const res = await orca.host.call('agents.list')
            clearDegraded('agents.list')
            upsertFromList(focusedWorkspaceId, res.agents)
          } catch (err: unknown) {
            const code = errorCodeOf(err)
            if (isUnavailableError(code)) {
              recordDegraded('agents.list', '无法读取活跃 Agent 状态')
            }
          }
        }
      } else {
        recordDegraded('agents.list', '当前宿主不支持读取活跃 Agent 状态')
      }

      // Await concurrent CLI collection (remote hosts + bot items + structured sessions)
      await Promise.all([cliTask, trackingReady])

      initialized = true
      const snapshot = buildSnapshot()
      syncStatusBar(snapshot)
      return snapshot
    })()

    try {
      return await refreshPromise
    } finally {
      refreshPromise = null
    }
  }

  // --- Real-time local Host event subscriptions (immediate push, never wait on CLI!) ---

  disposables.push(
    orca.events.on('agent.status.changed', (payload) => {
      const canonicalWsId = payload.workspaceListId ?? payload.workspaceId ?? null
      if (payload.workspaceListId && payload.workspaceId && payload.workspaceListId !== payload.workspaceId) {
        workspaceAliases.set(payload.workspaceId, payload.workspaceListId)
      }
      const wsId = resolveWorkspaceId(canonicalWsId)
      const terminalId = payload.terminalId ?? null
      const normTerm = normalizeTerminalId(terminalId)
      const normPayloadSess = normalizeSessionId(payload.sessionId)
      const payloadPaneIds = extractPaneSessionIds(payload.paneKey)
      const key = normTerm
        ? `terminal:${normTerm}`
        : normPayloadSess
          ? `session-agent:${normPayloadSess}`
          : `pane:${payload.paneKey}`

      let existing = liveAgents.get(key)
      if (!existing) {
        const payloadIds = new Set<string>(payloadPaneIds)
        if (normPayloadSess) payloadIds.add(normPayloadSess)
        for (const [oldKey, record] of liveAgents.entries()) {
          const recNormSess = normalizeSessionId(record.sessionId)
          const recPaneIds = extractPaneSessionIds(record.paneKey)
          const samePane = Boolean(payload.paneKey && record.paneKey === payload.paneKey)
          const sameSession =
            (recNormSess !== null && payloadIds.has(recNormSess)) ||
            recPaneIds.some((id) => payloadIds.has(id))
          if (samePane || sameSession) {
            existing = record
            if (oldKey !== key) liveAgents.delete(oldKey)
            break
          }
        }
      }

      const nextState = mapRawAgentState(payload.state)
      const prevState = existing?.state ?? null

      // When a new turn begins (idle -> working), reset per-turn tool counters & stale progress
      if (prevState === 'idle' && nextState === 'working') {
        clearTurnTelemetry(
          terminalId ?? existing?.terminalId ?? null,
          wsId ?? existing?.workspaceId ?? null,
          existing?.agent ?? null
        )
      }

      const startedAt =
        payload.mainAgent?.stateStartedAt ?? existing?.startedAt ?? payload.receivedAt

      liveAgents.set(key, {
        key,
        workspaceId: wsId ?? existing?.workspaceId ?? null,
        terminalId: terminalId ?? existing?.terminalId ?? null,
        paneKey: payload.paneKey,
        title: payload.title ?? existing?.title ?? null,
        agent: existing?.agent ?? null,
        state: nextState,
        outcome: payload.mainAgent?.outcome ?? existing?.outcome ?? null,
        startedAt,
        updatedAt: payload.receivedAt,
        lastEventAt: payload.receivedAt,
        sessionId: payload.sessionId ?? existing?.sessionId ?? null,
        taskTitle: existing?.taskTitle ?? null
      })

      if (wsId && workspaces.has(wsId)) {
        const ws = workspaces.get(wsId)!
        ws.statusState = mapAgentStateToWorkspaceStatus(nextState)
        ws.lastActivityAt = payload.receivedAt
        ws.unread = nextState === 'blocked' || nextState === 'waiting'
        if (terminalId) {
          terminalToWorkspace.set(terminalId, wsId)
          let terms = terminalsByWorkspace.get(wsId)
          if (!terms) {
            terms = new Map<string, string>()
            terminalsByWorkspace.set(wsId, terms)
          }
          if (!terms.has(terminalId) || payload.title) {
            terms.set(terminalId, payload.title ?? terms.get(terminalId) ?? '')
          }
          ws.terminalCount = Math.max(ws.terminalCount, terms.size)
        }
      }

      broadcastSnapshot()
    })
  )

  disposables.push(
    orca.events.on('workspace.created', (payload) => {
      const id = payload.workspaceListId ?? payload.workspaceId
      if (payload.workspaceListId && payload.workspaceId !== payload.workspaceListId) {
        workspaceAliases.set(payload.workspaceId, payload.workspaceListId)
      }
      const matchedProject = findProjectForPath(payload.path)
      const summary: WorkspaceSummary = {
        id,
        kind: payload.kind,
        name: basenameFromPath(payload.path),
        projectId: matchedProject?.id ?? null,
        projectName: matchedProject?.name ?? '未分组项目',
        path: payload.path,
        branch: normalizeBranchName(payload.branch),
        hostId: matchedProject?.hostId ?? 'local',
        focused: id === focusedWorkspaceId,
        terminalCount: 0,
        statusState: 'inactive',
        unread: false,
        lastActivityAt: Date.now()
      }
      workspaces.set(id, summary)
      const normPath = normalizePathForMatch(payload.path)
      if (normPath) pathToWorkspace.set(normPath, id)
      broadcastSnapshot()
    })
  )

  disposables.push(
    orca.events.on('workspace.removed', (payload) => {
      const targetId = resolveWorkspaceId(
        payload.workspaceListId ?? payload.workspaceId,
        payload.path
      )
      const idsToPurge = new Set<string>()
      if (targetId) idsToPurge.add(targetId)
      if (payload.workspaceId) idsToPurge.add(payload.workspaceId)
      if (payload.workspaceListId) idsToPurge.add(payload.workspaceListId)

      for (const id of idsToPurge) {
        const ws = workspaces.get(id)
        if (ws?.path) pathToWorkspace.delete(ws.path)
        workspaces.delete(id)
        const terms = terminalsByWorkspace.get(id)
        if (terms) {
          for (const termId of terms.keys()) {
            terminalToWorkspace.delete(termId)
            progressByTarget.delete(`terminal:${termId}`)
            incrementalTasksByTarget.delete(`terminal:${termId}`)
            toolBreakdownByTarget.delete(`terminal:${termId}`)
            lastToolEventByTarget.delete(`terminal:${termId}`)
          }
          terminalsByWorkspace.delete(id)
        }
        progressByTarget.delete(`ws:${id}`)
        incrementalTasksByTarget.delete(`ws:${id}`)
        toolBreakdownByTarget.delete(`ws:${id}`)
        lastToolEventByTarget.delete(`ws:${id}`)
      }
      if (payload.path) pathToWorkspace.delete(payload.path)

      for (const [key, agent] of liveAgents.entries()) {
        if (agent.workspaceId && idsToPurge.has(agent.workspaceId)) {
          liveAgents.delete(key)
        }
      }

      if (focusedWorkspaceId && idsToPurge.has(focusedWorkspaceId)) {
        focusedWorkspaceId = null
      }

      broadcastSnapshot()
    })
  )

  disposables.push(
    orca.events.on('workspace.changed', (payload) => {
      const nextFocusedId = payload.context?.workspaceId ?? null
      focusedWorkspaceId = nextFocusedId

      for (const ws of workspaces.values()) {
        ws.focused = ws.id === nextFocusedId
      }

      if (payload.context && nextFocusedId) {
        const existing = workspaces.get(nextFocusedId)
        if (existing) {
          if (payload.context.displayName) existing.name = payload.context.displayName
          if (payload.context.branch) existing.branch = normalizeBranchName(payload.context.branch)
          existing.focused = true
          existing.terminalCount = payload.context.terminals.length
        } else {
          workspaces.set(nextFocusedId, {
            id: nextFocusedId,
            kind: 'worktree',
            name: payload.context.displayName || nextFocusedId,
            projectId: null,
            projectName: '当前工作区',
            path: '',
            branch: normalizeBranchName(payload.context.branch),
            hostId: 'local',
            focused: true,
            terminalCount: payload.context.terminals.length,
            statusState: null,
            unread: false,
            lastActivityAt: Date.now()
          })
        }

        const termMap = new Map<string, string>()
        for (const term of payload.context.terminals) {
          termMap.set(term.id, term.title ?? '')
          terminalToWorkspace.set(term.id, nextFocusedId)
        }
        terminalsByWorkspace.set(nextFocusedId, termMap)
      }

      broadcastSnapshot()
    })
  )

  // --- Read-only tool observability & progress hooks (NEVER deny or mutate input) ---

  const updateProgressFromHook = (
    terminalId: string | null,
    workspaceId: string | null,
    agent: string,
    tool: string,
    input: Parameters<typeof parseProgressFromToolCall>[0]['input'],
    output: Parameters<typeof parseProgressFromToolCall>[0]['output'],
    phase: 'before' | 'after',
    now: number
  ): void => {
    const keys = buildTargetKeys(terminalId, workspaceId, agent)
    if (keys.length === 0) return
    const primaryKey = keys[0]
    let incState = incrementalTasksByTarget.get(primaryKey)
    if (!incState) {
      incState = createIncrementalTaskState()
      for (const key of keys) incrementalTasksByTarget.set(key, incState)
    }

    const parsed = parseProgressFromToolCall({
      tool,
      input,
      output,
      phase,
      incrementalState: incState,
      now
    })
    if (parsed) {
      for (const key of keys) {
        progressByTarget.set(key, parsed)
      }
      indexRecentProgress(parsed, terminalId, workspaceId, agent, now)
    }
  }

  disposables.push(
    orca.hooks.on('agent.tool.before', (event) => {
      try {
        const now = Date.now()
        const resolvedWsId = resolveWorkspaceId(event.workspaceId)
        const ws = resolvedWsId ? workspaces.get(resolvedWsId) : undefined
        const terminalId = event.terminalId ?? null
        toolSeq += 1
        const id = event.callId
          ? `call:${event.callId}`
          : `tool:${terminalId ?? resolvedWsId ?? 'global'}:${event.tool}:${now}:${toolSeq}`

        const entry: ToolActivityItem = {
          id,
          callId: event.callId ?? null,
          agent: event.agent,
          workspaceId: resolvedWsId,
          workspaceName: ws?.name ?? null,
          projectName: ws?.projectName ?? null,
          terminalId,
          tool: event.tool,
          inputSummary: summarizeToolPayload(event.input),
          outputSummary: null,
          status: 'running',
          startedAt: now,
          finishedAt: null,
          durationMs: null
        }

        toolActivities.unshift(entry)
        if (toolActivities.length > MAX_TOOL_ACTIVITIES) {
          toolActivities.length = MAX_TOOL_ACTIVITIES
        }

        // Track per-agent tool breakdown & last event timestamp (for stall detection)
        const keys = buildTargetKeys(terminalId, resolvedWsId, event.agent)
        if (keys.length > 0) {
          const baseBreakdown = toolBreakdownByTarget.get(keys[0]) ?? createEmptyToolBreakdown()
          const nextBreakdown = recordToolInBreakdown(baseBreakdown, event.tool)
          for (const key of keys) {
            toolBreakdownByTarget.set(key, nextBreakdown)
            lastToolEventByTarget.set(key, now)
          }
        }

        // Parse structured progress from plan/step/todo tools
        updateProgressFromHook(
          terminalId,
          resolvedWsId,
          event.agent,
          event.tool,
          event.input,
          undefined,
          'before',
          now
        )

        broadcastSnapshot()
      } catch {
        // Read-only observability must never throw or disrupt agent execution.
      }
      // Return undefined synchronously so Orca passes the tool call through untouched.
    })
  )

  disposables.push(
    orca.hooks.on('agent.tool.after', (event) => {
      try {
        const now = Date.now()
        const resolvedWsId = resolveWorkspaceId(event.workspaceId)
        const ws = resolvedWsId ? workspaces.get(resolvedWsId) : undefined
        const terminalId = event.terminalId ?? null
        const status: ToolActivityItem['status'] = isToolOutputError(event.output)
          ? 'error'
          : 'completed'
        const outputSummary =
          event.output !== undefined ? summarizeToolPayload(event.output) : '已完成'

        let matched: ToolActivityItem | undefined
        if (event.callId) {
          matched = toolActivities.find((item) => item.callId === event.callId)
        }
        if (!matched) {
          matched = toolActivities.find(
            (item) =>
              item.status === 'running' &&
              item.tool === event.tool &&
              ((terminalId && item.terminalId === terminalId) ||
                (!terminalId &&
                  item.workspaceId === resolvedWsId &&
                  item.agent === event.agent))
          )
        }

        if (matched) {
          matched.status = status
          matched.finishedAt = now
          matched.durationMs = Math.max(0, now - matched.startedAt)
          matched.outputSummary = outputSummary
        } else {
          toolSeq += 1
          const entry: ToolActivityItem = {
            id: event.callId
              ? `call:${event.callId}`
              : `tool:${terminalId ?? resolvedWsId ?? 'global'}:${event.tool}:${now}:${toolSeq}`,
            callId: event.callId ?? null,
            agent: event.agent,
            workspaceId: resolvedWsId,
            workspaceName: ws?.name ?? null,
            projectName: ws?.projectName ?? null,
            terminalId,
            tool: event.tool,
            inputSummary: summarizeToolPayload(event.input),
            outputSummary,
            status,
            startedAt: now,
            finishedAt: now,
            durationMs: 0
          }
          toolActivities.unshift(entry)
          if (toolActivities.length > MAX_TOOL_ACTIVITIES) {
            toolActivities.length = MAX_TOOL_ACTIVITIES
          }
        }

        for (const key of buildTargetKeys(terminalId, resolvedWsId, event.agent)) {
          lastToolEventByTarget.set(key, now)
        }

        // Also parse progress in `after` (crucial for TaskCreate returning assigned taskId)
        updateProgressFromHook(
          terminalId,
          resolvedWsId,
          event.agent,
          event.tool,
          event.input,
          event.output,
          'after',
          now
        )

        broadcastSnapshot()
      } catch {
        // Observe-only hook: never throw.
      }
    })
  )

  // --- Panel RPC handlers ---
  async function trackingAction(update: () => Promise<void>) {
    if (disposed) return { ok: false, message: '插件已更新，请刷新' }
    try {
      if (!initialized) await refreshAll()
      await update()
      if (!disposed) return { ok: true, snapshot: broadcastSnapshot() }
    } catch (error) {
      if (!disposed) return { ok: false, snapshot: broadcastSnapshot(),
        message: error instanceof TrackingError ? error.message : '操作失败，请刷新后重试' }
    }
    return { ok: false, message: '插件已更新，请刷新' }
  }

  disposables.push(
    handlePanel('monitor.track', input =>
      trackingAction(() => tracker.act(input.key, input.action, input.question, Date.now()))),
    handlePanel('monitor.setAI', input => trackingAction(() => tracker.setAI(input.enabled)))
  )

  disposables.push(
    handlePanel('monitor.getSnapshot', async (input) => {
      if (!initialized || input?.forceRefresh) {
        return refreshAll({ forceCli: Boolean(input?.forceRefresh) })
      }
      // Throttled CLI refresh when panel asks and cache is stale
      if (cliUpdatedAt === null || Date.now() - cliUpdatedAt >= CLI_REFRESH_INTERVAL_MS) {
        await refreshCliData(false)
      }
      return buildSnapshot()
    })
  )

  disposables.push(
    handlePanel('monitor.getTaskDetail', async (input) => {
      if (!initialized) {
        await refreshAll({ forceCli: false })
      }
      const now = Date.now()
      const existingItem = cliBotItems.find(
        (b) =>
          (input.uid && b.uid === input.uid) ||
          (input.number !== null &&
            input.number !== undefined &&
            b.number === input.number &&
            (!input.botName || b.botName.toLowerCase() === input.botName.toLowerCase()))
      ) ?? cliBotItems.find((b) => input.number !== null && input.number !== undefined && b.number === input.number)

      const queryId: string | number | null =
        input.number !== null && input.number !== undefined
          ? input.number
          : (input.uid ?? existingItem?.number ?? existingItem?.uid ?? null)

      let cached: CachedTaskDetail | null = null
      if (existingItem) {
        cached = getCachedDetailForItem(existingItem)
      } else if (input.uid) {
        cached = taskDetailCache.get(`uid:${input.uid}`) ?? null
      } else if (input.number !== null && input.number !== undefined) {
        cached = taskDetailCache.get(`num:${input.number}`) ?? null
      }

      const isCacheFresh = Boolean(cached && now - cached.fetchedAt < TASK_DETAIL_CACHE_TTL_MS)
      let activeDetail: BotItemShowDetail | null = cached?.detail ?? null
      let fromCache = Boolean(activeDetail)
      let fetchedAt = cached?.fetchedAt ?? now
      let fetchError: string | undefined

      if (queryId !== null && (input.forceRefresh || !isCacheFresh)) {
        const collector = getActiveOrcaCliCollector()
        if (collector.showBotItem) {
          try {
            const res = await collector.showBotItem(queryId)
            if (res.ok && res.detail) {
              activeDetail = res.detail
              fetchedAt = Date.now()
              fromCache = false
              // A concurrent list refresh may have completed while show was in flight.
              // Only an explicitly newer response can advance the same list revision.
              const idx = cliBotItems.findIndex(b => b.uid === res.detail!.item.uid)
              if (idx >= 0 && cliBotItems[idx] === existingItem && res.detail.item.updatedAt > existingItem.updatedAt) {
                cliBotItems[idx] = res.detail.item
              }
              storeTaskDetailCache(res.detail, fetchedAt)
            } else if (res.error) {
              fetchError = res.error
            }
          } catch (err: unknown) {
            fetchError = errorMessageOf(err)
          }
        } else if (!activeDetail) {
          fetchError = '当前环境未启用 orca CLI 任务详情拉取'
        }
      }

      const latest = cliBotItems.find(b => b.uid === (existingItem?.uid ?? input.uid ?? activeDetail?.item.uid))
      if (latest && activeDetail && !matchesList(latest, activeDetail)) {
        activeDetail = null
        fromCache = false
      }
      const snapshot = buildSnapshot()
      const baseItem: BotItem | null =
        latest ??
        activeDetail?.item ??
        existingItem ??
        (queryId !== null
          ? {
              uid: input.uid ?? `item:${queryId}`,
              number: typeof input.number === 'number' ? input.number : null,
              botId: null,
              botName: input.botName || 'Bot',
              title: `任务 #${queryId}`,
              status: 'planned',
              doneMeans: null,
              question: null,
              waitReason: null,
              chatTitle: null,
              dispatchCount: 0,
              activeDispatchCount: 0,
              links: [],
              updatedAt: now,
              createdAt: null,
              closedAt: null
            }
          : null)

      if (!baseItem) {
        return {
          ok: false,
          error: fetchError ?? '未找到对应任务卡',
          fromCache: false,
          fetchedAt: now,
          item: {
            uid: 'missing',
            number: input.number ?? null,
            botId: null,
            botName: input.botName || 'Bot',
            title: '未找到任务卡',
            status: 'planned',
            doneMeans: null,
            question: null,
            waitReason: null,
            chatTitle: null,
            dispatchCount: 0,
            activeDispatchCount: 0,
            links: [],
            progress: computeBotItemProgress({ status: 'planned' }),
            updatedAt: now,
            createdAt: null,
            closedAt: null
          },
          fullDescription: null,
          fullDoneMeans: null,
          fullQuestion: null,
          questionOptions: [],
          fullWaitReason: null,
          fullCloseNote: null,
          events: [],
          linkedAgents: [],
          recentTools: []
        } satisfies TaskDetailPayload
      }

      const enriched = enrichBotItem(baseItem, snapshot.tasks, activeDetail, now)
      const events: TaskDetailEvent[] = (activeDetail?.events ?? [])
        .slice()
        .sort((a, b) => b.at - a.at)

      return {
        ok: Boolean(activeDetail || existingItem),
        ...(fetchError === undefined ? {} : { error: fetchError }),
        fromCache,
        fetchedAt,
        item: enriched.item,
        fullDescription: activeDetail?.fullDescription ?? baseItem.description ?? null,
        fullDoneMeans: activeDetail?.fullDoneMeans ?? baseItem.doneMeans ?? null,
        fullQuestion: activeDetail?.fullQuestion ?? baseItem.question ?? null,
        questionOptions: activeDetail?.questionOptions ?? baseItem.questionOptions ?? [],
        fullWaitReason: activeDetail?.fullWaitReason ?? baseItem.waitReason ?? null,
        fullCloseNote: activeDetail?.fullCloseNote ?? baseItem.closeNote ?? null,
        events,
        linkedAgents: enriched.linkedAgents,
        recentTools: enriched.recentTools
      } satisfies TaskDetailPayload
    })
  )

  // A copy is always an explicit gesture. Keep IDs off command lines and never invoke a shell.
  disposables.push(
    handlePanel('monitor.copyId', async ({ value }) => {
      const failed = { ok: false, message: '复制失败，请手动选取下方 ID' }
      if (typeof value !== 'string' || !/^[A-Za-z0-9:_.-]{1,256}$/.test(value)) return failed
      if (!existsSync('/usr/bin/pbcopy')) return { ok: false, message: '当前系统暂不支持自动复制，请手动选取下方 ID' }
      return new Promise<{ ok: boolean; message: string }>((resolve) => {
        const child = execFile('/usr/bin/pbcopy', [], { timeout: 2000 }, (error) => {
          resolve(error ? failed : { ok: true, message: '已复制会话 ID' })
        })
        if (!child.stdin) {
          child.kill?.()
          return resolve(failed)
        }
        child.stdin.on('error', () => resolve(failed))
        child.stdin.end(value)
      })
    })
  )

  disposables.push(
    handlePanel('monitor.focusTask', async (input) => {
      const failure = (message: string) => ({
        ok: false, workspaceOpened: false, terminalFocused: false, message
      })
      if (jumping || disposed) return failure('正在定位，请稍候')
      jumping = true
      try {
        return await jump()
      } finally {
        jumping = false
      }

      async function jump() {
        // A Bot item's linked worktree can belong to a different, even remote, worker.
        // Resolve the source chat only via an exact local session or its Bot home.
        const source = input.sourceBot?.trim()
        let session = normalizeSessionId(input.sessionId || (input.terminalHandle?.startsWith('orca_session_id:')
          ? input.terminalHandle : null))
        const localBotRows = cliAgents.filter(row => !row.isRemote && row.workspaceKind === 'folder' &&
          row.botHome && row.botName && row.worktreeId?.trim())
        const mappedId = (row: CliAgentEntry) => resolveWorkspaceId(row.worktreeId, row.path)
        const sourceRows = source ? localBotRows.filter(row =>
          row.botName?.toLowerCase() === source.toLowerCase()) : []
        const origin = sourceRows.find(row => session && normalizeSessionId(row.sessionId) === session) ?? sourceRows[0]
        const workspaceId = source ? (origin && mappedId(origin)) : input.workspaceId
        const workspace = workspaceId ? workspaces.get(workspaceId) : undefined
        const environment = source ? 'local' : hostKey(input.hostId || workspace?.hostId)
        const remote = !source && (input.isRemote || environment !== 'local')
        if (hostKey(workspace?.hostId) !== 'local' && hostKey(workspace?.hostId) !== environment) {
          return failure('工作区位于其他主机，请在左侧选择')
        }
        const hosts = remote ? cliHosts.filter(h => !h.isLocal && hostKey(h.id) !== 'local' &&
          (environment === 'local' ? h.name === input.hostName : hostKey(h.id) === environment || h.name === environment)
        ) : []
        const host = hosts.length === 1 ? hosts[0] : undefined
        const hostName = host?.name || input.hostName || '远端主机'
        const label = truncateText(origin?.workspaceName || input.workspaceName || workspace?.name || '工作区', 22)
        const hasChat = !input.preferWorkspace && Boolean(session)
        const terminal = !source && !input.preferWorkspace
          ? terminalHandleOf(input.terminalId, input.terminalHandle)
          : null
        const collector = getActiveOrcaCliCollector()
        if (remote && !host) return failure(`无法确认 ${hostName} · ${label} 的连接，请刷新`)
        if (host && !host.reachable) return failure(`${hostName} 离线，暂无法跳转`)
        if (terminal) {
          if (!collector.switchTerminal) return failure('终端切换暂不可用')
          try {
            const result = await collector.switchTerminal({
              terminalHandle: terminal,
              ...(host ? { environment: hostKey(host.id) } : {})
            })
            if (result.ok) return {
              ok: true, workspaceOpened: false, terminalFocused: true, switchedViaCli: true,
              message: host ? `已切换到 ${hostName} 的终端` : '已切换到终端'
            }
            orca.log(`terminal switch: ${result.errorCode ?? 'unconfirmed'}`)
            switch (result.errorCode) {
              case 'remote_runtime_unavailable': return failure(`${hostName} 暂时无法连接`)
              case 'terminal_exited':
              case 'terminal_handle_stale': return failure('终端已关闭或已变更，请刷新')
              case 'timeout': return failure('切换终端超时，请重试')
              case 'not_navigated': return failure('窗口未确认切换，请在左侧检查终端')
              default: return failure('未能切换终端，请刷新后重试')
            }
          } catch (error) {
            orca.log(`terminal switch: ${errorMessageOf(error)}`)
            return failure('终端切换请求失败，请检查 Orca 连接')
          }
        }

        if (!remote && session && hasChat && collector.resolveSession &&
            !cliAgents.some(row => !row.isRemote && normalizeSessionId(row.sessionId) === session)) {
          try {
            session = await collector.resolveSession(session) ?? session
          } catch (error) {
            orca.log(`agent show: ${errorMessageOf(error)}`)
            return failure('无法确认会话，请刷新后重试')
          }
        }
        const bot = source || (!remote && workspaceId
          ? localBotRows.find(row => mappedId(row) === workspaceId)?.botName : null)
        if (disposed) return failure('插件已更新，请重试')
        if (bot && session && hasChat && collector.openBotChat) {
          try {
            const result = await collector.openBotChat(bot, session, input.reopen === true)
            if (result === 'focused') return {
              ok: true, workspaceOpened: true, terminalFocused: false, switchedViaCli: true,
              message: `已跳转到 ${bot} 的对话`
            }
            if (result === 'closed') return { ...failure('对话已关闭，可在详情中重新打开'), canReopen: true }
            if (result === 'unconfirmed') return failure('未确认选中对话，请检查 Bot 标签栏')
            if (input.reopen) return failure('未找到可重开的对话，请查看 Bot 历史')
          } catch (error) {
            orca.log(`bot chats open: ${errorMessageOf(error)}`)
            return failure(input.reopen ? '无法重开，请查看 Bot 历史' : '无法打开对话，请检查 Bot 标签栏')
          }
        }
        if (!workspaceId) return failure(remote ? `请在 ${hostName} 下选择 ${label}` : '未找到工作区，请刷新')
        const openLocal = async () => {
          if (!orca.host.has('workspace.open')) return false
          const result = await orca.host.call('workspace.open', { workspaceId })
          return result.opened === true
        }
        const rows = cliAgents.filter(row => row.worktreeId && (host
          ? row.isRemote && row.hostId === hostKey(host.id) && row.worktreeId === workspaceId
          : !row.isRemote && mappedId(row) === workspaceId))
        const row = hasChat ? rows.find(entry => normalizeSessionId(entry.sessionId) === session) : rows[0]
        if (!bot && (remote || hasChat) && row?.worktreeId && collector.navigateDesktop) {
          const title = row.conversationName
          if (hasChat && title && rows.filter(other => other.conversationName === title).length !== 1) {
            return failure(`${label} 有同名对话，请手动选择`)
          }
          // Only a long, unique prompt can stand in for a missing AX selection flag.
          const prompt = row.lastAsked?.replace(/\s+/g, ' ').trim().slice(0, 48)
          const uniquePrompt = prompt && prompt.length >= 16 && !rows.some(other =>
            other !== row && other.lastAsked?.replace(/\s+/g, ' ').trim().startsWith(prompt)) ? prompt : null
          const chat = hasChat && session && title
            ? { title, session, uniquePrompt } : undefined
          try {
            const result = await collector.navigateDesktop({
              hostId: row.hostId, hostName: row.hostName, project: row.repoName,
              workspace: row.workspaceName, workspaceKey: row.worktreeId, chat,
              openLocal: remote ? undefined : openLocal, cancelled: () => disposed
            })
            if (result.ok && hasChat && !chat) return {
              ...failure(`已切到 ${label}，请在对话栏点选`), workspaceOpened: true
            }
            return { ...result, terminalFocused: false }
          } catch (error) {
            const code = errorMessageOf(error)
            orca.log(`desktop navigation: ${code}`)
            return failure(/accessibility|permission|denied/i.test(code)
              ? '请允许 Orca 使用辅助功能，或在左侧手动选择'
              : `未确认定位，请手动选择 ${row.hostName} · ${label}`)
          }
        }
        if (remote) return failure(`请在 ${hostName} 下选择 ${label}`)
        if (!orca.host.has('workspace.open')) return failure('当前版本无法打开工作区')
        try {
          if (!await openLocal()) return failure('窗口未确认打开工作区')
          return {
            ok: !hasChat, workspaceOpened: true, terminalFocused: false,
            message: bot && normalizeSessionId(origin?.sessionId) !== session ? `已打开 ${label}，来源对话未在当前列表中`
              : hasChat ? `已打开 ${label}，请在左侧点选对话` : `已打开 ${label}`
          }
        } catch (error) {
          orca.log(`workspace.open: ${errorMessageOf(error)}`)
          return failure(`未能打开${label}，请刷新后重试`)
        }
      }
    })
  )

  disposables.push(
    handlePanel('monitor.resumeSession', async (input) => {
      const workspace = workspaces.get(input.workspaceId)
      if (hostKey(workspace?.hostId) !== 'local') {
        return { ok: false, message: '请在原主机恢复会话' }
      }
      if (!orca.host.has('agent.resume')) {
        return { ok: false, message: '当前 Orca 版本不支持恢复会话' }
      }
      if (!isResumableAgent(input.agent)) {
        return { ok: false, message: `Agent 类型「${input.agent}」暂不支持按会话 ID 恢复` }
      }

      try {
        const res = await orca.host.call('agent.resume', {
          workspaceId: input.workspaceId,
          agent: input.agent,
          sessionId: input.sessionId
        })
        if (!disposed) void refreshAll({ forceCli: false }).then((next) => {
          if (!disposed) postSnapshot(next)
        })
          .catch(() => recordDegraded('refresh', '恢复后请手动刷新'))
        return {
          ok: true, terminalId: res.terminalId, started: res.started,
          message: res.started ? '已在后台终端恢复会话' : '会话已在终端中运行'
        }
      } catch (error) {
        orca.log(`agent.resume: ${errorMessageOf(error)}`)
        return { ok: false, message: '未能恢复会话，请检查本机工作区和历史记录' }
      }
    })
  )

  disposables.push(
    handlePanel('monitor.clearToolActivities', async () => {
      toolActivities = []
      return broadcastSnapshot()
    })
  )

  // --- Command palette & status bar click handler ---

  disposables.push(
    orca.commands.register(OPEN_COMMAND_ID, async () => {
      const snapshot = await refreshAll({ forceCli: true })
      postSnapshot(snapshot)

      if (orca.host.has('commands.run')) {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }).catch(() => null)
      }

      const { counts } = snapshot
      return `全局 Agent 状态：运行中 ${counts.working} · 需关注 ${counts.needsAttention} · 进行中任务 ${counts.activeBotItems} · 未读/空闲 ${counts.unreadOrIdle} · 自动化 ${counts.automations}`
    })
  )

  // Throttled background CLI refresh (18s) for cross-host + Bot Items updates;
  // unref'd and cleared in deactivate() so tests & shutdown never hang.
  if (activeRefreshTimer) {
    clearInterval(activeRefreshTimer)
    activeRefreshTimer = null
  }
  const timer = setInterval(() => {
    if (!initialized || refreshPromise || cliRefreshPromise) return
    void refreshCliData(false)
      .then(() => {
        if (!disposed) broadcastSnapshot()
      })
      .catch(() => {
        // ignore transient background refresh errors
      })
  }, CLI_REFRESH_INTERVAL_MS)
  const nodeTimer = timer as unknown as { unref?: () => void }
  nodeTimer.unref?.()
  activeRefreshTimer = timer

  // Kick off initial aggregation so the status bar reflects real state immediately.
  void refreshAll({ forceCli: true }).catch((err: unknown) => {
    orca.log(`初始化全局状态快照失败: ${errorMessageOf(err)}`)
  })
}

export function deactivate(): void {
  if (activeRefreshTimer) {
    clearInterval(activeRefreshTimer)
    activeRefreshTimer = null
  }
  for (const disposable of activeDisposables) {
    try {
      disposable.dispose()
    } catch {
      // ignore disposal errors on shutdown
    }
  }
  activeDisposables = []
}
