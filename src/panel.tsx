import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Code,
  Collapsible,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  Input,
  Link,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Skeleton,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  type PanelContext,
  type Tone
} from 'orca'
import { computeBotItemProgress, formatToolBreakdown } from './progress-parser'
import type {
  AgentState,
  AgentTaskItem,
  AutomationItem,
  BotItem,
  BotItemLinkSummary,
  BotItemProgress,
  BotItemStatus,
  HostProject,
  HostStatus,
  LinkedAgentInfo,
  MonitorCounts,
  MonitorSnapshot,
  StepStatus,
  TaskDetailEvent,
  TaskDetailPayload,
  ToolActivityItem
} from './protocol'
import { formatDurationMs, formatTokens, joinUniqueMetaParts, shortenPath } from './utils'

export type MonitorTab = 'monitoring' | 'tasks' | 'agents' | 'tools' | 'history'

export interface SelectedTaskRef {
  botName: string
  number: number | null
  uid: string
}

type FeedbackState = {
  tone: Tone
  message: string
} | null

const VALID_TABS = new Set<MonitorTab>(['monitoring', 'tasks', 'agents', 'tools', 'history'])

const snapshotAtom = atom<MonitorSnapshot | null>('monitor.snapshot', null)
const loadingAtom = atom<boolean>('monitor.loading', true)
const errorAtom = atom<string | null>('monitor.error', null)
const activeTabAtom = atom<MonitorTab>('monitor.tab', 'monitoring', {
  persist: 'plugin',
  version: 2,
  migrate: (stored) =>
    typeof stored === 'string' && VALID_TABS.has(stored as MonitorTab)
      ? (stored as MonitorTab)
      : 'monitoring'
})
const selectedTaskRefAtom = atom<SelectedTaskRef | null>('monitor.selectedTask', null, {
  persist: 'plugin',
  version: 1,
  migrate: (stored) => {
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      const obj = stored as Record<string, unknown>
      if (typeof obj.botName === 'string' && typeof obj.uid === 'string') {
        return {
          botName: obj.botName,
          number: typeof obj.number === 'number' ? obj.number : null,
          uid: obj.uid
        }
      }
    }
    return null
  }
})
const taskDetailAtom = atom<TaskDetailPayload | null>('monitor.taskDetail', null)
const taskDetailLoadingAtom = atom<boolean>('monitor.taskDetailLoading', false)
const taskDetailErrorAtom = atom<string | null>('monitor.taskDetailError', null)

const searchQueryAtom = atom<string>('monitor.query', '')
const hostFilterAtom = atom<string>('monitor.hostFilter', '__all__')
const projectFilterAtom = atom<string>('monitor.projectFilter', '__all__')
const botFilterAtom = atom<string>('monitor.botFilter', '__all__')
const groupByProjectAtom = atom<boolean>('monitor.groupByProject', true, { persist: 'plugin' })
const feedbackAtom = atom<FeedbackState>('monitor.feedback', null)
const busyActionIdAtom = atom<string | null>('monitor.busyActionId', null)

function agentStateLabel(state: AgentState): string {
  switch (state) {
    case 'blocked':
      return '待审批'
    case 'waiting':
      return '等你回复'
    case 'working':
      return '运行中'
    case 'idle':
      return '空闲待命'
    case 'history':
      return '历史会话'
  }
}

function agentStateTone(state: AgentState): Tone {
  switch (state) {
    case 'blocked':
      return 'danger'
    case 'waiting':
      return 'warning'
    case 'working':
      return 'accent'
    case 'idle':
    case 'history':
      return 'neutral'
  }
}

function botStatusLabel(status: BotItemStatus): string {
  switch (status) {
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

function botStatusTone(status: BotItemStatus): Tone {
  switch (status) {
    case 'needs_you':
      return 'danger'
    case 'in_progress':
      return 'accent'
    case 'waiting':
      return 'warning'
    case 'planned':
      return 'neutral'
    case 'done':
      return 'success'
    case 'cancelled':
      return 'neutral'
  }
}

function dispatchStateLabel(state: string | null | undefined): string {
  const s = (state ?? '').trim().toLowerCase()
  switch (s) {
    case 'working':
    case 'running':
    case 'active':
    case 'ready':
      return '运行中'
    case 'completed':
    case 'done':
    case 'succeeded':
      return '已完成'
    case 'stopped':
    case 'cancelled':
    case 'canceled':
      return '已停止'
    case 'failed':
    case 'error':
      return '失败'
    case 'queued':
    case 'pending':
      return '排队中'
    default:
      return state || '未知'
  }
}

function dispatchStateTone(state: string | null | undefined): Tone {
  const s = (state ?? '').trim().toLowerCase()
  switch (s) {
    case 'working':
    case 'running':
    case 'active':
    case 'ready':
      return 'accent'
    case 'completed':
    case 'done':
    case 'succeeded':
      return 'success'
    case 'failed':
    case 'error':
      return 'danger'
    default:
      return 'neutral'
  }
}

function eventKindLabel(kind: string): string {
  switch (kind) {
    case 'made':
      return '创建'
    case 'status':
      return '状态'
    case 'commented':
      return '进展'
    case 'linked':
      return '关联'
    case 'unlinked':
      return '解绑'
    case 'asked':
    case 'question':
      return '提问'
    case 'answered':
      return '答复'
    case 'closed':
      return '结项'
    case 'reopened':
      return '重开'
    case 'edited':
    case 'updated':
      return '编辑'
    default:
      return kind
  }
}

function eventKindTone(kind: string): Tone {
  switch (kind) {
    case 'commented':
      return 'accent'
    case 'status':
      return 'warning'
    case 'asked':
    case 'question':
      return 'danger'
    case 'closed':
    case 'answered':
      return 'success'
    default:
      return 'neutral'
  }
}

function stepStatusIcon(status: StepStatus): string {
  switch (status) {
    case 'completed':
      return '✅'
    case 'in_progress':
      return '🔄'
    case 'pending':
      return '⏳'
    case 'skipped':
      return '⏭️'
    case 'failed':
      return '⛔'
  }
}

function toolStatusLabel(status: ToolActivityItem['status']): string {
  switch (status) {
    case 'running':
      return '进行中'
    case 'completed':
      return '已完成'
    case 'error':
      return '异常'
  }
}

function toolStatusTone(status: ToolActivityItem['status']): Tone {
  switch (status) {
    case 'running':
      return 'accent'
    case 'completed':
      return 'success'
    case 'error':
      return 'danger'
  }
}

function isAttentionState(state: AgentState): boolean {
  return state === 'blocked' || state === 'waiting'
}

function resolveBotProgress(item: BotItem): BotItemProgress {
  return (
    item.progress ??
    computeBotItemProgress({
      status: item.status,
      waitReason: item.waitReason,
      links: item.links,
      updatedAt: item.updatedAt
    })
  )
}

function resolveBotChatHandle(item: BotItem): string | null {
  if (item.chatHandle) return item.chatHandle
  if (item.chatId) {
    return item.chatId.startsWith('orca_session_id:')
      ? item.chatId
      : `orca_session_id:${item.chatId}`
  }
  return null
}

function isHttpUrl(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && /^https?:\/\//i.test(raw.trim())
}

async function loadSnapshot(forceRefresh: boolean, signal?: AbortSignal): Promise<void> {
  set(loadingAtom, true)
  set(errorAtom, null)
  try {
    const next = await plugin.request('monitor.getSnapshot', { forceRefresh }, { signal })
    if (signal?.aborted) return
    set(snapshotAtom, next)
    set(loadingAtom, false)
  } catch (err: unknown) {
    if (signal?.aborted) return
    set(loadingAtom, false)
    set(errorAtom, err instanceof Error ? err.message : '加载全局任务状态失败')
  }
}

async function loadTaskDetail(
  ref: SelectedTaskRef,
  forceRefresh: boolean,
  signal?: AbortSignal
): Promise<void> {
  set(taskDetailLoadingAtom, true)
  set(taskDetailErrorAtom, null)
  try {
    const detail = await plugin.request(
      'monitor.getTaskDetail',
      {
        botName: ref.botName,
        number: ref.number,
        uid: ref.uid,
        forceRefresh
      },
      { signal }
    )
    if (signal?.aborted) return
    // Ensure user did not already navigate away
    const currentRef = read(selectedTaskRefAtom)
    if (!currentRef || currentRef.uid !== ref.uid) return
    set(taskDetailAtom, detail)
    set(taskDetailLoadingAtom, false)
    if (!detail.ok && detail.error) {
      set(taskDetailErrorAtom, detail.error)
    } else if (detail.error) {
      set(taskDetailErrorAtom, `实时刷新失败，当前展示缓存数据：${detail.error}`)
    }
  } catch (err: unknown) {
    if (signal?.aborted) return
    set(taskDetailLoadingAtom, false)
    set(taskDetailErrorAtom, err instanceof Error ? err.message : '加载任务详情失败')
  }
}

function openTaskDetail(item: BotItem): void {
  const ref: SelectedTaskRef = {
    botName: item.botName,
    number: item.number,
    uid: item.uid
  }
  set(feedbackAtom, null)
  set(taskDetailErrorAtom, null)
  set(selectedTaskRefAtom, ref)
  // Seed detail view immediately with list-card item so there is zero blank flash
  set(taskDetailAtom, {
    ok: true,
    fromCache: true,
    fetchedAt: item.updatedAt,
    item,
    fullDescription: item.description ?? null,
    fullDoneMeans: item.doneMeans ?? null,
    fullQuestion: item.question ?? null,
    questionOptions: item.questionOptions ?? [],
    fullWaitReason: item.waitReason ?? null,
    fullCloseNote: item.closeNote ?? null,
    events: [],
    linkedAgents: [],
    recentTools: []
  })
  void loadTaskDetail(ref, false)
}

function closeTaskDetail(): void {
  set(selectedTaskRefAtom, null)
  set(taskDetailAtom, null)
  set(taskDetailLoadingAtom, false)
  set(taskDetailErrorAtom, null)
  set(feedbackAtom, null)
}

async function focusTask(task: {
  id: string
  workspaceId: string | null
  terminalId: string | null
  terminalHandle?: string | null
  sessionId?: string | null
  hostId?: string | null
  hostName?: string | null
  workspaceName?: string | null
  isRemote?: boolean
  preferWorkspace?: boolean
}): Promise<void> {
  set(busyActionIdAtom, task.id)
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('monitor.focusTask', {
      workspaceId: task.workspaceId,
      terminalId: task.terminalId,
      terminalHandle: task.terminalHandle ?? null,
      sessionId: task.sessionId ?? null,
      hostId: task.hostId ?? null,
      hostName: task.hostName ?? null,
      workspaceName: task.workspaceName ?? null,
      isRemote: Boolean(task.isRemote),
      preferWorkspace: Boolean(task.preferWorkspace)
    })
    set(feedbackAtom, {
      tone: res.ok ? 'success' : 'warning',
      message: res.message ?? (res.ok ? '已跳转到对应对话' : '未能跳转')
    })
  } catch (err: unknown) {
    set(feedbackAtom, {
      tone: 'danger',
      message: err instanceof Error ? `跳转失败：${err.message}` : '跳转失败'
    })
  } finally {
    set(busyActionIdAtom, null)
  }
}

async function resumeSession(task: AgentTaskItem): Promise<void> {
  if (!task.workspaceId || !task.sessionId || !task.agent) return
  set(busyActionIdAtom, task.id)
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('monitor.resumeSession', {
      workspaceId: task.workspaceId,
      agent: task.agent,
      sessionId: task.sessionId
    })
    set(feedbackAtom, {
      tone: res.ok ? 'success' : 'warning',
      message: res.message ?? (res.ok ? '已恢复会话' : '未能恢复会话')
    })
  } catch (err: unknown) {
    set(feedbackAtom, {
      tone: 'danger',
      message: err instanceof Error ? `恢复会话失败：${err.message}` : '恢复会话失败'
    })
  } finally {
    set(busyActionIdAtom, null)
  }
}

