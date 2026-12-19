import { assert, test } from 'orca/testing'
import {
  buildProgressFromDispatches,
  classifyToolCategory,
  computeBotItemProgress,
  createEmptyToolBreakdown,
  createIncrementalTaskState,
  extractChecklistFromTexts,
  formatToolBreakdown,
  parseProgressFromToolCall,
  recordToolInBreakdown
} from './progress-parser'

const NOW = 1_760_000_000_000

test('parses Codex update_plan with exact percentage and current step', () => {
  const progress = parseProgressFromToolCall({
    tool: 'update_plan',
    phase: 'before',
    now: NOW,
    input: {
      plan: [
        { step: 'Inspect CLI output', status: 'completed' },
        { step: 'Implement cross-host collector', status: 'completed' },
        { step: 'Render Progress component', status: 'in_progress' },
        { step: 'Run full plugin validation', status: 'pending' }
      ]
    }
  })

  assert.ok(progress)
  assert.equal(progress.completedCount, 2)
  assert.equal(progress.totalCount, 4)
  assert.equal(progress.percent, 50)
  assert.equal(progress.currentStepTitle, 'Render Progress component')
  assert.deepEqual(
    progress.steps.map((s) => [s.title, s.status]),
    [
      ['Inspect CLI output', 'completed'],
      ['Implement cross-host collector', 'completed'],
      ['Render Progress component', 'in_progress'],
      ['Run full plugin validation', 'pending']
    ]
  )
})

test('parses Claude Code TodoWrite and generic todo_write with activeForm priority', () => {
  const progress = parseProgressFromToolCall({
    tool: 'TodoWrite',
    phase: 'before',
    now: NOW,
    input: {
      todos: [
        { content: 'Read worker.ts', status: 'completed' },
        { content: 'Add step parser', status: 'in_progress', activeForm: '正在编写步骤解析器' },
        { content: 'Write unit tests', status: 'pending' }
      ]
    }
  })

  assert.ok(progress)
  assert.equal(progress.completedCount, 1)
  assert.equal(progress.totalCount, 3)
  assert.equal(progress.percent, 33)
  assert.equal(progress.currentStepTitle, '正在编写步骤解析器')

  const generic = parseProgressFromToolCall({
    tool: 'mcp:todo_write',
    phase: 'before',
    now: NOW,
    input: {
      todos: [
        { content: 'Step A', status: 'done' },
        { content: 'Step B', status: 'done' }
      ]
    }
  })
  assert.ok(generic)
  assert.equal(generic.percent, 100)
  assert.equal(generic.currentStepTitle, null)
})

test('tracks Claude Code incremental TaskCreate and TaskUpdate across before/after phases', () => {
  const state = createIncrementalTaskState()

  // Create task 1 (before + after returning real id)
  parseProgressFromToolCall({
    tool: 'TaskCreate',
    phase: 'before',
    incrementalState: state,
    now: NOW,
    input: { subject: 'Parse CLI output', activeForm: '解析 CLI 输出中' }
  })
  const afterCreate1 = parseProgressFromToolCall({
    tool: 'TaskCreate',
    phase: 'after',
    incrementalState: state,
    now: NOW + 100,
    input: { subject: 'Parse CLI output', activeForm: '解析 CLI 输出中' },
    output: { taskId: 'task-1' }
  })
  assert.ok(afterCreate1)
  assert.equal(afterCreate1.totalCount, 1)
  assert.equal(afterCreate1.completedCount, 0)

  // Create task 2 and task 3
  parseProgressFromToolCall({
    tool: 'TaskCreate',
    phase: 'after',
    incrementalState: state,
    now: NOW + 200,
    input: { subject: 'Build panel UI' },
    output: { taskId: 'task-2' }
  })
  parseProgressFromToolCall({
    tool: 'TaskCreate',
    phase: 'after',
    incrementalState: state,
    now: NOW + 300,
    input: { subject: 'Temporary task' },
    output: { taskId: 'task-3' }
  })

  // Update task-1 to completed, task-2 to in_progress, delete task-3
  parseProgressFromToolCall({
    tool: 'TaskUpdate',
    phase: 'before',
    incrementalState: state,
    now: NOW + 400,
    input: { taskId: 'task-1', status: 'completed' }
  })
  parseProgressFromToolCall({
    tool: 'TaskUpdate',
    phase: 'before',
    incrementalState: state,
    now: NOW + 500,
    input: { taskId: 'task-2', status: 'in_progress', activeForm: '正在重构面板' }
  })
  const afterDelete = parseProgressFromToolCall({
    tool: 'TaskUpdate',
    phase: 'before',
    incrementalState: state,
    now: NOW + 600,
    input: { taskId: 'task-3', status: 'deleted' }
  })

  assert.ok(afterDelete)
  assert.equal(afterDelete.completedCount, 1)
  assert.equal(afterDelete.totalCount, 2)
  assert.equal(afterDelete.percent, 50)
  assert.equal(afterDelete.currentStepTitle, '正在重构面板')
})

