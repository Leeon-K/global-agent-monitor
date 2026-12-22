import type { JsonValue } from 'orca/host'
import type {
  BotItemLinkSummary,
  BotItemProgress,
  BotItemStatus,
  StepStatus,
  TaskProgress,
  TaskStepItem,
  TaskToolPreview,
  ToolBreakdown
} from './protocol'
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

// The journal projection and live hooks must accept exactly the same aliases.
export const planTools = {
  snapshots: [...PLAN_LIST_TOOLS], creates: [...TASK_CREATE_TOOLS], updates: [...TASK_UPDATE_TOOLS]
}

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

const CHECKLIST_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s*\[([ xX✓✔~-])\]\s+(.+?)\s*$/

function mapChecklistMark(mark: string): StepStatus {
  switch (mark) {
    case 'x':
    case 'X':
    case '✓':
    case '✔':
      return 'completed'
    case '~':
      return 'in_progress'
    case '-':
      return 'skipped'
    default:
      return 'pending'
  }
}

/**
 * Extract Markdown checklist items (`- [x] ...`, `- [ ] ...`, `1. [x] ...`) from a sequence
 * of texts (ordered oldest -> newest, e.g. description -> doneMeans -> comments -> reports).
 * Later occurrences with the same normalized title update the step's status in place.
 */
export function extractChecklistFromTexts(
  texts: readonly (string | null | undefined)[]
): TaskStepItem[] {
  const byKey = new Map<string, TaskStepItem>()
  const order: string[] = []

  for (const rawText of texts) {
    if (!rawText) continue
    const lines = rawText.split(/\r?\n/)
    for (const line of lines) {
      const match = CHECKLIST_LINE_RE.exec(line)
      if (!match) continue
      const status = mapChecklistMark(match[1])
      const title = truncateText(redactText(match[2]), 100)
      if (!title) continue
      const key = title.toLowerCase()
      const existing = byKey.get(key)
      if (existing) {
        existing.status = status
      } else {
        byKey.set(key, { title, status })
        order.push(key)
      }
    }
  }

  return order.map((k) => byKey.get(k)!)
}

function isDispatchLink(link: BotItemLinkSummary): boolean {
  return link.kind === 'dispatch' || link.kind === 'worker'
}

function isStoppedDispatchState(state: string | null | undefined): boolean {
  if (!state) return false
  const s = state.trim().toLowerCase()
  return s === 'stopped' || s === 'cancelled' || s === 'canceled'
}

function mapDispatchStateToStepStatus(state: string | null | undefined): StepStatus {
  const s = (state ?? '').trim().toLowerCase()
  switch (s) {
    case 'completed':
    case 'done':
    case 'succeeded':
    case 'success':
      return 'completed'
    case 'working':
    case 'running':
    case 'active':
    case 'ready':
      return 'in_progress'
    case 'failed':
    case 'error':
      return 'failed'
    case 'stopped':
    case 'cancelled':
    case 'canceled':
      return 'skipped'
    default:
      return 'pending'
  }
}

/**
 * Compute execution progress from non-stopped dispatch/worker links when a task item
 * coordinates >= 2 active/completed dispatches.
 */
export function buildProgressFromDispatches(
  links: readonly BotItemLinkSummary[],
  updatedAt: number | null = null
): BotItemProgress | null {
  const effective = links.filter((l) => isDispatchLink(l) && !isStoppedDispatchState(l.state))
  if (effective.length < 2) return null

  const steps: TaskStepItem[] = effective.map((link, idx) => {
    const labelBase = link.title || link.ref || `执行 #${idx + 1}`
    const title = link.agent
      ? truncateText(`[${link.agent}] ${labelBase}`, 100)
      : truncateText(labelBase, 100)
    return {
      id: link.ref || `dispatch-${idx + 1}`,
      title,
      status: mapDispatchStateToStepStatus(link.state)
    }
  })

  let completedCount = 0
  let currentStepTitle: string | null = null
  let firstPending: string | null = null
  for (const step of steps) {
    if (step.status === 'completed') completedCount += 1
    else if (step.status === 'in_progress' && !currentStepTitle) currentStepTitle = step.title
    else if (step.status === 'pending' && !firstPending) firstPending = step.title
  }
  const activeTitle = currentStepTitle ?? firstPending
  const totalCount = steps.length
  const percent = Math.max(0, Math.min(100, Math.round((completedCount / totalCount) * 100)))

  return {
    mode: 'steps',
    source: 'dispatches',
    sourceLabel: '关联执行',
    percent,
    completedCount,
    totalCount,
    label: `关联执行 ${completedCount}/${totalCount} 完成 (${percent}%)`,
    summary: activeTitle
      ? `执行中：${activeTitle} · ${completedCount}/${totalCount} 项`
      : `关联执行 ${completedCount}/${totalCount} 项已完成`,
    currentStepTitle: activeTitle,
    steps,
    updatedAt
  }
}

export interface ComputeBotItemProgressParams {
  status: BotItemStatus
  waitReason?: string | null
  links?: readonly BotItemLinkSummary[]
  agentProgress?: TaskProgress | null
  activeAgentTool?: TaskToolPreview | null
  checklistTexts?: readonly (string | null | undefined)[]
  updatedAt?: number | null
}

