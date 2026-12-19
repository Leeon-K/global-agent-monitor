// Panel <-> worker typed contract for global-agent-monitor v0.2.0.

/** Raw state emitted by Orca Host API (`agents.list` / `agent.status.changed`). */
export type RawHostAgentState = 'working' | 'blocked' | 'waiting' | 'done'

/**
 * Semantic Agent session state shown in UI:
 * - working: actively thinking / running tools / streaming
 * - blocked: waiting for tool/action approval (highest priority)
 * - waiting: waiting for user reply (highest priority)
 * - idle: turn finished, standing by for next prompt (NEVER labelled "已完成")
 * - history: non-running historical session from `agent.listSessions`
 */
export type AgentState = 'working' | 'blocked' | 'waiting' | 'idle' | 'history'

export type AgentOutcome =
  | 'success'
  | 'failure'
  | 'cancellation'
  | 'superseded'
  | 'interruption'
  | 'unconfirmed'

export type WorkspaceStatusState = 'working' | 'permission' | 'done' | 'active' | 'inactive'

export type StepStatus = 'completed' | 'in_progress' | 'pending' | 'skipped' | 'failed'

export interface TaskStepItem {
  id?: string
  title: string
  status: StepStatus
}

export interface TaskProgress {
  sourceTool: string
  completedCount: number
  totalCount: number
  percent: number
  currentStepTitle: string | null
  steps: TaskStepItem[]
  updatedAt: number
}

export interface ToolBreakdown {
  read: number
  edit: number
  command: number
  other: number
  total: number
}

export type BotItemStatus =
  | 'needs_you'
  | 'in_progress'
  | 'waiting'
  | 'planned'
  | 'done'
  | 'cancelled'

export interface BotItemLinkSummary {
  kind: string
  ref: string
  title: string | null
  state: string | null
  agent: string | null
}

export interface BotItem {
  uid: string
  number: number | null
  botId: string | null
  botName: string
  title: string
  status: BotItemStatus
  doneMeans: string | null
  question: string | null
  waitReason: string | null
  chatTitle: string | null
  dispatchCount: number
  activeDispatchCount: number
  links: BotItemLinkSummary[]
  updatedAt: number
  createdAt: number | null
  closedAt: number | null
}

export interface HostStatus {
  id: string
  name: string
  isLocal: boolean
  reachable: boolean
  error: string | null
  agentCount: number
  workingCount: number
}

export interface ProjectSummary {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  path: string
  hidden: boolean
}

export interface WorkspaceSummary {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  projectId: string | null
  projectName: string
  path: string
  branch: string | null
  hostId: string | null
  focused: boolean
  terminalCount: number
  statusState: WorkspaceStatusState | null
  unread: boolean
  lastActivityAt: number | null
}

export interface ToolActivityItem {
  id: string
  callId: string | null
  agent: string
  workspaceId: string | null
  workspaceName: string | null
  projectName: string | null
  terminalId: string | null
  tool: string
  inputSummary: string
  outputSummary: string | null
  status: 'running' | 'completed' | 'error'
  startedAt: number
  finishedAt: number | null
  durationMs: number | null
}

export interface TaskToolPreview {
  tool: string
  status: 'running' | 'completed' | 'error'
  inputSummary: string
  durationMs: number | null
  startedAt: number
}

export interface AgentTaskItem {
  id: string
  source: 'agent' | 'cli' | 'workspace' | 'session'
  workspaceId: string | null
  workspaceName: string
  workspaceKind: 'worktree' | 'folder' | null
  projectId: string | null
  projectName: string
  branch: string | null
  pathShort: string | null
  hostId: string
  hostName: string
  isRemote: boolean
  botName: string | null
  terminalId: string | null
  terminalTitle: string | null
  paneKey: string | null
  sessionId: string | null
  agent: string | null
  title: string
  taskTitle: string | null
  state: AgentState
  outcome: AgentOutcome | null
  startedAt: number | null
  updatedAt: number
  lastEventAt: number | null
  silentMs: number | null
  stalled: boolean
  focused: boolean
  unread: boolean
  canFocus: boolean
  canResume: boolean
  messageCount: number | null
  totalTokens: number | null
  lastAsked: string | null
  lastSaid: string | null
  latestTool: TaskToolPreview | null
  progress: TaskProgress | null
  toolBreakdown: ToolBreakdown | null
}

export interface AutomationItem {
  id: string
  name: string
  agent: string
  promptPreview: string
  projectId: string | null
  projectName: string | null
  workspaceId: string | null
  workspaceName: string | null
  workspaceMode: 'existing' | 'new-per-run'
  schedule: string | null
  timezone: string
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  createdByThisPlugin: boolean
}

export interface MonitorCounts {
  total: number
  working: number
  /** Agent blocked + waiting + Bot items needs_you */
  needsAttention: number
  /** Agent-only blocked + waiting (kept for clarity) */
  agentAttention: number
  blocked: number
  waiting: number
  idle: number
  history: number
  unread: number
  /** Unread sessions + active idle sessions (for top overview tile) */
  unreadOrIdle: number
  /** Bot items in_progress + waiting */
  activeBotItems: number
  botNeedsYou: number
  botInProgress: number
  botWaiting: number
  botPlanned: number
  botDone: number
  botTotal: number
  automations: number
  enabledAutomations: number
  toolsRunning: number
  toolsTotal: number
  offlineHosts: number
}

export interface DegradedNotice {
  feature: string
  reason: string
}

export interface MonitorSnapshot {
  updatedAt: number
  cliUpdatedAt: number | null
  focusedWorkspaceId: string | null
  hosts: HostStatus[]
  projects: ProjectSummary[]
  workspaces: WorkspaceSummary[]
  tasks: AgentTaskItem[]
  botItems: BotItem[]
  toolActivities: ToolActivityItem[]
  automations: AutomationItem[]
  counts: MonitorCounts
  degraded: DegradedNotice[]
  capabilities: {
    canResume: boolean
    canFocusWorkspace: boolean
    canFocusTerminal: boolean
    hasAutomations: boolean
    hasSessions: boolean
    hasCli: boolean
  }
}

declare module 'orca' {
  interface PluginRequests {
    'monitor.getSnapshot': {
      input?: { forceRefresh?: boolean }
      output: MonitorSnapshot
    }
    'monitor.focusTask': {
      input: {
        workspaceId?: string | null
        terminalId?: string | null
        hostName?: string | null
        workspaceName?: string | null
        isRemote?: boolean
      }
      output: {
        ok: boolean
        workspaceOpened: boolean
        terminalFocused: boolean
        message?: string
      }
    }
    'monitor.resumeSession': {
      input: { workspaceId: string; agent: string; sessionId: string }
      output: {
        ok: boolean
        terminalId?: string
        started?: boolean
        message?: string
      }
    }
    'monitor.clearToolActivities': {
      output: MonitorSnapshot
    }
  }

  interface PluginPanelEvents {
    'monitor.snapshot': MonitorSnapshot
  }
}
