import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca/worker'
import { parseWorktreePsResult } from './orca-cli'
import { decodeLedger, encodeLedger, prune } from './ledger'
import { RelayUnavailable } from './summary'
import { ProgressTracker } from './tracking'
import type { AgentTaskItem } from './protocol'

const now = Date.now()
const summary = { stage: '测试', percent: 70, summary: '已接入，待复核' }
function store() {
  let data: JsonValue = null
  return {
    async get() { return data },
    async set(_key: string, value: JsonValue) { data = value }
  }
}
function sample(session = 'test', question = '目标', said = '回复', at = now) {
  const [row] = parseWorktreePsResult({ worktrees: [{ agents: [{
    orcaSessionId: session, state: 'done', updatedAt: at, prompt: question, lastAssistantMessage: said
  }] }] }, { id: 'env', name: 'remoteA', isRemote: true }, now)
  const task = { ...row, id: session, projectName: 'project', source: 'cli', progress: null } as unknown as AgentTaskItem
  return { row, task }
}
function run(tracker: ProgressTracker, s = sample(), time = now) {
  tracker.reconcile([s.task], [s.row], time)
  return s.task.tracking!
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0))

test('both views of a tracked session receive journal data without persisting it', async () => {
  const storage = store()
  const tracker = new ProgressTracker(storage, () => {})
  await tracker.load()
  const { row, task } = sample()
  const second = { ...task, id: 'alternate' }
  tracker.reconcile([task, second], [row], now, t => {
    t.conversation = { agents: [], partial: true, stale: false, sampledAt: now }
    return false
  })
  assert.equal(task.conversation?.partial, true)
  assert.equal(second.conversation?.partial, true)
  await tick()
  assert.ok(!JSON.stringify(decodeLedger(await storage.get())).includes('sampledAt'))
  tracker.dispose()
})

test('seed 24 hours, keep idle and missing sessions, persist completion and reopen only for a new question', async () => {
  const storage = store()
  const first = new ProgressTracker(storage, () => {})
  await first.load()
  const old = sample('old', 'old question', '', now - 86400001)
  assert.equal(run(first, old).status, 'available')
  const active = run(first)
  assert.equal(active.status, 'tracked')
  assert.equal(run(first, sample(), now + 864000000).status, 'tracked')
  run(first, old)
  await first.act('env:old', 'join', old.task.tracking!.question, now)
  assert.ok(run(first, old).manualPin)
  await first.act(active.key, 'complete', active.question, now)
  first.dispose()
  const second = new ProgressTracker(storage, () => {})
  await second.load()
  const cards: AgentTaskItem[] = []
  second.reconcile(cards, [], now + 999999)
  assert.equal(cards.length, 1)
  assert.equal(cards[0].sessionId, 'old')
  assert.ok(cards[0].tracking?.unavailable)
  assert.equal(run(second).status, 'completed')
  assert.equal(run(second, sample('test', '目标', '后台回复', now + 38000)).status, 'completed')
  assert.equal(run(second, sample('test', '', '', now + 39000)).status, 'completed')
  assert.equal(run(second, sample('test', '继续核对', '新指令', now + 40000)).status, 'tracked')
  await assert.rejects(second.act(active.key, 'complete', active.question, now))
  assert.equal(run(second, sample('new')).status, 'tracked')
  second.dispose()
})

