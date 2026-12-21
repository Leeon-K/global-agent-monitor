import type { JsonValue } from 'orca/host'
import type {
  AgentState,
  AgentTaskItem,
  BotItem,
  BotItemStatus,
  MonitorCounts,
  RawHostAgentState
} from './protocol'

export const MAX_TOOL_ACTIVITIES = 50
export const MAX_SUMMARY_LENGTH = 120
export const STALL_THRESHOLD_MS = 3 * 60 * 1000 // 3 minutes without tool/state updates while working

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

/**
 * Semantic mapping from raw Host API / CLI state to AgentState:
 * Host API `done` means the agent finished a turn and is waiting for the next user prompt (`idle`),
 * NOT that the overall user task is completed!
 */
export function mapRawAgentState(raw: RawHostAgentState | string | null | undefined): AgentState {
  switch (raw) {
    case 'working':
    case 'running':
      return 'working'
    case 'blocked':
      return 'blocked'
    case 'waiting':
    case 'permission':
      return 'waiting'
    case 'history':
      return 'history'
    case 'done':
    case 'idle':
    default:
      return 'idle'
  }
}

export function normalizeBranchName(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw.trim().replace(/^refs\/heads\//, '')
  return cleaned.length > 0 ? cleaned : null
}

export const hostKey = (value?: string | null) => value?.trim().replace(/^runtime:/, '') || 'local'

export function stripSessionPrefix(raw: string): string {
  return raw.trim().replace(/^orca_session_id:/i, '')
}

/**
 * Normalize session IDs across Host API (`agents.list`, `agent.listSessions`) and CLI (`orca worktree ps`):
 * strips prefixes like `orca_session_id:`, `structured-agent-session-`, `session:` and lowercases.
 */
export function normalizeSessionId(raw: string | null | undefined): string | null {
  if (!raw) return null
  let cleaned = stripSessionPrefix(raw)
  if (!cleaned) return null
  cleaned = cleaned
    .replace(/^session:/i, '')
    .replace(/^structured-agent-session-/i, '')
    .trim()
  return cleaned.length > 0 ? cleaned.toLowerCase() : null
}

/**
 * Extract all normalized session UUIDs/tokens embedded in a structured `paneKey`, e.g.
 * `structured-agent-session-<orcaSessionId>:<nativeConversationId>` -> `[orcaSessionId, nativeConversationId]`.
 */
export function extractPaneSessionIds(paneKey: string | null | undefined): string[] {
  if (!paneKey) return []
  const trimmed = paneKey.trim()
  if (!trimmed) return []
  const ids = new Set<string>()
  const withoutPrefix = trimmed.replace(/^structured-agent-session-/i, '')
  for (const segment of withoutPrefix.split(':')) {
    const norm = normalizeSessionId(segment)
    if (norm && norm.length >= 8 && !norm.startsWith('tab-') && !norm.startsWith('pane-')) {
      ids.add(norm)
    }
  }
  return Array.from(ids)
}

/** Only runtime-issued terminal handles are valid input for terminal switch. */
export function terminalHandleOf(...values: (string | null | undefined)[]): string | null {
  for (const value of values) {
    const handle = value?.trim()
    if (handle && /^term_[a-zA-Z0-9_-]+$/.test(handle)) return handle
  }
  return null
}

export function normalizeTerminalId(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw.trim().replace(/^terminal:/i, '').trim()
  return cleaned.length > 0 ? cleaned : null
}

export function normalizePathForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw.trim().replace(/[\\/]+$/, '')
  return cleaned.length > 0 ? cleaned : null
}

export function normalizeTitleForMatch(raw: string | null | undefined): string | null {
  if (!raw) return null
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/[…]+$/, '')
    .replace(/\.{3}$/, '')
    .trim()
    .toLowerCase()
  return cleaned.length > 0 ? cleaned : null
}

/**
 * Match two normalized titles allowing either exact equality or truncated-prefix match
 * (e.g. `Compare Deepseek Harness…` vs `Compare Deepseek Harness And Orca`).
 */
