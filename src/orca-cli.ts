import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type {
  AgentOutcome,
  AgentState,
  BotItem,
  BotItemLinkSummary,
  BotItemStatus,
  HostStatus
} from './protocol'
import {
  basenameFromPath,
  compareBotItems,
  mapRawAgentState,
  normalizeBranchName,
  redactText,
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
  options: { timeoutMs: number }
) => Promise<CliExecResult>

export interface CliAgentEntry {
  key: string
  hostId: string
  hostName: string
  isRemote: boolean
  worktreeId: string | null
  repoName: string
  workspaceName: string
  workspaceKind: 'worktree' | 'folder'
  path: string | null
  branch: string | null
  botName: string | null
  paneKey: string | null
  terminalId: string | null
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
  lastAsked: string | null
  lastSaid: string | null
  toolName: string | null
  toolInputSummary: string | null
}

export interface CliCollectResult {
  available: boolean
  degradedReason: string | null
  collectedAt: number
  hosts: HostStatus[]
  agents: CliAgentEntry[]
  botItems: BotItem[]
}

export interface OrcaCliCollector {
  collect(): Promise<CliCollectResult>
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

function extractTextSummary(val: unknown, maxLen: number): string | null {
  if (typeof val === 'string') {
    const cleaned = truncateText(redactText(val), maxLen)
    return cleaned.length > 0 ? cleaned : null
  }
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>
    for (const key of ['text', 'question', 'prompt', 'summary', 'reason', 'message', 'label', 'title']) {
      const str = asString(obj[key])
      if (str) return truncateText(redactText(str), maxLen)
    }
  }
  return null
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

function normalizeBotItemStatus(raw: unknown): BotItemStatus {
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

function parseWorktreePsResult(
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
      const mainAgent =
        agentObj.mainAgent && typeof agentObj.mainAgent === 'object' && !Array.isArray(agentObj.mainAgent)
          ? (agentObj.mainAgent as Record<string, unknown>)
          : null
      const activity =
        agentObj.activity && typeof agentObj.activity === 'object' && !Array.isArray(agentObj.activity)
          ? (agentObj.activity as Record<string, unknown>)
          : null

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

      const agentType = asString(agentObj.agentType) ?? asString(agentObj.agent)
      const taskTitle = asString(agentObj.taskTitle)
      const displayName = asString(agentObj.displayName)
      const conversationName = asString(agentObj.conversationName)
      const activityTitle = asString(activity?.title)

      const lastAsked = extractTextSummary(agentObj.lastAsked ?? agentObj.prompt, 140)
      const lastSaid = extractTextSummary(
        agentObj.lastSaid ?? agentObj.lastAssistantMessage,
        160
      )

      const title =
        taskTitle ||
        displayName ||
        activityTitle ||
        (conversationName && conversationName !== botName ? conversationName : null) ||
        (lastAsked ? truncateText(lastAsked, 64) : null) ||
        conversationName ||
        `${workspaceName} 会话`

      const startedAt =
        asNumber(agentObj.stateStartedAt) ?? asNumber(mainAgent?.stateStartedAt) ?? wtLastActivityAt
      const updatedAt =
        asNumber(agentObj.updatedAt) ??
        asNumber(activity?.sortAt) ??
        startedAt ??
        wtLastActivityAt ??
        now

      const unread = Boolean(
        activity?.unread === true ||
          agentObj.unread === true ||
          (wtUnread && agents.length === 1)
      )

      const toolName = asString(agentObj.toolName)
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
        repoName,
        workspaceName,
        workspaceKind,
        path: wtPath,
        branch,
        botName,
        paneKey,
        terminalId,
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
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const obj = raw as Record<string, unknown>
    const uid = asString(obj.uid) ?? asString(obj.id)
    const title = asString(obj.title)
    if (!uid || !title) continue

    const owner =
      obj.owner && typeof obj.owner === 'object' && !Array.isArray(obj.owner)
        ? (obj.owner as Record<string, unknown>)
        : null
    const chat =
      obj.chat && typeof obj.chat === 'object' && !Array.isArray(obj.chat)
        ? (obj.chat as Record<string, unknown>)
        : null

    const rawLinks = Array.isArray(obj.links) ? obj.links : []
    const links: BotItemLinkSummary[] = []
    let dispatchCount = 0
    let activeDispatchCount = 0

    for (const rawLink of rawLinks) {
      if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) continue
      const linkObj = rawLink as Record<string, unknown>
      const kind = asString(linkObj.kind) ?? 'link'
      const ref = asString(linkObj.ref) ?? ''
      const linkState = asString(linkObj.state)
      const linkTitle = asString(linkObj.title) ?? asString(linkObj.name)
      const linkAgent = asString(linkObj.agent)
      links.push({
        kind,
        ref,
        title: linkTitle ? truncateText(linkTitle, 80) : null,
        state: linkState,
        agent: linkAgent
      })
      if (kind === 'dispatch' || kind === 'worker') {
        dispatchCount += 1
        if (
          linkState === 'working' ||
          linkState === 'running' ||
          linkState === 'active' ||
          linkState === 'queued'
        ) {
          activeDispatchCount += 1
        }
      }
    }

    const updatedAt =
      asNumber(obj.updatedAt) ?? asNumber(obj.lastActivityAt) ?? asNumber(obj.createdAt) ?? now

    items.push({
      uid,
      number: asNumber(obj.number),
      botId: asString(owner?.botId) ?? botId,
      botName: asString(owner?.name) ?? botName,
      title: truncateText(title, 120),
      status: normalizeBotItemStatus(obj.status),
      doneMeans: extractTextSummary(obj.doneMeans, 160),
      question: extractTextSummary(obj.question, 160),
      waitReason: extractTextSummary(obj.wait, 120),
      chatTitle: asString(chat?.title),
      dispatchCount,
      activeDispatchCount,
      links,
      updatedAt,
      createdAt: asNumber(obj.createdAt),
      closedAt: asNumber(obj.closedAt)
    })
  }