async function clearToolActivities(): Promise<void> {
  try {
    const next = await plugin.request('monitor.clearToolActivities')
    set(snapshotAtom, next)
    set(feedbackAtom, { tone: 'neutral', message: '已清空工具调用动态' })
  } catch (err: unknown) {
    set(feedbackAtom, {
      tone: 'danger',
      message: err instanceof Error ? `清空失败：${err.message}` : '清空动态失败'
    })
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('monitor.snapshot', (next) => {
      if (ctx.signal.aborted) return
      set(snapshotAtom, next)
      set(loadingAtom, false)
      set(errorAtom, null)

      // Keep open task detail view in sync with live progress & status updates from snapshots
      const currentRef = read(selectedTaskRefAtom)
      const currentDetail = read(taskDetailAtom)
      if (currentRef && currentDetail) {
        const updatedItem = next.botItems.find(
          (b) =>
            b.uid === currentRef.uid ||
            (currentRef.number !== null &&
              b.number === currentRef.number &&
              b.botName === currentRef.botName)
        )
        if (updatedItem) {
          set(taskDetailAtom, {
            ...currentDetail,
            item: {
              ...currentDetail.item,
              ...updatedItem,
              progress: updatedItem.progress ?? currentDetail.item.progress
            }
          })
        }
      }
    })
  )
  void loadSnapshot(false, ctx.signal)
  const initialSelected = read(selectedTaskRefAtom)
  if (initialSelected) {
    void loadTaskDetail(initialSelected, false, ctx.signal)
  }
}

function matchesSearch(haystack: (string | null | undefined)[], query: string): boolean {
  if (!query) return true
  const needle = query.toLowerCase()
  return haystack.some((part) => typeof part === 'string' && part.toLowerCase().includes(needle))
}

function StatTile(props: {
  label: string
  value: number
  tone?: Tone
  highlight?: boolean
}) {
  return (
    <Box
      padding="xs"
      radius="sm"
      border={props.highlight ? (props.tone ?? 'warning') : true}
      background={props.highlight ? (props.tone ?? 'warning') : 'card'}
      gap="none"
    >
      <Text muted size="xs">
        {props.label}
      </Text>
      <Text weight="semibold" size="md" tone={props.tone}>
        {props.value}
      </Text>
    </Box>
  )
}

