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
import type {
  AgentState,
  AgentTaskItem,
  AutomationItem,
  MonitorSnapshot,
  ToolActivityItem
} from './protocol'
import { formatDurationMs } from './utils'

export type MonitorTab = 'all' | 'working' | 'attention' | 'done' | 'tools' | 'automations'

type FeedbackState = {
  tone: Tone
  message: string
} | null

const snapshotAtom = atom<MonitorSnapshot | null>('monitor.snapshot', null)
const loadingAtom = atom<boolean>('monitor.loading', true)
const errorAtom = atom<string | null>('monitor.error', null)
const activeTabAtom = atom<MonitorTab>('monitor.tab', 'all', { persist: 'plugin' })
const searchQueryAtom = atom<string>('monitor.query', '')
const projectFilterAtom = atom<string>('monitor.projectFilter', '__all__')
const groupByProjectAtom = atom<boolean>('monitor.groupByProject', true, { persist: 'plugin' })
const feedbackAtom = atom<FeedbackState>('monitor.feedback', null)
const busyActionIdAtom = atom<string | null>('monitor.busyActionId', null)

function stateLabel(state: AgentState): string {
  switch (state) {
    case 'blocked':
      return '待审批'
    case 'waiting':
      return '待回复'
    case 'working':
      return '运行中'
    case 'done':
      return '已完成'
  }
}

