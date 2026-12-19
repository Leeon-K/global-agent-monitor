import { assert, test } from 'orca/testing'
import {
  classifyToolCategory,
  createEmptyToolBreakdown,
  createIncrementalTaskState,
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