function BotItemCard(props: { item: BotItem; keyPrefix: string; busyId: string | null }) {
  const { item, keyPrefix, busyId } = props
  const isNeedsYou = item.status === 'needs_you'
  const isWaiting = item.status === 'waiting'
  const progress = resolveBotProgress(item)
  const chatHandle = resolveBotChatHandle(item)
  const chatActionId = `bot-chat:${item.uid}`
  const wsActionId = `bot-ws:${item.uid}`
  const hasWorkspaceTarget = Boolean(item.workspaceId || item.workspaceIsRemote)
  const workspaceDisplay = item.workspaceName || item.workspacePath || item.botName

  const metaParts: string[] = []
  if (item.workspaceName) {
    metaParts.push(
      item.workspaceIsRemote && item.workspaceHostName
        ? `工作区：${item.workspaceHostName}/${item.workspaceName}`
        : `工作区：${item.workspaceName}`
    )
  }
  if (item.dispatchCount > 0) {
    metaParts.push(
      item.activeDispatchCount > 0
        ? `关联执行 ${item.dispatchCount}（${item.activeDispatchCount} 运行中）`
        : `关联执行 ${item.dispatchCount}`
    )
  }
  if (item.chatTitle) {
    metaParts.push(`对话：${item.chatTitle}`)
  }
  const metaText = joinUniqueMetaParts(metaParts)

  return (
    <Box
      key={`${keyPrefix}:${item.uid}`}
      padding="sm"
      radius="md"
      border={isNeedsYou ? 'danger' : isWaiting ? 'warning' : true}
      background={isNeedsYou ? 'warning' : 'card'}
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={botStatusTone(item.status)}>{botStatusLabel(item.status)}</Badge>
          <Badge tone="neutral">{item.botName}</Badge>
          {item.number !== null ? <Badge tone="neutral">#{item.number}</Badge> : null}
        </Row>
        <RelativeTime at={item.updatedAt} format="short" muted />
      </Row>

      <Text weight="semibold">{item.title}</Text>

      {/* Progress bar & one-line step/phase summary */}
      {progress.mode === 'cancelled' ? (
        <Box padding="xs" radius="sm" background="muted" gap="none">
          <Text muted size="xs">
            已取消 · 该任务已停止推进
          </Text>
        </Box>
      ) : (
        <Stack gap="none">
          <Progress
            label={progress.label}
            value={progress.percent !== null ? progress.percent : undefined}
          />
          <Row justify="between" align="center" gap="xs" wrap>
            <Text
              size="xs"
              tone={progress.mode === 'steps' ? 'accent' : undefined}
              muted={progress.mode !== 'steps'}
              truncate
            >
              {progress.summary}
            </Text>
            <Badge tone="neutral">{progress.sourceLabel}</Badge>
          </Row>
        </Stack>
      )}

      {item.question ? (
        <Box padding="xs" radius="sm" border="warning" background="warning" gap="none">
          <Text size="xs" weight="semibold" tone="warning">
            {`未决问题：${item.question}`}
          </Text>
        </Box>
      ) : null}

      {item.waitReason ? (
        <Text size="xs" tone="warning">
          {`等待原因：${item.waitReason}`}
        </Text>
      ) : null}

      {item.doneMeans ? (
        <Text muted size="xs" truncate>
          {`验收标准：${item.doneMeans}`}
        </Text>
      ) : null}

      {metaText ? (
        <Text muted size="xs" truncate>
          {metaText}
        </Text>
      ) : null}

      <Row gap="xs" align="center" wrap>
        <Button
          key={`${keyPrefix}:${item.uid}:detail`}
          size="xs"
          variant="outline"
          tone="accent"
          icon="next"
          tooltip="打开该任务的独立详情页，查看完整代办清单、关联执行与进展时间线"
          onPress={() => openTaskDetail(item)}
        >
          查看详情
        </Button>

        {hasWorkspaceTarget ? (
          <Button
            key={`${keyPrefix}:${item.uid}:workspace`}
            size="xs"
            variant="outline"
            icon={item.workspaceIsRemote ? 'cloud' : 'folder'}
            disabled={busyId === wsActionId}
            tooltip={
              item.workspaceIsRemote
                ? `查看远端主机「${item.workspaceHostName ?? '远端'}」上的工作区「${workspaceDisplay}」`
                : `打开工作区「${workspaceDisplay}」`
            }
            onPress={() =>
              void focusTask({
                id: wsActionId,
                workspaceId: item.workspaceId ?? null,
                terminalId: null,
                terminalHandle: item.workspaceTerminalHandle ?? null,
                hostId: item.workspaceHostId ?? null,
                hostName: item.workspaceHostName ?? null,
                workspaceName: workspaceDisplay,
                isRemote: Boolean(item.workspaceIsRemote),
                preferWorkspace: true
              })
            }
          >
            打开工作区
          </Button>
        ) : null}

        {chatHandle ? (
          <Button
            key={`${keyPrefix}:${item.uid}:chat`}
            size="xs"
            variant="ghost"
            icon="open-external"
            disabled={busyId === chatActionId}
            tooltip={`直接跳转到任务所属对话${item.chatTitle ? `「${item.chatTitle}」` : ''}`}
            onPress={() =>
              void focusTask({
                id: chatActionId,
                workspaceId: null,
                terminalId: null,
                terminalHandle: chatHandle,
                sessionId: item.chatId ?? null,
                workspaceName: item.chatTitle ?? item.botName,
                isRemote: false
              })
            }
          >
            跳转对话
          </Button>
        ) : null}
      </Row>
    </Box>
  )
}

function AgentTaskCard(props: { task: AgentTaskItem; busyId: string | null }) {
  const { task, busyId } = props
  const attention = isAttentionState(task.state)
  const isBusy = busyId === task.id

  const metaText = joinUniqueMetaParts([
    task.projectName,
    task.workspaceName,
    task.branch,
    task.pathShort
  ])

  const tokenText = formatTokens(task.totalTokens)
  const extraMeta: string[] = []
  if (task.messageCount !== null && task.messageCount > 0) {
    extraMeta.push(`${task.messageCount} 条消息`)
  }
  if (tokenText) extraMeta.push(tokenText)

  const breakdownText = formatToolBreakdown(task.toolBreakdown)
  const progress = task.progress
  const hasChatHandle = Boolean(task.terminalHandle || task.terminalId || task.sessionId)

  const focusButtonLabel = task.isRemote
    ? hasChatHandle
      ? `跳转对话 · ${task.hostName}`
      : `远端 · ${task.hostName}`
    : hasChatHandle
      ? '跳转对话'
      : '打开工作区'

  const focusButtonTooltip = task.isRemote
    ? hasChatHandle
      ? `切换到远端主机「${task.hostName}」上的对话「${task.title}」`
      : `查看远端主机「${task.hostName}」上的 ${task.workspaceName}`
    : hasChatHandle
      ? `跳转到「${task.title}」对应对话${task.terminalTitle ? ` (${task.terminalTitle})` : ''}`
      : `该条目暂无具体对话句柄，将切换到工作区 ${task.workspaceName}`

  return (
    <Box
      key={task.id}
      padding="sm"
      radius="md"
      border={
        attention
          ? task.state === 'blocked'
            ? 'danger'
            : 'warning'
          : task.stalled
            ? 'warning'
            : task.state === 'working'
              ? 'accent'
              : true
      }
      background={attention ? 'warning' : 'card'}
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={task.isRemote ? 'accent' : 'neutral'}>{task.hostName}</Badge>
          <Badge tone={agentStateTone(task.state)}>{agentStateLabel(task.state)}</Badge>
          {task.agent ? <Badge tone="neutral">{task.agent}</Badge> : null}
          {task.botName && task.botName !== task.workspaceName ? (
            <Badge tone="neutral">Bot:{task.botName}</Badge>
          ) : null}
          {task.unread ? <Badge tone="warning">未读</Badge> : null}
          {task.focused ? <Badge tone="accent">当前焦点</Badge> : null}
          {task.stalled ? <Badge tone="warning">静默较久，建议查看</Badge> : null}
        </Row>
        <RelativeTime at={task.updatedAt} format="short" muted />
      </Row>

      <Text weight="semibold" truncate>
        {task.title}
      </Text>

      {metaText ? (
        <Text muted size="xs" truncate>
          {metaText}
        </Text>
      ) : null}

      {/* Structured step progress bar (update_plan / TodoWrite / TaskCreate+TaskUpdate / update_steps) */}
      {progress ? (
        <Stack gap="xs">
          <Progress
            label={`已完成 ${progress.completedCount}/${progress.totalCount} 步 (${progress.percent}%)`}
            value={progress.percent}
          />
          {progress.currentStepTitle ? (
            <Text size="xs" weight="medium" tone="accent" truncate>
              {`当前步骤：${progress.currentStepTitle}`}
            </Text>
          ) : null}
          <Collapsible
            key={`${task.id}:steps`}
            title={`查看步骤清单 (${progress.completedCount}/${progress.totalCount})`}
          >
            <Stack gap="none">
              {progress.steps.map((step, idx) => (
                <Text
                  key={`${task.id}:step:${step.id ?? idx}`}
                  size="xs"
                  tone={
                    step.status === 'in_progress'
                      ? 'accent'
                      : step.status === 'failed'
                        ? 'danger'
                        : undefined
                  }
                  muted={step.status === 'completed' || step.status === 'skipped'}
                >
                  {`${stepStatusIcon(step.status)} ${step.title}`}
                </Text>
              ))}
            </Stack>
          </Collapsible>
        </Stack>
      ) : task.state === 'working' ? (
        /* Indeterminate running progress bar + tool count breakdown */
        <Stack gap="none">
          <Progress
            label={
              task.toolBreakdown && task.toolBreakdown.total > 0
                ? `执行中 · 已调用 ${task.toolBreakdown.total} 次工具`
                : '执行中 · 正在思考与调用'
            }
          />
          {breakdownText ? (
            <Text muted size="xs">
              {`本轮工具：${breakdownText}`}
            </Text>
          ) : null}
        </Stack>
      ) : null}

      {/* Active duration & silence/stall timer */}
      {task.state === 'working' && task.startedAt !== null ? (
        <Row gap="sm" wrap>
          <Text muted size="xs">
            已运行 <RelativeTime at={task.startedAt} format="duration" muted />
          </Text>
          {task.stalled && task.lastEventAt !== null ? (
            <Text tone="warning" size="xs">
              已静默 <RelativeTime at={task.lastEventAt} format="duration" tone="warning" />
            </Text>
          ) : null}
        </Row>
      ) : null}

      {task.state === 'idle' ? (
        <Text muted size="xs">
          回合结束 · 空闲待命，等待下一轮指令
        </Text>
      ) : null}

      {extraMeta.length > 0 ? (
        <Text muted size="xs">
          {extraMeta.join(' · ')}
        </Text>
      ) : null}

      {task.latestTool ? (
        <Box padding="xs" radius="sm" background="muted" gap="xs">
          <Row gap="xs" align="center" justify="between" wrap>
            <Row gap="xs" align="center" wrap>
              <Badge tone={toolStatusTone(task.latestTool.status)}>
                {task.latestTool.status === 'running' ? '正在调用' : '最近工具'}
              </Badge>
              <Code>{task.latestTool.tool}</Code>
            </Row>
            {task.latestTool.durationMs !== null ? (
              <Text muted size="xs">
                {formatDurationMs(task.latestTool.durationMs)}
              </Text>
            ) : (
              <RelativeTime at={task.latestTool.startedAt} format="duration" muted />
            )}
          </Row>
          <Text muted size="xs" truncate>
            {task.latestTool.inputSummary}
          </Text>
        </Box>
      ) : null}

      {task.lastAsked || task.lastSaid ? (
        <Box padding="xs" radius="sm" background="muted" gap="none">
          {task.lastAsked ? (
            <Text muted size="xs" truncate>
              {`最近提问：${task.lastAsked}`}
            </Text>
          ) : null}
          {task.lastSaid ? (
            <Text size="xs" truncate>
              {`最新回复：${task.lastSaid}`}
            </Text>
          ) : null}
        </Box>
      ) : null}

      <Row gap="xs" align="center" wrap>
        <Button
          key={`${task.id}:focus`}
          size="xs"
          variant={attention ? 'solid' : 'outline'}
          tone={attention ? 'warning' : hasChatHandle ? 'accent' : 'neutral'}
          icon={task.isRemote ? 'cloud' : task.terminalId ? 'terminal' : 'open-external'}
          disabled={!task.canFocus || isBusy}
          tooltip={focusButtonTooltip}
          onPress={() => void focusTask(task)}
        >
          {focusButtonLabel}
        </Button>

        {task.canResume && task.workspaceId && task.sessionId && task.agent ? (
          <Button
            key={`${task.id}:resume`}
            size="xs"
            variant="outline"
            tone="accent"
            icon="play"
            disabled={isBusy}
            tooltip={`在 ${task.workspaceName} 恢复该 ${task.agent} 会话`}
            onPress={() => void resumeSession(task)}
          >
            恢复会话
          </Button>
        ) : null}
      </Row>
    </Box>
  )
}

function DispatchLinkCard(props: { link: BotItemLinkSummary; index: number }) {
  const { link, index } = props
  const isStopped =
    link.state?.toLowerCase() === 'stopped' ||
    link.state?.toLowerCase() === 'cancelled' ||
    link.state?.toLowerCase() === 'canceled'

  return (
    <Box
      key={`dispatch:${link.ref || index}`}
      padding="sm"
      radius="md"
      border={link.state === 'working' ? 'accent' : true}
      background="card"
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={dispatchStateTone(link.state)}>
            {isStopped ? '已停止重试' : dispatchStateLabel(link.state)}
          </Badge>
          {link.agent ? <Badge tone="neutral">{link.agent}</Badge> : null}
          {link.host ? <Badge tone="neutral">{link.host}</Badge> : null}
          {link.ref ? <Code>{link.ref}</Code> : null}
        </Row>
        {link.settledAt ? (
          <Text muted size="xs">
            结束于 <RelativeTime at={link.settledAt} format="short" muted />
          </Text>
        ) : link.startedAt ? (
          <Text muted size="xs">
            启动于 <RelativeTime at={link.startedAt} format="short" muted />
          </Text>
        ) : null}
      </Row>

      {link.title ? (
        <Text weight="medium" size="sm">
          {link.title}
        </Text>
      ) : null}

      {link.reason ? (
        <Text size="xs" tone="warning">
          {`原因：${link.reason}`}
        </Text>
      ) : null}

      {link.reportSubject ? (
        <Box padding="xs" radius="sm" background="muted" gap="xs">
          <Text size="xs" weight="semibold">
            {`汇报摘要：${link.reportSubject}`}
          </Text>
          {link.reportBody ? (
            <Collapsible key={`dispatch-report:${link.ref || index}`} title="查看完整汇报内容">
              <Text size="xs">{link.reportBody}</Text>
            </Collapsible>
          ) : null}
        </Box>
      ) : link.reportBody ? (
        <Collapsible key={`dispatch-report:${link.ref || index}`} title="查看完整汇报内容">
          <Text size="xs">{link.reportBody}</Text>
        </Collapsible>
      ) : null}

      {isHttpUrl(link.prUrl) ? (
        <Link href={link.prUrl}>查看关联 PR</Link>
      ) : null}
    </Box>
  )
}

function LinkedAgentRow(props: { agent: LinkedAgentInfo; busyId: string | null }) {
  const { agent, busyId } = props
  const hasHandle = Boolean(agent.terminalHandle || agent.terminalId || agent.sessionId)
  const actionId = `detail-agent:${agent.id}`

  return (
    <Box
      key={actionId}
      padding="sm"
      radius="md"
      border={agent.state === 'working' ? 'accent' : true}
      background="card"
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={agent.isRemote ? 'accent' : 'neutral'}>{agent.hostName}</Badge>
          <Badge tone={agentStateTone(agent.state)}>{agentStateLabel(agent.state)}</Badge>
          {agent.agent ? <Badge tone="neutral">{agent.agent}</Badge> : null}
        </Row>
        <RelativeTime at={agent.updatedAt} format="short" muted />
      </Row>

      <Text weight="semibold" size="sm">
        {agent.title}
      </Text>

      <Text muted size="xs">
        {`工作区：${agent.workspaceName}`}
      </Text>

      {agent.latestTool ? (
        <Box padding="xs" radius="sm" background="muted" gap="none">
          <Row gap="xs" align="center" wrap>
            <Badge tone={toolStatusTone(agent.latestTool.status)}>
              {agent.latestTool.status === 'running' ? '正在调用' : '最近工具'}
            </Badge>
            <Code>{agent.latestTool.tool}</Code>
          </Row>
          <Text muted size="xs" truncate>
            {agent.latestTool.inputSummary}
          </Text>
        </Box>
      ) : null}

      <Row gap="xs" wrap>
        <Button
          key={`${actionId}:focus`}
          size="xs"
          variant="outline"
          tone="accent"
          icon={agent.isRemote ? 'cloud' : agent.terminalId ? 'terminal' : 'open-external'}
          disabled={!agent.canFocus || busyId === actionId}
          onPress={() =>
            void focusTask({
              id: actionId,
              workspaceId: agent.workspaceId,
              terminalId: agent.terminalId,
              terminalHandle: agent.terminalHandle,
              sessionId: agent.sessionId,
              hostId: agent.hostId,
              hostName: agent.hostName,
              workspaceName: agent.workspaceName,
              isRemote: agent.isRemote
            })
          }
        >
          {agent.isRemote
            ? hasHandle
              ? `跳转对话 · ${agent.hostName}`
              : `远端 · ${agent.hostName}`
            : hasHandle
              ? '跳转对话'
              : '打开工作区'}
        </Button>
      </Row>
    </Box>
  )
}

function TimelineEventCard(props: { event: TaskDetailEvent }) {
  const { event } = props
  return (
    <Box key={`event:${event.id}`} padding="sm" radius="md" border background="card" gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={eventKindTone(event.kind)}>{eventKindLabel(event.kind)}</Badge>
          {event.actorName ? <Badge tone="neutral">{event.actorName}</Badge> : null}
        </Row>
        <RelativeTime at={event.at} format="short" muted />
      </Row>
      <Text size="xs" weight="semibold">
        {event.summary}
      </Text>
      {event.body ? <Text size="xs">{event.body}</Text> : null}
    </Box>
  )
}

function TaskDetailView(props: {
  selectedRef: SelectedTaskRef
  detail: TaskDetailPayload | null
  loading: boolean
  error: string | null
  feedback: FeedbackState
  busyId: string | null
}) {
  const { selectedRef, detail, loading, error, feedback, busyId } = props

  if (loading && !detail) {
    return (
      <Stack gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Button key="detail:back" size="xs" variant="outline" onPress={closeTaskDetail}>
            ← 返回总览
          </Button>
          <IconButton icon="refresh" label="刷新任务详情" size="xs" variant="ghost" disabled />
        </Row>
        <Skeleton shape="block" label="正在加载任务详情与进度清单" />
        <Skeleton shape="text" lines={4} label="正在加载时间线" />
      </Stack>
    )
  }

  const item = detail?.item
  if (!detail || !item) {
    return (
      <Stack gap="sm">
        <Row justify="between" align="center" gap="xs">
          <Button key="detail:back" size="xs" variant="outline" onPress={closeTaskDetail}>
            ← 返回总览
          </Button>
          <Button
            key="detail:refresh"
            size="xs"
            variant="outline"
            icon="refresh"
            onPress={() => void loadTaskDetail(selectedRef, true)}
          >
            重试
          </Button>
        </Row>
        <EmptyState
          icon="file-text"
          title="未能加载任务详情"
          description={error ?? '请尝试返回总览并刷新数据。'}
        />
      </Stack>
    )
  }

  const progress = resolveBotProgress(item)
  const chatHandle = resolveBotChatHandle(item)
  const chatActionId = `detail-chat:${item.uid}`
  const wsActionId = `detail-ws:${item.uid}`
  const hasWorkspaceTarget = Boolean(item.workspaceId || item.workspaceIsRemote)
  const workspaceDisplay = item.workspaceName || item.workspacePath || item.botName

  const dispatchLinks = item.links.filter((l) => l.kind === 'dispatch' || l.kind === 'worker')
  const otherLinks = item.links.filter((l) => l.kind !== 'dispatch' && l.kind !== 'worker')

  return (
    <Stack gap="sm">
      {/* 1. Top Navigation Bar */}
      <Row justify="between" align="center" gap="xs" wrap>
        <Button
          key="detail:back"
          size="xs"
          variant="outline"
          tooltip="返回任务总览列表"
          onPress={closeTaskDetail}
        >
          ← 返回总览
        </Button>
        <Button
          key="detail:refresh"
          size="xs"
          variant="outline"
          icon="refresh"
          disabled={loading}
          onPress={() => void loadTaskDetail(selectedRef, true)}
        >
          {loading ? '刷新中' : '刷新'}
        </Button>
      </Row>

      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={botStatusTone(item.status)}>{botStatusLabel(item.status)}</Badge>
          <Badge tone="neutral">{item.botName}</Badge>
          {item.number !== null ? <Badge tone="neutral">#{item.number}</Badge> : null}
        </Row>
        <Text muted size="xs">
          更新于 <RelativeTime at={item.updatedAt} format="short" muted />
        </Text>
      </Row>

      {feedback ? (
        <Callout tone={feedback.tone} icon="info">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{feedback.message}</Text>
            <IconButton
              icon="close"
              label="关闭提示"
              size="xs"
              variant="ghost"
              onPress={() => set(feedbackAtom, null)}
            />
          </Row>
        </Callout>
      ) : null}

      {error ? (
        <Callout tone="warning" icon="warning" title="任务详情拉取提示">
          <Text size="xs">{error}</Text>
        </Callout>
      ) : null}

      {/* 2. Title & Progress Overview Card */}
      <Box padding="sm" radius="md" border="accent" background="card" gap="sm">
        <Heading level={2}>{item.title}</Heading>

        <Row justify="between" align="center" gap="xs" wrap>
          <Text muted size="xs">
            {joinUniqueMetaParts([
              item.chatTitle ? `来源对话：${item.chatTitle}` : `所属 Bot：${item.botName}`,
              item.workspaceName
                ? item.workspaceIsRemote && item.workspaceHostName
                  ? `工作区：${item.workspaceHostName}/${item.workspaceName}`
                  : `工作区：${item.workspaceName}`
                : null
            ])}
          </Text>
          <Row gap="xs" align="center" wrap>
            {hasWorkspaceTarget ? (
              <Button
                key="detail:open-workspace"
                size="xs"
                variant="outline"
                icon={item.workspaceIsRemote ? 'cloud' : 'folder'}
                disabled={busyId === wsActionId}
                tooltip={
                  item.workspaceIsRemote
                    ? `查看远端主机「${item.workspaceHostName ?? '远端'}」上的工作区「${workspaceDisplay}」`
                    : `打开工作区「${workspaceDisplay}」`
                }
                onPress={() =>
                  void focusTask({
                    id: wsActionId,
                    workspaceId: item.workspaceId ?? null,
                    terminalId: null,
                    terminalHandle: item.workspaceTerminalHandle ?? null,
                    hostId: item.workspaceHostId ?? null,
                    hostName: item.workspaceHostName ?? null,
                    workspaceName: workspaceDisplay,
                    isRemote: Boolean(item.workspaceIsRemote),
                    preferWorkspace: true
                  })
                }
              >
                打开工作区
              </Button>
            ) : null}
            {chatHandle ? (
              <Button
                key="detail:jump-chat"
                size="xs"
                variant="outline"
                tone="accent"
                icon="open-external"
                disabled={busyId === chatActionId}
                tooltip={`跳转到来源对话${item.chatTitle ? `「${item.chatTitle}」` : ''}`}
                onPress={() =>
                  void focusTask({
                    id: chatActionId,
                    workspaceId: null,
                    terminalId: null,
                    terminalHandle: chatHandle,
                    sessionId: item.chatId ?? null,
                    workspaceName: item.chatTitle ?? item.botName,
                    isRemote: false
                  })
                }
              >
                跳转对话
              </Button>
            ) : null}
          </Row>
        </Row>

        {progress.mode === 'cancelled' ? (
          <Callout tone="neutral" icon="info" title="任务已取消">
            <Text size="xs">{progress.summary}</Text>
          </Callout>
        ) : (
          <Stack gap="xs">
            <Progress
              label={progress.label}
              value={progress.percent !== null ? progress.percent : undefined}
            />
            <Row justify="between" align="center" gap="xs" wrap>
              <Text size="xs" weight="medium" tone={progress.mode === 'steps' ? 'accent' : undefined}>
                {progress.summary}
              </Text>
              <Badge tone={progress.source === 'agent-todo' ? 'accent' : 'neutral'}>
                {progress.sourceLabel}
              </Badge>
            </Row>
          </Stack>
        )}

        <Separator />

        {/* Steps / Todos Section */}
        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs">
            <Text weight="semibold" size="sm">
              代办项清单
            </Text>
            {progress.steps.length > 0 ? (
              <Badge tone="accent">
                {`${progress.completedCount}/${progress.totalCount}`}
              </Badge>
            ) : (
              <Badge tone="neutral">暂无显式步骤</Badge>
            )}
          </Row>

          {progress.steps.length > 0 ? (
            <Stack gap="xs">
              {progress.steps.map((step, idx) => (
                <Box
                  key={`detail-step:${step.id ?? idx}`}
                  padding="xs"
                  radius="sm"
                  border={step.status === 'in_progress' ? 'accent' : false}
                  background={step.status === 'in_progress' ? 'muted' : 'none'}
                  gap="none"
                >
                  <Text
                    size="xs"
                    weight={step.status === 'in_progress' ? 'semibold' : 'regular'}
                    tone={
                      step.status === 'in_progress'
                        ? 'accent'
                        : step.status === 'failed'
                          ? 'danger'
                          : undefined
                    }
                    muted={step.status === 'completed' || step.status === 'skipped'}
                  >
                    {`${stepStatusIcon(step.status)} ${step.title}`}
                  </Text>
                </Box>
              ))}
            </Stack>
          ) : (
            <Box padding="xs" radius="sm" background="muted" gap="none">
              <Text muted size="xs">
                暂未捕获到显式代办项。当本机 Agent 调用步骤/待办工具（update_steps / update_plan / TodoWrite / TaskCreate）或在任务描述与进展备注中记录 Markdown checklist 时，将自动同步到此。
              </Text>
            </Box>
          )}
        </Stack>
      </Box>

      {/* 3. Needs You / Waiting / Close Note Highlights */}
      {item.status === 'needs_you' || detail.fullQuestion ? (
        <Callout tone="warning" icon="warning" title="等待你拍板决策">
          <Stack gap="xs">
            <Text size="xs" weight="semibold">
              {detail.fullQuestion ?? '该任务正在等待你的确认决策。'}
            </Text>
            {detail.questionOptions.length > 0 ? (
              <Stack gap="none">
                {detail.questionOptions.map((opt, idx) => (
                  <Text key={`q-opt:${idx}`} size="xs">
                    {`${idx + 1}. ${opt}`}
                  </Text>
                ))}
              </Stack>
            ) : null}
          </Stack>
        </Callout>
      ) : null}

      {item.status === 'waiting' || detail.fullWaitReason ? (
        <Callout tone="warning" icon="info" title="外部等待条件">
          <Text size="xs">{detail.fullWaitReason ?? '当前处于外部等待状态，等待条件满足后继续推进。'}</Text>
        </Callout>
      ) : null}

      {detail.fullCloseNote ? (
        <Callout tone="success" icon="check" title="结项说明">
          <Text size="xs">{detail.fullCloseNote}</Text>
        </Callout>
      ) : null}

      {/* 4. DoneMeans & Description (Untruncated) */}
      {detail.fullDoneMeans || detail.fullDescription ? (
        <Box padding="sm" radius="md" border background="card" gap="xs">
          {detail.fullDoneMeans ? (
            <Stack gap="none">
              <Text weight="semibold" size="xs">
                验收标准（Done means）
              </Text>
              <Text size="xs">{detail.fullDoneMeans}</Text>
            </Stack>
          ) : null}
          {detail.fullDoneMeans && detail.fullDescription ? <Separator /> : null}
          {detail.fullDescription ? (
            <Stack gap="none">
              <Text weight="semibold" size="xs">
                任务描述
              </Text>
              <Text size="xs">{detail.fullDescription}</Text>
            </Stack>
          ) : null}
        </Box>
      ) : null}

      {/* 5. Linked Active Agents, Dispatches, and External Links */}
      {detail.linkedAgents.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              关联活跃 Agent
            </Text>
            <Badge tone="accent">{detail.linkedAgents.length}</Badge>
          </Row>
          {detail.linkedAgents.map((agent) => (
            <LinkedAgentRow key={`la:${agent.id}`} agent={agent} busyId={busyId} />
          ))}
        </Stack>
      ) : null}

      {dispatchLinks.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              关联执行（Workers / Dispatches）
            </Text>
            <Badge tone="neutral">{dispatchLinks.length}</Badge>
          </Row>
          {dispatchLinks.map((link, idx) => (
            <DispatchLinkCard key={`dl:${link.ref || idx}`} link={link} index={idx} />
          ))}
        </Stack>
      ) : null}

      {otherLinks.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              其他关联链接
            </Text>
            <Badge tone="neutral">{otherLinks.length}</Badge>
          </Row>
          {otherLinks.map((link, idx) => {
            const href = isHttpUrl(link.url)
              ? link.url
              : isHttpUrl(link.prUrl)
                ? link.prUrl
                : null
            return (
              <Box
                key={`ol:${link.kind}:${link.ref || idx}`}
                padding="xs"
                radius="sm"
                border
                background="card"
                gap="xs"
              >
                <Row justify="between" align="center" gap="xs" wrap>
                  <Row gap="xs" align="center" wrap>
                    <Badge tone="neutral">{link.kind}</Badge>
                    {link.active === true ? <Badge tone="success">已启用</Badge> : null}
                    {link.active === false ? <Badge tone="neutral">已停用</Badge> : null}
                    <Code>{link.ref}</Code>
                  </Row>
                  {link.wakesAt ? (
                    <Text muted size="xs">
                      下次唤醒 <RelativeTime at={link.wakesAt} format="short" muted />
                    </Text>
                  ) : null}
                </Row>
                {link.title ? <Text size="xs">{link.title}</Text> : null}
                {href ? <Link href={href}>{href}</Link> : null}
              </Box>
            )
          })}
        </Stack>
      ) : null}

      {/* 6. Related Live Tool Activities */}
      <Collapsible
        key="detail:recent-tools"
        title={`相关实时工具动态 (${detail.recentTools.length})`}
        defaultOpen={detail.recentTools.some((t) => t.status === 'running')}
      >
        {detail.recentTools.length === 0 ? (
          <Text muted size="xs">
            暂无与该任务关联会话匹配的本机工具调用记录。
          </Text>
        ) : (
          <Stack gap="xs">
            {detail.recentTools.map((tool) => (
              <Box
                key={`detail-tool:${tool.id}`}
                padding="xs"
                radius="sm"
                border={tool.status === 'running' ? 'accent' : true}
                background="card"
                gap="none"
              >
                <Row justify="between" align="center" gap="xs" wrap>
                  <Row gap="xs" align="center" wrap>
                    <Badge tone={toolStatusTone(tool.status)}>{toolStatusLabel(tool.status)}</Badge>
                    <Code>{tool.tool}</Code>
                    <Badge tone="neutral">{tool.agent}</Badge>
                  </Row>
                  <Row gap="xs" align="center">
                    {tool.durationMs !== null ? (
                      <Text muted size="xs">
                        {formatDurationMs(tool.durationMs)}
                      </Text>
                    ) : null}
                    <RelativeTime at={tool.startedAt} format="short" muted />
                  </Row>
                </Row>
                <Text muted size="xs" truncate>
                  {`参数：${tool.inputSummary}`}
                </Text>
                {tool.outputSummary ? (
                  <Text muted size="xs" truncate>
                    {`结果：${tool.outputSummary}`}
                  </Text>
                ) : null}
              </Box>
            ))}
          </Stack>
        )}
      </Collapsible>

      {/* 7. Full Activity Timeline (Newest First) */}
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text weight="semibold" size="sm">
            完整进展时间线
          </Text>
          <Badge tone="neutral">{detail.events.length}</Badge>
        </Row>
        {detail.events.length === 0 ? (
          <Box padding="xs" radius="sm" background="muted" gap="none">
            <Text muted size="xs">
              暂无历史事件记录（可点击右上角「刷新」重新拉取）。
            </Text>
          </Box>
        ) : (
          <Stack gap="xs">
            {detail.events.map((ev) => (
              <TimelineEventCard key={`tl:${ev.id}`} event={ev} />
            ))}
          </Stack>
        )}
      </Stack>
    </Stack>
  )
}

