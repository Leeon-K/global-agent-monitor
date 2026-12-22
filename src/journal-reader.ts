import { execFile } from 'node:child_process'
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { planTools } from './progress-parser'
import { validTarget, type RemoteTargets } from './journal-config'

export const BATCH = 12
export const SESSION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export type JournalReader = (host: string, ids: string[], signal: AbortSignal, targets?: RemoteTargets) => Promise<Record<string, unknown>>

// Use installed interpreters, never the system launcher that prompts to install
// developer tools. Avoid PATH entries supplied by the current workspace.
function executable(path: string): string | null {
  try {
    const file = realpathSync(path)
    if (file === '/usr/bin/python3' || !statSync(file).isFile()) return null
    accessSync(file, constants.X_OK)
    return file
  } catch { return null }
}

export function localInterpreter(platform: string, probe = executable) {
  if (platform !== 'darwin') return { python: null, reason: '本机会话库采集仅支持 macOS' }
  for (const path of ['/Library/Developer/CommandLineTools/usr/bin/python3',
    '/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
    '/opt/homebrew/bin/python3', '/usr/local/bin/python3']) {
    const python = probe(path)
    if (python) return { python, reason: null }
  }
  return { python: null, reason: '未找到可执行的 Python 3，本机会话库采集已停用' }
}

export const localJournal = localInterpreter(process.platform)

// Run the same projection on each machine. Only the fixed command goes through
// the SSH shell. The program and validated JSON UUIDs travel over stdin.
const projection = String.raw`
import json, os, re, sqlite3, time
from pathlib import Path
remote = bool(expected_user)
home = Path.home()
if remote:
    import pwd
    account = pwd.getpwuid(os.geteuid())
    if account.pw_name != expected_user or Path(account.pw_dir) != home:
        raise RuntimeError('unexpected account')
roots = [home / '.orca'] if remote else [home / 'Library/Application Support' / app for app in ('Orca', 'orca')]
path = next(p for p in (root / 'agent-session-domain.db' for root in roots) if p.is_file())
db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=0.15)
db.execute('PRAGMA query_only=ON')
db.execute('BEGIN')
`

