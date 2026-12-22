import { navigateDesktop, type DesktopTarget, type JumpResult } from './desktop'
import { parseProgressFromToolCall } from './progress-parser'
import type { JsonValue } from 'orca/worker'
import { digest } from './summary'
import { readJournal, type JournalReader } from './journal-reader'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type {
  AgentOutcome,
  AgentState,
  BotItem,
  BotItemLinkSummary,
  BotItemStatus,
  HostStatus,
  TaskDetailEvent
} from './protocol'
import {
  basenameFromPath,
  compareBotItems,
  mapRawAgentState,
  normalizeBranchName,
  normalizeSessionId,
  redactText,
  terminalHandleOf,
  truncateText
} from './utils'

export const DEFAULT_CLI_TIMEOUT_MS = 5_000
const MAX_CLI_BUFFER_BYTES = 6 * 1024 * 1024

export const CANDIDATE_ORCA_PATHS = [
  '/Applications/Orca.app/Contents/Resources/bin/orca',
  '/Applications/Orca.app/Contents/Resources/orca',
  '/opt/homebrew/bin/orca',
  '/usr/local/bin/orca'
] as const

export interface CliExecResult {
  stdout: string
  stderr: string
  exitCode: number
  timedOut?: boolean
  notFound?: boolean
  error?: string
}

export type CliExecutor = (
  bin: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal }
) => Promise<CliExecResult>

export interface CliRepoEntry {
  repoId: string
  displayName: string
  path: string
  kind: 'git' | 'folder'
  hostId: string
  hostLabel: string
  isRemote: boolean
}

export interface CliAgentEntry {
  key: string
  /** Only present for an unambiguous, explicitly identified pairing. */
  pairedEnvironmentId?: string
  hostId: string
  hostName: string
  isRemote: boolean
  worktreeId: string | null
  repoId?: string | null
  repoName: string
  workspaceName: string
  workspaceKind: 'worktree' | 'folder'
  path: string | null
  branch: string | null
  botName: string | null
  botHome?: boolean
  conversationName?: string | null
  paneKey: string | null
  terminalId: string | null
  terminalHandle?: string | null
  sessionId: string | null
  agent: string | null
  title: string
  taskTitle: string | null
  alternateTitles: string[]
  state: AgentState
  outcome: AgentOutcome | null
  startedAt: number | null
  updatedAt: number
  unread: boolean
  syntheticTime?: boolean
  questionHash?: string
  replyHash?: string
  nativeProgress?: import('./protocol').TaskProgress
  lastAsked: string | null
  lastSaid: string | null
  toolName: string | null
  toolInputSummary: string | null
}

export interface BotWorkEntry {
  id: string
  botName: string
  dispatchId: string
  title: string | null
  agent: string | null
  state: string | null
  workspace: string | null
  server: string | null
  startedAt: number | null
  sourceTitle: string | null
}

export interface BotItemShowDetail {
  item: BotItem
  fullDescription: string | null
  fullDoneMeans: string | null
  fullQuestion: string | null
  questionOptions: string[]
  fullWaitReason: string | null
  fullCloseNote: string | null
  events: TaskDetailEvent[]
}

export interface BotItemShowResult {
  ok: boolean
  detail?: BotItemShowDetail
  error?: string
}

export interface SwitchTerminalResult {
  ok: boolean
  errorCode?: string
  errorMessage?: string
}

export interface CliCollectResult {
  available: boolean
  degradedReason: string | null
  collectedAt: number
  hosts: HostStatus[]
  repos?: CliRepoEntry[]
  agents: CliAgentEntry[]
  botItems: BotItem[]
  botWorks?: BotWorkEntry[]
}

export interface OrcaCliCollector {
  readJournal?: JournalReader
  collect(): Promise<CliCollectResult>
  readRecent?(hostId: string, session: string, signal: AbortSignal): Promise<unknown[]>
  showBotItem?(id: string | number, options?: { timeoutMs?: number }): Promise<BotItemShowResult>
  navigateDesktop?(target: DesktopTarget): Promise<JumpResult>
  resolveSession?(session: string): Promise<string | null>
  openBotChat?(bot: string, session: string, reopen: boolean): Promise<'focused' | 'closed' | 'missing' | 'unconfirmed'>
  switchTerminal?(params: {
    terminalHandle: string
    environment?: string | null
  }): Promise<SwitchTerminalResult>
}

export interface OrcaCliCollectorOptions {
  bin?: string
  timeoutMs?: number
  executor?: CliExecutor
  env?: Record<string, string | undefined>
  existsSync?: (path: string) => boolean
  localWorktreeLimit?: number
  remoteWorktreeLimit?: number
  closedBotItemLimit?: number
}

export function resolveOrcaCliBinary(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {},
  existsFn: (path: string) => boolean = existsSync
): string {
  const fromEnv = env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv

  for (const candidate of CANDIDATE_ORCA_PATHS) {
    try {
      if (existsFn(candidate)) return candidate
    } catch {
      // ignore fs access errors
    }
  }
  return 'orca'
}