function renderAgentCollection(
  tasks: AgentTaskItem[],
  groupByProject: boolean,
  busyId: string | null,
  emptyTitle: string,
  emptyDescription: string
) {
  if (tasks.length === 0) {
    return <EmptyState icon="bot" title={emptyTitle} description={emptyDescription} />
  }

  const attentionTasks = tasks.filter((t) => isAttentionState(t.state))
  const otherTasks = tasks.filter((t) => !isAttentionState(t.state))

  if (!groupByProject) {
    return (
      <Stack gap="xs">
        {tasks.map((task) => (
          <AgentTaskCard key={task.id} task={task} busyId={busyId} />
        ))}
      </Stack>
    )
  }

  const projectGroups = new Map<string, AgentTaskItem[]>()
  for (const task of otherTasks) {
    const groupName = task.projectName || '未分组项目'
    const existing = projectGroups.get(groupName)
    if (existing) existing.push(task)
    else projectGroups.set(groupName, [task])
  }

  return (
    <Stack gap="sm">
      {attentionTasks.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm" tone="warning">
              优先处理（待审批 / 等你回复）
            </Text>
            <Badge tone="warning">{attentionTasks.length}</Badge>
          </Row>
          {attentionTasks.map((task) => (
            <AgentTaskCard key={task.id} task={task} busyId={busyId} />
          ))}
        </Stack>
      ) : null}

      {attentionTasks.length > 0 && projectGroups.size > 0 ? <Separator /> : null}

      {Array.from(projectGroups.entries()).map(([projectName, groupTasks]) => {
        const workingInGroup = groupTasks.filter((t) => t.state === 'working').length
        const desc =
          workingInGroup > 0
            ? `${workingInGroup} 个运行中 · 共 ${groupTasks.length} 项`
            : `共 ${groupTasks.length} 项`
        return (
          <Collapsible
            key={`project:${projectName}`}
            title={projectName}
            description={desc}
            defaultOpen
          >
            <Stack gap="xs">
              {groupTasks.map((task) => (
                <AgentTaskCard key={task.id} task={task} busyId={busyId} />
              ))}
            </Stack>
          </Collapsible>
        )
      })}
    </Stack>
  )
}

