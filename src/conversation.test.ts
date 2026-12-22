import { assert, test } from 'orca/testing'
import { ConversationCache, parseJournal } from './conversation'
import { BATCH, journalQuery, readJournal } from './journal-reader'
import { execFile } from 'node:child_process'

const REMOTE = 'example-env-id'
const now = 1800000000000
const sid = '00000000-0000-4000-8000-000000000001'
const row = {
  agents: [
    { id: 'a', label: '审查', state: 'running' },
    { id: 'a', label: '审查', state: 'completed', startedAt: 1000, settledAt: 8000, lastMessage: 'token=abc123secret' },
    { id: 'b', label: '审查', state: 'unverifiable', at: NaN }
  ],
  calls: [{ id: '1', label: '审查', state: 'completed' }, { id: '2', label: '审查', state: 'completed' },
    { id: '3', label: '合入', state: 'completed' }],
  plans: [{ tool: 'update_steps', at: now, input: { steps: ['done','pending','in_progress','skipped','failed']
    .map((status, i) => ({ title: '步骤' + i, status })) } }]
}

test('native subagent revisions win over launches, same labels survive and launch success is not completion', () => {
  const data = parseJournal(row, now)!
  assert.deepEqual(data.agents.map(t => t.status), ['completed', 'unknown', 'unknown'])
  assert.equal(data.agents[0].updatedAt, 8000)
  assert.equal(data.agents[1].updatedAt, null)
  assert.ok(!JSON.stringify(data).includes('abc123secret'))
  assert.deepEqual(data.plan?.steps.map(s => s.status), ['completed','pending','in_progress','skipped','failed'])
  assert.equal(data.plan?.percent, 20)
  assert.deepEqual(JSON.parse(JSON.stringify(data)), data)
})

test('Codex plan snapshots replace earlier versions and Claude TodoWrite and TaskCreate/Update rebuild the list', () => {
  const parse = (...plans: unknown[]) => parseJournal({ agents: [], calls: [], plans }, now)?.plan
  assert.equal(parse({ tool: 'update_plan', input: { plan: [{ step: 'draft' }] } },
    { tool: 'update_plan', input: { plan: [{ step: 'ship', status: 'completed' }] } })?.percent, 100)
  assert.equal(parse({ tool: 'TodoWrite', input: { todos: [{ content: '检查', status: 'in_progress' }] } })?.currentStepTitle, '检查')
  assert.deepEqual(parse({ tool: 'taskcreate', input: { taskId: '8', subject: '合并' } },
    { tool: 'taskupdate', input: { taskId: '8', status: 'completed' } })?.steps,
    [{ title: '合并', status: 'completed' }])
  assert.equal(parse(), null)
  assert.equal(parseJournal(null, now), null)
})

function target(hostId: string, sessionId = sid): Parameters<ConversationCache['attach']>[0] {
  return { hostId, sessionId, state: 'working', updatedAt: now, progress: null,
    tracking: { key: hostId + ':' + sessionId, question: 'q', status: 'tracked', manualPin: false } }
}

test('isolates hosts, fails stale, backs off, drops prior questions and aborts on dispose', async () => {
  const reads: string[] = []
  const changed: boolean[] = []
  let signal: AbortSignal | null = null
  const cache = new ConversationCache(async (host, ids, s) => {
    reads.push(host)
    signal = s
    assert.deepEqual(ids, [sid])
    if (reads.length > 2) throw Error('timeout')
    return { [sid]: host === REMOTE ? row : null }
  }, (_, failed) => changed.push(failed), host => host === REMOTE)
  const tasks = [target('local'), target(REMOTE), target('example-remote'), target('local',';exit')]
  const confirmed = new Set(tasks.map(t => t.tracking!.key))
  const refresh = (at: number) => cache.refresh(tasks, confirmed, at)
  refresh(now)
  refresh(now)
  await Promise.resolve()
  refresh(now + 1000)
  assert.deepEqual(reads, ['local', REMOTE])
  cache.attach(tasks[0], now)
  cache.attach(tasks[1], now)
  assert.equal(tasks[0].conversation, undefined)
  assert.equal(tasks[1].conversation?.stale, false)
  assert.equal(tasks[1].progress?.totalCount, 5)
  refresh(now + 18000)
  await Promise.resolve()
  cache.attach(tasks[1], now + 19000)
  assert.equal(tasks[1].conversation?.stale, true)
  refresh(now + 37000)
  assert.deepEqual(changed, [false, false, true, true])
  const next = target(REMOTE)
  next.tracking!.question = 'new'
  cache.attach(next, now + 38000)
  assert.equal(next.progress, null)
  refresh(now + 50000)
  cache.dispose()
  await Promise.resolve()
  assert.equal((signal as AbortSignal | null)?.aborted, true)
  assert.equal(changed.length, 4)
})