test('parses Antigravity update_steps with done/skipped/failed statuses', () => {
  const progress = parseProgressFromToolCall({
    tool: 'default_api:update_steps',
    phase: 'before',
    now: NOW,
    input: {
      steps: [
        { title: 'Collect CLI schema', status: 'done' },
        { title: 'Build worker aggregation', status: 'done' },
        { title: 'Skip optional bench', status: 'skipped' },
        { title: 'Verify panel check', status: 'failed' },
        { title: 'Commit changes', status: 'in_progress' }
      ]
    }
  })

  assert.ok(progress)
  assert.equal(progress.completedCount, 2)
  assert.equal(progress.totalCount, 5)
  assert.equal(progress.percent, 40)
  assert.equal(progress.currentStepTitle, 'Commit changes')
  assert.deepEqual(
    progress.steps.map((s) => s.status),
    ['completed', 'completed', 'skipped', 'failed', 'in_progress']
  )
})

test('classifies tools and formats tool breakdown summary', () => {
  assert.equal(classifyToolCategory('read_file'), 'read')
  assert.equal(classifyToolCategory('Grep'), 'read')
  assert.equal(classifyToolCategory('edit_file'), 'edit')
  assert.equal(classifyToolCategory('Write'), 'edit')
  assert.equal(classifyToolCategory('Bash'), 'command')
  assert.equal(classifyToolCategory('run_command'), 'command')
  assert.equal(classifyToolCategory('update_steps'), 'other')

  let breakdown = createEmptyToolBreakdown()
  breakdown = recordToolInBreakdown(breakdown, 'read_file')
  breakdown = recordToolInBreakdown(breakdown, 'grep_search')
  breakdown = recordToolInBreakdown(breakdown, 'edit_file')
  breakdown = recordToolInBreakdown(breakdown, 'Bash')
  assert.deepEqual(breakdown, { read: 2, edit: 1, command: 1, other: 0, total: 4 })
  assert.equal(formatToolBreakdown(breakdown), '读 2 · 改 1 · 命令 1')
})

test('extracts Markdown checklists across texts and updates step statuses chronologically', () => {
  const steps = extractChecklistFromTexts([
    '任务计划：\n- [ ] 设计协议\n- [ ] 实现 Worker\n- [ ] 补齐测试',
    '最新进展：\n- [x] 设计协议\n- [~] 实现 Worker'
  ])
  assert.deepEqual(
    steps.map((s) => [s.title, s.status]),
    [
      ['设计协议', 'completed'],
      ['实现 Worker', 'in_progress'],
      ['补齐测试', 'pending']
    ]
  )
})