  return items
}

function summarizeCliError(res: CliExecResult, parsed: ParsedEnvelope | null): string {
  if (res.timedOut) return '连接超时'
  if (res.notFound) return '未找到 orca CLI'
  if (parsed && !parsed.ok) {
    if (parsed.errorCode === 'remote_runtime_unavailable') return '远端离线或不可达'
    return truncateText(parsed.errorMessage ?? '远端不可达', 60)
  }
  if (res.stderr.trim()) return truncateText(res.stderr.trim(), 60)
  return '远端离线或不可达'
}

export function createOrcaCliCollector(options: OrcaCliCollectorOptions = {}): OrcaCliCollector {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS
  const executor = options.executor ?? defaultCliExecutor
  const localLimit = options.localWorktreeLimit ?? 30
  const remoteLimit = options.remoteWorktreeLimit ?? 20
  const closedBotItemLimit = options.closedBotItemLimit ?? 5

  const runJson = async (
    bin: string,
    args: readonly string[]
  ): Promise<{ raw: CliExecResult; parsed: ParsedEnvelope | null }> => {
    const raw = await executor(bin, args, { timeoutMs })
    const parsed = parseOrcaJsonEnvelope(raw.stdout)
    return { raw, parsed }
  }

  return {
    async collect(): Promise<CliCollectResult> {
      const collectedAt = Date.now()
      const bin = options.bin ?? resolveOrcaCliBinary(options.env, options.existsSync)

      // Phase 1: fetch paired environments, local worktrees, and bot list concurrently
      const [envCall, localPsCall, botListCall] = await Promise.all([
        runJson(bin, ['environment', 'list', '--json']),
        runJson(bin, ['worktree', 'ps', '--limit', String(localLimit), '--json']),
        runJson(bin, ['bot', 'list', '--json'])
      ])

      const allNotFound =
        envCall.raw.notFound && localPsCall.raw.notFound && botListCall.raw.notFound
      const allFailedWithoutJson =
        !envCall.parsed?.ok && !localPsCall.parsed?.ok && !botListCall.parsed?.ok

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
              workingCount: 0
            }
          ],
          agents: [],
          botItems: []
        }
      }

      const agents: CliAgentEntry[] = []
      const hosts: HostStatus[] = []

      // Local worktree ps results
      if (localPsCall.parsed?.ok && localPsCall.parsed.result) {
        const localAgents = parseWorktreePsResult(
          localPsCall.parsed.result,
          { id: 'local', name: '本机', isRemote: false },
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
          workingCount: localAgents.filter((a) => a.state === 'working').length
        })
      } else {
        hosts.push({
          id: 'local',
          name: '本机',
          isLocal: true,
          reachable: true,
          error: null,
          agentCount: 0,
          workingCount: 0
        })
      }

      // Extract paired remote environments
      const remoteEnvs: { id: string; name: string }[] = []
      if (envCall.parsed?.ok && envCall.parsed.result) {
        const rawEnvs = Array.isArray(envCall.parsed.result.environments)
          ? envCall.parsed.result.environments
          : []
        for (const rawEnv of rawEnvs) {
          if (!rawEnv || typeof rawEnv !== 'object' || Array.isArray(rawEnv)) continue
          const obj = rawEnv as Record<string, unknown>
          const name = asString(obj.name)
          const id = asString(obj.id) ?? name
          if (id && name && name !== 'local') {
            remoteEnvs.push({ id, name })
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

      // Phase 2: fetch all remote environments & all bots' items concurrently with independent fault isolation
      const remotePromises = remoteEnvs.map(async (env) => {
        const res = await runJson(bin, [
          'worktree',
          'ps',
          '--environment',
          env.name,
          '--limit',
          String(remoteLimit),
          '--json'
        ])
        if (res.parsed?.ok && res.parsed.result) {
          const remoteAgents = parseWorktreePsResult(
            res.parsed.result,
            { id: env.id, name: env.name, isRemote: true },
            collectedAt
          )
          return {
            host: {
              id: env.id,
              name: env.name,
              isLocal: false,
              reachable: true,
              error: null,
              agentCount: remoteAgents.length,
              workingCount: remoteAgents.filter((a) => a.state === 'working').length
            } satisfies HostStatus,
            agents: remoteAgents
          }
        }
        return {
          host: {
            id: env.id,
            name: env.name,
            isLocal: false,
            reachable: false,
            error: summarizeCliError(res.raw, res.parsed),
            agentCount: 0,
            workingCount: 0
          } satisfies HostStatus,
          agents: [] as CliAgentEntry[]
        }
      })

      const botPromises = bots.map(async (bot) => {
        // Fetch all open items first, plus a small window of recently closed items
        const [openRes, closedRes] = await Promise.all([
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
            : Promise.resolve({ raw: { stdout: '', stderr: '', exitCode: 0 }, parsed: null })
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
        return Array.from(byUid.values())
      })

      const [remoteResults, botResults] = await Promise.all([
        Promise.all(remotePromises),
        Promise.all(botPromises)
      ])

      for (const remote of remoteResults) {
        hosts.push(remote.host)
        agents.push(...remote.agents)
      }

      const botItemsMap = new Map<string, BotItem>()
      for (const list of botResults) {
        for (const item of list) {
          botItemsMap.set(item.uid, item)
        }
      }
      const botItems = Array.from(botItemsMap.values()).sort(compareBotItems)

      return {
        available: true,
        degradedReason: null,
        collectedAt,
        hosts,
        agents,
        botItems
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
