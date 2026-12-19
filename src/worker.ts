import type { Disposable, HostCallError, OrcaWorkerApi } from 'orca/worker'
import type {
  AgentOutcome,
  AgentState,
  AgentTaskItem,
  AutomationItem,
  MonitorCounts,
  MonitorSnapshot,
  ProjectSummary,
  TaskToolPreview,
  ToolActivityItem,
  WorkspaceStatusState,
  WorkspaceSummary
} from './protocol'
import {
  basenameFromPath,
  buildStatusBarSummary,
  compareTasks,
  isResumableAgent,
  isToolOutputError,
  MAX_TOOL_ACTIVITIES,
  shortenPath,
  summarizeToolPayload,
  truncateText
} from './utils'

const STATUS_BAR_ITEM_ID = 'monitor-summary'
const OPEN_COMMAND_ID = 'global-agent-monitor.open'
const MAX_QUERIED_WORKSPACES = 24
const MAX_HISTORY_SESSIONS = 25
const QUERY_BATCH_SIZE = 6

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
      return 'done'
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
    case 'done':
      return 'done'
  }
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
  let automations: AutomationItem[] = []
  let toolActivities: ToolActivityItem[] = []
  let focusedWorkspaceId: string | null = null
  const degradedMap = new Map<string, string>()

  let initialized = false
  let refreshPromise: Promise<MonitorSnapshot> | null = null
  let toolSeq = 0

  const supportsMinor = (minMinor: number): boolean =>
    orca.api.major > 1 || (orca.api.major === 1 && orca.api.minor >= minMinor)

  const recordDegraded = (feature: string, reason: string): void => {
    degradedMap.set(feature, reason)
  }

  const clearDegraded = (feature: string): void => {
    degradedMap.delete(feature)
  }

  const resolveWorkspaceId = (rawId: string | null | undefined, path?: string): string | null => {
    if (rawId) {
      if (workspaces.has(rawId)) return rawId
      const aliased = workspaceAliases.get(rawId)
      if (aliased && workspaces.has(aliased)) return aliased
    }
    if (path) {
      const byPath = pathToWorkspace.get(path)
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

  const buildSnapshot = (): MonitorSnapshot => {
    const now = Date.now()
    const canResumeCap = orca.host.has('agent.resume')
    const canFocusWorkspace = orca.host.has('workspace.open')
    const canFocusTerminal = orca.host.has('terminal.focus')
    const tasks: AgentTaskItem[] = []
    const workspacesWithLiveAgents = new Set<string>()
    const representedSessionIds = new Set<string>()

    // 1. Live agents from agents.list and agent.status.changed events
    for (const record of liveAgents.values()) {
      const wsId = resolveWorkspaceId(record.workspaceId)
      const ws = wsId ? workspaces.get(wsId) : undefined
      const project = ws?.projectId ? projects.get(ws.projectId) : undefined
      const session = record.sessionId ? sessions.get(record.sessionId) : undefined

      if (wsId) workspacesWithLiveAgents.add(wsId)
      if (record.sessionId) representedSessionIds.add(record.sessionId)

      const termTitle =
        record.terminalId && wsId
          ? (terminalsByWorkspace.get(wsId)?.get(record.terminalId) ?? null)
          : null

      const title =
        record.taskTitle ||
        record.title ||
        session?.title ||
        termTitle ||
        (record.agent ? `${record.agent} 会话` : ws ? `${ws.name} Agent` : '未命名 Agent 会话')

      const agentName = record.agent ?? session?.agent ?? null

      tasks.push({
        id: record.key,
        source: 'agent',
        workspaceId: wsId,
        workspaceName: ws?.name ?? (wsId ? wsId : '未关联工作区'),
        workspaceKind: ws?.kind ?? null,
        projectId: ws?.projectId ?? null,
        projectName: project?.name ?? ws?.projectName ?? '未分组项目',
        branch: ws?.branch ?? session?.branch ?? null,
        pathShort: shortenPath(ws?.path),
        hostId: ws?.hostId ?? session?.hostId ?? null,
        terminalId: record.terminalId,
        terminalTitle: termTitle,
        paneKey: record.paneKey,
        sessionId: record.sessionId,
        agent: agentName,
        title,
        taskTitle: record.taskTitle,
        state: record.state,
        outcome: record.outcome,
        startedAt: record.startedAt,
        updatedAt: record.updatedAt,
        focused: Boolean(wsId && wsId === focusedWorkspaceId),
        unread: Boolean(ws?.unread),
        canFocus: Boolean(
          (wsId && canFocusWorkspace) || (record.terminalId && canFocusTerminal)
        ),
        canResume: Boolean(
          canResumeCap &&
            record.state === 'done' &&
            wsId &&
            record.sessionId &&
            isResumableAgent(agentName)
        ),
        messageCount: session?.messageCount ?? null,
        totalTokens: session?.totalTokens ?? null,
        latestTool: findLatestToolForTask(record.terminalId, wsId, agentName)
      })
    }

    // 2. Fallback synthesis from workspace.list({ includeStatus: true }) for workspaces without live agent rows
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

      tasks.push({
        id: `workspace:${ws.id}`,
        source: 'workspace',
        workspaceId: ws.id,
        workspaceName: ws.name,
        workspaceKind: ws.kind,
        projectId: ws.projectId,
        projectName: ws.projectName,
        branch: ws.branch,
        pathShort: shortenPath(ws.path),
        hostId: ws.hostId,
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
        focused: ws.id === focusedWorkspaceId,
        unread: ws.unread,
        canFocus: Boolean(canFocusWorkspace || (firstTerminalId && canFocusTerminal)),
        canResume: false,
        messageCount: null,
        totalTokens: null,
        latestTool: findLatestToolForTask(firstTerminalId, ws.id, null)
      })
    }

    // 3. Recent sessions from agent.listSessions not already represented by a live agent
    const sortedSessions = Array.from(sessions.values())
      .filter((s) => !representedSessionIds.has(s.sessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_HISTORY_SESSIONS)

    for (const session of sortedSessions) {
      const wsId = resolveWorkspaceId(session.workspaceId)
      const ws = wsId ? workspaces.get(wsId) : undefined
      const project = ws?.projectId ? projects.get(ws.projectId) : undefined
      const state: AgentState = session.running ? 'working' : 'done'

      tasks.push({
        id: `session:${session.sessionId}`,
        source: 'session',
        workspaceId: wsId,
        workspaceName: ws?.name ?? (wsId ? wsId : '历史工作区'),
        workspaceKind: ws?.kind ?? null,
        projectId: ws?.projectId ?? null,
        projectName: project?.name ?? ws?.projectName ?? '历史会话',
        branch: session.branch ?? ws?.branch ?? null,
        pathShort: shortenPath(ws?.path),
        hostId: session.hostId ?? ws?.hostId ?? null,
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
        focused: Boolean(wsId && wsId === focusedWorkspaceId),
        unread: false,
        canFocus: Boolean(wsId && canFocusWorkspace),
        canResume: Boolean(
          canResumeCap && !session.running && wsId && isResumableAgent(session.agent)
        ),
        messageCount: session.messageCount,
        totalTokens: session.totalTokens,
        latestTool: null
      })
    }

    tasks.sort(compareTasks)

    let working = 0
    let blocked = 0
    let waiting = 0
    let done = 0
    for (const task of tasks) {
      if (task.state === 'working') working++
      else if (task.state === 'blocked') blocked++
      else if (task.state === 'waiting') waiting++
      else done++
    }

    const counts: MonitorCounts = {
      total: tasks.length,
      working,
      attention: blocked + waiting,
      blocked,
      waiting,
      done,
      automations: automations.length,
      enabledAutomations: automations.filter((item) => item.enabled).length,
      toolsRunning: toolActivities.filter((item) => item.status === 'running').length,
      toolsTotal: toolActivities.length
    }

    const projectList = Array.from(projects.values()).sort((a, b) => a.name.localeCompare(b.name))
    const workspaceList = Array.from(workspaces.values()).sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1
      return a.name.localeCompare(b.name)
    })

    return {
      updatedAt: now,
      focusedWorkspaceId,
      projects: projectList,
      workspaces: workspaceList,
      tasks,
      toolActivities: toolActivities.slice(0, MAX_TOOL_ACTIVITIES),
      automations: automations.slice(),
      counts,
      degraded: Array.from(degradedMap.entries()).map(([feature, reason]) => ({ feature, reason })),
      capabilities: {
        canResume: canResumeCap,
        canFocusWorkspace,
        canFocusTerminal,
        hasAutomations: orca.host.has('automation.list') && !degradedMap.has('automation.list'),
        hasSessions: orca.host.has('agent.listSessions') && !degradedMap.has('agent.listSessions')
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

  const refreshAll = async (): Promise<MonitorSnapshot> => {
    if (refreshPromise) return refreshPromise

    refreshPromise = (async () => {
      // 1. Fetch projects, workspaces, focused context, sessions, and automations in parallel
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
        await Promise.all([projectsTask, workspacesTask, contextTask, sessionsTask, automationsTask])

      // 2. Populate projects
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

      // 3. Populate workspaces & focused context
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
            branch: w.branch,
            hostId: w.hostId,
            focused: w.id === focusedWorkspaceId,
            terminalCount: w.status?.terminalCount ?? 0,
            statusState: w.status?.state ?? null,
            unread: Boolean(w.status?.unread),
            lastActivityAt: w.status?.lastActivityAt ?? null
          }
          workspaces.set(w.id, summary)
          if (w.path) pathToWorkspace.set(w.path, w.id)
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
            branch: contextRes.branch || null,
            hostId: null,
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

      // 4. Populate sessions
      sessions.clear()
      if (sessionsRes) {
        for (const s of sessionsRes.sessions) {
          sessions.set(s.sessionId, {
            sessionId: s.sessionId,
            agent: s.agent,
            title: s.title,
            workspaceId: s.workspaceId,
            hostId: s.hostId,
            branch: s.branch,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            messageCount: s.messageCount,
            totalTokens: s.totalTokens,
            running: s.running
          })
        }
      }

      // 5. Populate automations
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

      // 6. Query terminal.list for active/focused workspaces to enrich titles & focus handles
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

      // 7. Query agents.list across workspaces (Host API 1.10+) or focused workspace fallback
      const previousLive = new Map(liveAgents)
      liveAgents.clear()

      if (orca.host.has('agents.list')) {
        const seenTerminals = new Set<string>()
        let fallbackFocusedOnly = !supportsMinor(10) || activeWorkspaces.length === 0

        const upsertFromList = (
          wsId: string | null,
          list: {
            terminalId: string | null
            title: string | null
            agent: string | null
            state: AgentState
            stateStartedAt: number
            sessionId?: string | null
            task?: { title: string } | null
          }[]
        ): void => {
          list.forEach((item, index) => {
            const ownedWs = item.terminalId ? terminalToWorkspace.get(item.terminalId) : undefined
            if (ownedWs && wsId && ownedWs !== wsId) {
              return
            }
            if (item.terminalId) {
              if (seenTerminals.has(item.terminalId)) return
              seenTerminals.add(item.terminalId)
            }
            const resolvedWsId = ownedWs ?? wsId
            const key = item.terminalId
              ? `terminal:${item.terminalId}`
              : item.sessionId
                ? `session-agent:${item.sessionId}`
                : `agent:${resolvedWsId ?? 'focused'}:${index}`

            const prev = previousLive.get(key)
            liveAgents.set(key, {
              key,
              workspaceId: resolvedWsId,
              terminalId: item.terminalId,
              paneKey: prev?.paneKey ?? null,
              title: item.title,
              agent: item.agent,
              state: item.state,
              outcome: prev?.outcome ?? null,
              startedAt: item.stateStartedAt,
              updatedAt: Math.max(item.stateStartedAt, prev?.updatedAt ?? 0),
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

  // --- Real-time event subscriptions (no polling!) ---

  disposables.push(
    orca.events.on('agent.status.changed', (payload) => {
      const canonicalWsId = payload.workspaceListId ?? payload.workspaceId ?? null
      if (payload.workspaceListId && payload.workspaceId && payload.workspaceListId !== payload.workspaceId) {
        workspaceAliases.set(payload.workspaceId, payload.workspaceListId)
      }
      const wsId = resolveWorkspaceId(canonicalWsId)
      const terminalId = payload.terminalId ?? null
      const key = terminalId ? `terminal:${terminalId}` : `pane:${payload.paneKey}`

      // Merge any prior entry that matched the same paneKey or terminalId
      let existing = liveAgents.get(key)
      if (!existing && payload.paneKey) {
        for (const [oldKey, record] of liveAgents.entries()) {
          if (record.paneKey === payload.paneKey) {
            existing = record
            if (oldKey !== key) liveAgents.delete(oldKey)
            break
          }
        }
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
        state: payload.state,
        outcome: payload.mainAgent?.outcome ?? existing?.outcome ?? null,
        startedAt,
        updatedAt: payload.receivedAt,
        sessionId: payload.sessionId ?? existing?.sessionId ?? null,
        taskTitle: existing?.taskTitle ?? null
      })

      if (wsId && workspaces.has(wsId)) {
        const ws = workspaces.get(wsId)!
        ws.statusState = mapAgentStateToWorkspaceStatus(payload.state)
        ws.lastActivityAt = payload.receivedAt
        ws.unread = payload.state === 'blocked' || payload.state === 'waiting'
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
        branch: payload.branch || null,
        hostId: matchedProject?.hostId ?? 'local',
        focused: id === focusedWorkspaceId,
        terminalCount: 0,
        statusState: 'inactive',
        unread: false,
        lastActivityAt: Date.now()
      }
      workspaces.set(id, summary)
      if (payload.path) pathToWorkspace.set(payload.path, id)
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
          }
          terminalsByWorkspace.delete(id)
        }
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
          if (payload.context.branch) existing.branch = payload.context.branch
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
            branch: payload.context.branch || null,
            hostId: null,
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

  // --- Read-only tool observability hooks (NEVER deny or mutate input) ---

  disposables.push(
    orca.hooks.on('agent.tool.before', (event) => {
      try {
        const now = Date.now()
        const resolvedWsId = resolveWorkspaceId(event.workspaceId)
        const ws = resolvedWsId ? workspaces.get(resolvedWsId) : undefined
        toolSeq += 1
        const id = event.callId
          ? `call:${event.callId}`
          : `tool:${event.terminalId ?? resolvedWsId ?? 'global'}:${event.tool}:${now}:${toolSeq}`

        const entry: ToolActivityItem = {
          id,
          callId: event.callId ?? null,
          agent: event.agent,
          workspaceId: resolvedWsId,
          workspaceName: ws?.name ?? null,
          projectName: ws?.projectName ?? null,
          terminalId: event.terminalId ?? null,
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

        broadcastSnapshot()
      } catch {
        // Read-only observability must never throw or disrupt agent execution.
      }
      // Return nothing so Orca passes the tool call through untouched.
    })
  )

  disposables.push(
    orca.hooks.on('agent.tool.after', (event) => {
      try {
        const now = Date.now()
        const resolvedWsId = resolveWorkspaceId(event.workspaceId)
        const ws = resolvedWsId ? workspaces.get(resolvedWsId) : undefined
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
              ((event.terminalId && item.terminalId === event.terminalId) ||
                (!event.terminalId &&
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
              : `tool:${event.terminalId ?? resolvedWsId ?? 'global'}:${event.tool}:${now}:${toolSeq}`,
            callId: event.callId ?? null,
            agent: event.agent,
            workspaceId: resolvedWsId,
            workspaceName: ws?.name ?? null,
            projectName: ws?.projectName ?? null,
            terminalId: event.terminalId ?? null,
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
        return refreshAll()
      }
      return buildSnapshot()
    })
  )

  disposables.push(
    orca.panels.handle('monitor.focusTask', async (input) => {
      let workspaceOpened = false
      let terminalFocused = false
      const errors: string[] = []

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
          : errors.join('；') || '当前条目缺少可跳转的工作区或终端句柄'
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
        const snapshot = await refreshAll()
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
      const snapshot = await refreshAll()
      orca.panels.post('monitor.snapshot', snapshot)

      if (orca.host.has('commands.run')) {
        await orca.host.call('commands.run', { action: 'sidebar.right.toggle' }).catch(() => null)
      }

      const { counts } = snapshot
      return `全局 Agent 状态：运行中 ${counts.working} · 待处理 ${counts.attention} · 最近完成 ${counts.done} · 自动化 ${counts.automations}`
    })
  )

  // Kick off initial aggregation so the status bar reflects real state immediately.
  void refreshAll().catch((err: unknown) => {
    orca.log(`初始化全局状态快照失败: ${errorMessageOf(err)}`)
  })
}

export function deactivate(): void {
  for (const disposable of activeDisposables) {
    try {
      disposable.dispose()
    } catch {
      // ignore disposal errors on shutdown
    }
  }
  activeDisposables = []
}