test('cache survives restart, ignores timestamps, refreshes changed replies and honors native steps', async () => {
  const storage = store()
  let calls = 0
  const make = () => new ProgressTracker(storage, () => {}, async () => {
    calls++
    return []
  }, async () => summary)
  const first = make()
  await first.load()
  assert.ok(run(first).pending)
  run(first)
  await tick()
  assert.equal(run(first).estimate?.percent, 70)
  first.dispose()
  const next = make()
  await next.load()
  assert.equal(run(next, sample('test', '目标', '回复', now + 1)).estimate?.percent, 70)
  assert.equal(calls, 1)
  const changed = sample('test', '目标', '已测试', now + 2)
  assert.ok(run(next, changed).pending)
  await tick()
  assert.equal(calls, 2)
  const ready = run(next, changed)
  await next.act(ready.key, 'refresh', ready.question, now)
  run(next, changed)
  await tick()
  assert.equal(calls, 3)
  const plan = sample('plan')
  plan.task.progress = { sourceTool: 'update_plan', steps: [{ title: '验证', status: 'pending' }],
    percent: 0, completedCount: 0, totalCount: 1, updatedAt: now, currentStepTitle: '验证' }
  assert.equal(run(next, plan).pending, undefined)
  assert.equal(calls, 3)
  next.dispose()
})

test('failures use preview and back off, with two jobs at most and no updates after disposal', async () => {
  let attempts = 0
  const tracker = new ProgressTracker(store(), () => {}, async () => { attempts++; throw Error('unavailable') })
  await tracker.load()
  run(tracker)
  await tick()
  assert.equal(run(tracker).fallback, '回复')
  assert.equal(attempts, 1)
  run(tracker, sample(), now + 31_000)
  assert.equal(attempts, 2)
  tracker.dispose()

  let posts = 0
  const signals: AbortSignal[] = []
  const queued = new ProgressTracker(store(), () => { posts++ }, async (_host, _session, signal) => {
    signals.push(signal)
    return []
  }, async () => summary)
  await queued.load()
  const rows = ['a', 'b', 'c', 'd'].map(id => sample(id))
  queued.reconcile(rows.map(i => i.task), rows.map(i => i.row), now)
  assert.equal(signals.length, 2)
  queued.dispose()
  await tick()
  assert.ok(signals.every(s => s.aborted))
  assert.equal(posts, 0)
  assert.equal(signals.length, 2)
})

test('completing while a summary is pending discards the late result and allows undo', async () => {
  let release!: () => void
  const pause = new Promise<void>(resolve => { release = resolve })
  let posts = 0
  const storage = store()
  const t = new ProgressTracker(storage, () => { posts++ }, async () => [], async () => { await pause; return summary })
  await t.load()
  const v = run(t)
  await tick()
  await t.act(v.key, 'complete', v.question, now)
  release()
  await tick()
  assert.equal(posts, 0)
  assert.equal(run(t).status, 'completed')
  assert.ok(!JSON.stringify(await storage.get()).includes(summary.summary))
  await t.act(v.key, 'undo', v.question, now)
  assert.equal(run(t).status, 'tracked')
  t.dispose()
})

test('equal titles and IDs on different hosts remain isolated; an identical prefix is not the entire question', async () => {
  const tracker = new ProgressTracker(store(), () => {})
  await tracker.load()
  const question = '请验证'.repeat(55)
  const first = sample('same', question + '甲')
  const other = sample('same', question + '乙')
  other.task.hostId = 'runtime:local'
  other.row.hostId = 'local'
  const both = () => tracker.reconcile([first.task, other.task], [first.row, other.row], now)
  both()
  const v = first.task.tracking!
  await tracker.act(v.key, 'complete', v.question, now)
  both()
  assert.equal(first.task.tracking?.status, 'completed')
  assert.equal(other.task.tracking?.status, 'tracked')
  assert.equal(first.row.lastAsked, other.row.lastAsked)
  assert.equal(run(tracker, sample('same', question + '乙', '回复', now + 1)).status, 'tracked')
  tracker.dispose()
})

test('failed storage cannot silently lose completion; credentials stay out of storage', async () => {
  let fail = false
  const storage = store()
  const tracker = new ProgressTracker({ ...storage, async set(key, value) {
    if (fail) throw Error('disk')
    await storage.set(key, value)
  } }, () => {})
  await tracker.load()
  const s = sample('safe', 'TOKEN=do-not-store', 'password: do-not-store')
  s.task.title = 'Authorization: Bearer do-not-store'
  const v = run(tracker, s)
  await tick()
  assert.ok(!JSON.stringify(await storage.get()).includes('do-not-store'))
  fail = true
  await assert.rejects(tracker.act(v.key, 'complete', v.question, now))
  assert.equal(run(tracker, s).status, 'tracked')
  tracker.dispose()
})