export const defaultCliExecutor: CliExecutor = (bin, args, options) => {
  return new Promise<CliExecResult>((resolve) => {
    try {
      execFile(
        bin,
        args,
        {
          timeout: options.timeoutMs,
          signal: options.signal,
          maxBuffer: MAX_CLI_BUFFER_BYTES,
          encoding: 'utf8'
        },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({
              stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
              stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
              exitCode: 0
            })
            return
          }

          const timedOut = Boolean(error.killed || error.signal === 'SIGTERM' || error.code === 'ETIMEDOUT')
          const notFound = error.code === 'ENOENT'
          const exitCode = typeof error.code === 'number' ? error.code : 1
          resolve({
            stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
            stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
            exitCode,
            timedOut,
            notFound,
            error: error.message
          })
        }
      )
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      resolve({
        stdout: '',
        stderr: message,
        exitCode: 1,
        notFound: /ENOENT/i.test(message),
        error: message
      })
    }
  })
}

interface ParsedEnvelope {
  ok: boolean
  result?: Record<string, unknown>
  errorCode?: string
  errorMessage?: string
}

export function parseOrcaJsonEnvelope(rawStdout: string): ParsedEnvelope | null {
  const trimmed = rawStdout.trim()
  if (!trimmed) return null

  const candidates = [trimmed]
  const firstBrace = trimmed.indexOf('{')
  if (firstBrace > 0) {
    candidates.push(trimmed.slice(firstBrace))
  }

  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      const obj = parsed as Record<string, unknown>
      if (typeof obj.ok === 'boolean') {
        if (obj.ok) {
          const result =
            obj.result && typeof obj.result === 'object' && !Array.isArray(obj.result)
              ? (obj.result as Record<string, unknown>)
              : {}
          return { ok: true, result }
        }
        const errObj =
          obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)
            ? (obj.error as Record<string, unknown>)
            : null
        return {
          ok: false,
          errorCode: typeof errObj?.code === 'string' ? errObj.code : 'cli_error',
          errorMessage:
            typeof errObj?.message === 'string' ? errObj.message : '远端或 CLI 返回失败'
        }
      }
      // Fallback: raw object without envelope wrapper
      return { ok: true, result: obj }
    } catch {
      // try next candidate
    }
  }

  return null
}

function asString(val: unknown): string | null {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

function asNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null
  return val as Record<string, unknown>
}

function extractFullText(val: unknown): string | null {
  if (typeof val === 'string') {
    const cleaned = redactText(val).trim()
    return cleaned.length > 0 ? cleaned : null
  }
  const obj = asRecord(val)
  if (obj) {
    for (const key of ['text', 'question', 'prompt', 'summary', 'reason', 'message', 'label', 'title', 'note']) {
      const str = asString(obj[key])
      if (str) return redactText(str)
    }
  }
  return null
}

function extractTextSummary(val: unknown, maxLen: number): string | null {
  const full = extractFullText(val)
  if (!full) return null
  const truncated = truncateText(full, maxLen)
  return truncated.length > 0 ? truncated : null
}

function extractQuestionOptions(val: unknown): string[] {
  const obj = asRecord(val)
  if (!obj) return []
  const rawOptions = Array.isArray(obj.options)
    ? obj.options
    : Array.isArray(obj.choices)
      ? obj.choices
      : []
  const out: string[] = []
  for (const raw of rawOptions) {
    if (typeof raw === 'string' && raw.trim()) {
      out.push(redactText(raw.trim()))
      continue
    }
    const optObj = asRecord(raw)
    if (!optObj) continue
    const label = asString(optObj.label) ?? asString(optObj.text) ?? asString(optObj.title) ?? asString(optObj.value)
    const desc = asString(optObj.description)
    if (label) {
      out.push(redactText(desc ? `${label} — ${desc}` : label))
    }
  }
  return out
}

function extractToolInputSummary(toolInput: unknown): string | null {
  if (toolInput === null || toolInput === undefined) return null
  if (typeof toolInput === 'string') {
    const cleaned = truncateText(redactText(toolInput), 120)
    return cleaned.length > 0 ? cleaned : null
  }
  if (typeof toolInput === 'object') {
    try {
      return truncateText(redactText(JSON.stringify(toolInput)), 120)
    } catch {
      return null
    }
  }
  return truncateText(String(toolInput), 120)
}

function parseOutcome(val: unknown): AgentOutcome | null {
  switch (val) {
    case 'success':
    case 'failure':
    case 'cancellation':
    case 'superseded':
    case 'interruption':
    case 'unconfirmed':
      return val
    default:
      return null
  }
}

export function normalizeBotItemStatus(raw: unknown): BotItemStatus {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''
  switch (value) {
    case 'needs_you':
      return 'needs_you'
    case 'in_progress':
      return 'in_progress'
    case 'waiting':
      return 'waiting'
    case 'planned':
      return 'planned'
    case 'done':
    case 'completed':
      return 'done'
    case 'canceled':
    case 'cancelled':
      return 'cancelled'
    default:
      return 'planned'
  }
}

function statusDisplayLabel(raw: string | null): string {
  if (!raw) return '未知'
  switch (normalizeBotItemStatus(raw)) {
    case 'needs_you':
      return '等你决策'
    case 'in_progress':
      return '进行中'
    case 'waiting':
      return '外部等待'
    case 'planned':
      return '待开始'
    case 'done':
      return '已结项'
    case 'cancelled':
      return '已取消'
  }
}

function formatChatHandle(chatId: string | null): string | null {
  if (!chatId) return null
  if (chatId.startsWith('orca_session_id:')) return chatId
  return `orca_session_id:${chatId}`
}