test('only confirmed tracked sessions are read, in bounded batches, with an idle TTL', async () => {
  const tasks = Array.from({ length: BATCH + 4 }, (_, i) => target('local', sid.slice(0, -3) + String(i).padStart(3, '0')))
  const batches: string[][] = []
  const cache = new ConversationCache(async (_, ids) => {
    batches.push(ids)
    return Object.fromEntries(ids.map(id => [id, null]))
  }, () => {})
  for (const t of tasks) t.state = 'idle'
  tasks[0].tracking!.status = 'completed'
  tasks[1].tracking!.unavailable = true
  const confirmed = new Set(tasks.slice(0, -1).map(t => t.tracking!.key))
  for (const offset of [0, 18000, 36000]) {
    cache.refresh(tasks, confirmed, now + offset)
    await Promise.resolve()
  }
  assert.deepEqual(batches.map(ids => ids.length), [BATCH, 1])
  assert.deepEqual(batches.flat(), tasks.slice(2, -1).map(t => t.sessionId))
  cache.dispose()
})

async function runSql(scenario: string, query = journalQuery) {
  const fixture = `
import json, sqlite3, time, re
remote = False
sessions = ['test']
db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE journal_chat_state(session_id, epoch)')
db.execute("INSERT INTO journal_chat_state VALUES ('test',1)")
db.execute('CREATE TABLE journal_items(session_id,epoch,hidden,root,subagent_row,kind,ordinal,context_clear,prompt,payload_json)')
def insert(i, tool, data, epoch=1, hidden=0, root=1, prompt=0, output=None):
    body = dict(kind='tool-call',name=tool,input=data,output=output,state='completed')
    payload = json.dumps(dict(body=body, observedAt=i))
    db.execute("INSERT INTO journal_items VALUES ('test',?,?,?,0,'tool-call',?,0,?,?)",
               (epoch,hidden,root,i,prompt,payload))
${scenario}
`
  return new Promise<string>((resolve, reject) => {
    const child = execFile('python3', ['-I','-B','-'], { timeout: 5000, encoding: 'utf8', maxBuffer: 6 * 1024 * 1024 },
      (err, stdout) => err ? reject(err) : resolve(stdout))
    child.stdin?.on('error', () => reject(Error('sqlite fixture')))
    child.stdin?.end(fixture + query)
  })
}

test('journal SQL isolates epoch, hidden rows, nested tools and prompt boundaries, and projects only necessary fields', async () => {
  const result = await runSql(`
old = dict(steps=['not-visible'])
insert(1,'TaskCreate',dict(taskId='1',subject='not-visible'))
insert(2,'prompt',old,prompt=1)
insert(3,'TaskCreate',dict(subject='lint',description='not-visible'),output='Task #2 created')
insert(4,'TaskUpdate',dict(taskId='2',status='completed'))
insert(5,'update_steps',old,epoch=0)
insert(6,'update_steps',old,hidden=1)
insert(7,'update_steps',old,root=0)
insert(8,'Agent',dict(description='review',prompt='not-visible'))
insert(9,'Task',dict(description='audit',prompt='not-visible'))
insert(10,'spawn_agent',dict(task_name='fix',message='not-visible'))
insert(11,'invoke_subagent',dict(Role='test',Prompt='not-visible'))
`)
  assert.ok(!result.includes('not-visible'))
  const sample = parseJournal(JSON.parse(result).test, now)!
  assert.deepEqual(sample.agents.map(a => a.title), ['review','audit','fix','test'])
  assert.deepEqual(sample.plan?.steps, [{ title: 'lint', status: 'completed' }])
})

