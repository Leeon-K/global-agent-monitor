import { defineCheck } from 'orca/testing'
import type { MonitorSnapshot } from './protocol'

const BASE_TIME = Date.now()

const toolTimelineSnapshot: MonitorSnapshot = {
  updatedAt: BASE_TIME,
  focusedWorkspaceId: 'ws-alpha-feat',
  projects: [
    {
      id: 'proj-alpha',
      name: 'Alpha Web',
      kind: 'git',
      hostId: 'local',
      path: '/Users/dev/code/alpha',
      hidden: false
    },
    {
      id: 'proj-beta',
      name: 'Beta API',
      kind: 'git',
      hostId: 'local',
      path: '/Users/dev/code/beta',
      hidden: false
    }
  ],
  workspaces: [
    {
      id: 'ws-alpha-feat',
      kind: 'worktree',
      name: 'alpha-feat-ui',
      projectId: 'proj-alpha',
      projectName: 'Alpha Web',
      path: '/Users/dev/code/alpha-wt/feat-ui',
      branch: 'feat/ui',
      hostId: 'local',
      focused: true,
      terminalCount: 1,
      statusState: 'working',
      unread: false,
      lastActivityAt: BASE_TIME - 5_000
    }
  ],
  tasks: [],
  toolActivities: [
    {
      id: 'call:running-1',
      callId: 'running-1',
      agent: 'claude',
      workspaceId: 'ws-alpha-feat',
      workspaceName: 'alpha-feat-ui',
      projectName: 'Alpha Web',
      terminalId: 'term-alpha-feat',
      tool: 'Bash',
      inputSummary: 'command=pnpm test --filter monitor',
      outputSummary: null,
      status: 'running',
      startedAt: BASE_TIME - 3_500,
      finishedAt: null,
      durationMs: null
    },
    {
      id: 'call:done-2',
      callId: 'done-2',
      agent: 'codex',
      workspaceId: 'ws-beta-hotfix',
      workspaceName: 'beta-hotfix',
      projectName: 'Beta API',
      terminalId: 'term-beta-hotfix',
      tool: 'Edit',
      inputSummary: 'path=src/auth/middleware.ts',
      outputSummary: 'ok=true, linesChanged=18',
      status: 'completed',
      startedAt: BASE_TIME - 28_000,
      finishedAt: BASE_TIME - 27_640,
      durationMs: 360
    },
    {
      id: 'call:err-3',
      callId: 'err-3',
      agent: 'claude',
      workspaceId: 'ws-beta-hotfix',
      workspaceName: 'beta-hotfix',
      projectName: 'Beta API',
      terminalId: 'term-beta-hotfix',
      tool: 'Bash',
      inputSummary: 'command=curl -H "Authorization: Bearer [已脱敏]" https://staging.local',
      outputSummary: 'error=connection refused',
      status: 'error',
      startedAt: BASE_TIME - 60_000,
      finishedAt: BASE_TIME - 58_700,
      durationMs: 1_300
    }
  ],
  automations: [],
  counts: {
    total: 0,
    working: 0,
    attention: 0,
    blocked: 0,
    waiting: 0,
    done: 0,
    automations: 0,
    enabledAutomations: 0,
    toolsRunning: 1,
    toolsTotal: 3
  },
  degraded: [],
  capabilities: {
    canResume: true,
    canFocusWorkspace: true,
    canFocusTerminal: true,
    hasAutomations: true,
    hasSessions: true
  }
}