function parseBotItemObject(
  obj: Record<string, unknown>,
  fallbackBotId: string | null,
  fallbackBotName: string,
  now: number
): {
  item: BotItem
  fullDescription: string | null
  fullDoneMeans: string | null
  fullQuestion: string | null
  questionOptions: string[]
  fullWaitReason: string | null
  fullCloseNote: string | null
} | null {
  const uid = asString(obj.uid) ?? asString(obj.id)
  const title = asString(obj.title)
  if (!uid || !title) return null

  const owner = asRecord(obj.owner)
  const chat = asRecord(obj.chat)
  const chatId = asString(chat?.id)
  const chatKind = asString(chat?.kind)
  const chatTitle = asString(chat?.title)

  const rawLinks = Array.isArray(obj.links) ? obj.links : []
  const links: BotItemLinkSummary[] = []
  let dispatchCount = 0
  let activeDispatchCount = 0

  for (const rawLink of rawLinks) {
    const linkObj = asRecord(rawLink)
    if (!linkObj) continue
    const kind = asString(linkObj.kind) ?? 'link'
    const ref = asString(linkObj.ref) ?? ''
    const linkState = asString(linkObj.state)
    const linkTitle = asString(linkObj.title) ?? asString(linkObj.name)
    const linkAgent = asString(linkObj.agent)
    const reportObj = asRecord(linkObj.report)
    const prObj = asRecord(linkObj.pr)
    const prUrl =
      asString(prObj?.url) ??
      asString(prObj?.htmlUrl) ??
      asString(prObj?.html_url) ??
      (typeof linkObj.pr === 'string' ? asString(linkObj.pr) : null)
    const url = asString(linkObj.url) ?? (ref.startsWith('http://') || ref.startsWith('https://') ? ref : null)

    links.push({
      kind,
      ref,
      latest: asString(linkObj.latest),
      title: linkTitle ? truncateText(linkTitle, 100) : null,
      state: linkState,
      agent: linkAgent,
      host: asString(linkObj.host),
      startedAt: asNumber(linkObj.startedAt),
      settledAt: asNumber(linkObj.settledAt),
      reportSubject: extractTextSummary(reportObj?.subject, 160),
      reportBody: extractFullText(reportObj?.body),
      reason: extractTextSummary(linkObj.reason, 160),
      prUrl,
      url,
      active: typeof linkObj.active === 'boolean' ? linkObj.active : null,
      wakesAt: asNumber(linkObj.wakesAt)
    })

    if (kind === 'dispatch' || kind === 'worker') {
      dispatchCount += 1
      if (
        linkState === 'working' ||
        linkState === 'running' ||
        linkState === 'active' ||
        linkState === 'ready' ||
        linkState === 'queued'
      ) {
        activeDispatchCount += 1
      }
    }
  }

  const fullDescription = extractFullText(obj.description)
  const fullDoneMeans = extractFullText(obj.doneMeans)
  const fullQuestion = extractFullText(obj.question)
  const questionOptions = extractQuestionOptions(obj.question)
  const fullWaitReason = extractFullText(obj.wait)
  const fullCloseNote = extractFullText(obj.closeNote)

  const updatedAt =
    asNumber(obj.updatedAt) ?? asNumber(obj.lastActivityAt) ?? asNumber(obj.createdAt) ?? now

  const item: BotItem = {
    uid,
    number: asNumber(obj.number),
    botId: asString(owner?.botId) ?? fallbackBotId,
    botName: asString(owner?.name) ?? fallbackBotName,
    title: truncateText(title, 120),
    status: normalizeBotItemStatus(obj.status),
    description: fullDescription ? truncateText(fullDescription, 200) : null,
    doneMeans: fullDoneMeans ? truncateText(fullDoneMeans, 160) : null,
    question: fullQuestion ? truncateText(fullQuestion, 160) : null,
    questionOptions,
    waitReason: fullWaitReason ? truncateText(fullWaitReason, 120) : null,
    closeNote: fullCloseNote ? truncateText(fullCloseNote, 160) : null,
    chatId,
    chatKind,
    chatHandle: formatChatHandle(chatId),
    chatTitle,
    dispatchCount,
    activeDispatchCount,
    links,
    updatedAt,
    createdAt: asNumber(obj.createdAt),
    closedAt: asNumber(obj.closedAt)
  }

  return {
    item,
    fullDescription,
    fullDoneMeans,
    fullQuestion,
    questionOptions,
    fullWaitReason,
    fullCloseNote
  }
}