test('reader rejects arbitrary hosts and non-UUID input before launching a process', async () => {
  for (const [host, id] of [['example-remote',sid], ['local',sid+';exit'], [REMOTE,'abc']]) {
    let rejected = false
    try { await readJournal(host, [id], new AbortController().signal) } catch { rejected = true }
    assert.equal(rejected, true)
  }
})

test('SQL recovers small inputs from huge outputs, flags oversize inputs, and never returns unrelated text', async () => {
  const encoded = await runSql(`
huge = 'not-visible' * 7000
insert(1, 'Agent', dict(Role='  ', description='audit', subagent_type='Explore'), output=huge)
insert(2, 'Task', dict(description='task'), output=huge)
insert(3, 'spawn_agent', dict(task_name='spawn'), output=huge)
insert(4, 'TaskCreate', dict(subject='check'), output='Task #15 created' + huge)
insert(5, 'task_update', dict(taskId='15',status='completed'), output=huge)
insert(6, 'shell', dict(command=huge))
`)
  const sample = parseJournal(JSON.parse(encoded).test, now)!
  assert.equal(sample.partial, false)
  assert.ok(!encoded.includes('not-visible'))
  assert.deepEqual(sample.agents.map(a => a.title), ['audit','task','spawn'])
  assert.deepEqual(sample.plan?.steps, [{ title: 'check', status: 'completed' }])
  const oversized = await runSql(`
insert(1,'TaSk',dict(description='task',prompt='x'*70000))
`)
  assert.equal(JSON.parse(oversized).test.partial, true)
})

test('only an explicit local provider mapping can suppress a saved duplicate while the live card is present', async () => {
  const alias = sid.slice(0,-1)+'2'
  const fixture = `
db.execute('CREATE TABLE agent_session_records(session_id,adopted_native_id)')
db.execute("INSERT INTO agent_session_records VALUES ('test','${alias}')")
`
  const sample = JSON.parse(await runSql(fixture)).test
  assert.equal(sample.alias,alias)
  const other = JSON.parse(await runSql(fixture + `db.execute("INSERT INTO agent_session_records VALUES ('${alias}',NULL)")`))
  assert.equal(other.test.alias,null)
  const cache = new ConversationCache(async () => ({[sid]:sample}),()=>{})
  const primary = target('local')
  const saved = target('local',alias), remote = target(REMOTE,alias)
  saved.tracking!.unavailable = remote.tracking!.unavailable = true
  const tasks = [primary,saved,remote] as import('./protocol').AgentTaskItem[]
  const confirmed = new Set([primary.tracking!.key])
  cache.refresh(tasks,confirmed,now)
  await Promise.resolve()
  assert.deepEqual(cache.visible(tasks,confirmed),[primary,remote])
  assert.deepEqual(cache.visible(tasks.slice(1),confirmed),[saved,remote])
  saved.tracking!.unavailable = false
  saved.state = 'idle'
  assert.deepEqual(cache.visible(tasks,confirmed),[primary,remote])
  saved.state = 'waiting'
  assert.deepEqual(cache.visible(tasks,confirmed),tasks)
  saved.state = 'idle'
  confirmed.add(saved.tracking!.key)
  assert.deepEqual(cache.visible(tasks,confirmed),tasks)
  assert.equal(tasks.length,3)
  cache.dispose()
})

test('SQL replays aliases and ignores mail, keeps a continuation, rejects invalid snapshots, and resets on real prompts', async () => {
  const fixture = `
def prompt(i,kind,text):
    payload = json.dumps(dict(body={'from':dict(kind=kind),'blocks':[dict(text=text)]}))
    db.execute("INSERT INTO journal_items VALUES ('test',1,0,1,0,'message',?,0,1,?)",(i,payload))
insert(1, 'set_plan', dict(tasks=[dict(title='original', status='in_progress',active_form='running')]))
prompt(2,'agent','mail-notice')
prompt(3,'user','继续')
insert(4,'write_todos',dict(todos=[{}]))
`
  const sample = parseJournal(JSON.parse(await runSql(fixture)).test, now)!
  assert.equal(sample.plan?.currentStepTitle, 'running')
  assert.equal(sample.plan?.steps[0].title, 'original')
  const reset = parseJournal(JSON.parse(await runSql(fixture+"prompt(5,'user','next task')")).test, now)!
  assert.equal(reset.plan, null)
})