/**
 * 4-tier real progress fusion for Bot task cards (never fabricates fake steps):
 * 1. Live / cached Agent todo checklist (`agent-todo`)
 * 2. Task card Markdown checklist across description / doneMeans / comments / reports (`item-checklist`, >= 2 items)
 * 3. Multiple non-stopped linked dispatches (`dispatches`, >= 2 dispatches)
 * 4. Phase status fallback (`phase`: done 100%, cancelled no bar, needs_you 85%, waiting 50%, in_progress indeterminate, planned 0%)
 */
export function computeBotItemProgress(params: ComputeBotItemProgressParams): BotItemProgress {
  const updatedAt = params.updatedAt ?? null

  if (params.status === 'cancelled') {
    return {
      mode: 'cancelled',
      source: 'phase',
      sourceLabel: '阶段状态',
      percent: null,
      completedCount: 0,
      totalCount: 0,
      label: '已取消',
      summary: '该任务已取消，不再推进',
      currentStepTitle: null,
      steps: [],
      updatedAt
    }
  }

  // Priority 1: Live or recently cached Agent todo checklist
  if (params.agentProgress && params.agentProgress.steps.length > 0) {
    const p = params.agentProgress
    return {
      mode: 'steps',
      source: 'agent-todo',
      sourceLabel: 'Agent 实时代办',
      percent: p.percent,
      completedCount: p.completedCount,
      totalCount: p.totalCount,
      label: `已完成 ${p.completedCount}/${p.totalCount} 步 (${p.percent}%)`,
      summary: p.currentStepTitle
        ? `当前步骤：${p.currentStepTitle} · ${p.completedCount}/${p.totalCount} 步`
        : `已完成 ${p.completedCount}/${p.totalCount} 步`,
      currentStepTitle: p.currentStepTitle,
      steps: p.steps,
      updatedAt: p.updatedAt
    }
  }

  // Priority 2: Markdown checklist in task description / doneMeans / comments / link reports (>= 2 items)
  if (params.checklistTexts && params.checklistTexts.length > 0) {
    const checklistSteps = extractChecklistFromTexts(params.checklistTexts)
    if (checklistSteps.length >= 2) {
      let completedCount = 0
      let inProgressTitle: string | null = null
      let firstPendingTitle: string | null = null
      for (const step of checklistSteps) {
        if (step.status === 'completed') completedCount += 1
        else if (step.status === 'in_progress' && !inProgressTitle) inProgressTitle = step.title
        else if (step.status === 'pending' && !firstPendingTitle) firstPendingTitle = step.title
      }
      const totalCount = checklistSteps.length
      const percent = Math.max(0, Math.min(100, Math.round((completedCount / totalCount) * 100)))
      const currentStepTitle = inProgressTitle ?? firstPendingTitle ?? null
      return {
        mode: 'steps',
        source: 'item-checklist',
        sourceLabel: '任务清单',
        percent,
        completedCount,
        totalCount,
        label: `任务清单 ${completedCount}/${totalCount} 项 (${percent}%)`,
        summary: currentStepTitle
          ? `待推进：${currentStepTitle} · ${completedCount}/${totalCount} 项`
          : `任务清单已完成 ${completedCount}/${totalCount} 项`,
        currentStepTitle,
        steps: checklistSteps,
        updatedAt
      }
    }
  }

  // Priority 3: Multiple linked Worker / Dispatch executions
  if (params.links && params.links.length > 0) {
    const dispatchProgress = buildProgressFromDispatches(params.links, updatedAt)
    if (dispatchProgress) {
      return dispatchProgress
    }
  }

  // Priority 4: Phase status fallback
  switch (params.status) {
    case 'done':
      return {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 100,
        completedCount: 1,
        totalCount: 1,
        label: '已结项 · 100%',
        summary: '已结项 · 验收完成',
        currentStepTitle: null,
        steps: [],
        updatedAt
      }
    case 'needs_you':
      return {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 85,
        completedCount: 0,
        totalCount: 0,
        label: '待你拍板 · 85%',
        summary: '待你拍板 · 等待确认后收口',
        currentStepTitle: null,
        steps: [],
        updatedAt
      }
    case 'waiting': {
      const waitSummary = params.waitReason
        ? `外部等待中 · ${truncateText(params.waitReason, 56)}`
        : '外部等待中 · 等待触发条件满足'
      return {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 50,
        completedCount: 0,
        totalCount: 0,
        label: '外部等待中 · 50%',
        summary: waitSummary,
        currentStepTitle: null,
        steps: [],
        updatedAt
      }
    }
    case 'in_progress': {
      const tool = params.activeAgentTool
      return {
        mode: 'indeterminate',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: null,
        completedCount: 0,
        totalCount: 0,
        label: tool ? `推进中 · 正在调用 ${tool.tool}` : '推进中 · 暂无显式代办清单',
        summary: tool
          ? `关联 Agent 调用中：${tool.tool}（${truncateText(tool.inputSummary, 48)}）`
          : '推进中 · 暂无显式代办清单',
        currentStepTitle: null,
        steps: [],
        updatedAt
      }
    }
    case 'planned':
    default:
      return {
        mode: 'phase',
        source: 'phase',
        sourceLabel: '阶段状态',
        percent: 0,
        completedCount: 0,
        totalCount: 0,
        label: '待开始 · 0%',
        summary: '待开始 · 0%',
        currentStepTitle: null,
        steps: [],
        updatedAt
      }
  }
}