function parseBotItemEvents(rawEvents: unknown, fallbackBotName: string): TaskDetailEvent[] {
  if (!Array.isArray(rawEvents)) return []
  const events: TaskDetailEvent[] = []

  rawEvents.forEach((rawEv, idx) => {
    const ev = asRecord(rawEv)
    if (!ev) return
    const id = asString(ev.id) ?? `ev-${idx}`
    const kind = asString(ev.kind) ?? 'event'
    const actor = asRecord(ev.actor)
    const data = asRecord(ev.data)
    const at = asNumber(ev.at) ?? Date.now()

    const actorKind = asString(actor?.kind)
    let actorName = asString(actor?.name)
    if (!actorName) {
      if (actorKind === 'orca') actorName = 'Orca 系统'
      else if (actorKind === 'user' || actorKind === 'owner' || actorKind === 'human') actorName = '主人'
      else if (actorKind === 'bot') actorName = fallbackBotName
      else actorName = actorKind
    }

    let summary = ''
    let body: string | null = null
    let fromStatus: string | null = null
    let toStatus: string | null = null

    switch (kind) {
      case 'made':
        summary = '创建任务卡'
        body = extractFullText(data?.description) ?? extractFullText(data?.doneMeans)
        break
      case 'status': {
        fromStatus = asString(data?.from)
        toStatus = asString(data?.to)
        summary = `状态变更：${statusDisplayLabel(fromStatus)} → ${statusDisplayLabel(toStatus)}`
        body = extractFullText(data?.note) ?? extractFullText(data?.reason)
        break
      }
      case 'commented':
        summary = '进展备注'
        body = extractFullText(data?.text) ?? extractFullText(data?.body) ?? extractFullText(data?.comment)
        break
      case 'linked': {
        const rawLinks = Array.isArray(data?.links)
          ? data.links.filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
          : []
        summary = rawLinks.length > 0 ? `关联对象：${rawLinks.join('、')}` : '新增关联对象'
        break
      }
      case 'unlinked': {
        const rawLinks = Array.isArray(data?.links)
          ? data.links.filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
          : []
        summary = rawLinks.length > 0 ? `解除关联：${rawLinks.join('、')}` : '解除关联对象'
        break
      }
      case 'asked':
      case 'question':
        summary = '发起决策确认'
        body = extractFullText(data?.question) ?? extractFullText(data?.text)
        break
      case 'answered':
        summary = '收到决策回复'
        body = extractFullText(data?.answer) ?? extractFullText(data?.text)
        break
      case 'closed':
        summary = '任务结项'
        body = extractFullText(data?.closeNote) ?? extractFullText(data?.note) ?? extractFullText(data?.text)
        break
      case 'reopened':
        summary = '重新打开任务'
        body = extractFullText(data?.note) ?? extractFullText(data?.text)
        break
      case 'edited':
      case 'updated':
        summary = '更新任务信息'
        body = extractFullText(data?.note) ?? extractFullText(data?.text)
        break
      default:
        summary = `事件：${kind}`
        body = extractFullText(data?.text) ?? extractFullText(data?.note) ?? extractFullText(data?.message)
        break
    }

    events.push({
      id,
      kind,
      actorKind,
      actorName,
      summary,
      body,
      fromStatus,
      toStatus,
      at
    })
  })

  return events
}

export function parseBotItemShowResult(
  result: Record<string, unknown>,
  fallbackBotName = 'Bot',
  now = Date.now()
): BotItemShowDetail | null {
  const rawItem = asRecord(result.item) ?? (asString(result.uid) ? result : null)
  if (!rawItem) return null
  const parsed = parseBotItemObject(rawItem, null, fallbackBotName, now)
  if (!parsed) return null
  const events = parseBotItemEvents(result.events, parsed.item.botName)
  return {
    ...parsed,
    events
  }
}

function parseBotWorkListResult(
  result: Record<string, unknown>,
  fallbackBotName: string
): BotWorkEntry[] {
  const botName = asString(result.botName) ?? fallbackBotName
  const rawItems = Array.isArray(result.items) ? result.items : []
  const works: BotWorkEntry[] = []

  for (const raw of rawItems) {
    const obj = asRecord(raw)
    if (!obj) continue
    const dispatchId = asString(obj.dispatchId)
    if (!dispatchId) continue
    const sourceObj = asRecord(obj.source)
    works.push({
      id: asString(obj.id) ?? dispatchId,
      botName,
      dispatchId,
      title: asString(obj.title),
      agent: asString(obj.agent),
      state: asString(obj.state),
      workspace: asString(obj.workspace),
      server: asString(obj.server),
      startedAt: asNumber(obj.startedAt),
      sourceTitle: asString(sourceObj?.title)
    })
  }

  return works
}

export function parseRepoListResult(
  result: Record<string, unknown>,
  hostInfo: { id: string; name: string; isRemote: boolean }
): CliRepoEntry[] {
  const rawRepos = Array.isArray(result.repos) ? result.repos : []
  const repos: CliRepoEntry[] = []
  const seen = new Set<string>()

  for (const raw of rawRepos) {
    const obj = asRecord(raw)
    if (!obj) continue
    if (obj.hidden === true) continue

    const path = asString(obj.path) ?? ''
    const displayName =
      asString(obj.displayName) ??
      asString(obj.name) ??
      (path ? basenameFromPath(path) : null)
    const repoId = asString(obj.id) ?? (path || displayName)
    if (!repoId || !displayName) continue

    const dedupKey = `${hostInfo.id}:${repoId}`
    if (seen.has(dedupKey)) continue
    seen.add(dedupKey)

    const rawKind = asString(obj.kind)?.toLowerCase()
    const kind: 'git' | 'folder' = rawKind === 'folder' ? 'folder' : 'git'

    repos.push({
      repoId,
      displayName,
      path,
      kind,
      hostId: hostInfo.id,
      hostLabel: hostInfo.name,
      isRemote: hostInfo.isRemote
    })
  }

  return repos
}

