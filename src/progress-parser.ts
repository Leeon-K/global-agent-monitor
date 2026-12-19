import type { JsonValue } from 'orca/host'
import type { StepStatus, TaskProgress, TaskStepItem, ToolBreakdown } from './protocol'
import { redactText, truncateText } from './utils'

export type ToolCategory = 'read' | 'edit' | 'command' | 'other'

export interface IncrementalTaskEntry {
  id: string
  title: string
  activeForm?: string
  status: StepStatus
  order: number
}

export interface IncrementalTaskState {
  nextSeq: number
  tasks: Map<string, IncrementalTaskEntry>
}

export function createIncrementalTaskState(): IncrementalTaskState {
  return {
    nextSeq: 1,
    tasks: new Map()
  }
}

/**
 * Strip optional namespace / MCP prefixes (e.g. "default_api:update_steps", "functions.update_plan")
 * and normalize to lowercase for case-insensitive matching.
 */
export function normalizeToolName(rawName: string): string {
  const trimmed = rawName.trim()
  const afterColon = trimmed.includes(':') ? trimmed.slice(trimmed.lastIndexOf(':') + 1) : trimmed
  const afterDot = afterColon.includes('.') ? afterColon.slice(afterColon.lastIndexOf('.') + 1) : afterColon
  return afterDot.toLowerCase()
}

