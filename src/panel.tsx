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
import { formatToolBreakdown } from './progress-parser'
import type {
  AgentState,
  AgentTaskItem,
  AutomationItem,
  BotItem,
  BotItemStatus,
  MonitorCounts,
  MonitorSnapshot,
  StepStatus,
  ToolActivityItem
} from './protocol'
import { formatDurationMs, formatTokens } from './utils'

export type MonitorTab = 'monitoring' | 'tasks' | 'agents' | 'tools' | 'history'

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

async function focusTask(task: {
  id: string
  workspaceId: string | null
  terminalId: string | null
  hostName?: string | null
  workspaceName?: string | null
  isRemote?: boolean
}): Promise<void> {
  set(busyActionIdAtom, task.id)
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('monitor.focusTask', {
      workspaceId: task.workspaceId,
      terminalId: task.terminalId,
      hostName: task.hostName ?? null,
      workspaceName: task.workspaceName ?? null,
      isRemote: Boolean(task.isRemote)
    })
    set(feedbackAtom, {
      tone: res.ok ? 'success' : 'warning',
      message: res.message ?? (res.ok ? '已跳转' : '未能跳转')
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
    })
  )
  void loadSnapshot(false, ctx.signal)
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

function BotItemCard(props: { item: BotItem }) {
  const { item } = props
  const isNeedsYou = item.status === 'needs_you'
  const isWaiting = item.status === 'waiting'

  const metaParts: string[] = []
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

  return (
    <Box
      key={`bot-item:${item.uid}`}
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
        <Text muted size="xs">
          {`验收标准：${item.doneMeans}`}
        </Text>
      ) : null}

      {metaParts.length > 0 ? (
        <Text muted size="xs" truncate>
          {metaParts.join(' · ')}
        </Text>
      ) : null}
    </Box>
  )
}

function AgentTaskCard(props: { task: AgentTaskItem; busyId: string | null }) {
  const { task, busyId } = props
  const attention = isAttentionState(task.state)
  const isBusy = busyId === task.id

  const metaParts: string[] = []
  if (task.projectName) metaParts.push(task.projectName)
  if (task.workspaceName && task.workspaceName !== task.projectName) {
    metaParts.push(task.workspaceName)
  }
  if (task.branch) metaParts.push(task.branch)
  if (task.pathShort) metaParts.push(task.pathShort)

  const tokenText = formatTokens(task.totalTokens)
  const extraMeta: string[] = []
  if (task.messageCount !== null && task.messageCount > 0) {
    extraMeta.push(`${task.messageCount} 条消息`)
  }
  if (tokenText) extraMeta.push(tokenText)

  const breakdownText = formatToolBreakdown(task.toolBreakdown)
  const progress = task.progress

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

      {metaParts.length > 0 ? (
        <Text muted size="xs" truncate>
          {metaParts.join(' · ')}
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
          tone={attention ? 'warning' : 'neutral'}
          icon={task.isRemote ? 'cloud' : task.terminalId ? 'terminal' : 'open-external'}
          disabled={!task.canFocus || isBusy}
          tooltip={
            task.isRemote
              ? `查看远端主机 ${task.hostName} 上的 ${task.workspaceName}`
              : `切换到 ${task.workspaceName}${task.terminalTitle ? ` (${task.terminalTitle})` : ''}`
          }
          onPress={() => void focusTask(task)}
        >
          {task.isRemote ? `远端 · ${task.hostName}` : task.terminalId ? '跳转终端' : '打开工作区'}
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

function MonitoringDashboard(props: {
  attentionAgents: AgentTaskItem[]
  needsYouItems: BotItem[]
  workingAgents: AgentTaskItem[]
  activeBotItems: BotItem[]
  unreadIdleAgents: AgentTaskItem[]
  busyId: string | null
  hasFilter: boolean
}) {
  const {
    attentionAgents,
    needsYouItems,
    workingAgents,
    activeBotItems,
    unreadIdleAgents,
    busyId,
    hasFilter
  } = props

  const hasNeedsYou = attentionAgents.length > 0 || needsYouItems.length > 0
  const hasAnyContent =
    hasNeedsYou ||
    workingAgents.length > 0 ||
    activeBotItems.length > 0 ||
    unreadIdleAgents.length > 0

  if (!hasAnyContent) {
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
            <BotItemCard key={`mon-bot:${item.uid}`} item={item} />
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
            <BotItemCard key={`mon-active-bot:${item.uid}`} item={item} />
          ))}
        </Stack>
      ) : null}

      {unreadIdleAgents.length > 0 ? (
        <Stack gap="xs">
          <Row justify="between" align="center">
            <Text weight="semibold" size="sm">
              最近未读会话（空闲待命）
            </Text>
            <Badge tone="warning">{unreadIdleAgents.length}</Badge>
          </Row>
          {unreadIdleAgents.slice(0, 8).map((task) => (
            <AgentTaskCard key={`mon-unread:${task.id}`} task={task} busyId={busyId} />
          ))}
        </Stack>
      ) : null}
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
            const contextParts: string[] = []
            if (item.projectName) contextParts.push(item.projectName)
            if (item.workspaceName) contextParts.push(item.workspaceName)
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

                {contextParts.length > 0 ? (
                  <Text muted size="xs" truncate>
                    {contextParts.join(' · ')}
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
                          terminalId: item.terminalId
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
        const targetParts: string[] = []
        if (item.projectName) targetParts.push(item.projectName)
        if (item.workspaceName) targetParts.push(item.workspaceName)
        targetParts.push(item.workspaceMode === 'new-per-run' ? '每次新建工作区' : '复用工作区')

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
              {targetParts.join(' · ')} · {item.timezone}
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
  const offlineHosts = hosts.filter((h) => !h.reachable)

  // Build host filter options
  const hostNames = new Set<string>()
  for (const h of hosts) hostNames.add(h.name)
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

  // Build project filter options
  const projectNames = new Set<string>()
  for (const p of snapshot?.projects ?? []) projectNames.add(p.name)
  for (const t of snapshot?.tasks ?? []) {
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
        [item.title, item.botName, item.doneMeans, item.question, item.waitReason, item.chatTitle],
        query
      )
    })
  }

  const attentionAgents = filterTasks((t) => isAttentionState(t.state))
  const workingAgents = filterTasks((t) => t.state === 'working')
  const unreadIdleAgents = filterTasks((t) => t.state === 'idle' && t.unread)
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
          {activeTab !== 'tasks' && projectOptions.length > 2 ? (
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
              attentionAgents={attentionAgents}
              needsYouItems={needsYouBotItems}
              workingAgents={workingAgents}
              activeBotItems={activeBotItems}
              unreadIdleAgents={unreadIdleAgents}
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
                    : '当 Leeonn / Workerr / scientist 等 Bot 建立任务卡后，将在此展示真实推进状态与结项记录。'
                }
              />
            ) : (
              <Stack gap="xs">
                {allBotItems.map((item) => (
                  <BotItemCard key={item.uid} item={item} />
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
                  : '在本机或已配对远端主机启动 Agent 后，这里会统一展示全部会话状态。'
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