test('computes 4-tier Bot item progress: agent-todo > item-checklist > dispatches > phase fallback', () => {
  // Priority 1: Live Agent todo overrides checklist & dispatches
  const p1 = computeBotItemProgress({
    status: 'in_progress',
    agentProgress: {
      sourceTool: 'update_steps',
      completedCount: 3,
      totalCount: 5,
      percent: 60,
      currentStepTitle: '实现独立任务详情页',
      steps: [
        { title: '步骤 1', status: 'completed' },
        { title: '步骤 2', status: 'completed' },
        { title: '步骤 3', status: 'completed' },
        { title: '实现独立任务详情页', status: 'in_progress' },
        { title: '步骤 5', status: 'pending' }
      ],
      updatedAt: NOW
    },
    checklistTexts: ['- [x] 清单 A\n- [ ] 清单 B'],
    links: [
      { kind: 'dispatch', ref: 'd1', title: '子任务 1', state: 'completed', agent: 'codex' },
      { kind: 'dispatch', ref: 'd2', title: '子任务 2', state: 'working', agent: 'claude' }
    ]
  })
  assert.equal(p1.mode, 'steps')
  assert.equal(p1.source, 'agent-todo')
  assert.equal(p1.percent, 60)
  assert.equal(p1.completedCount, 3)
  assert.equal(p1.totalCount, 5)
  assert.match(p1.summary, /实现独立任务详情页/)

  // Priority 2: Markdown checklist (>= 2 items) overrides dispatches
  const p2 = computeBotItemProgress({
    status: 'in_progress',
    checklistTexts: ['- [x] 核对字段\n- [x] 完成解析\n- [ ] 渲染面板\n- [ ] 运行校验'],
    links: [
      { kind: 'dispatch', ref: 'd1', title: '子任务 1', state: 'completed', agent: 'codex' },
      { kind: 'dispatch', ref: 'd2', title: '子任务 2', state: 'working', agent: 'claude' }
    ]
  })
  assert.equal(p2.mode, 'steps')
  assert.equal(p2.source, 'item-checklist')
  assert.equal(p2.percent, 50)
  assert.equal(p2.completedCount, 2)
  assert.equal(p2.totalCount, 4)

  // Priority 3: Multiple non-stopped dispatches (excludes stopped retries)
  const disp = buildProgressFromDispatches([
    { kind: 'dispatch', ref: 'd-old', title: '旧重试任务', state: 'stopped', agent: 'codex' },
    { kind: 'dispatch', ref: 'd1', title: '前端改造', state: 'completed', agent: 'antigravity' },
    { kind: 'dispatch', ref: 'd2', title: '后端采集', state: 'completed', agent: 'antigravity' },
    { kind: 'dispatch', ref: 'd3', title: '集成验收', state: 'working', agent: 'claude' }
  ])
  assert.ok(disp)
  assert.equal(disp.source, 'dispatches')
  assert.equal(disp.completedCount, 2)
  assert.equal(disp.totalCount, 3)
  assert.equal(disp.percent, 67)
  assert.match(disp.label, /关联执行 2\/3 完成 \(67%\)/)

  const p3 = computeBotItemProgress({
    status: 'in_progress',
    checklistTexts: ['- [ ] 仅 1 条不触发 checklist'],
    links: [
      { kind: 'dispatch', ref: 'd-old', title: '旧重试任务', state: 'stopped', agent: 'codex' },
      { kind: 'dispatch', ref: 'd1', title: '模块 A', state: 'completed', agent: 'codex' },
      { kind: 'dispatch', ref: 'd2', title: '模块 B', state: 'working', agent: 'claude' }
    ]
  })
  assert.equal(p3.source, 'dispatches')
  assert.equal(p3.percent, 50)

  // Priority 4: Phase status fallbacks
  const pDone = computeBotItemProgress({ status: 'done' })
  assert.equal(pDone.mode, 'phase')
  assert.equal(pDone.percent, 100)
  assert.match(pDone.label, /已结项/)

  const pCancel = computeBotItemProgress({ status: 'cancelled' })
  assert.equal(pCancel.mode, 'cancelled')
  assert.equal(pCancel.percent, null)

  const pNeeds = computeBotItemProgress({ status: 'needs_you' })
  assert.equal(pNeeds.mode, 'phase')
  assert.equal(pNeeds.percent, 85)

  const pWait = computeBotItemProgress({ status: 'waiting', waitReason: '等待 H800 压测结束' })
  assert.equal(pWait.mode, 'phase')
  assert.equal(pWait.percent, 50)
  assert.match(pWait.summary, /H800/)

  const pProg = computeBotItemProgress({
    status: 'in_progress',
    activeAgentTool: {
      tool: 'edit_file',
      status: 'running',
      inputSummary: 'path=src/panel.tsx',
      durationMs: null,
      startedAt: NOW
    }
  })
  assert.equal(pProg.mode, 'indeterminate')
  assert.equal(pProg.percent, null)
  assert.match(pProg.label, /edit_file/)

  const pPlan = computeBotItemProgress({ status: 'planned' })
  assert.equal(pPlan.mode, 'phase')
  assert.equal(pPlan.percent, 0)
})