export default defineCheck({
  empty: {
    results: {
      'project.list': { projects: [], truncated: false },
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'automation.list': { automations: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  },
  mixedActiveAndPending: {
    theme: 'dark',
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-alpha',
            name: 'Alpha Web',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/alpha'
          },
          {
            id: 'proj-beta',
            name: 'Beta API',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/beta'
          }
        ],
        truncated: false
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-alpha-feat',
            kind: 'worktree',
            name: 'alpha-feat-ui',
            project: 'Alpha Web',
            projectId: 'proj-alpha',
            path: '/Users/dev/code/alpha-wt/feat-ui',
            branch: 'feat/ui',
            hostId: 'local',
            status: {
              state: 'working',
              unread: false,
              terminalCount: 1,
              lastActivityAt: BASE_TIME - 15_000
            }
          },
          {
            id: 'ws-beta-hotfix',
            kind: 'worktree',
            name: 'beta-hotfix',
            project: 'Beta API',
            projectId: 'proj-beta',
            path: '/Users/dev/code/beta-wt/hotfix',
            branch: 'fix/auth',
            hostId: 'local',
            status: {
              state: 'permission',
              unread: true,
              terminalCount: 1,
              lastActivityAt: BASE_TIME - 5_000
            }
          }
        ],
        truncated: false
      },
      'workspace.readContext': {
        workspaceId: 'ws-alpha-feat',
        branch: 'feat/ui',
        displayName: 'alpha-feat-ui',
        terminals: [{ id: 'term-alpha-feat', title: 'Claude · UI' }]
      },
      'terminal.list': {
        terminals: [{ id: 'term-beta-hotfix', title: 'Claude · Hotfix' }],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-alpha-feat',
            title: '重构右侧总览面板',
            agent: 'claude',
            state: 'working',
            stateStartedAt: BASE_TIME - 60_000,
            sessionId: 'sess-alpha-1'
          },
          {
            terminalId: 'term-beta-hotfix',
            title: '生产库迁移前确认',
            agent: 'claude',
            state: 'blocked',
            stateStartedAt: BASE_TIME - 20_000,
            sessionId: 'sess-beta-1',
            task: { title: '生产 auth 权限热修' }
          }
        ]
      },
      'agent.listSessions': {
        sessions: [
          {
            sessionId: 'sess-history-done',
            agent: 'codex',
            title: '历史构建提速优化',
            workspaceId: 'ws-alpha-feat',
            hostId: 'local',
            branch: 'feat/ui',
            createdAt: BASE_TIME - 1_800_000,
            updatedAt: BASE_TIME - 180_000,
            messageCount: 14,
            totalTokens: 28_400,
            running: false
          }
        ],
        truncated: false
      },
      'automation.list': {
        automations: [
          {
            id: 'auto-1',
            name: '每日构建健康巡检',
            agent: 'claude',
            prompt: '运行单测与静态检查并输出报告',
            promptTruncated: false,
            projectId: 'proj-alpha',
            hostId: 'local',
            workspaceId: 'ws-alpha-feat',
            workspaceMode: 'existing',
            schedule: '0 9 * * *',
            timezone: 'Asia/Shanghai',
            enabled: true,
            nextRunAt: BASE_TIME + 3_600_000,
            lastRunAt: BASE_TIME - 86_400_000,
            createdByThisPlugin: false
          }
        ],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  },
  toolActivities: {
    theme: 'light',
    persisted: {
      plugin: {
        'monitor.tab': 'tools'
      }
    },
    requests: {
      'monitor.getSnapshot': () => toolTimelineSnapshot
    }
  },
  automations: {
    theme: 'dark',
    persisted: {
      plugin: {
        'monitor.tab': 'automations'
      }
    },
    results: {
      'project.list': {
        projects: [
          {
            id: 'proj-alpha',
            name: 'Alpha Web',
            kind: 'git',
            hostId: 'local',
            path: '/Users/dev/code/alpha'
          }
        ],
        truncated: false
      },
      'workspace.list': { workspaces: [], truncated: false },
      'workspace.readContext': null,
      'agents.list': { agents: [] },
      'agent.listSessions': { sessions: [], truncated: false },
      'automation.list': {
        automations: [
          {
            id: 'auto-1',
            name: '每日构建健康巡检',
            agent: 'claude',
            prompt: '运行单测与静态检查并输出摘要报告',
            promptTruncated: false,
            projectId: 'proj-alpha',
            hostId: 'local',
            workspaceId: null,
            workspaceMode: 'new-per-run',
            schedule: '0 9 * * 1-5',
            timezone: 'Asia/Shanghai',
            enabled: true,
            nextRunAt: BASE_TIME + 3_600_000,
            lastRunAt: BASE_TIME - 86_400_000,
            createdByThisPlugin: false
          }
        ],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  }
})