const PROJECT_CONVERSATION_COLLAPSE_THRESHOLD = 8
const PROJECT_CONVERSATION_INITIAL_VISIBLE = 6

interface HostProjectBucket {
  key: string
  repoId: string | null
  name: string
  path: string
  kind: 'git' | 'folder' | null
  tasks: AgentTaskItem[]
  matchesQueryDirectly: boolean
}

interface HostProjectGroup {
  host: HostStatus
  projects: HostProjectBucket[]
  conversationCount: number
  unreadCount: number
  workingCount: number
  latestActivityAt: number
  hasProjectsOrAgents: boolean
}

function resolveSnapshotHostProjects(snapshot: MonitorSnapshot | null): HostProject[] {
  if (!snapshot) return []
  if (snapshot.hostProjects !== undefined) {
    return snapshot.hostProjects
  }
  const hostNameById = new Map<string, string>()
  for (const h of snapshot.hosts) {
    hostNameById.set(h.id, h.name)
  }
  return snapshot.projects
    .filter((p) => !p.hidden)
    .map((p) => {
      const hostId = p.hostId || 'local'
      const isRemote = p.isRemote ?? hostId !== 'local'
      const hostLabel = p.hostName ?? (isRemote ? (hostNameById.get(hostId) ?? hostId) : '本机')
      return {
        id: p.id,
        repoId: p.id,
        displayName: p.name,
        path: p.path,
        kind: p.kind,
        hostId,
        hostLabel,
        isRemote
      }
    })
}

function compareHostConversations(a: AgentTaskItem, b: AgentTaskItem): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
  const rank = (t: AgentTaskItem): number => {
    if (t.state === 'blocked') return 0
    if (t.state === 'waiting') return 1
    if (t.state === 'working') return 2
    if (t.unread) return 3
    return 4
  }
  const diff = rank(a) - rank(b)
  if (diff !== 0) return diff
  return a.title.localeCompare(b.title)
}

function buildHostProjectGroups(params: {
  hosts: HostStatus[]
  hostProjects: HostProject[]
  recentAgents: AgentTaskItem[]
  hostFilter: string
  projectFilter: string
  query: string
}): {
  activeHostGroups: HostProjectGroup[]
  emptyOnlineHosts: HostStatus[]
} {
  const { hosts, hostProjects, recentAgents, hostFilter, projectFilter, query } = params
  const onlineHostMap = new Map<string, HostStatus>()
  const offlineHostIds = new Set<string>()
  const offlineHostNames = new Set<string>()

  for (const h of hosts) {
    if (!h.reachable) {
      offlineHostIds.add(h.id)
      offlineHostNames.add(h.name)
      continue
    }
    if (hostFilter !== '__all__' && h.name !== hostFilter) continue
    onlineHostMap.set(h.id, h)
  }

  for (const hp of hostProjects) {
    if (offlineHostIds.has(hp.hostId) || offlineHostNames.has(hp.hostLabel)) continue
    if (hostFilter !== '__all__' && hp.hostLabel !== hostFilter) continue
    if (!onlineHostMap.has(hp.hostId)) {
      onlineHostMap.set(hp.hostId, {
        id: hp.hostId,
        name: hp.hostLabel,
        isLocal: !hp.isRemote,
        reachable: true,
        error: null,
        agentCount: 0,
        workingCount: 0,
        projectCount: 0
      })
    }
  }

  for (const t of recentAgents) {
    if (offlineHostIds.has(t.hostId) || offlineHostNames.has(t.hostName)) continue
    if (hostFilter !== '__all__' && t.hostName !== hostFilter) continue
    if (!onlineHostMap.has(t.hostId)) {
      onlineHostMap.set(t.hostId, {
        id: t.hostId,
        name: t.hostName,
        isLocal: !t.isRemote,
        reachable: true,
        error: null,
        agentCount: 0,
        workingCount: 0,
        projectCount: 0
      })
    }
  }

  const activeHostGroups: HostProjectGroup[] = []
  const emptyOnlineHosts: HostStatus[] = []

  for (const host of onlineHostMap.values()) {
    const projectsForHost = hostProjects.filter((hp) => {
      if (hp.hostId !== host.id && hp.hostLabel !== host.name) return false
      if (projectFilter !== '__all__' && hp.displayName !== projectFilter) return false
      return true
    })

    const agentsForHost = recentAgents.filter(
      (t) => t.hostId === host.id || t.hostName === host.name
    )

    const buckets: HostProjectBucket[] = []
    for (const hp of projectsForHost) {
      const lowerName = hp.displayName.trim().toLowerCase()
      if (buckets.some((b) => (b.repoId && b.repoId === hp.repoId) || b.name.toLowerCase() === lowerName)) {
        continue
      }
      buckets.push({
        key: hp.id,
        repoId: hp.repoId,
        name: hp.displayName,
        path: hp.path,
        kind: hp.kind,
        tasks: [],
        matchesQueryDirectly: !query || matchesSearch([hp.displayName, hp.path, hp.hostLabel], query)
      })
    }

    for (const task of agentsForHost) {
      const taskProjLower = (task.projectName || '未分组项目').trim().toLowerCase()
      let bucket = buckets.find(
        (b) =>
          (task.projectId && (b.repoId === task.projectId || b.key === task.projectId)) ||
          b.name.trim().toLowerCase() === taskProjLower
      )
      if (!bucket) {
        const projName = task.projectName || '未分组项目'
        bucket = {
          key: `ad-hoc:${host.id}:${projName}`,
          repoId: task.projectId,
          name: projName,
          path: task.pathShort ?? '',
          kind: null,
          tasks: [],
          matchesQueryDirectly: true
        }
        buckets.push(bucket)
      }
      bucket.tasks.push(task)
    }

    const visibleBuckets = buckets
      .filter((b) => b.tasks.length > 0 || (!query && b.matchesQueryDirectly) || (Boolean(query) && b.matchesQueryDirectly))
      .map((b) => ({
        ...b,
        tasks: b.tasks.slice().sort(compareHostConversations)
      }))
      .sort((a, b) => {
        const aHas = a.tasks.length > 0
        const bHas = b.tasks.length > 0
        if (aHas !== bHas) return aHas ? -1 : 1
        if (aHas && bHas) {
          const latestDiff = b.tasks[0].updatedAt - a.tasks[0].updatedAt
          if (latestDiff !== 0) return latestDiff
        }
        return a.name.localeCompare(b.name)
      })

    let conversationCount = 0
    let unreadCount = 0
    let workingCount = 0
    let latestActivityAt = 0
    for (const b of visibleBuckets) {
      conversationCount += b.tasks.length
      for (const t of b.tasks) {
        if (t.unread) unreadCount += 1
        if (t.state === 'working') workingCount += 1
        if (t.updatedAt > latestActivityAt) latestActivityAt = t.updatedAt
      }
    }

    const hasProjectsOrAgents = visibleBuckets.length > 0 || conversationCount > 0
    if (hasProjectsOrAgents) {
      activeHostGroups.push({
        host,
        projects: visibleBuckets,
        conversationCount,
        unreadCount,
        workingCount,
        latestActivityAt,
        hasProjectsOrAgents
      })
    } else {
      emptyOnlineHosts.push(host)
    }
  }

  activeHostGroups.sort((a, b) => {
    // Remote devboxes first so they are never buried beneath local Bots history
    if (a.host.isLocal !== b.host.isLocal) return a.host.isLocal ? 1 : -1
    if (a.latestActivityAt !== b.latestActivityAt) return b.latestActivityAt - a.latestActivityAt
    if (a.projects.length !== b.projects.length) return b.projects.length - a.projects.length
    return a.host.name.localeCompare(b.host.name)
  })

  emptyOnlineHosts.sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? 1 : -1
    return a.name.localeCompare(b.name)
  })

  return { activeHostGroups, emptyOnlineHosts }
}