export function parseWorktreePsResult(
  result: Record<string, unknown>,
  hostInfo: { id: string; name: string; isRemote: boolean },
  now: number
): CliAgentEntry[] {
  const worktrees = Array.isArray(result.worktrees) ? result.worktrees : []
  const entries: CliAgentEntry[] = []

  for (const rawWt of worktrees) {
    if (!rawWt || typeof rawWt !== 'object' || Array.isArray(rawWt)) continue
    const wt = rawWt as Record<string, unknown>
    if (wt.isArchived === true) continue

    const worktreeId = asString(wt.worktreeId)
    const repoId = asString(wt.repoId)
    const wtPath = asString(wt.path)
    const repoName =
      asString(wt.repo) ??
      asString(wt.bot) ??
      (wtPath ? basenameFromPath(wtPath) : null) ??
      '未分组项目'
    const workspaceName =
      asString(wt.displayName) ??
      (wtPath ? basenameFromPath(wtPath) : null) ??
      repoName
    const workspaceKind: 'worktree' | 'folder' =
      wt.workspaceKind === 'folder-workspace' ? 'folder' : 'worktree'
    const branch = normalizeBranchName(asString(wt.branch))
    const botName = asString(wt.bot)
    const wtUnread = wt.unread === true
    const wtLastActivityAt = asNumber(wt.lastActivityAt)

    const agents = Array.isArray(wt.agents) ? wt.agents : []
    agents.forEach((rawAgent, index) => {
      if (!rawAgent || typeof rawAgent !== 'object' || Array.isArray(rawAgent)) return
      const agentObj = rawAgent as Record<string, unknown>
      const mainAgent = asRecord(agentObj.mainAgent)
      const activity = asRecord(agentObj.activity)

      const rawState = asString(agentObj.state) ?? asString(mainAgent?.state) ?? 'done'
      const state = mapRawAgentState(rawState)
      const outcome = parseOutcome(mainAgent?.outcome)

      const paneKey = asString(agentObj.paneKey)
      const address = asString(agentObj.address)
      const orcaSessionId =
        asString(agentObj.orcaSessionId) ??
        asString(agentObj.sessionId) ??
        (address?.startsWith('orca_session_id:') ? address.slice('orca_session_id:'.length) : null)
      const terminalId =
        asString(agentObj.terminalId) ??
        (address?.startsWith('term_') ? address : null)
      const terminalHandle = terminalHandleOf(address, terminalId)

      const agentType = asString(agentObj.agentType) ?? asString(agentObj.agent)
      const taskTitle = asString(agentObj.taskTitle)
      const displayName = asString(agentObj.displayName)
      const conversationName = asString(agentObj.conversationName)
      const activityTitle = asString(activity?.title)

      const prompt = agentObj.lastAsked ?? agentObj.prompt
      const reply = agentObj.lastSaid ?? agentObj.lastAssistantMessage
      const lastAsked = extractTextSummary(prompt, 140)
      const lastSaid = extractTextSummary(reply, 160)

      const usableConversationName =
        conversationName && conversationName !== botName ? conversationName : null
      const title =
        taskTitle ||
        usableConversationName ||
        displayName ||
        activityTitle ||
        (lastAsked ? truncateText(lastAsked, 64) : null) ||
        conversationName ||
        `${workspaceName} 会话`

      const startedAt =
        asNumber(agentObj.stateStartedAt) ?? asNumber(mainAgent?.stateStartedAt) ?? wtLastActivityAt
      const activityAt =
        asNumber(agentObj.updatedAt) ??
        asNumber(activity?.sortAt) ??
        startedAt ??
        wtLastActivityAt
      const updatedAt = activityAt ?? now

      const unread = Boolean(
        activity?.unread === true ||
          agentObj.unread === true ||
          (wtUnread && agents.length === 1)
      )

      const toolName = asString(agentObj.toolName)
      const plan = asRecord(agentObj.progress) ?? agentObj
      const nativeProgress = parseProgressFromToolCall({
        tool: 'update_plan', phase: 'after', now: updatedAt,
        input: { plan: (plan.plan ?? plan.todos ?? plan.steps ?? null) as JsonValue }
      }) ?? (toolName ? parseProgressFromToolCall({
        tool: toolName, phase: 'after', now: updatedAt, input: agentObj.toolInput as JsonValue
      }) : null)
      const toolInputSummary = toolName ? extractToolInputSummary(agentObj.toolInput) : null

      const keyPart = orcaSessionId ?? terminalId ?? paneKey ?? `${worktreeId ?? workspaceName}:${index}`
      const key = `cli:${hostInfo.id}:${keyPart}`

      const alternateTitles = Array.from(
        new Set(
          [taskTitle, displayName, activityTitle, conversationName, title].filter(
            (t): t is string => Boolean(t && t.trim())
          )
        )
      )

      entries.push({
        key,
        hostId: hostInfo.id,
        hostName: hostInfo.name,
        isRemote: hostInfo.isRemote,
        worktreeId,
        repoId,
        repoName,
        workspaceName,
        workspaceKind,
        path: wtPath,
        branch,
        botName,
        conversationName,
        botHome: wt.botHome === true,
        paneKey,
        terminalId,
        terminalHandle,
        sessionId: orcaSessionId,
        agent: agentType,
        title,
        taskTitle,
        alternateTitles,
        state,
        outcome,
        startedAt,
        updatedAt,
        unread,
        syntheticTime: activityAt === null,
        nativeProgress: nativeProgress ?? undefined,
        questionHash: lastAsked ? digest(extractTextSummary(prompt, 8192) ?? lastAsked) : undefined,
        replyHash: lastSaid ? digest(extractTextSummary(reply, 8192) ?? lastSaid) : undefined,
        lastAsked,
        lastSaid,
        toolName,
        toolInputSummary
      })
    })
  }

  return entries
}

function parseBotItemsResult(result: Record<string, unknown>, fallbackBotName: string, now: number): BotItem[] {
  const botId = asString(result.botId)
  const botName = asString(result.botName) ?? fallbackBotName
  const rawItems = Array.isArray(result.items) ? result.items : []
  const items: BotItem[] = []

  for (const raw of rawItems) {
    const obj = asRecord(raw)
    if (!obj) continue
    const parsed = parseBotItemObject(obj, botId, botName, now)
    if (parsed) {
      items.push(parsed.item)
    }
  }

  return items
}