export function normalizeStepStatus(raw: unknown): StepStatus {
  if (typeof raw !== 'string') return 'pending'
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_')
  switch (normalized) {
    case 'completed':
    case 'complete':
    case 'done':
    case 'finished':
    case 'success':
      return 'completed'
    case 'in_progress':
    case 'inprogress':
    case 'running':
    case 'active':
    case 'working':
      return 'in_progress'
    case 'skipped':
    case 'skip':
    case 'cancelled':
    case 'canceled':
      return 'skipped'
    case 'failed':
    case 'fail':
    case 'error':
      return 'failed'
    default:
      return 'pending'
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readStringField(obj: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const val = obj[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return truncateText(redactText(val), 100)
    }
  }
  return null
}

function buildProgressFromSteps(
  sourceTool: string,
  steps: TaskStepItem[],
  currentStepOverride: string | null,
  now: number
): TaskProgress | null {
  if (steps.length === 0) return null
  let completedCount = 0
  let inProgressTitle: string | null = null
  let firstPendingTitle: string | null = null

  for (const step of steps) {
    if (step.status === 'completed') {
      completedCount += 1
    } else if (step.status === 'in_progress' && !inProgressTitle) {
      inProgressTitle = step.title
    } else if (step.status === 'pending' && !firstPendingTitle) {
      firstPendingTitle = step.title
    }
  }

  const totalCount = steps.length
  const percent = Math.max(0, Math.min(100, Math.round((completedCount / totalCount) * 100)))
  const currentStepTitle = currentStepOverride ?? inProgressTitle ?? firstPendingTitle ?? null

  return {
    sourceTool,
    completedCount,
    totalCount,
    percent,
    currentStepTitle,
    steps,
    updatedAt: now
  }
}

function parseStepList(rawList: unknown): { steps: TaskStepItem[]; activeOverride: string | null } {
  if (!Array.isArray(rawList)) return { steps: [], activeOverride: null }
  const steps: TaskStepItem[] = []
  let activeOverride: string | null = null

  for (const rawItem of rawList) {
    if (typeof rawItem === 'string' && rawItem.trim()) {
      steps.push({ title: truncateText(redactText(rawItem), 100), status: 'pending' })
      continue
    }
    const obj = asObject(rawItem)
    if (!obj) continue
    const title = readStringField(obj, ['title', 'step', 'content', 'subject', 'text', 'description', 'name'])
    if (!title) continue
    const status = normalizeStepStatus(obj.status ?? obj.state)
    const idRaw = obj.id ?? obj.taskId
    const id =
      typeof idRaw === 'string' || typeof idRaw === 'number' ? String(idRaw) : undefined
    const activeForm = readStringField(obj, ['activeForm', 'active_form'])
    if (status === 'in_progress' && activeForm && !activeOverride) {
      activeOverride = activeForm
    }
    steps.push({ id, title, status })
  }

  return { steps, activeOverride }
}

const PLAN_LIST_TOOLS = new Set([
  'update_plan',
  'updateplan',
  'todowrite',
  'todo_write',
  'write_todos',
  'writetodos',
  'update_steps',
  'updatesteps',
  'set_plan',
  'setplan'
])

const TASK_CREATE_TOOLS = new Set(['taskcreate', 'task_create'])
const TASK_UPDATE_TOOLS = new Set(['taskupdate', 'task_update'])

export function isProgressTool(toolName: string): boolean {
  const normalized = normalizeToolName(toolName)
  return (
    PLAN_LIST_TOOLS.has(normalized) ||
    TASK_CREATE_TOOLS.has(normalized) ||
    TASK_UPDATE_TOOLS.has(normalized)
  )
}

/**
 * Extract structured TaskProgress from a tool call event (`agent.tool.before` or `agent.tool.after`).
 * Supports:
 * - Codex: `update_plan` (`plan: [{ step, status }]`)
 * - Claude Code: `TodoWrite` (`todos: [{ content, status, activeForm? }]`), `TaskCreate` / `TaskUpdate`
 * - Antigravity: `update_steps` (`steps: [{ title, status }]`)
 * - Generic: `todo_write` / `write_todos`
 */
export function parseProgressFromToolCall(params: {
  tool: string
  input: JsonValue | undefined
  output?: JsonValue | undefined
  phase: 'before' | 'after'
  incrementalState?: IncrementalTaskState
  now?: number
}): TaskProgress | null {
  const normalized = normalizeToolName(params.tool)
  const now = params.now ?? Date.now()
  const inputObj = asObject(params.input)
  const outputObj = asObject(params.output)

  // 1. Snapshot-based step/plan tools (update_plan, TodoWrite, update_steps, todo_write, ...)
  if (PLAN_LIST_TOOLS.has(normalized)) {
    if (!inputObj) return null
    const rawList =
      inputObj.plan ??
      inputObj.todos ??
      inputObj.steps ??
      inputObj.items ??
      inputObj.tasks
    const { steps, activeOverride } = parseStepList(rawList)
    return buildProgressFromSteps(params.tool, steps, activeOverride, now)
  }

  // 2. Claude Code incremental TaskCreate
  if (TASK_CREATE_TOOLS.has(normalized)) {
    if (!params.incrementalState || !inputObj) return null
    const title = readStringField(inputObj, ['subject', 'title', 'content', 'description', 'name'])
    if (!title) return null

    const explicitId =
      (outputObj && (outputObj.taskId ?? outputObj.id)) ??
      inputObj.taskId ??
      inputObj.id

    // Avoid duplicating the same task between `before` and `after` calls:
    // If `after` carries the real returned taskId, re-key any matching title entry created in `before`.
    const existingByTitle = Array.from(params.incrementalState.tasks.values()).find(
      (entry) => entry.title === title
    )

    let id: string
    if (typeof explicitId === 'string' || typeof explicitId === 'number') {
      id = String(explicitId)
      if (existingByTitle && existingByTitle.id !== id) {
        params.incrementalState.tasks.delete(existingByTitle.id)
      }
    } else if (existingByTitle) {
      id = existingByTitle.id
    } else {
      id = String(params.incrementalState.nextSeq)
      params.incrementalState.nextSeq += 1
    }

    const activeForm = readStringField(inputObj, ['activeForm', 'active_form']) ?? undefined
    const status = inputObj.status ? normalizeStepStatus(inputObj.status) : (existingByTitle?.status ?? 'pending')
    const order = existingByTitle?.order ?? params.incrementalState.nextSeq++

    params.incrementalState.tasks.set(id, {
      id,
      title,
      activeForm,
      status,
      order
    })

    return buildProgressFromIncremental(params.tool, params.incrementalState, now)
  }

  // 3. Claude Code incremental TaskUpdate
  if (TASK_UPDATE_TOOLS.has(normalized)) {
    if (!params.incrementalState || !inputObj) return null
    const rawId = inputObj.taskId ?? inputObj.id
    if (rawId === undefined || rawId === null) return null
    const id = String(rawId)
    const rawStatus = typeof inputObj.status === 'string' ? inputObj.status.trim().toLowerCase() : null

    if (rawStatus === 'deleted' || rawStatus === 'removed') {
      params.incrementalState.tasks.delete(id)
      return buildProgressFromIncremental(params.tool, params.incrementalState, now)
    }

    const existing = params.incrementalState.tasks.get(id)
    const title =
      readStringField(inputObj, ['subject', 'title', 'content', 'name']) ??
      existing?.title ??
      `任务 #${id}`
    const activeForm =
      readStringField(inputObj, ['activeForm', 'active_form']) ?? existing?.activeForm
    const status = rawStatus ? normalizeStepStatus(rawStatus) : (existing?.status ?? 'pending')
    const order = existing?.order ?? params.incrementalState.nextSeq++

    params.incrementalState.tasks.set(id, {
      id,
      title,
      activeForm,
      status,
      order
    })

    return buildProgressFromIncremental(params.tool, params.incrementalState, now)
  }

  return null
}

function buildProgressFromIncremental(
  sourceTool: string,
  state: IncrementalTaskState,
  now: number
): TaskProgress | null {
  const ordered = Array.from(state.tasks.values()).sort((a, b) => a.order - b.order)
  if (ordered.length === 0) return null
  let activeOverride: string | null = null
  const steps: TaskStepItem[] = ordered.map((entry) => {
    if (entry.status === 'in_progress' && entry.activeForm && !activeOverride) {
      activeOverride = entry.activeForm
    }
    return {
      id: entry.id,
      title: entry.title,
      status: entry.status
    }
  })
  return buildProgressFromSteps(sourceTool, steps, activeOverride, now)
}

const READ_TOOL_PATTERN =
  /^(read|read_file|view_file|view_file_outline|view_code_item|cat|ls|list_dir|find|find_by_name|glob|grep|grep_search|search|ripgrep|rg|web_search|search_web|fetch|webfetch|read_url|get_.*|inspect.*)$/i

const EDIT_TOOL_PATTERN =
  /^(edit|edit_file|write|write_file|write_to_file|replace|replace_file_content|multi_replace_file_content|patch|apply_patch|notebookedit|create_file|delete_file|str_replace|insert|append.*)$/i

const COMMAND_TOOL_PATTERN =
  /^(bash|shell|exec|execute|exec_command|run_command|command|terminal|cmd|sh|zsh|powershell)$/i

export function classifyToolCategory(toolName: string): ToolCategory {
  const normalized = normalizeToolName(toolName)
  if (COMMAND_TOOL_PATTERN.test(normalized)) return 'command'
  if (EDIT_TOOL_PATTERN.test(normalized)) return 'edit'
  if (READ_TOOL_PATTERN.test(normalized)) return 'read'
  return 'other'
}

export function createEmptyToolBreakdown(): ToolBreakdown {
  return { read: 0, edit: 0, command: 0, other: 0, total: 0 }
}

export function recordToolInBreakdown(
  breakdown: ToolBreakdown,
  toolName: string
): ToolBreakdown {
  const category = classifyToolCategory(toolName)
  return {
    read: breakdown.read + (category === 'read' ? 1 : 0),
    edit: breakdown.edit + (category === 'edit' ? 1 : 0),
    command: breakdown.command + (category === 'command' ? 1 : 0),
    other: breakdown.other + (category === 'other' ? 1 : 0),
    total: breakdown.total + 1
  }
}

export function formatToolBreakdown(breakdown: ToolBreakdown | null | undefined): string | null {
  if (!breakdown || breakdown.total <= 0) return null
  const parts: string[] = []
  if (breakdown.read > 0) parts.push(`读 ${breakdown.read}`)
  if (breakdown.edit > 0) parts.push(`改 ${breakdown.edit}`)
  if (breakdown.command > 0) parts.push(`命令 ${breakdown.command}`)
  if (breakdown.other > 0) parts.push(`其他 ${breakdown.other}`)
  return parts.length > 0 ? parts.join(' · ') : `共 ${breakdown.total} 次`
}