function HostConversationRow(props: {
  hostId: string
  task: AgentTaskItem
  busyId: string | null
}) {
  const { hostId, task, busyId } = props
  const isBusy = busyId === task.id
  const hasChatHandle = Boolean(task.terminalHandle || task.terminalId || task.sessionId)
  const wtMeta = joinUniqueMetaParts([task.workspaceName, task.branch])
  const summaryLine = task.lastSaid
    ? `最新回复：${task.lastSaid}`
    : task.lastAsked
      ? `最近提问：${task.lastAsked}`
      : null
  const jumpLabel = task.isRemote || hasChatHandle ? '跳转对话' : '打开工作区'

  return (
    <Stack key={`mon-conv:${hostId}:${task.id}`} gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={agentStateTone(task.state)}>{agentStateLabel(task.state)}</Badge>
          {task.unread ? <Badge tone="warning">未读</Badge> : null}
          {task.agent ? <Badge tone="neutral">{task.agent}</Badge> : null}
          {task.botName && task.botName !== task.workspaceName ? (
            <Badge tone="neutral">Bot:{task.botName}</Badge>
          ) : null}
        </Row>
        <RelativeTime at={task.updatedAt} format="short" muted />
      </Row>

      <Text size="sm" weight="semibold" truncate>
        {task.title}
      </Text>

      {wtMeta ? (
        <Text muted size="xs" truncate>
          {`Worktree：${wtMeta}`}
        </Text>
      ) : null}

      {summaryLine ? (
        <Text muted size="xs" truncate>
          {summaryLine}
        </Text>
      ) : null}

      <Row gap="xs" align="center" wrap>
        <Button
          key={`mon-conv-focus:${hostId}:${task.id}`}
          size="xs"
          variant="outline"
          tone={isAttentionState(task.state) ? 'warning' : hasChatHandle ? 'accent' : 'neutral'}
          icon={task.isRemote ? 'cloud' : task.terminalId ? 'terminal' : 'open-external'}
          disabled={!task.canFocus || isBusy}
          tooltip={
            task.isRemote
              ? `跳转到远端主机「${task.hostName}」的对话「${task.title}」`
              : `跳转到「${task.title}」对应对话`
          }
          onPress={() => void focusTask(task)}
        >
          {jumpLabel}
        </Button>
      </Row>
    </Stack>
  )
}

function HostProjectsSection(props: {
  activeHostGroups: HostProjectGroup[]
  emptyOnlineHosts: HostStatus[]
  busyId: string | null
  showEmptyOnlineHostsLine: boolean
}) {
  const { activeHostGroups, emptyOnlineHosts, busyId, showEmptyOnlineHostsLine } = props
  if (activeHostGroups.length === 0 && (!showEmptyOnlineHostsLine || emptyOnlineHosts.length === 0)) {
    return null
  }

  const totalProjects = activeHostGroups.reduce((sum, g) => sum + g.projects.length, 0)
  const totalConversations = activeHostGroups.reduce((sum, g) => sum + g.conversationCount, 0)

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Text weight="semibold" size="sm">
          各主机项目与最近对话
        </Text>
        <Badge tone="neutral">{`${totalProjects} 项目 · ${totalConversations} 对话`}</Badge>
      </Row>

      {activeHostGroups.map((group) => {
        const statsParts = [
          `${group.projects.length} 项目`,
          `${group.conversationCount} 对话`
        ]
        if (group.workingCount > 0) statsParts.push(`${group.workingCount} 运行中`)
        if (group.unreadCount > 0) statsParts.push(`${group.unreadCount} 未读`)
        const hostTitle = group.host.isLocal ? group.host.name : `${group.host.name}（远端）`

        return (
          <Collapsible
            key={`mon-host:${group.host.id}`}
            title={hostTitle}
            description={statsParts.join(' · ')}
            defaultOpen={group.hasProjectsOrAgents}
          >
            <Stack gap="xs">
              {group.projects.map((proj) => {
                const displayPath = proj.path ? (shortenPath(proj.path) ?? proj.path) : null
                const shouldCollapse = proj.tasks.length > PROJECT_CONVERSATION_COLLAPSE_THRESHOLD
                const visibleTasks = shouldCollapse
                  ? proj.tasks.slice(0, PROJECT_CONVERSATION_INITIAL_VISIBLE)
                  : proj.tasks
                const overflowTasks = shouldCollapse
                  ? proj.tasks.slice(PROJECT_CONVERSATION_INITIAL_VISIBLE)
                  : []

                return (
                  <Box
                    key={`mon-host-proj:${group.host.id}:${proj.key}`}
                    padding="sm"
                    radius="md"
                    border
                    background="card"
                    gap="xs"
                  >
                    <Row justify="between" align="center" gap="xs" wrap>
                      <Text weight="semibold" size="sm" truncate>
                        {proj.name}
                      </Text>
                      <Badge tone={proj.tasks.length > 0 ? 'accent' : 'neutral'}>
                        {proj.tasks.length > 0 ? `${proj.tasks.length} 对话` : '暂无对话'}
                      </Badge>
                    </Row>

                    {displayPath ? (
                      <Text muted size="xs" truncate>
                        {proj.tasks.length > 0 ? displayPath : `${displayPath} · 暂无对话`}
                      </Text>
                    ) : proj.tasks.length === 0 ? (
                      <Text muted size="xs">
                        已纳入监控 · 暂无对话
                      </Text>
                    ) : null}

                    {visibleTasks.length > 0 ? (
                      <Stack gap="xs">
                        {visibleTasks.map((task) => (
                          <Stack key={`mon-conv-wrap:${group.host.id}:${task.id}`} gap="xs">
                            <Separator />
                            <HostConversationRow
                              hostId={group.host.id}
                              task={task}
                              busyId={busyId}
                            />
                          </Stack>
                        ))}

                        {overflowTasks.length > 0 ? (
                          <Collapsible
                            key={`mon-conv-more:${group.host.id}:${proj.key}`}
                            title={`展开其余 ${overflowTasks.length} 条`}
                          >
                            <Stack gap="xs">
                              {overflowTasks.map((task) => (
                                <Stack key={`mon-conv-wrap-more:${group.host.id}:${task.id}`} gap="xs">
                                  <Separator />
                                  <HostConversationRow
                                    hostId={group.host.id}
                                    task={task}
                                    busyId={busyId}
                                  />
                                </Stack>
                              ))}
                            </Stack>
                          </Collapsible>
                        ) : null}
                      </Stack>
                    ) : null}
                  </Box>
                )
              })}
            </Stack>
          </Collapsible>
        )
      })}

      {showEmptyOnlineHostsLine && emptyOnlineHosts.length > 0 ? (
        <Box padding="xs" radius="sm" border background="muted" gap="none">
          <Text muted size="xs">
            {`在线空主机：${emptyOnlineHosts.map((h) => h.name).join('、')}（0 项目 · 0 对话）`}
          </Text>
        </Box>
      ) : null}
    </Stack>
  )
}

function MonitoringDashboard(props: {
  hosts: HostStatus[]
  hostProjects: HostProject[]
  attentionAgents: AgentTaskItem[]
  needsYouItems: BotItem[]
  workingAgents: AgentTaskItem[]
  activeBotItems: BotItem[]
  allRecentAgents: AgentTaskItem[]
  hostFilter: string
  projectFilter: string
  query: string
  busyId: string | null
  hasFilter: boolean
}) {
  const {
    hosts,
    hostProjects,
    attentionAgents,
    needsYouItems,
    workingAgents,
    activeBotItems,
    allRecentAgents,
    hostFilter,
    projectFilter,
    query,
    busyId,
    hasFilter
  } = props

  const { activeHostGroups, emptyOnlineHosts } = buildHostProjectGroups({
    hosts,
    hostProjects,
    recentAgents: allRecentAgents,
    hostFilter,
    projectFilter,
    query
  })

  const hasNeedsYou = attentionAgents.length > 0 || needsYouItems.length > 0
  const hasAnyContent =
    hasNeedsYou ||
    workingAgents.length > 0 ||
    activeBotItems.length > 0 ||
    activeHostGroups.length > 0

  if (!hasAnyContent) {
    if (hostFilter !== '__all__' && !query && projectFilter === '__all__' && emptyOnlineHosts.length > 0) {
      return (
        <EmptyState
          icon="activity"
          title={`主机「${hostFilter}」当前无项目或对话`}
          description="该主机已在线配对，当前检测到 0 个项目、0 条近期对话。"
        />
      )
    }
    return (
      <EmptyState
        icon="activity"
        title={hasFilter ? '没有匹配的监控条目' : '当前无运行中或待处理任务'}
        description={
          hasFilter
            ? '请尝试清空搜索词或调整主机/项目筛选条件。'
            : '所有主机目前均处于空闲状态；可切换至「任务卡」查看待办，或「全机 Agent」查看空闲会话。'
        }
      />
    )
  }

  return (
    <Stack gap="sm">
      {hasNeedsYou ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm" tone="warning">
              需你处理（待审批 / 等你决策）
            </Text>
            <Badge tone="danger">{attentionAgents.length + needsYouItems.length}</Badge>
          </Row>
          {needsYouItems.map((item) => (
            <BotItemCard
              key={`mon-bot:${item.uid}`}
              keyPrefix="mon-bot"
              item={item}
              busyId={busyId}
            />
          ))}
          {attentionAgents.map((task) => (
            <AgentTaskCard key={`mon-attn:${task.id}`} task={task} busyId={busyId} />
          ))}
        </Stack>
      ) : null}

      {workingAgents.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm" tone="accent">
              正在运行（实时进度）
            </Text>
            <Badge tone="accent">{workingAgents.length}</Badge>
          </Row>
          {workingAgents.map((task) => (
            <AgentTaskCard key={`mon-work:${task.id}`} task={task} busyId={busyId} />
          ))}
        </Stack>
      ) : null}

      {activeBotItems.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              进行中的 Bot 任务卡
            </Text>
            <Badge tone="accent">{activeBotItems.length}</Badge>
          </Row>
          {activeBotItems.map((item) => (
            <BotItemCard
              key={`mon-active-bot:${item.uid}`}
              keyPrefix="mon-active-bot"
              item={item}
              busyId={busyId}
            />
          ))}
        </Stack>
      ) : null}

      <HostProjectsSection
        activeHostGroups={activeHostGroups}
        emptyOnlineHosts={emptyOnlineHosts}
        busyId={busyId}
        showEmptyOnlineHostsLine={!query && projectFilter === '__all__'}
      />
    </Stack>
  )
}