function summarizeCliError(res: CliExecResult, parsed: ParsedEnvelope | null): string {
  if (res.timedOut) return '连接超时'
  if (res.notFound) return '未找到 orca CLI'
  if (parsed && !parsed.ok) {
    if (parsed.errorCode === 'remote_runtime_unavailable') return '远端离线或不可达'
    if (parsed.errorCode === 'terminal_handle_stale') return '对应对话句柄已失效，请刷新后重试'
    if (parsed.errorCode === 'not_found') return '未找到目标条目'
    return truncateText(parsed.errorMessage ?? '远端不可达', 80)
  }
  if (res.stderr.trim()) return truncateText(res.stderr.trim(), 80)
  return '远端离线或不可达'
}

export function createOrcaCliCollector(options: OrcaCliCollectorOptions = {}): OrcaCliCollector {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  const executor = options.executor ?? defaultCliExecutor
  const localLimit = options.localWorktreeLimit ?? 30
  const remoteLimit = options.remoteWorktreeLimit ?? 20
  const closedBotItemLimit = options.closedBotItemLimit ?? 5

  const resolveBin = (): string =>
    options.bin ?? resolveOrcaCliBinary(options.env, options.existsSync)

  const runJson = async (
    bin: string,
    args: readonly string[],
    customTimeoutMs?: number
  ): Promise<{ raw: CliExecResult; parsed: ParsedEnvelope | null }> => {
    const raw = await executor(bin, args, { timeoutMs: customTimeoutMs ?? timeoutMs })
    const parsed = parseOrcaJsonEnvelope(raw.stdout)
    return { raw, parsed }
  }

  const localCommand = async (args: string[]) => {
    const { raw, parsed } = await runJson(resolveBin(), [...args, '--environment', 'local', '--json'])
    if (!parsed?.ok || !parsed.result || raw.exitCode !== 0 || raw.timedOut || raw.notFound) {
      throw new Error(raw.timedOut ? 'timeout' : parsed?.errorCode ?? 'cli_error')
    }
    return parsed.result
  }

  return {
    readJournal,
    async readRecent(hostId, session, signal) {
      signal.throwIfAborted()
      const raw = await executor(resolveBin(), [
        'agent', 'read', 'orca_session_id:' + session, '--limit', '10', '--environment', hostId, '--json'
      ], { timeoutMs: 5000, signal })
      const parsed = parseOrcaJsonEnvelope(raw.stdout)
      const data = parsed?.result
      if (!parsed?.ok || raw.exitCode !== 0 || raw.timedOut || !data ||
          normalizeSessionId(asString(data.orcaSessionId)) !== session || !Array.isArray(data.entries)) {
        throw Error('history unavailable')
      }
      return data.entries.slice(-10)
    },
    navigateDesktop: target => navigateDesktop(target, localCommand, async () => {
      // The monitor is cached. Re-check the issuing host and the exact title/ID pair
      // before clicking anything, even if the sidebar still shows an offline project.
      const local = target.hostId === 'local'
      const { raw, parsed } = await runJson(resolveBin(), [
        'worktree', 'ps', '--environment', target.hostId, '--limit', String(local ? localLimit : remoteLimit), '--json'
      ])
      if (!parsed?.ok || !parsed.result || raw.exitCode !== 0 || raw.timedOut) return false
      const rows = parseWorktreePsResult(parsed.result, {
        id: target.hostId, name: target.hostName, isRemote: !local
      }, Date.now()).filter(row => row.repoName === target.project && row.workspaceName === target.workspace)
      if (!rows.length || rows.some(row => row.worktreeId !== target.workspaceKey)) return false
      const chat = target.chat
      if (!chat) return true
      const matches = rows.filter(row => row.conversationName === chat.title)
      return matches.length === 1 && normalizeSessionId(matches[0].sessionId) === chat.session
    }),
    async resolveSession(session) {
      // agents.list can report a provider UUID. Orca 1.4.315 gives its canonical
      // address only in the typed agent_provider_id response. Fail closed on
      // format changes. The destination list must still confirm membership.
      const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
      if (!uuid.test(session)) return null
      const { parsed } = await runJson(resolveBin(), ['agent', 'show', session, '--environment', 'local', '--json'])
      if (parsed?.errorCode !== 'agent_provider_id') return null
      const message = parsed.errorMessage ?? ''
      if (!message.startsWith(session + ' ')) return null
      const address = /Address it as orca_session_id:([a-f0-9-]+)\.$/i.exec(message)?.[1]
      return address && uuid.test(address) ? address.toLowerCase() : null
    },
    async openBotChat(bot, session, reopen) {
      const args = ['--bot', bot]
      const result = await localCommand(['bot', 'chats', ...args, '--all'])
      if (asString(result.bot)?.toLowerCase() !== bot.toLowerCase() || !Array.isArray(result.chats)) return 'missing'
      const matches = result.chats.filter(row =>
        normalizeSessionId(asString(asRecord(row)?.id)) === session)
      if (matches.length !== 1) return 'missing'
      const chat = asRecord(matches[0])
      const id = asString(chat?.id)
      if (!id || !/^[a-zA-Z0-9][\w:.-]*$/.test(id)) return 'missing'
      if (chat?.closed !== false && !reopen) return 'closed'
      const opened = await localCommand(['bot', 'chats', 'open', id, ...args, '--focus'])
      return opened.focused === true && normalizeSessionId(asString(opened.sessionId)) === session &&
        (opened.chatId == null || opened.chatId === id) &&
        (opened.bot == null || asString(opened.bot)?.toLowerCase() === bot.toLowerCase())
        ? 'focused' : 'unconfirmed'
    },
    async collect(): Promise<CliCollectResult> {
      const collectedAt = Date.now()
      const bin = resolveBin()

      // Phase 1: fetch paired environments, local worktrees, local repos, and bot list concurrently
      const [envCall, localPsCall, localRepoCall, botListCall] = await Promise.all([
        runJson(bin, ['environment', 'list', '--json']),
        runJson(bin, ['worktree', 'ps', '--limit', String(localLimit), '--json']),
        runJson(bin, ['repo', 'list', '--json']),
        runJson(bin, ['bot', 'list', '--json'])
      ])

      const allNotFound =
        envCall.raw.notFound &&
        localPsCall.raw.notFound &&
        localRepoCall.raw.notFound &&
        botListCall.raw.notFound
      const allFailedWithoutJson =
        !envCall.parsed?.ok &&
        !localPsCall.parsed?.ok &&
        !localRepoCall.parsed?.ok &&
        !botListCall.parsed?.ok

      if (allNotFound || allFailedWithoutJson) {
        const reason = allNotFound
          ? '未检测到 orca CLI 可执行文件，已自动降级为纯本机 Host API 模式'
          : `orca CLI 暂不可用（${summarizeCliError(localPsCall.raw, localPsCall.parsed)}），已降级为纯本机 Host API 模式`
        return {
          available: false,
          degradedReason: reason,
          collectedAt,
          hosts: [
            {
              id: 'local',
              name: '本机',
              isLocal: true,
              reachable: true,
              error: null,
              agentCount: 0,
              workingCount: 0,
              projectCount: 0
            }
          ],
          repos: [],
          agents: [],
          botItems: [],
          botWorks: []
        }
      }

      const agents: CliAgentEntry[] = []
      const repos: CliRepoEntry[] = []
      const hosts: HostStatus[] = []

      // Local repo list & worktree ps results
      const localHostInfo = { id: 'local', name: '本机', isRemote: false }
      const localRepos =
        localRepoCall.parsed?.ok && localRepoCall.parsed.result
          ? parseRepoListResult(localRepoCall.parsed.result, localHostInfo)
          : []
      repos.push(...localRepos)

      if (localPsCall.parsed?.ok && localPsCall.parsed.result) {
        const localAgents = parseWorktreePsResult(
          localPsCall.parsed.result,
          localHostInfo,
          collectedAt
        )
        agents.push(...localAgents)
        hosts.push({
          id: 'local',
          name: '本机',
          isLocal: true,
          reachable: true,
          error: null,
          agentCount: localAgents.length,
          workingCount: localAgents.filter((a) => a.state === 'working').length,
          projectCount: localRepos.length
        })
      } else {
        hosts.push({
          id: 'local',
          name: '本机',
          isLocal: true,
          reachable: true,
          error: null,
          agentCount: 0,
          workingCount: 0,
          projectCount: localRepos.length
        })
      }

      // Extract paired remote environments
      const remoteEnvs: { id: string; name: string; pairedId: string | null }[] = []
      if (envCall.parsed?.ok && envCall.parsed.result) {
        const rawEnvs = Array.isArray(envCall.parsed.result.environments)
          ? envCall.parsed.result.environments
          : []
        for (const rawEnv of rawEnvs) {
          if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) continue
          const obj = rawEnv as Record<string, unknown>
          const name = asString(obj.name)
          const pairedId = asString(obj.id)
          const id = pairedId ?? name
          if (id && name && name !== 'local') {
            remoteEnvs.push({ id, name, pairedId })
          }
        }
      }

      // Extract bots
      const bots: { id: string | null; name: string }[] = []
      if (botListCall.parsed?.ok && botListCall.parsed.result) {
        const rawBots = Array.isArray(botListCall.parsed.result.bots)
          ? botListCall.parsed.result.bots
          : []
        for (const rawBot of rawBots) {
          if (!rawBot || typeof rawBot !== 'object' || Array.isArray(rawBot)) continue
          const obj = rawBot as Record<string, unknown>
          const name = asString(obj.name)
          if (name) {
            bots.push({ id: asString(obj.id), name })
          }
        }
      }

      // Phase 2: fetch all remote environments (worktree ps + repo list concurrently) & all bots' items + work lists with independent fault isolation
      const remotePromises = remoteEnvs.map(async (env) => {
        const hostInfo = { id: env.id, name: env.name, isRemote: true }
        const [psRes, repoRes] = await Promise.all([
          runJson(bin, [
            'worktree',
            'ps',
            '--environment',
            env.name,
            '--limit',
            String(remoteLimit),
            '--json'
          ]),
          runJson(bin, ['repo', 'list', '--environment', env.name, '--json'])
        ])

        const psOk = Boolean(psRes.parsed?.ok && psRes.parsed.result)
        const repoOk = Boolean(repoRes.parsed?.ok && repoRes.parsed.result)

        if (psOk || repoOk) {
          const remoteAgents = psOk
            ? parseWorktreePsResult(psRes.parsed!.result!, hostInfo, collectedAt)
            : []
          // Old CLI versions may return a display name alone. That is enough
          // for the list, but must never authorize a journal connection.
          if (env.pairedId && !remoteEnvs.some(other => other !== env &&
              (other.name === env.name || other.id === env.id))) {
            for (const agent of remoteAgents) agent.pairedEnvironmentId = env.pairedId
          }
          const remoteRepos = repoOk
            ? parseRepoListResult(repoRes.parsed!.result!, hostInfo)
            : []
          return {
            host: {
              id: env.id,
              name: env.name,
              isLocal: false,
              reachable: true,
              error: null,
              agentCount: remoteAgents.length,
              workingCount: remoteAgents.filter((a) => a.state === 'working').length,
              projectCount: remoteRepos.length
            } satisfies HostStatus,
            agents: remoteAgents,
            repos: remoteRepos
          }
        }
        return {
          host: {
            id: env.id,
            name: env.name,
            isLocal: false,
            reachable: false,
            error: summarizeCliError(psRes.raw, psRes.parsed),
            agentCount: 0,
            workingCount: 0,
            projectCount: 0
          } satisfies HostStatus,
          agents: [] as CliAgentEntry[],
          repos: [] as CliRepoEntry[]
        }
      })

      const botPromises = bots.map(async (bot) => {
        const [openRes, closedRes, workRes] = await Promise.all([
          runJson(bin, ['bot', 'item', 'list', '--bot', bot.name, '--json']),
          closedBotItemLimit > 0
            ? runJson(bin, [
                'bot',
                'item',
                'list',
                '--bot',
                bot.name,
                '--status',
                'done,canceled',
                '--limit',
                String(closedBotItemLimit),
                '--json'
              ])
            : Promise.resolve({ raw: { stdout: '', stderr: '', exitCode: 0 }, parsed: null }),
          runJson(bin, ['bot', 'work', 'list', '--bot', bot.name, '--json'])
        ])

        const byUid = new Map<string, BotItem>()
        if (closedRes.parsed?.ok && closedRes.parsed.result) {
          for (const item of parseBotItemsResult(closedRes.parsed.result, bot.name, collectedAt)) {
            byUid.set(item.uid, item)
          }
        }
        if (openRes.parsed?.ok && openRes.parsed.result) {
          for (const item of parseBotItemsResult(openRes.parsed.result, bot.name, collectedAt)) {
            byUid.set(item.uid, item)
          }
        }

        const works =
          workRes.parsed?.ok && workRes.parsed.result
            ? parseBotWorkListResult(workRes.parsed.result, bot.name)
            : []

        return {
          items: Array.from(byUid.values()),
          works
        }
      })

      const [remoteResults, botResults] = await Promise.all([
        Promise.all(remotePromises),
        Promise.all(botPromises)
      ])

      for (const remote of remoteResults) {
        hosts.push(remote.host)
        agents.push(...remote.agents)
        repos.push(...remote.repos)
      }

      const botItemsMap = new Map<string, BotItem>()
      const botWorks: BotWorkEntry[] = []
      for (const res of botResults) {
        for (const item of res.items) {
          botItemsMap.set(item.uid, item)
        }
        botWorks.push(...res.works)
      }
      const botItems = Array.from(botItemsMap.values()).sort(compareBotItems)

      return {
        available: true,
        degradedReason: null,
        collectedAt,
        hosts,
        repos,
        agents,
        botItems,
        botWorks
      }
    },

    async showBotItem(
      id: string | number,
      callOptions?: { timeoutMs?: number }
    ): Promise<BotItemShowResult> {
      const bin = resolveBin()
      const res = await runJson(bin, ['bot', 'item', 'show', String(id), '--json'], callOptions?.timeoutMs)
      if (!res.parsed?.ok || !res.parsed.result) {
        return {
          ok: false,
          error: summarizeCliError(res.raw, res.parsed)
        }
      }
      const detail = parseBotItemShowResult(res.parsed.result, 'Bot', Date.now())
      if (!detail) {
        return {
          ok: false,
          error: '任务详情数据格式异常'
        }
      }
      return {
        ok: true,
        detail
      }
    },

    async switchTerminal(params: {
      terminalHandle: string
      environment?: string | null
    }): Promise<SwitchTerminalResult> {
      const handle = terminalHandleOf(params.terminalHandle)
      if (!handle) {
        return { ok: false, errorCode: 'invalid_argument', errorMessage: '没有可切换的终端' }
      }
      const bin = resolveBin()
      const args = ['terminal', 'switch']
      if (params.environment && params.environment !== 'local') {
        args.push('--environment', params.environment)
      }
      args.push('--terminal', handle, '--json')

      const res = await runJson(bin, args)
      if (res.parsed?.ok && res.raw.exitCode === 0 && !res.raw.timedOut && !res.raw.notFound) {
        const focus = asRecord(res.parsed.result?.focus)
        return focus?.navigated === true && (focus.handle == null || focus.handle === handle)
          ? { ok: true }
          : { ok: false, errorCode: 'not_navigated', errorMessage: '窗口未确认切换终端' }
      }
      return {
        ok: false,
        errorCode: res.raw.timedOut ? 'timeout' : res.parsed?.errorCode,
        errorMessage: summarizeCliError(res.raw, res.parsed)
      }
    }
  }
}

let testCollectorOverride: OrcaCliCollector | null | undefined = undefined

/**
 * Dependency-injection hook for tests (and deterministic checks) so unit tests never invoke real CLI or network.
 */
export function setOrcaCliCollectorOverride(collector: OrcaCliCollector | null | undefined): void {
  testCollectorOverride = collector
}

export function getActiveOrcaCliCollector(): OrcaCliCollector {
  if (testCollectorOverride) return testCollectorOverride
  return createOrcaCliCollector()
}