test('SQL compacts hundreds of updates and follows the same task across a real prompt', async () => {
  const result = await runSql(`
insert(1,'task_create',dict(taskId='8',subject='verify'))
insert(2,'task_create',dict(taskId='9',subject='not-visible'))
insert(3,'prompt',dict(),prompt=1)
for i in range(300): insert(4+i,'TaskUpdate',dict(taskId='8',status='in_progress'))
insert(310,'TaskUpdate',dict(taskId='8',status='completed'))
insert(311,'task_create',dict(taskId='10',subject='obsolete'))
insert(312,'task_update',dict(taskId='10',status='deleted'))
`)
  assert.ok(!result.includes('not-visible'))
  const sample = parseJournal(JSON.parse(result).test,now)!
  assert.deepEqual(sample.plan?.steps, [{title:'verify',status:'completed'}])
  assert.equal(sample.partial,false)
})

test('newest revision per native ID precedes cap, links beat titles, Claude type is a fallback', async () => {
  const result = await runSql(`
def child(i, id, label, **kwargs):
    b=dict(type='subagent',id=id,label=label,state='completed',**kwargs)
    payload=json.dumps(dict(body=dict(kind='message',blocks=[b])))
    db.execute("INSERT INTO journal_items VALUES ('test',1,0,1,1,'message',?,0,0,?)",(i,payload))
child(1,'a','Explore')
insert(2,'Agent',dict(description='review code',subagent_type='Explore'))
insert(3,'spawn_agent',dict(task_name='another name'))
for i in range(200): child(5+i,'b','native',toolCallId='3',lastMessage=str(i))
`)
  const sample = parseJournal(JSON.parse(result).test, now)!
  assert.deepEqual(sample.agents.map(a=>a.title), ['Explore','native'])
  assert.equal(sample.agents[1].summary,'199')
  assert.equal(sample.partial,false)
  const linked = parseJournal({agents:[{id:'a',label:'first',refs:['source-item']}],
    calls:[{id:'early',label:'first'},{id:'later',itemId:'source-item',label:'other'}],plans:[]},now)!
  assert.deepEqual(linked.agents.map(a=>a.id), ['a','call:early'])
})

test('matching uses the same normalized long identifiers for native IDs, calls and parent references', async () => {
  const prefix = 'a'.repeat(600)
  const native = parseJournal({
    agents: [{id: prefix+'1', label:'one'}, {id:prefix+'2',label:'two', refs:[' '+prefix+'3 ']}],
    calls: [{id:' '+prefix+'1',label:'first'}, {id:'second',itemId:prefix+'3',label:'other'}], plans:[]
  }, now)!
  assert.deepEqual(native.agents.map(a => a.title), ['one','two'])
  const projected = await runSql(`
ref='x'*600
child=dict(type='subagent',id='child',label='native',parentToolCallId=ref)
db.execute("INSERT INTO journal_items VALUES ('test',1,0,1,1,'message',1,0,0,?)",
 (json.dumps(dict(body=dict(kind='message',blocks=[child]))),))
call=dict(kind='tool-call',name='Agent',callId=ref,input=dict(description='launch'),output='z'*70000)
db.execute("INSERT INTO journal_items VALUES ('test',1,0,1,0,'tool-call',2,0,0,?)",
 (json.dumps(dict(body=call)),))
`)
  assert.deepEqual(parseJournal(JSON.parse(projected).test, now)?.agents.map(a => a.title), ['native'])
})