function ToolActivityList(props: {
  items: ToolActivityItem[]
  query: string
  projectFilter: string
  busyId: string | null
}) {
  const filtered = props.items.filter((item) => {
    if (
      props.projectFilter !== '__all__' &&
      item.projectName !== props.projectFilter &&
      item.workspaceName !== props.projectFilter
    ) {
      return false
    }
    return matchesSearch(
      [item.tool, item.agent, item.workspaceName, item.projectName, item.inputSummary, item.outputSummary],
      props.query
    )
  })

  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="xs">
        <Text muted size="xs">
          显示 {filtered.length} / {props.items.length} 条（环形缓存最近 50 条，只读观测）
        </Text>
        <Button
          key="tools:clear"
          size="xs"
          variant="ghost"
          icon="delete"
          disabled={props.items.length === 0}
          onPress={() => void clearToolActivities()}
        >
          清空动态
        </Button>
      </Row>

      {filtered.length === 0 ? (
        <EmptyState
          icon="wrench"
          title={props.items.length === 0 ? '暂无工具调用动态' : '没有匹配的工具动态'}
          description={
            props.items.length === 0
              ? '本地终端中的 Agent 触发工具调用时，这里会实时记录工具名、脱敏参数摘要与耗时（绝不拦截执行）。'
              : '请尝试修改搜索关键词或切换项目筛选。'
          }
        />
      ) : (
        <Stack gap="xs">
          {filtered.map((item) => {
            const contextText = joinUniqueMetaParts([item.projectName, item.workspaceName])
            const canJump = Boolean(item.terminalId || item.workspaceId)

            return (
              <Box
                key={item.id}
                padding="sm"
                radius="md"
                border={item.status === 'running' ? 'accent' : true}
                background="card"
                gap="xs"
              >
                <Row justify="between" align="center" gap="xs" wrap>
                  <Row gap="xs" align="center" wrap>
                    <Badge tone={toolStatusTone(item.status)}>{toolStatusLabel(item.status)}</Badge>
                    <Code>{item.tool}</Code>
                    <Badge tone="neutral">{item.agent}</Badge>
                  </Row>
                  <Row gap="xs" align="center">
                    {item.durationMs !== null ? (
                      <Text muted size="xs">
                        {formatDurationMs(item.durationMs)}
                      </Text>
                    ) : null}
                    <RelativeTime at={item.startedAt} format="short" muted />
                  </Row>
                </Row>

                {contextText ? (
                  <Text muted size="xs" truncate>
                    {contextText}
                  </Text>
                ) : null}

                <Text size="xs" muted truncate>
                  {`参数：${item.inputSummary}`}
                </Text>

                {item.outputSummary ? (
                  <Text size="xs" muted truncate>
                    {`结果：${item.outputSummary}`}
                  </Text>
                ) : null}

                {canJump ? (
                  <Row gap="xs">
                    <Button
                      key={`${item.id}:jump`}
                      size="xs"
                      variant="ghost"
                      icon={item.terminalId ? 'terminal' : 'open-external'}
                      disabled={props.busyId === item.id}
                      onPress={() =>
                        void focusTask({
                          id: item.id,
                          workspaceId: item.workspaceId,
                          terminalId: item.terminalId,
                          terminalHandle: item.terminalId
                        })
                      }
                    >
                      定位会话
                    </Button>
                  </Row>
                ) : null}
              </Box>
            )
          })}
        </Stack>
      )}
    </Stack>
  )
}

function AutomationList(props: {
  items: AutomationItem[]
  hasAutomations: boolean
  query: string
  projectFilter: string
}) {
  if (!props.hasAutomations && props.items.length === 0) {
    return (
      <Callout tone="neutral" icon="info" title="自动化列表暂不可用">
        <Text size="xs">当前宿主环境不支持读取自动化任务（automation.list），已自动降级跳过。</Text>
      </Callout>
    )
  }

  const filtered = props.items.filter((item) => {
    if (props.projectFilter !== '__all__' && item.projectName !== props.projectFilter) {
      return false
    }
    return matchesSearch(
      [item.name, item.agent, item.projectName, item.workspaceName, item.schedule, item.promptPreview],
      props.query
    )
  })

  if (filtered.length === 0) {
    return (
      <EmptyState
        icon="calendar"
        title={props.items.length === 0 ? '暂无自动化任务' : '没有匹配的自动化任务'}
        description={
          props.items.length === 0
            ? '在 Orca 中创建定时或周期性自动化任务后，会在这里统一汇总显示。'
            : '请尝试清空搜索关键词或选择全部项目。'
        }
      />
    )
  }

  return (
    <Stack gap="xs">
      {filtered.map((item) => {
        const targetText = joinUniqueMetaParts([
          item.projectName,
          item.workspaceName,
          item.workspaceMode === 'new-per-run' ? '每次新建工作区' : '复用工作区',
          item.timezone
        ])

        return (
          <Box key={item.id} padding="sm" radius="md" border background="card" gap="xs">
            <Row justify="between" align="center" gap="xs" wrap>
              <Row gap="xs" align="center" wrap>
                <Badge tone={item.enabled ? 'success' : 'neutral'}>
                  {item.enabled ? '已启用' : '已停用'}
                </Badge>
                <Badge tone="neutral">{item.agent}</Badge>
              </Row>
              {item.schedule ? <Code>{item.schedule}</Code> : <Text muted size="xs">手动触发</Text>}
            </Row>

            <Text weight="semibold" truncate>
              {item.name}
            </Text>

            <Text muted size="xs" truncate>
              {targetText}
            </Text>

            {item.promptPreview ? (
              <Text muted size="xs" truncate>
                提示词：{item.promptPreview}
              </Text>
            ) : null}

            <Row gap="sm" wrap>
              {item.lastRunAt !== null ? (
                <Text muted size="xs">
                  上次运行：<RelativeTime at={item.lastRunAt} format="short" muted />
                </Text>
              ) : null}
              {item.nextRunAt !== null ? (
                <Text muted size="xs">
                  下次运行：<RelativeTime at={item.nextRunAt} format="short" muted />
                </Text>
              ) : null}
            </Row>
          </Box>
        )
      })}
    </Stack>
  )
}

const EMPTY_COUNTS: MonitorCounts = {
  total: 0,
  working: 0,
  needsAttention: 0,
  agentAttention: 0,
  blocked: 0,
  waiting: 0,
  idle: 0,
  history: 0,
  unread: 0,
  unreadOrIdle: 0,
  activeBotItems: 0,
  botNeedsYou: 0,
  botInProgress: 0,
  botWaiting: 0,
  botPlanned: 0,
  botDone: 0,
  botTotal: 0,
  automations: 0,
  enabledAutomations: 0,
  toolsRunning: 0,
  toolsTotal: 0,
  offlineHosts: 0
}