// Shared with the in-memory SQLite fixture. The database handle is already
// read-only before the query is evaluated on either machine.
export const journalQuery = String.raw`
tools = ${JSON.stringify(planTools)}
launches = ('agent','task','invoke_subagent','spawn_agent')
valid_tools = set(launches).union(*tools.values())
titles = ('title','step','content','subject','text','description','name')

def clip(value, size=160):
    return value.strip()[:size] if isinstance(value, str) else None

def link_id(value):
    import hashlib
    key = value.strip() if isinstance(value, str) else ''
    return 'sha256:' + hashlib.sha256(key.encode()).hexdigest() if len(key)>512 else key

db.create_function('link_id', 1, link_id)

def fields(obj, keys):
    return {k: clip(obj[k]) if isinstance(obj[k], str) else obj[k]
            for k in keys if isinstance(obj.get(k), (str, int, float))}

def tool_name(name):
    return re.split(r'[.:]', str(name).strip().lower())[-1]

# Fail once for an incompatible schema. Corrupt data and slow queries below
# are isolated by session. Optional links vary between builds of Orca.
db.execute('SELECT session_id,epoch FROM journal_chat_state LIMIT 0')
columns = {c[1] for c in db.execute('PRAGMA table_info(journal_items)')}
local_aliases = not remote and 'adopted_native_id' in {c[1] for c in db.execute('PRAGMA table_xinfo(agent_session_records)')}
def optional(key):
    return key if key in columns else 'NULL'

# Only read a sender type and a short continuation hint from prompts. Neither
# leaves the process. A long tool result must not hide its small inputs.
query = """SELECT ordinal,context_clear,prompt,subagent_row,
    CASE WHEN prompt=1 AND json_valid(payload_json) THEN json_extract(payload_json,'$.body.from.kind') END,
    CASE WHEN prompt=1 AND json_valid(payload_json) THEN substr(json_extract(payload_json,'$.body.blocks[0].text'),1,32) END,
    CASE WHEN prompt=0 AND context_clear=0 THEN substr(payload_json,1,65537) END,
    CASE WHEN prompt=0 AND length(payload_json)>65536 AND json_valid(payload_json)
        THEN json_object('name',json_extract(payload_json,'$.body.name'),
            'callId',link_id(json_extract(payload_json,'$.body.callId')),
            'state',json_extract(payload_json,'$.body.state'),
            'at',json_extract(payload_json,'$.observedAt'),
            'kind',json_extract(payload_json,'$.body.kind'),
            'input',substr(json_extract(payload_json,'$.body.input'),1,65537),
            'output',CASE WHEN lower(json_extract(payload_json,'$.body.name')) LIKE '%task%create'
                          THEN substr(json_extract(payload_json,'$.body.output'),1,256) END) END,
    {item},{opener},{parent}
    FROM journal_items WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
    AND (context_clear=1 OR prompt=1 OR subagent_row=1 OR kind IN ('tool-call','plan'))
    ORDER BY ordinal DESC LIMIT 4097""".format(item=optional('item_id'),opener=optional('opener_item_id'),
                                               parent=optional('producer_parent_ref'))
db.execute('EXPLAIN ' + query, ('', ''))

def project(sid, deadline):
    row = db.execute('SELECT epoch FROM journal_chat_state WHERE session_id=?', (sid,)).fetchone()
    if not row or not row[0]: return None
    agents, calls, plans = {}, [], []
    earlier = partial = snapshot = False
    # Walk backwards. Keep only the newest value of each task field until its
    # definition is reached, including definitions before a follow-up question.
    pending = {}
    for index, record in enumerate(db.execute(query, (sid, row[0]))):
        ordinal, cleared, prompt, child, sender, hint, raw, large, item_id, opener, parent = record
        if cleared: break
        if time.monotonic() > deadline: raise TimeoutError()
        if index >= 4096:
            partial = True
            break
        if prompt:
            if sender != 'agent' and (clip(hint) or '').lower().strip('。.!！ ') not in ('继续','继续吧','继续执行','continue','keep going'):
                earlier = True
            continue
        if not isinstance(raw, str): continue
        if len(raw)>65536:
            if not large:
                partial = True
                continue
            body = json.loads(large)
            at = body.get('at')
            if child or body.get('kind') == 'plan':
                partial = True
                continue
            if tool_name(body.get('name')) not in valid_tools: continue
            if len(body.get('input') or '')>65536:
                partial = True
                continue
        else:
            try: item = json.loads(raw)
            except ValueError:
                partial = True
                continue
            if not isinstance(item, dict): continue
            body = item.get('body')
            if not isinstance(body, dict): continue
            at = fields(item, ('observedAt',)).get('observedAt')
        if body.get('kind') == 'message':
            blocks = body.get('blocks')
            if not isinstance(blocks, list): continue
            for b in blocks:
                if not isinstance(b, dict) or b.get('type')!='subagent': continue
                key = link_id(b.get('id'))
                if not key or key in agents: continue
                refs = [link_id(v) for v in (b.get('toolCallId'),b.get('callId'),b.get('parentRef'),
                        b.get('parentToolCallId'),opener,parent) if clip(v)]
                agents[key] = dict(fields(b, ('label','state','startedAt','settledAt','updatedAt')), id=key,
                                   refs=refs, at=at, lastMessage=clip(b.get('lastMessage'),360))
            continue
        tool = tool_name(body.get('name'))
        data = body.get('input')
        if body.get('kind') == 'plan': tool, data = 'update_plan', body
        if tool not in valid_tools: continue
        if isinstance(data, str):
            try: data = json.loads(data)
            except ValueError:
                partial = True
                continue
        if not isinstance(data, dict): continue
        if tool in launches:
            labels = [clip(data[k]) for k in ('Role','description','task_name','subagent_type') if clip(data.get(k))]
            if labels:
                calls.append(dict(id=link_id(body.get('callId')) or str(ordinal), itemId=link_id(item_id),
                                  label=labels[0], labels=labels, state=clip(body.get('state')), at=at))
            continue
        if body.get('state') in ('failed','cancelled','canceled'): continue
        if tool in tools['snapshots']:
            if earlier or snapshot or pending or plans: continue
            steps = next((data[k] for k in ('plan','todos','steps','items','tasks') if isinstance(data.get(k),list)), None)
            if not steps: continue
            projected = []
            for s in steps:
                title = next((clip(s[k]) for k in titles if clip(s.get(k))),None) if isinstance(s,dict) else clip(s)
                if title:
                    step = fields(s, ('status','state','activeForm','active_form')) if isinstance(s,dict) else {}
                    projected.append(dict(step,title=title))
            if not projected: continue
            snapshot = True
            partial |= len(projected)>128
            plans.append(dict(tool=tool, at=at, input=dict(steps=projected[:128])))
            continue
        if snapshot: continue
        create = tool in tools['creates']
        inp = fields(data, ('id','taskId','subject','title','content','name','status','activeForm','active_form'))
        out = body.get('output')
        if create:
            if not any(inp.get(k) for k in ('title','subject','content','name')) and clip(data.get('description')):
                inp['subject'] = clip(data['description'])
            if isinstance(out,str):
                match = re.search(r'Task #(\d+)',out)
                if match: inp['taskId'] = match[1]
                elif out.startswith('{'):
                    try: out = json.loads(out)
                    except ValueError: pass
            if isinstance(out,dict):
                ids = fields(out, ('id','taskId'))
                inp['taskId'] = ids.get('taskId') or ids.get('id') or inp.get('taskId')
        key = inp.get('taskId') or inp.get('id')
        if not key and not create: continue
        if create and not any(inp.get(k) for k in ('subject','title','content','name')): continue
        if not create and not any(inp.get(k) for k in ('status','subject','title','content','name','activeForm','active_form')): continue
        key = str(key) if key else 'anonymous:' + str(ordinal)
        if earlier and key not in pending: continue
        if key in pending:
            event = pending[key]
            event['input'] = {**inp, **event['input']}
            if create:
                if str(event['input'].get('status','')).lower() not in ('deleted','removed'):
                    event['tool'] = tool
                del pending[key]
        else:
            event = dict(tool=tool,at=at,input=inp)
            plans.append(event)
            if not create: pending[key] = event
    # Host events can initially expose a provider ID before the CLI reports
    # Orca's stable ID. Never treat another Orca session as a provider alias.
    alias = None
    if local_aliases:
        linked = db.execute("""SELECT adopted_native_id FROM agent_session_records AS r WHERE session_id=?
            AND NOT EXISTS (SELECT 1 FROM agent_session_records WHERE session_id=r.adopted_native_id)""", (sid,)).fetchone()
        if linked: alias = clip(linked[0])
    return dict(alias=alias, agents=list(agents.values())[:128][::-1], calls=calls[:128][::-1], plans=plans[:256][::-1],
                partial=partial or len(agents)>128 or len(calls)>128 or len(plans)>256)

def encode(sample):
    # ASCII also makes the per-session byte ceiling independent of SSH locale.
    while True:
        encoded = json.dumps(sample, ensure_ascii=True, allow_nan=False, separators=(',',':'))
        if len(encoded)<=384*1024: return encoded
        sample['partial'] = True
        longest = max(('agents','plans','calls'), key=lambda k: len(sample[k]))
        if not sample[longest]: raise ValueError()
        del sample[longest][:max(1,len(sample[longest])//4)]

end = time.monotonic() + 2
results = []
for i, sid in enumerate(sessions):
    now = time.monotonic()
    deadline = now + (end-now)/(len(sessions)-i)
    db.set_progress_handler(lambda: int(time.monotonic() > deadline), 1000)
    try:
        data = encode(project(sid,deadline))
    except Exception:
        data = '{"error":1}'
    finally:
        db.set_progress_handler(None, 0)
    results.append(json.dumps(sid)+':'+data)
print('{'+','.join(results)+'}')
`

