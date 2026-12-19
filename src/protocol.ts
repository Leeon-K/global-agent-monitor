// Panel <-> worker typed contract for global-agent-monitor.

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type AgentOutcome =
  | 'success'
  | 'failure'
  | 'cancellation'
  | 'superseded'
  | 'interruption'
  | 'unconfirmed'

export type WorkspaceStatusState = 'working' | 'permission' | 'done' | 'active' | 'inactive'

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
  source: 'agent' | 'workspace' | 'session'
  workspaceId: string | null
  workspaceName: string
  workspaceKind: 'worktree' | 'folder' | null
  projectId: string | null
  projectName: string
  branch: string | null
  pathShort: string | null
  hostId: string | null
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
  focused: boolean
  unread: boolean
  canFocus: boolean
  canResume: boolean
  messageCount: number | null
  totalTokens: number | null
  latestTool: TaskToolPreview | null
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
  attention: number
  blocked: number
  waiting: number
  done: number
  automations: number
  enabledAutomations: number
  toolsRunning: number
  toolsTotal: number
}

export interface DegradedNotice {
  feature: string
  reason: string
}

export interface MonitorSnapshot {
  updatedAt: number
  focusedWorkspaceId: string | null
  projects: ProjectSummary[]
  workspaces: WorkspaceSummary[]
  tasks: AgentTaskItem[]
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
  }
}

declare module 'orca' {
  interface PluginRequests {
    'monitor.getSnapshot': {
      input?: { forceRefresh?: boolean }
      output: MonitorSnapshot
    }
    'monitor.focusTask': {
      input: { workspaceId?: string | null; terminalId?: string | null }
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
