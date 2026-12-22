// Panel <-> worker typed contract for global-agent-monitor.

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

export interface ConversationAgent {
  id: string
  title: string
  status: StepStatus | 'unknown'
  summary: string | null
  startedAt: number | null
  settledAt: number | null
  updatedAt: number | null
}

export interface ConversationWork {
  agents: ConversationAgent[]
  sampledAt: number
  stale: boolean
  partial: boolean
}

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

export type BotProgressMode = 'steps' | 'phase' | 'indeterminate' | 'cancelled'
export type BotProgressSource = 'agent-todo' | 'item-checklist' | 'dispatches' | 'phase'

export interface BotItemProgress {
  mode: BotProgressMode
  source: BotProgressSource
  sourceLabel: string
  /** 0-100 when determinate ('steps' | 'phase'); null for indeterminate or cancelled. */
  percent: number | null
  completedCount: number
  totalCount: number
  label: string
  summary: string
  currentStepTitle: string | null
  steps: TaskStepItem[]
  updatedAt: number | null
}

export interface BotItemLinkSummary {
  kind: string
  ref: string
  latest?: string | null
  title: string | null
  state: string | null
  agent: string | null
  host?: string | null
  startedAt?: number | null
  settledAt?: number | null
  reportSubject?: string | null
  reportBody?: string | null
  reason?: string | null
  prUrl?: string | null
  url?: string | null
  active?: boolean | null
  wakesAt?: number | null
}

export interface BotItem {
  uid: string
  number: number | null
  botId: string | null
  botName: string
  title: string
  status: BotItemStatus
  description?: string | null
  doneMeans: string | null
  question: string | null
  questionOptions?: string[]
  waitReason: string | null
  closeNote?: string | null
  chatId?: string | null
  chatKind?: string | null
  chatHandle?: string | null
  chatTitle: string | null
  workspaceId?: string | null
  workspaceName?: string | null
  workspaceHostId?: string | null
  workspaceHostName?: string | null
  workspaceIsRemote?: boolean
  workspacePath?: string | null
  workspaceTerminalHandle?: string | null
  dispatchCount: number
  activeDispatchCount: number
  links: BotItemLinkSummary[]
  progress?: BotItemProgress
  progressAgentId?: string
  childAgents?: Pick<ConversationAgent, 'title' | 'status'>[]
  updatedAt: number
  createdAt: number | null
  closedAt: number | null
}

export interface TaskDetailEvent {
  id: string
  kind: string
  actorKind: string | null
  actorName: string | null
  summary: string
  body: string | null
  fromStatus?: string | null
  toStatus?: string | null
  at: number
}

export interface LinkedAgentInfo {
  conversation?: ConversationWork
  id: string
  title: string
  agent: string | null
  state: AgentState
  hostId: string
  hostName: string
  isRemote: boolean
  workspaceId: string | null
  workspaceName: string
  terminalId: string | null
  terminalHandle: string | null
  sessionId: string | null
  /** Direct terminal or workspace API available. Does not predict accessibility or chat presence. */
  canFocus: boolean
  latestTool: TaskToolPreview | null
  progress: TaskProgress | null
  updatedAt: number
}

export interface TaskDetailPayload {
  ok: boolean
  error?: string
  fromCache: boolean
  fetchedAt: number
  item: BotItem
  fullDescription: string | null
  fullDoneMeans: string | null
  fullQuestion: string | null
  questionOptions: string[]
  fullWaitReason: string | null
  fullCloseNote: string | null
  events: TaskDetailEvent[]
  linkedAgents: LinkedAgentInfo[]
  recentTools: ToolActivityItem[]
}

export interface HostStatus {
  id: string
  name: string
  isLocal: boolean
  reachable: boolean
  error: string | null
  agentCount: number
  workingCount: number
  projectCount?: number
}

export interface HostProject {
  /** Globally unique key across hosts (e.g. `${hostId}:${repoId}` for remote or `repoId` for local) */
  id: string
  repoId: string
  displayName: string
  path: string
  kind: 'git' | 'folder'
  hostId: string
  hostLabel: string
  isRemote: boolean
}

export interface ProjectSummary {
  id: string
  name: string
  kind: 'git' | 'folder'
  hostId: string | null
  hostName?: string
  isRemote?: boolean
  /** All host IDs where a project with this display name exists */
  hostIds?: string[]
  /** All host labels (e.g. ['example-build', '本机']) where a project with this display name exists */
  hostNames?: string[]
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

export type TrackingAction = 'join' | 'complete' | 'refresh' | 'undo'
export interface TrackingView {
  key: string
  status: 'tracked' | 'completed' | 'available'
  manualPin: boolean
  unavailable?: boolean
  question: string
  estimate?: { percent: number; stage: string; summary: string }
  pending?: boolean
  fallback?: string
}

export interface AgentTaskItem {
  conversation?: ConversationWork
  tracking?: TrackingView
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
  terminalHandle?: string | null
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
  /** Direct terminal or workspace API available. Does not predict accessibility or chat presence. */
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
  /** Agents needing attention plus Bot items needs_you */
  needsAttention: number
  /** Blocked, waiting, stalled or failed agents */
  agentAttention: number
  blocked: number
  waiting: number
  idle: number
  history: number
  unread: number
  /** Unread sessions + active idle sessions */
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
  aiEnabled?: boolean
  updatedAt: number
  cliUpdatedAt: number | null
  focusedWorkspaceId: string | null
  hosts: HostStatus[]
  hostProjects?: HostProject[]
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
    'monitor.track': {
      input: { key: string; action: TrackingAction; question: string }
      output: { ok: boolean; snapshot?: MonitorSnapshot; message?: string }
    }
    'monitor.setAI': {
      input: { enabled: boolean }
      output: { ok: boolean; snapshot?: MonitorSnapshot; message?: string }
    }
    'monitor.getSnapshot': {
      input: { forceRefresh?: boolean } | undefined
      output: MonitorSnapshot
    }
    'monitor.getTaskDetail': {
      input: {
        botName: string
        number?: number | null
        uid?: string | null
        forceRefresh?: boolean
      }
      output: TaskDetailPayload
    }
    'monitor.copyId': {
      input: { value: string }
      output: { ok: boolean; message: string }
    }
    'monitor.focusTask': {
      input: {
        workspaceId?: string | null
        terminalId?: string | null
        terminalHandle?: string | null
        sessionId?: string | null
        hostId?: string | null
        hostName?: string | null
        workspaceName?: string | null
        isRemote?: boolean
        preferWorkspace?: boolean
        sourceBot?: string | null
        reopen?: boolean
      }
      output: {
        ok: boolean
        workspaceOpened: boolean
        terminalFocused: boolean
        switchedViaCli?: boolean
        canReopen?: boolean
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
