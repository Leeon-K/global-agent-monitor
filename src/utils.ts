import type { JsonValue } from 'orca/host'
import type { AgentState, AgentTaskItem, MonitorCounts } from './protocol'

export const MAX_TOOL_ACTIVITIES = 50
export const MAX_SUMMARY_LENGTH = 120

export const RESUMABLE_AGENTS = [
  'claude',
  'codebuddy',
  'codex',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'gemini',
  'antigravity',
  'opencode',
  'opencode2',
  'pi',
  'mimo-code',
  'droid',
  'grok',
  'devin',
  'omp',
  'prime-agent',
  'copilot',
  'cursor',
  'kimi',
  'muse',
  'zcode',
  'dsh',
  'jcode',
  'kiro',
  'hermes'
] as const

export type ResumableAgent = (typeof RESUMABLE_AGENTS)[number]

const RESUMABLE_AGENT_SET = new Set<string>(RESUMABLE_AGENTS)

export function isResumableAgent(agent: string | null | undefined): agent is ResumableAgent {
  return typeof agent === 'string' && RESUMABLE_AGENT_SET.has(agent)
}

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|authorization|auth|cookie|credential|session[_-]?key|bearer)/i

const PRIORITY_TOOL_KEYS = [
  'command',
  'cmd',
  'path',
  'file_path',
  'filePath',
  'pattern',
  'query',
  'url',
  'target',
  'name',
  'cwd',
  'prompt'
]

export function truncateText(text: string, maxLen = MAX_SUMMARY_LENGTH): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxLen) return normalized
  return `${normalized.slice(0, Math.max(1, maxLen - 1))}…`
}

export function redactText(raw: string): string {
  let out = raw
  out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [已脱敏]')
  out = out.replace(
    /\b(?:sk-|ghp_|gho_|ghu_|ghs_|glpat-|xox[baprs]-|AKIA)[A-Za-z0-9_\-]{6,}/g,
    '[已脱敏密钥]'
  )
  out = out.replace(
    /(\b[A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|ACCESS_KEY|PRIVATE_KEY|AUTH)\s*=\s*)([^\s'"`&;]+)/gi,
    '$1[已脱敏]'
  )
  out = out.replace(/(:\/\/[^:/@\s]+:)([^@\s]+)(@)/g, '$1[已脱敏]$3')
  return out
}

function summarizeValue(value: JsonValue, depth: number): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return truncateText(redactText(value), 72)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    if (depth >= 2) return `[${value.length} 项]`
    const preview = value
      .slice(0, 3)
      .map((item) => summarizeValue(item, depth + 1))
      .join(', ')
    return value.length > 3 ? `[${preview}, …+${value.length - 3}]` : `[${preview}]`
  }
  const entries = Object.entries(value)
  if (entries.length === 0) return '{}'
  if (depth >= 2) return `{${entries.length} 字段}`

  const ordered = entries.sort(([a], [b]) => {
    const ia = PRIORITY_TOOL_KEYS.indexOf(a)
    const ib = PRIORITY_TOOL_KEYS.indexOf(b)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  })

  const parts: string[] = []
  for (const [key, item] of ordered.slice(0, 4)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      parts.push(`${key}=[已脱敏]`)
    } else {
      parts.push(`${key}=${summarizeValue(item, depth + 1)}`)
    }
  }
  if (ordered.length > 4) {
    parts.push(`…+${ordered.length - 4}`)
  }
  return parts.join(', ')
}

export function summarizeToolPayload(
  value: JsonValue | undefined,
  maxLen = MAX_SUMMARY_LENGTH
): string {
  if (value === undefined || value === null) return '无参数'
  const summarized = summarizeValue(value, 0)
  return truncateText(summarized, maxLen) || '无参数'
}

export function isToolOutputError(output: JsonValue | undefined): boolean {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return false
  if (output.isError === true || output.ok === false) return true
  if (typeof output.error === 'string' && output.error.trim().length > 0) return true
  if (output.error && typeof output.error === 'object') return true
  return false
}

export function basenameFromPath(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, '')
  if (!cleaned) return rawPath
  const segments = cleaned.split(/[\\/]/).filter(Boolean)
  return segments[segments.length - 1] ?? rawPath
}

export function shortenPath(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null
  let display = rawPath
    .replace(/^\/Users\/[^/]+/, '~')
    .replace(/^\/home\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
  if (display.length <= 36) return display
  const sep = display.includes('\\') && !display.includes('/') ? '\\' : '/'
  const parts = display.split(/[\\/]/).filter(Boolean)
  if (parts.length <= 2) return truncateText(display, 36)
  return `…${sep}${parts.slice(-2).join(sep)}`
}

export function statePriority(state: AgentState): number {
  switch (state) {
    case 'blocked':
      return 0
    case 'waiting':
      return 1
    case 'working':
      return 2
    case 'done':
      return 3
  }
}

function sourcePriority(source: AgentTaskItem['source']): number {
  switch (source) {
    case 'agent':
      return 0
    case 'workspace':
      return 1
    case 'session':
      return 2
  }
}

export function compareTasks(a: AgentTaskItem, b: AgentTaskItem): number {
  const stateDiff = statePriority(a.state) - statePriority(b.state)
  if (stateDiff !== 0) return stateDiff

  const sourceDiff = sourcePriority(a.source) - sourcePriority(b.source)
  if (sourceDiff !== 0) return sourceDiff

  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  if (a.focused !== b.focused) return a.focused ? -1 : 1

  const projectDiff = a.projectName.localeCompare(b.projectName)
  if (projectDiff !== 0) return projectDiff
  const workspaceDiff = a.workspaceName.localeCompare(b.workspaceName)
  if (workspaceDiff !== 0) return workspaceDiff
  return a.title.localeCompare(b.title)
}

export function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) return ''
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))} ms`
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)} s`
  const mins = Math.floor(durationMs / 60_000)
  const secs = Math.round((durationMs % 60_000) / 1000)
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function buildStatusBarSummary(counts: MonitorCounts): {
  text: string
  icon: 'activity' | 'bell' | 'check'
  tone: 'neutral' | 'accent' | 'warning'
  tooltip: string
} {
  const tooltip = `运行中 ${counts.working} · 待处理 ${counts.attention} · 最近完成 ${counts.done} · 自动化 ${counts.automations}（点击切换右侧边栏）`

  if (counts.attention > 0) {
    const text =
      counts.working > 0
        ? `待处理 ${counts.attention} · 运行中 ${counts.working}`
        : `待处理 ${counts.attention}`
    return { text, icon: 'bell', tone: 'warning', tooltip }
  }

  if (counts.working > 0) {
    return {
      text: `运行中 ${counts.working}`,
      icon: 'activity',
      tone: 'accent',
      tooltip
    }
  }

  if (counts.done > 0) {
    return {
      text: `空闲 · 已完成 ${counts.done}`,
      icon: 'check',
      tone: 'neutral',
      tooltip
    }
  }

  return {
    text: 'Agent 空闲',
    icon: 'activity',
    tone: 'neutral',
    tooltip
  }
}