test('SQL isolates deadline and NaN per session and enforces a per-session budget below the transport limit', async () => {
  const setup = `
sessions=['slow','bad','test']
db.executemany('INSERT INTO journal_chat_state VALUES (?,1)',[('slow',),('bad',)])
insert(1,'update_plan',dict(steps=['valid']))
db.execute("INSERT INTO journal_items VALUES ('bad',1,0,1,0,'tool-call',1,0,0,?)",
           (json.dumps(dict(observedAt=float('nan'),body=dict(name='Agent',input=dict(description='bad')))),))
`
  const raw = await runSql(setup, journalQuery.replace('def project(sid, deadline):',
    'def project(sid, deadline):\n    if sid == "slow": raise TimeoutError()'))
  const rows = JSON.parse(raw)
  assert.equal(rows.slow.error, 1)
  assert.equal(rows.bad.error, 1)
  assert.equal(rows.test.plans[0].input.steps[0].title, 'valid')
  const large = await runSql(`
for i in range(128):
    b=dict(type='subagent',id=str(i),label='测'*160,lastMessage='文'*360)
    payload=json.dumps(dict(body=dict(kind='message',blocks=[b])))
    db.execute("INSERT INTO journal_items VALUES ('test',1,0,1,1,'message',?,0,0,?)",(i,payload))
`)
  assert.ok(large.length * BATCH < 6 * 1024 * 1024)
  assert.equal(JSON.parse(large).test.partial, true)
})

test('malformed updates keep the current plan but explicit deletion can empty it', () => {
  const draft = { tool:'task_create',input:{taskId:'12',subject:'lint'} }
  const parse = (last: unknown) => parseJournal({agents:[], calls:[], plans:[draft,last]},now)?.plan
  assert.equal(parse({tool:'task_update',input:{}})?.steps[0].title,'lint')
  assert.equal(parse({tool:'setplan',input:{steps:[{}]}})?.steps[0].title,'lint')
  assert.equal(parse({tool:'task_update',input:{taskId:'12',status:'deleted'}}),null)
})

test('one broken session cannot back off its peers, idle hints downgrade and older plans cannot roll back progress', async () => {
  const a = target('local'), b = target('local',sid.slice(0,-1)+'2')
  const peers = new Set([a.tracking!.key,b.tracking!.key])
  const changes: boolean[] = []
  const cache = new ConversationCache(async () => ({
    [sid]: {error:1}, [b.sessionId!]: {...row,calls:[{id:'active',label:'launch',state:'running'}]}
  }), (_,failed)=>changes.push(failed))
  cache.refresh([a,b],peers,now)
  await Promise.resolve()
  cache.attach(a,now)
  assert.equal(a.conversation?.partial,true)
  b.state='idle'
  const current = { ...parseJournal(row,now)!.plan!, sourceTool:'newer-plan',updatedAt:now+50000 }
  b.progress=current
  cache.attach(b,now)
  assert.equal(b.progress?.sourceTool,'newer-plan')
  assert.equal(b.conversation?.agents.at(-1)?.status,'unknown')
  b.state='working'
  for (const updatedAt of [now, now - 1]) {
    b.progress={...current, updatedAt}
    cache.attach(b,now)
    assert.equal(b.progress?.sourceTool,'update_steps')
  }
  assert.equal(b.conversation?.agents.at(-1)?.status,'in_progress')
  assert.deepEqual(changes,[false])
  cache.dispose()
})

test('new sessions wait through cooldown, running TTL ignores timestamps and retired hosts clear degradation', async () => {
  const task=target('local'), next=target('local',sid.slice(0,-1)+'2')
  const keys = new Set([task.tracking!.key,next.tracking!.key])
  const changes: boolean[] = []
  let reads = 0
  const cache = new ConversationCache(async () => {
    if (++reads>1) throw Error('timeout')
    return {[sid]:row}
  },(_,failed)=>changes.push(failed))
  cache.refresh([task],keys,now)
  await Promise.resolve()
  task.updatedAt+=12000
  cache.refresh([task],keys,now+12000)
  assert.equal(reads,1)
  assert.equal(cache.pending(next,keys,now+1000),true)
  assert.equal(cache.pending(next,keys,now+12000),true)
  cache.refresh([task,next],keys,now+18000)
  await Promise.resolve()
  assert.deepEqual(changes,[false,true])
  cache.refresh([],new Set(),now+18001)
  await Promise.resolve()
  assert.deepEqual(changes,[false,true,false])
  cache.dispose()
})