test('a newer prompt supersedes the in-flight estimate without stale posts', async () => {
  let old!: () => void
  const pause = new Promise<void>(resolve => { old = resolve })
  let posts = 0
  const tracker = new ProgressTracker(store(), () => { posts++ }, async () => [], async input => {
    if (input.goal === '旧问题') await pause
    return { ...summary, summary: input.goal }
  })
  await tracker.load()
  run(tracker, sample('id', '旧问题'))
  await tick()
  const newer = sample('id', '新问题', '回复', now + 1000)
  run(tracker, newer)
  old()
  await tick()
  assert.equal(posts, 1)
  assert.equal(run(tracker, newer).estimate?.summary, '新问题')
  tracker.dispose()
})

test('malformed or unreadable ledgers are never overwritten', async () => {
  for (const raw of [null, 4, [], {}, { initializedAt: 1, seen: [], completed: {}, tracked: {}, aiSummaries: {} },
      { initializedAt: '1', seen: {}, completed: {}, tracked: {}, aiSummaries: {} },
      { initializedAt: 1, seen: {}, completed: {}, tracked: { orphan: {} }, aiSummaries: {} }]) {
    let writes = 0
    const tracker = new ProgressTracker({ async get() {
      if (raw === null) throw Error('missing permission')
      return raw as JsonValue
    }, async set() { writes++ } }, () => {})
    await tracker.load()
    run(tracker)
    await tick()
    assert.ok(tracker.storageError)
    assert.equal(writes, 0)
  }
})

test('an empty completed question requires a non-synthetic question newer than completion', async () => {
  const t = new ProgressTracker(store(), () => {})
  await t.load()
  const v = run(t, sample('test', '', '回复'))
  await t.act(v.key, 'complete', v.question, now + 200)
  assert.equal(run(t, sample('test', '历史', '回复', now + 100)).status, 'completed')
  assert.equal(run(t, sample('test', '', '系统活动', now + 300)).status, 'completed')
  assert.equal(run(t, sample('test', '继续', '回复', now + 400)).status, 'tracked')
  t.dispose()
})

test('atomic action failure with concurrent reconcile, double clicks and disposal leaves no dirty writes', async () => {
  const storage = store()
  let reject!: () => void
  let calls = 0
  const tracker = new ProgressTracker({ ...storage, async set(key, value) {
    calls++
    if (calls === 2) await new Promise<void>((_, fail) => { reject = () => fail(Error('disk')) })
    await storage.set(key, value)
  } }, () => {})
  await tracker.load()
  const v = run(tracker)
  await tick()
  const action = () => tracker.act(v.key, 'complete', v.question, now)
  const p = action()
  await tick()
  await assert.rejects(action())
  assert.equal(run(tracker, sample('test', '目标', '新回复', now + 500)).status, 'tracked')
  reject()
  await assert.rejects(p)
  await tick()
  assert.ok(decodeLedger(await storage.get()).tracked[v.key])
  const pending = action()
  tracker.dispose()
  await assert.rejects(pending)
  assert.equal(calls, 2)
})