function stateTone(state: AgentState): Tone {
  switch (state) {
    case 'blocked':
      return 'danger'
    case 'waiting':
      return 'warning'
    case 'working':
      return 'accent'
    case 'done':
      return 'success'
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

function formatTokens(tokens: number | null): string | null {
  if (tokens === null || tokens <= 0) return null
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tokens`
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k tokens`
  return `${tokens} tokens`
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
}): Promise<void> {
  set(busyActionIdAtom, task.id)
  set(feedbackAtom, null)
  try {
    const res = await plugin.request('monitor.focusTask', {
      workspaceId: task.workspaceId,
      terminalId: task.terminalId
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

function TaskCard(props: { task: AgentTaskItem; busyId: string | null }) {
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

  return (
    <Box
      key={task.id}
      padding="sm"
      radius="md"
      border={attention ? (task.state === 'blocked' ? 'danger' : 'warning') : true}
      background={attention ? 'warning' : 'card'}
      gap="xs"
    >
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center" wrap>
          <Badge tone={stateTone(task.state)}>{stateLabel(task.state)}</Badge>
          {task.agent ? <Badge tone="neutral">{task.agent}</Badge> : null}
          {task.focused ? <Badge tone="accent">当前焦点</Badge> : null}
          {task.source === 'session' ? <Badge tone="neutral">历史会话</Badge> : null}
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

      {task.startedAt !== null && task.state !== 'done' ? (
        <Text muted size="xs">
          已进行 <RelativeTime at={task.startedAt} format="duration" muted />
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

      <Row gap="xs" align="center" wrap>
        <Button
          key={`${task.id}:focus`}
          size="xs"
          variant={attention ? 'solid' : 'outline'}
          tone={attention ? 'warning' : 'neutral'}
          icon={task.terminalId ? 'terminal' : 'open-external'}
          disabled={!task.canFocus || isBusy}
          tooltip={`切换到 ${task.workspaceName}${task.terminalTitle ? ` (${task.terminalTitle})` : ''}`}
          onPress={() => void focusTask(task)}
        >
          {task.terminalId ? '跳转终端' : '打开工作区'}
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

function renderTaskCollection(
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
          <TaskCard key={task.id} task={task} busyId={busyId} />
        ))}
      </Stack>
    )
  }

  // Group non-attention tasks by project while keeping attention tasks pinned on top.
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
              优先处理（待审批 / 待回复）
            </Text>
            <Badge tone="warning">{attentionTasks.length}</Badge>
          </Row>
          {attentionTasks.map((task) => (
            <TaskCard key={task.id} task={task} busyId={busyId} />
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
                <TaskCard key={task.id} task={task} busyId={busyId} />
              ))}
            </Stack>
          </Collapsible>
        )
      })}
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
                  参数：{item.inputSummary}
                </Text>

                {item.outputSummary ? (
                  <Text size="xs" muted truncate>
                    结果：{item.outputSummary}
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

export default function GlobalAgentMonitorPanel() {
  const snapshot = read(snapshotAtom)
  const loading = read(loadingAtom)
  const error = read(errorAtom)
  const activeTab = read(activeTabAtom)
  const query = read(searchQueryAtom).trim()
  const projectFilter = read(projectFilterAtom)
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
        <Skeleton shape="block" label="正在聚合全机项目与 Agent 状态" />
        <Skeleton shape="text" lines={4} label="正在加载任务列表" />
      </Stack>
    )
  }

  const counts = snapshot?.counts ?? {
    total: 0,
    working: 0,
    attention: 0,
    blocked: 0,
    waiting: 0,
    done: 0,
    automations: 0,
    enabledAutomations: 0,
    toolsRunning: 0,
    toolsTotal: 0
  }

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

  const filterTasks = (predicate: (task: AgentTaskItem) => boolean): AgentTaskItem[] => {
    return (snapshot?.tasks ?? []).filter((task) => {
      if (!predicate(task)) return false
      if (effectiveProjectFilter !== '__all__' && task.projectName !== effectiveProjectFilter) {
        return false
      }
      return matchesSearch(
        [
          task.title,
          task.taskTitle,
          task.projectName,
          task.workspaceName,
          task.branch,
          task.agent,
          task.terminalTitle,
          task.latestTool?.tool,
          task.latestTool?.inputSummary
        ],
        query
      )
    })
  }

  const allTasks = filterTasks(() => true)
  const workingTasks = filterTasks((t) => t.state === 'working')
  const attentionTasks = filterTasks((t) => isAttentionState(t.state))
  const doneTasks = filterTasks((t) => t.state === 'done')

  return (
    <Stack gap="sm">
      {/* Header */}
      <Row justify="between" align="center" gap="xs">
        <Stack gap="none">
          <Heading level={2}>全局 Agent 总览</Heading>
          {snapshot ? (
            <Text muted size="xs">
              更新于 <RelativeTime at={snapshot.updatedAt} format="short" muted />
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

      {/* Overview Stats */}
      <Grid minItemWidth="xs" gap="xs">
        <StatTile label="总计" value={counts.total} />
        <StatTile label="运行中" value={counts.working} tone={counts.working > 0 ? 'accent' : 'neutral'} />
        <StatTile
          label="待处理"
          value={counts.attention}
          tone={counts.attention > 0 ? 'warning' : 'neutral'}
          highlight={counts.attention > 0}
        />
        <StatTile label="已完成" value={counts.done} tone={counts.done > 0 ? 'success' : 'neutral'} />
        <StatTile label="自动化" value={counts.automations} />
      </Grid>

      {/* High-priority attention callout */}
      {counts.attention > 0 && activeTab !== 'attention' ? (
        <Callout
          tone="warning"
          icon="warning"
          title={`有 ${counts.attention} 个 Agent 会话等待处理`}
        >
          <Row justify="between" align="center" gap="xs" wrap>
            <Text size="xs">
              待审批 {counts.blocked} · 待回复 {counts.waiting}，已自动置顶显示。
            </Text>
            <Button
              key="callout:view-attention"
              size="xs"
              variant="outline"
              tone="warning"
              onPress={() => set(activeTabAtom, 'attention')}
            >
              查看待处理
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

      {/* Search + Project Filter + Group Toggle */}
      <Stack gap="xs">
        <Input
          label="搜索任务"
          labelHidden
          type="search"
          placeholder="搜索项目、Worktree、分支、会话或工具..."
          value={read(searchQueryAtom)}
          onChange={(val) => set(searchQueryAtom, val)}
        />
        <Row justify="between" align="center" gap="xs" wrap>
          {projectOptions.length > 2 ? (
            <Select
              label="按项目筛选"
              labelHidden
              value={effectiveProjectFilter}
              options={projectOptions}
              onChange={(val) => set(projectFilterAtom, val)}
            />
          ) : null}
          {activeTab !== 'tools' && activeTab !== 'automations' ? (
            <Switch
              label="按项目分组"
              checked={groupByProject}
              onChange={(checked) => set(groupByProjectAtom, checked)}
            />
          ) : null}
        </Row>
      </Stack>

      {/* Main View Tabs */}
      <Tabs
        label="状态视图"
        value={activeTab}
        onChange={(value) => set(activeTabAtom, value as MonitorTab)}
      >
        <Tab value="all" label="全部">
          {activeTab === 'all'
            ? renderTaskCollection(
                allTasks,
                groupByProject,
                busyId,
                query || effectiveProjectFilter !== '__all__' ? '没有匹配的任务' : '当前无活跃或历史任务',
                query || effectiveProjectFilter !== '__all__'
                  ? '请尝试调整搜索关键词或项目筛选条件。'
                  : '在任意工作区启动 Agent 后，这里会实时汇总全部进度与状态。'
              )
            : null}
        </Tab>

        <Tab value="working" label="运行中">
          {activeTab === 'working'
            ? renderTaskCollection(
                workingTasks,
                groupByProject,
                busyId,
                '暂无运行中的 Agent',
                '当前所有 Agent 均处于空闲或已完成状态，有新任务启动时将自动推送显示。'
              )
            : null}
        </Tab>

        <Tab value="attention" label="待处理">
          {activeTab === 'attention'
            ? renderTaskCollection(
                attentionTasks,
                false,
                busyId,
                '暂无待审批或待回复会话',
                '当前没有被卡住等待你确认的 Agent，所有会话都在顺利推进或已完成。'
              )
            : null}
        </Tab>

        <Tab value="done" label="最近完成">
          {activeTab === 'done'
            ? renderTaskCollection(
                doneTasks,
                groupByProject,
                busyId,
                '暂无最近完成的任务',
                '当 Agent 完成任务或读取到历史会话记录时，将在此展示并支持一键恢复。'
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

        <Tab value="automations" label="自动化">
          {activeTab === 'automations' ? (
            <AutomationList
              items={snapshot?.automations ?? []}
              hasAutomations={snapshot?.capabilities.hasAutomations ?? false}
              query={query}
              projectFilter={effectiveProjectFilter}
            />
          ) : null}
        </Tab>
      </Tabs>
    </Stack>
  )
}