export default function GlobalAgentMonitorPanel() {
  const snapshot = read(snapshotAtom)
  const loading = read(loadingAtom)
  const error = read(errorAtom)
  const selectedRef = read(selectedTaskRefAtom)
  const taskDetail = read(taskDetailAtom)
  const taskDetailLoading = read(taskDetailLoadingAtom)
  const taskDetailError = read(taskDetailErrorAtom)
  const rawTab = read(activeTabAtom)
  const activeTab: MonitorTab =
    rawTab === 'monitoring' ||
    rawTab === 'tasks' ||
    rawTab === 'agents' ||
    rawTab === 'tools' ||
    rawTab === 'history'
      ? rawTab
      : 'monitoring'
  const query = read(searchQueryAtom).trim()
  const hostFilter = read(hostFilterAtom)
  const projectFilter = read(projectFilterAtom)
  const botFilter = read(botFilterAtom)
  const groupByProject = read(groupByProjectAtom)
  const feedback = read(feedbackAtom)
  const busyId = read(busyActionIdAtom)

  // Master-detail route: dedicated task detail page
  if (selectedRef) {
    return (
      <TaskDetailView
        selectedRef={selectedRef}
        detail={taskDetail}
        loading={taskDetailLoading}
        error={taskDetailError}
        feedback={feedback}
        busyId={busyId}
      />
    )
  }

  if (loading && !snapshot) {
    return (
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Heading level={2}>全局 Agent 总览</Heading>
          <IconButton icon="refresh" label="刷新全局状态" size="xs" variant="ghost" disabled />
        </Row>
        <Skeleton shape="block" label="正在聚合全主机 Agent 与 Bot 任务状态" />
        <Skeleton shape="text" lines={4} label="正在加载监控列表" />
      </Stack>
    )
  }

  const counts = snapshot?.counts ?? EMPTY_COUNTS
  const hosts = snapshot?.hosts ?? []
  const allHostProjects = resolveSnapshotHostProjects(snapshot)
  const offlineHosts = hosts.filter((h) => !h.reachable)

  // Build host filter options
  const hostNames = new Set<string>()
  for (const h of hosts) hostNames.add(h.name)
  for (const hp of allHostProjects) {
    if (hp.hostLabel) hostNames.add(hp.hostLabel)
  }
  for (const t of snapshot?.tasks ?? []) {
    if (t.hostName) hostNames.add(t.hostName)
  }
  const hostOptions = [
    { value: '__all__', label: '全部主机' },
    ...Array.from(hostNames)
      .sort((a, b) => {
        if (a === '本机') return -1
        if (b === '本机') return 1
        return a.localeCompare(b)
      })
      .map((name) => ({ value: name, label: name }))
  ]
  const effectiveHostFilter = hostOptions.some((o) => o.value === hostFilter)
    ? hostFilter
    : '__all__'

  // Build project filter options (includes local + all online remote hosts' projects, linked with host filter)
  const hostNameById = new Map<string, string>()
  for (const h of hosts) hostNameById.set(h.id, h.name)

  const projectNames = new Set<string>()
  for (const hp of allHostProjects) {
    if (effectiveHostFilter !== '__all__' && hp.hostLabel !== effectiveHostFilter) continue
    projectNames.add(hp.displayName)
  }
  for (const p of snapshot?.projects ?? []) {
    if (p.hidden) continue
    if (effectiveHostFilter !== '__all__') {
      const pHosts =
        p.hostNames && p.hostNames.length > 0
          ? p.hostNames
          : [
              p.hostName ??
                (p.hostId && p.hostId !== 'local' ? (hostNameById.get(p.hostId) ?? p.hostId) : '本机')
            ]
      if (!pHosts.includes(effectiveHostFilter)) continue
    }
    projectNames.add(p.name)
  }
  for (const t of snapshot?.tasks ?? []) {
    if (effectiveHostFilter !== '__all__' && t.hostName !== effectiveHostFilter) continue
    if (t.projectName) projectNames.add(t.projectName)
  }
  const projectOptions = [
    { value: '__all__', label: '全部项目' },
    ...Array.from(projectNames)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ value: name, label: name }))
  ]
  const effectiveProjectFilter = projectOptions.some((o) => o.value === projectFilter)
    ? projectFilter
    : '__all__'

  // Build Bot filter options
  const botNames = new Set<string>()
  for (const b of snapshot?.botItems ?? []) {
    if (b.botName) botNames.add(b.botName)
  }
  const botOptions = [
    { value: '__all__', label: '全部 Bot' },
    ...Array.from(botNames)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ value: name, label: name }))
  ]
  const effectiveBotFilter = botOptions.some((o) => o.value === botFilter) ? botFilter : '__all__'

  const filterTasks = (predicate: (task: AgentTaskItem) => boolean): AgentTaskItem[] => {
    return (snapshot?.tasks ?? []).filter((task) => {
      if (!predicate(task)) return false
      if (effectiveHostFilter !== '__all__' && task.hostName !== effectiveHostFilter) {
        return false
      }
      if (effectiveProjectFilter !== '__all__' && task.projectName !== effectiveProjectFilter) {
        return false
      }
      return matchesSearch(
        [
          task.title,
          task.taskTitle,
          task.projectName,
          task.workspaceName,
          task.hostName,
          task.branch,
          task.agent,
          task.botName,
          task.terminalTitle,
          task.lastAsked,
          task.lastSaid,
          task.latestTool?.tool,
          task.latestTool?.inputSummary,
          task.progress?.currentStepTitle
        ],
        query
      )
    })
  }

  const filterBotItems = (predicate: (item: BotItem) => boolean): BotItem[] => {
    return (snapshot?.botItems ?? []).filter((item) => {
      if (!predicate(item)) return false
      if (effectiveBotFilter !== '__all__' && item.botName !== effectiveBotFilter) {
        return false
      }
      return matchesSearch(
        [
          item.title,
          item.botName,
          item.doneMeans,
          item.description,
          item.question,
          item.waitReason,
          item.chatTitle,
          item.progress?.summary,
          item.progress?.currentStepTitle
        ],
        query
      )
    })
  }

  const attentionAgents = filterTasks((t) => isAttentionState(t.state))
  const workingAgents = filterTasks((t) => t.state === 'working')
  const activeHostAgents = filterTasks((t) => t.state !== 'history')
  const historyAgents = filterTasks((t) => t.state === 'history')

  const allBotItems = filterBotItems(() => true)
  const needsYouBotItems = filterBotItems((b) => b.status === 'needs_you')
  const activeBotItems = filterBotItems((b) => b.status === 'in_progress' || b.status === 'waiting')

  const hasFilter =
    Boolean(query) ||
    effectiveHostFilter !== '__all__' ||
    effectiveProjectFilter !== '__all__' ||
    effectiveBotFilter !== '__all__'

  return (
    <Stack gap="sm">
      {/* Header */}
      <Row justify="between" align="center" gap="xs">
        <Stack gap="none">
          <Heading level={2}>全局 Agent 总览</Heading>
          {snapshot ? (
            <Text muted size="xs">
              更新于 <RelativeTime at={snapshot.updatedAt} format="short" muted />
              {hosts.length > 1 ? ` · 已监控 ${hosts.length} 台主机` : ''}
            </Text>
          ) : null}
        </Stack>
        <Button
          key="monitor:refresh"
          size="xs"
          variant="outline"
          icon="refresh"
          disabled={loading}
          onPress={() => void loadSnapshot(true)}
        >
          刷新
        </Button>
      </Row>

      {/* Top 5 Overview Stat Tiles */}
      <Grid minItemWidth="xs" gap="xs">
        <StatTile
          label="运行中"
          value={counts.working}
          tone={counts.working > 0 ? 'accent' : 'neutral'}
        />
        <StatTile
          label="需你处理"
          value={counts.needsAttention}
          tone={counts.needsAttention > 0 ? 'warning' : 'neutral'}
          highlight={counts.needsAttention > 0}
        />
        <StatTile
          label="进行中任务"
          value={counts.activeBotItems}
          tone={counts.activeBotItems > 0 ? 'accent' : 'neutral'}
        />
        <StatTile label="未读 / 空闲" value={counts.unreadOrIdle} />
        <StatTile label="自动化" value={counts.automations} />
      </Grid>

      {/* Offline hosts lightweight notice */}
      {offlineHosts.length > 0 ? (
        <Box padding="xs" radius="sm" border background="muted" gap="none">
          <Text muted size="xs">
            {`离线主机：${offlineHosts.map((h) => h.name).join('、')}（已自动隔离跳过，不影响其他主机）`}
          </Text>
        </Box>
      ) : null}

      {/* High-priority attention callout */}
      {counts.needsAttention > 0 && activeTab !== 'monitoring' ? (
        <Callout
          tone="warning"
          icon="warning"
          title={`有 ${counts.needsAttention} 项等待你处理`}
        >
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="xs">
              待审批 {counts.blocked} · 等你回复 {counts.waiting} · Bot 等你决策 {counts.botNeedsYou}
            </Text>
            <Button
              key="callout:view-monitoring"
              size="xs"
              variant="outline"
              tone="warning"
              onPress={() => set(activeTabAtom, 'monitoring')}
            >
              回到监控中
            </Button>
          </Row>
        </Callout>
      ) : null}

      {/* Error / Action Feedback / Degradation notices */}
      {error ? (
        <Callout tone="danger" icon="error" title="状态获取异常">
          <Text size="xs">{error}</Text>
        </Callout>
      ) : null}

      {feedback ? (
        <Callout tone={feedback.tone} icon="info">
          <Row justify="between" align="center" gap="xs">
            <Text size="xs">{feedback.message}</Text>
            <IconButton
              icon="close"
              label="关闭提示"
              size="xs"
              variant="ghost"
              onPress={() => set(feedbackAtom, null)}
            />
          </Row>
        </Callout>
      ) : null}

      {snapshot && snapshot.degraded.length > 0 ? (
        <Callout tone="neutral" icon="info" title="部分可选能力已降级">
          <Stack gap="none">
            {snapshot.degraded.map((notice) => (
              <Text key={notice.feature} size="xs" muted>
                • {notice.reason}
              </Text>
            ))}
          </Stack>
        </Callout>
      ) : null}

      {/* Search + Host / Project / Bot Filters */}
      <Stack gap="xs">
        <Input
          label="搜索任务"
          labelHidden
          type="search"
          placeholder="搜索主机、项目、工作区、任务卡、步骤或工具..."
          value={read(searchQueryAtom)}
          onChange={(val) => set(searchQueryAtom, val)}
        />
        <Row justify="between" align="center" gap="xs" wrap>
          {(activeTab === 'monitoring' || activeTab === 'agents') && hostOptions.length > 2 ? (
            <Select
              label="按主机筛选"
              labelHidden
              value={effectiveHostFilter}
              options={hostOptions}
              onChange={(val) => set(hostFilterAtom, val)}
            />
          ) : null}
          {activeTab === 'tasks' && botOptions.length > 2 ? (
            <Select
              label="按 Bot 筛选"
              labelHidden
              value={effectiveBotFilter}
              options={botOptions}
              onChange={(val) => set(botFilterAtom, val)}
            />
          ) : null}
          {activeTab !== 'tasks' &&
          (projectOptions.length > 2 ||
            (effectiveHostFilter !== '__all__' && projectOptions.length > 1)) ? (
            <Select
              label="按项目筛选"
              labelHidden
              value={effectiveProjectFilter}
              options={projectOptions}
              onChange={(val) => set(projectFilterAtom, val)}
            />
          ) : null}
          {activeTab === 'agents' ? (
            <Switch
              label="按项目分组"
              checked={groupByProject}
              onChange={(checked) => set(groupByProjectAtom, checked)}
            />
          ) : null}
        </Row>
      </Stack>

      {/* Main 5-Tab Navigation */}
      <Tabs
        label="状态视图"
        value={activeTab}
        onChange={(value) => set(activeTabAtom, value as MonitorTab)}
      >
        <Tab value="monitoring" label="监控中">
          {activeTab === 'monitoring' ? (
            <MonitoringDashboard
              hosts={hosts}
              hostProjects={allHostProjects}
              attentionAgents={attentionAgents}
              needsYouItems={needsYouBotItems}
              workingAgents={workingAgents}
              activeBotItems={activeBotItems}
              allRecentAgents={activeHostAgents}
              hostFilter={effectiveHostFilter}
              projectFilter={effectiveProjectFilter}
              query={query}
              busyId={busyId}
              hasFilter={hasFilter}
            />
          ) : null}
        </Tab>

        <Tab value="tasks" label="任务卡">
          {activeTab === 'tasks' ? (
            allBotItems.length === 0 ? (
              <EmptyState
                icon="layers"
                title={hasFilter ? '没有匹配的 Bot 任务卡' : '暂无 Bot 任务卡'}
                description={
                  hasFilter
                    ? '请尝试调整搜索词或切换 Bot 筛选。'
                    : '当 Leeonn / Workerr / scientist 等 Bot 建立任务卡后，将在此展示真实推进进度条、代办项与独立详情页。'
                }
              />
            ) : (
              <Stack gap="xs">
                {allBotItems.map((item) => (
                  <BotItemCard
                    key={`tab-bot:${item.uid}`}
                    keyPrefix="tab-bot"
                    item={item}
                    busyId={busyId}
                  />
                ))}
              </Stack>
            )
          ) : null}
        </Tab>

        <Tab value="agents" label="全机 Agent">
          {activeTab === 'agents'
            ? renderAgentCollection(
                activeHostAgents,
                groupByProject,
                busyId,
                hasFilter ? '没有匹配的 Agent 会话' : '暂无活跃或空闲 Agent',
                hasFilter
                  ? '请尝试调整主机、项目筛选或搜索词。'
                  : '在本机或已配对远端主机启动 Agent 后，这里会统一展示全部会话状态与对话跳转。'
              )
            : null}
        </Tab>

        <Tab value="tools" label="工具动态">
          {activeTab === 'tools' ? (
            <ToolActivityList
              items={snapshot?.toolActivities ?? []}
              query={query}
              projectFilter={effectiveProjectFilter}
              busyId={busyId}
            />
          ) : null}
        </Tab>

        <Tab value="history" label="历史与自动化">
          {activeTab === 'history' ? (
            <Stack gap="sm">
              <Stack gap="xs">
                <Row justify="between" align="center">
                  <Text weight="semibold" size="sm">
                    历史会话
                  </Text>
                  <Badge tone="neutral">{historyAgents.length}</Badge>
                </Row>
                {historyAgents.length === 0 ? (
                  <EmptyState
                    icon="file-text"
                    title="暂无历史会话记录"
                    description="本地已结束的 Coding Agent 历史会话将显示在这里，并展示消息数与 Token 计数。"
                  />
                ) : (
                  <Stack gap="xs">
                    {historyAgents.map((task) => (
                      <AgentTaskCard key={task.id} task={task} busyId={busyId} />
                    ))}
                  </Stack>
                )}
              </Stack>

              <Separator />

              <Stack gap="xs">
                <Row justify="between" align="center">
                  <Text weight="semibold" size="sm">
                    定时与周期自动化
                  </Text>
                  <Badge tone="neutral">{counts.automations}</Badge>
                </Row>
                <AutomationList
                  items={snapshot?.automations ?? []}
                  hasAutomations={snapshot?.capabilities.hasAutomations ?? false}
                  query={query}
                  projectFilter={effectiveProjectFilter}
                />
              </Stack>
            </Stack>
          ) : null}
        </Tab>
      </Tabs>
    </Stack>
  )
}