test('offline completion and undo preserve saved steps through restart until the next working turn', async () => {
  const storage = store()
  const t = new ProgressTracker(storage, () => {})
  await t.load()
  const s = sample()
  s.task.progress = { sourceTool: 'plan', currentStepTitle: '验证', totalCount: 1, completedCount: 0,
    percent: 0, updatedAt: now, steps: [{ title: '验证', status: 'pending' }] }
  const { key, question } = run(t, s)
  t.reconcile([], [], now)
  await t.act(key, 'complete', question, now)
  t.reconcile([], [], now)
  await t.act(key, 'undo', question, now)
  t.dispose()
  const next = new ProgressTracker(storage, () => {})
  await next.load()
  const cards: AgentTaskItem[] = []
  next.reconcile(cards, [], now)
  assert.equal(cards[0].progress?.currentStepTitle, '验证')
  const live = sample()
  live.task.state = 'working'
  run(next, live)
  assert.equal(live.task.progress, null)
  next.dispose()
})

test('working churn waits for idle, brief missing previews reuse cache and the switch persists', async () => {
  const storage = store()
  let calls = 0
  const make = () => new ProgressTracker(storage, () => {}, async () => { calls++; return [] }, async () => summary)
  const t = make()
  await t.load()
  for (const reply of ['a', 'b', 'c']) {
    const s = sample('test', '目标', reply)
    s.task.state = 'working'
    assert.ok(!run(t, s).pending)
  }
  assert.equal(calls, 0)
  run(t)
  await tick()
  assert.ok(run(t, sample('test', '目标', '', now + 10)).estimate)
  await t.setAI(false)
  t.dispose()
  const next = make()
  await next.load()
  assert.equal(next.aiEnabled, false)
  const newer = sample('test', '新目标', '新回复', now + 20)
  const v = run(next, newer)
  await assert.rejects(next.act(v.key, 'refresh', v.question, now))
  assert.equal(calls, 1)
  await next.setAI(true)
  run(next, newer)
  assert.equal(calls, 2)
  next.dispose()
})

test('preflight blocks CLI when configuration is missing; repeated relay failures pause other sessions', async () => {
  let reads = 0
  let checks = 0
  const t = new ProgressTracker(store(), () => {}, async () => { reads++; return [] }, async () => summary,
    async () => { checks++; throw new RelayUnavailable(true) })
  await t.load()
  run(t)
  await tick()
  run(t, sample('second'))
  assert.equal(checks, 1)
  assert.equal(reads, 0)
  t.dispose()
  const fail = new ProgressTracker(store(), () => {}, async () => { reads++; return [] }, async () => { throw Error() })
  await fail.load()
  for (let i = 0; i < 6; i++) {
    run(fail, sample('s' + i))
    await tick()
  }
  assert.equal(reads, 3)
  fail.dispose()
})

test('ledger prunes inactive history and packs large active snapshots below the per-key limit', () => {
  const data = decodeLedger(null)
  for (let i = 0; i < 500; i++) {
    const key = 'env:' + i
    const card = { hostId: 'env', hostName: 'host', sessionId: String(i), title: '对话'.repeat(45),
      workspaceName: 'workspace', projectName: 'project', updatedAt: now }
    const item = { firstAt: now, manualPin: false, card }
    data.seen[key] = { question: 'x'.repeat(64), sourceHash: 's'.repeat(64), updatedAt: now }
    if (i < 350) data.tracked[key] = item
    else data.completed[key] = { ...data.seen[key], ...item, completedAt: now - i }
  }
  prune(data, new Set(), now)
  assert.equal(Object.keys(data.completed).length, 128)
  const packed = encodeLedger(data)
  assert.ok(new TextEncoder().encode(packed).length < 262144)
  assert.equal(Object.keys(decodeLedger(JSON.parse(packed)).tracked).length, 350)
})

test('synthetic timestamps admit waiting and blocked but no completion while active or failed', async () => {
  const t = new ProgressTracker(store(), () => {})
  await t.load()
  for (const state of ['blocked', 'waiting', 'working', 'idle'] as const) {
    const s = sample(state)
    s.task.state = state
    if (state === 'idle') s.task.outcome = 'failure'
    s.row.syntheticTime = true
    const v = run(t, s)
    assert.equal(v.status, 'tracked')
    await assert.rejects(t.act(v.key, 'complete', v.question, now))
  }
  t.dispose()
})