export const readJournal: JournalReader = async (host, ids, signal, targets) => {
  const target = host === 'local' ? null : targets?.get(host)
  if ((host !== 'local' && !validTarget(target)) || !ids.length || ids.length > BATCH ||
      ids.some(id => typeof id !== 'string' || !SESSION.test(id))) throw Error('unsupported journal target')
  const file = target ? '/usr/bin/ssh' : localJournal.python
  if (!file) throw Error(localJournal.reason ?? 'journal unavailable')
  const args = !target ? ['-I', '-B', '-'] : [
    '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o', 'UpdateHostKeys=no',
    '-o', 'PermitLocalCommand=no', '-o', 'ForwardX11=no', '-o', 'ControlMaster=no',
    '-o', 'ControlPath=none', '-o', 'RequestTTY=no',
    '-l', target.user, target.alias, '/usr/bin/python3 -I -B -'
  ]
  return new Promise((resolve, reject) => {
    const child = execFile(file, args,
      { signal, encoding: 'utf8', timeout: target ? 6500 : 3500, maxBuffer: 6 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(Error('journal unavailable'))
        try {
          const result = JSON.parse(stdout)
          if (!ids.every(id => Object.hasOwn(result, id))) throw Error()
          resolve(result)
        } catch { reject(Error('invalid journal response')) }
      })
    child.stdin?.on('error', () => reject(Error('journal stream closed')))
    child.stdin?.end('expected_user = ' + JSON.stringify(target?.user ?? '') + '\nsessions = ' + JSON.stringify(ids) + '\n' + projection + journalQuery)
  })
}
