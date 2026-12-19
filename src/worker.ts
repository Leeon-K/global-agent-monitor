import type { Disposable, HostCallError, OrcaWorkerApi } from 'orca/worker'
import {
  getActiveOrcaCliCollector,
  type CliAgentEntry
} from './orca-cli'
import {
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
  HostStatus,
  MonitorCounts,
  MonitorSnapshot,
  ProjectSummary,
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
  isResumableAgent,
  isToolOutputError,
  mapRawAgentState,
  MAX_TOOL_ACTIVITIES,
  normalizeBranchName,
  normalizePathForMatch,
  normalizeSessionId,
  normalizeTerminalId,
  shortenPath,
  STALL_THRESHOLD_MS,
  summarizeToolPayload,
  titlesMatch,
  truncateText
} from './utils'

const STATUS_BAR_ITEM_ID = 'monitor-summary'
const OPEN_COMMAND_ID = 'global-agent-monitor.open'
const MAX_QUERIED_WORKSPACES = 24
const MAX_HISTORY_SESSIONS = 25
const QUERY_BATCH_SIZE = 6
const CLI_REFRESH_INTERVAL_MS = 18_000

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

export default function activate(orca: OrcaWorkerApi): void {
  const disposables: Disposable[] = []
  activeDisposables = disposables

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

  // Cross-host & Bot Items state collected from `orca` CLI
  let cliAgents: CliAgentEntry[] = []
  let cliBotItems: BotItem[] = []
  let cliHosts: HostStatus[] = [
    {
      id: 'local',
      name: '本机',
      isLocal: true,
      reachable: true,
      error: null,
      agentCount: 0,
      workingCount: 0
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
          cliAgents = result.agents
          cliBotItems = result.botItems
          cliHosts = result.hosts
        } else {
          cliAgents = []
          cliBotItems = []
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

  const buildSnapshot = (): MonitorSnapshot => {
    const now = Date.now()
    const canResumeCap = orca.host.has('agent.resume')
    const canFocusWorkspace = orca.host.has('workspace.open')
    const canFocusTerminal = orca.host.has('terminal.focus')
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

    // 1. Live agents from Host API (`agents.list` and `agent.status.changed`)
    for (const record of liveAgents.values()) {
      const wsId = resolveWorkspaceId(record.workspaceId)
      const ws = wsId ? workspaces.get(wsId) : undefined
      const project = ws?.projectId ? projects.get(ws.projectId) : undefined

      const recordTitles = [record.taskTitle, record.title]
      const matchedCli = findMatchingLocalCli(record, wsId, ws?.path ?? null, recordTitles)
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

      if (wsId) workspacesWithLiveAgents.add(wsId)
      recordRepresentedIds(record.sessionId, record.paneKey)
      recordRepresentedIds(matchedCli?.sessionId, matchedCli?.paneKey)
      if (session) recordRepresentedIds(session.sessionId, null)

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

      const progress = lookupTelemetry(progressByTarget, record.terminalId, wsId, agentName)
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

      const mergedSessionId = record.sessionId ?? matchedCli?.sessionId ?? session?.sessionId ?? null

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
        hostId: 'local',
        hostName: '本机',
        isRemote: false,
        botName: matchedCli?.botName ?? null,
        terminalId: record.terminalId ?? matchedCli?.terminalId ?? null,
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
        canFocus: Boolean(
          (wsId && canFocusWorkspace) || ((record.terminalId ?? matchedCli?.terminalId) && canFocusTerminal)
        ),
        canResume: Boolean(
          canResumeCap &&
            effectiveState === 'idle' &&
            wsId &&
            mergedSessionId &&
            isResumableAgent(agentName)
        ),
        messageCount: session?.messageCount ?? null,
        totalTokens: session?.totalTokens ?? null,
        lastAsked: matchedCli?.lastAsked ?? null,
        lastSaid: matchedCli?.lastSaid ?? null,
        latestTool,
        progress,
        toolBreakdown
      })
    }

    // 2. Remaining CLI agents (local structured sessions like Antigravity/Bot chats + ALL remote GPU host agents)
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

      const progress = !cli.isRemote
        ? lookupTelemetry(progressByTarget, cli.terminalId, resolvedLocalWsId, cli.agent)
        : null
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

      tasks.push({
        id: cli.key,
        source: 'cli',
        workspaceId: wsIdForTask,
        workspaceName: localWs?.name ?? cli.workspaceName,
        workspaceKind: localWs?.kind ?? cli.workspaceKind,
        projectId: localWs?.projectId ?? null,
        projectName: localProject?.name ?? localWs?.projectName ?? cli.repoName,
        branch: normalizeBranchName(cli.branch ?? localWs?.branch ?? session?.branch),
        pathShort: shortenPath(cli.path ?? localWs?.path),
        hostId: cli.hostId,
        hostName: cli.hostName,
        isRemote: cli.isRemote,
        botName: cli.botName,
        terminalId: cli.terminalId,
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
        canFocus: cli.isRemote
          ? true
          : Boolean(
              (localWs && canFocusWorkspace) || (cli.terminalId && canFocusTerminal)
            ),
        canResume: Boolean(
          !cli.isRemote &&
            canResumeCap &&
            cli.state === 'idle' &&
            localWs &&
            cli.sessionId &&
            isResumableAgent(cli.agent)
        ),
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
        hostId: ws.hostId ?? 'local',
        hostName: ws.hostId && ws.hostId !== 'local' ? ws.hostId : '本机',
        isRemote: Boolean(ws.hostId && ws.hostId !== 'local'),
        botName: null,
        terminalId: firstTerminalId,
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
        canFocus: Boolean(canFocusWorkspace || (firstTerminalId && canFocusTerminal)),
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
      const isLocalSession = !session.hostId || session.hostId === 'local'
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
        hostId: session.hostId || ws?.hostId || 'local',
        hostName: session.hostId && session.hostId !== 'local' ? session.hostId : '本机',
        isRemote: Boolean(session.hostId && session.hostId !== 'local'),
        botName: null,
        terminalId: null,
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
        canFocus: Boolean(wsId && canFocusWorkspace),
        canResume: Boolean(
          canResumeCap && state !== 'working' && wsId && isResumableAgent(session.agent)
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

    tasks.sort(compareTasks)

    // Reconcile per-host counts from merged tasks (excluding history sessions)
    const hostMap = new Map<string, HostStatus>()
    for (const h of cliHosts) {
      hostMap.set(h.id, { ...h, agentCount: 0, workingCount: 0 })
    }
    if (!hostMap.has('local')) {
      hostMap.set('local', {
        id: 'local',
        name: '本机',
        isLocal: true,
        reachable: true,
        error: null,
        agentCount: 0,
        workingCount: 0
      })
    }

    let working = 0
    let blocked = 0
    let waiting = 0
    let idle = 0
    let history = 0
    let unread = 0
    let unreadOrIdle = 0

    for (const task of tasks) {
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

    const sortedBotItems = cliBotItems.slice().sort(compareBotItems)
    let botNeedsYou = 0
    let botInProgress = 0
    let botWaiting = 0
    let botPlanned = 0
    let botDone = 0
    for (const item of sortedBotItems) {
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

    const agentAttention = blocked + waiting
    const needsAttention = agentAttention + botNeedsYou
    const activeBotItems = botInProgress + botWaiting
    const offlineHosts = hosts.filter((h) => !h.reachable).length

    const counts: MonitorCounts = {
      total: tasks.length,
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
      botTotal: sortedBotItems.length,
      automations: automations.length,
      enabledAutomations: automations.filter((item) => item.enabled).length,
      toolsRunning: toolActivities.filter((item) => item.status === 'running').length,
      toolsTotal: toolActivities.length,
      offlineHosts
    }

    const projectList = Array.from(projects.values()).sort((a, b) => a.name.localeCompare(b.name))
    const workspaceList = Array.from(workspaces.values()).sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    return {
      updatedAt: now,
      cliUpdatedAt,
      focusedWorkspaceId,
      hosts,
      projects: projectList,
      workspaces: workspaceList,
      tasks,
      botItems: sortedBotItems,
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
    orca.panels.post('monitor.snapshot', snapshot)
    return snapshot
  }

  const refreshAll = async (options?: { forceCli?: boolean }): Promise<MonitorSnapshot> => {
    if (refreshPromise) return refreshPromise

    refreshPromise = (async () => {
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
            hostId: p.hostId,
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
            hostId: w.hostId,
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
      await cliTask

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

  disposables.push(
    orca.panels.handle('monitor.getSnapshot', async (input) => {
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
    orca.panels.handle('monitor.focusTask', async (input) => {
      let workspaceOpened = false
      let terminalFocused = false
      const errors: string[] = []

      const hostLabel = input.hostName || '远端主机'
      const wsLabel = input.workspaceName || input.workspaceId || '对应工作区'

      if (input.isRemote) {
        // Remote workspaces may not be directly openable via local workspace.open
        if (input.workspaceId && workspaces.has(input.workspaceId) && orca.host.has('workspace.open')) {
          try {
            await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
            workspaceOpened = true
          } catch {
            // Fall through to graceful remote location hint
          }
        }
        if (workspaceOpened) {
          return {
            ok: true,
            workspaceOpened: true,
            terminalFocused: false,
            message: `已切换到远端主机「${hostLabel}」工作区「${wsLabel}」`
          }
        }
        return {
          ok: false,
          workspaceOpened: false,
          terminalFocused: false,
          message: `该会话位于远端主机「${hostLabel}」的工作区「${wsLabel}」，请在 Orca 左侧远端环境列表中打开查看`
        }
      }

      if (input.workspaceId && orca.host.has('workspace.open')) {
        try {
          await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
          workspaceOpened = true
        } catch (err: unknown) {
          errors.push(`切换工作区失败：${errorMessageOf(err)}`)
        }
      }

      if (input.terminalId && orca.host.has('terminal.focus')) {
        try {
          const res = await orca.host.call('terminal.focus', { terminalId: input.terminalId })
          terminalFocused = Boolean(res.focused)
        } catch (err: unknown) {
          errors.push(`聚焦终端失败：${errorMessageOf(err)}`)
        }
      }

      const ok = workspaceOpened || terminalFocused
      return {
        ok,
        workspaceOpened,
        terminalFocused,
        message: ok
          ? terminalFocused
            ? '已跳转到对应工作区与终端'
            : '已切换到对应工作区'
          : errors.join('；') || `当前条目「${wsLabel}」暂无可直接跳转的本机句柄`
      }
    })
  )

  disposables.push(
    orca.panels.handle('monitor.resumeSession', async (input) => {
      if (!orca.host.has('agent.resume')) {
        return { ok: false, message: '当前 Orca 版本不支持恢复会话 (agent.resume)' }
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
        if (res.terminalId && orca.host.has('terminal.focus')) {
          await orca.host.call('terminal.focus', { terminalId: res.terminalId }).catch(() => null)
        }
        const snapshot = await refreshAll({ forceCli: false })
        orca.panels.post('monitor.snapshot', snapshot)
        return {
          ok: true,
          terminalId: res.terminalId,
          started: res.started,
          message: res.started ? '已恢复会话并聚焦到新终端' : '该会话已在终端中运行，已尝试聚焦'
        }
      } catch (err: unknown) {
        const hostErr = err as HostCallError
        return {
          ok: false,
          message: `恢复会话失败：${hostErr?.message ?? errorMessageOf(err)}`
        }
      }
    })
  )

  disposables.push(
    orca.panels.handle('monitor.clearToolActivities', async () => {
      toolActivities = []
      return broadcastSnapshot()
    })
  )

  // --- Command palette & status bar click handler ---

  disposables.push(
    orca.commands.register(OPEN_COMMAND_ID, async () => {
      const snapshot = await refreshAll({ forceCli: true })
      orca.panels.post('monitor.snapshot', snapshot)

      if (orca.host.has('commands.run')) {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }).catch(() => null)
      }

      const { counts } = snapshot
      return `全局 Agent 状态：运行中 ${counts.working} · 需你处理 ${counts.needsAttention} · 进行中任务 ${counts.activeBotItems} · 未读/空闲 ${counts.unreadOrIdle} · 自动化 ${counts.automations}`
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
        broadcastSnapshot()
      })
      .catch(() => {
        // ignore transient background refresh errors
      })
  }, CLI_REFRESH_INTERVAL_MS)
  if (timer && typeof (timer as { unref?: () => void }).unref === 'function') {
    ;(timer as { unref: () => void }).unref()
  }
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