export function titlesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeTitleForMatch(a)
  const nb = normalizeTitleForMatch(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const shorter = na.length <= nb.length ? na : nb
  const longer = na.length <= nb.length ? nb : na
  return shorter.length >= 6 && longer.startsWith(shorter)
}

/**
 * Deduplicate non-empty subtitle segments (case-insensitively) before joining with ` · `.
 * Prevents duplicates such as `global-agent-monitor · main · main`.
 */
export function joinUniqueMetaParts(parts: readonly (string | null | undefined)[]): string {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const raw of parts) {
    if (!raw) continue
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(trimmed)
  }
  return unique.join(' · ')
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

export function needsAttention(task: AgentTaskItem): boolean {
  return task.state === 'blocked' || task.state === 'waiting' ||
    (task.state === 'working' && task.stalled) ||
    (task.state === 'idle' && task.outcome === 'failure')
}

export function statePriority(state: AgentState): number {
  switch (state) {
    case 'blocked':
      return 0
    case 'waiting':
      return 1
    case 'working':
      return 2
    case 'idle':
      return 3
    case 'history':
      return 4
  }
}

function sourcePriority(source: AgentTaskItem['source']): number {
  switch (source) {
    case 'agent':
      return 0
    case 'cli':
      return 1
    case 'workspace':
      return 2
    case 'session':
      return 3
  }
}

export function compareTasks(a: AgentTaskItem, b: AgentTaskItem): number {
  const stateDiff = statePriority(a.state) - statePriority(b.state)
  if (stateDiff !== 0) return stateDiff

  // Within idle sessions, bubble unread sessions up so user sees new replies first.
  if (a.state === 'idle' && b.state === 'idle' && a.unread !== b.unread) {
    return a.unread ? -1 : 1
  }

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

export function botItemStatusPriority(status: BotItemStatus): number {
  switch (status) {
    case 'needs_you':
      return 0
    case 'in_progress':
      return 1
    case 'waiting':
      return 2
    case 'planned':
      return 3
    case 'done':
      return 4
    case 'cancelled':
      return 5
  }
}

export function compareBotItems(a: BotItem, b: BotItem): number {
  const statusDiff = botItemStatusPriority(a.status) - botItemStatusPriority(b.status)
  if (statusDiff !== 0) return statusDiff
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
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

export function formatTokens(tokens: number | null | undefined): string | null {
  if (tokens === null || tokens === undefined || tokens <= 0) return null
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tokens`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k tokens`
  return `${tokens} tokens`
}

export function buildStatusBarSummary(counts: MonitorCounts): {
  text: string
  icon: 'activity' | 'bell' | 'check'
  tone: 'neutral' | 'accent' | 'warning'
  tooltip: string
} {
  const tooltip = `运行中 ${counts.working} · 需关注 ${counts.needsAttention} · 暂不可达 ${counts.offlineHosts} 台`

  if (counts.needsAttention > 0) {
    const text =
      counts.working > 0
        ? `需关注 ${counts.needsAttention} · 运行中 ${counts.working}`
        : `需关注 ${counts.needsAttention}`
    return { text, icon: 'bell', tone: 'warning', tooltip }
  }

  if (counts.working > 0 || counts.activeBotItems > 0) {
    const text =
      counts.activeBotItems > 0
        ? `运行中 ${counts.working} · 任务 ${counts.activeBotItems}`
        : `运行中 ${counts.working}`
    return {
      text,
      icon: 'activity',
      tone: counts.working > 0 ? 'accent' : 'neutral',
      tooltip
    }
  }

  if (counts.unread > 0) {
    return {
      text: `未读 ${counts.unread} · 空闲 ${counts.idle}`,
      icon: 'activity',
      tone: 'neutral',
      tooltip
    }
  }

  return {
    text: counts.idle > 0 ? `空闲待命 ${counts.idle}` : 'Agent 空闲',
    icon: 'check',
    tone: 'neutral',
    tooltip
  }
}
