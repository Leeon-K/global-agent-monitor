import { assert, test } from 'orca/testing'
import { loadRemoteTargets } from './journal-config'
import { ConversationCache } from './conversation'
import { localInterpreter, readJournal } from './journal-reader'
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'

const path = '/example/global-agent-monitor.local.json'
const remote = { environmentId: 'example-env-id', alias: 'example-remote', user: 'example-user' }
const id = '00000000-0000-4000-8000-000000000001'
const load = (remotes: unknown[]) => loadRemoteTargets(path, async () => JSON.stringify({ remotes }))

function task(hostId: string): Parameters<ConversationCache['attach']>[0] {
  return { hostId, sessionId: id, state: 'working', updatedAt: 1, progress: null,
    tracking: { key: hostId + ':' + id, question: 'example', status: 'tracked', manualPin: false } }
}

test('blank overrides use the default user configuration path', async () => {
  for (const override of ['', '   ']) {
    let requested = ''
    const targets = await loadRemoteTargets(override, async file => {
      requested = file
      return '{"remotes":[]}'
    })
    assert.equal(requested, homedir() + '/.orca/global-agent-monitor.local.json')
    assert.equal(targets?.size, 0)
  }
})

test('real config fd rejects links, writable files and excess bytes, and accepts exactly the limit', async () => {
  const folder = await mkdtemp(tmpdir() + '/example-monitor-')
  const file = folder + '/config.json'
  const data = JSON.stringify({remotes:[remote]}).padEnd(16 * 1024)
  try {
    assert.equal((await loadRemoteTargets(file))?.size, 0)
    await writeFile(file, data, {mode:0o600})
    assert.equal((await loadRemoteTargets(file))?.get(remote.environmentId)?.alias, remote.alias)
    await symlink(file, folder + '/link.json')
    assert.equal(await loadRemoteTargets(folder + '/link.json'), null)
    for (const mode of [0o620, 0o602]) {
      await chmod(file, mode)
      assert.equal(await loadRemoteTargets(file), null)
    }
    await chmod(file, 0o600)
    await writeFile(file, data + ' ')
    assert.equal(await loadRemoteTargets(file), null)
    await writeFile(file, '{')
    assert.equal(await loadRemoteTargets(file), null)
  } finally {
    await rm(folder, {recursive:true, force:true})
  }
})

test('local journal skips unsupported platforms and never probes the macOS installer stub', () => {
  const paths: string[] = []
  const missing = (file: string) => { paths.push(file); return null }
  assert.equal(localInterpreter('linux', missing).python, null)
  assert.equal(paths.length, 0)
  assert.equal(localInterpreter('darwin', missing).python, null)
  assert.ok(paths.length > 0 && !paths.includes('/usr/bin/python3'))
  const available = localInterpreter('darwin', file => file.startsWith('/opt/') ? file : null)
  assert.equal(available.python, '/opt/homebrew/bin/python3')
})

test('missing configuration is local only, without waiting for unmapped hosts', async () => {
  const targets = await loadRemoteTargets(path, async () => { throw Object.assign(Error(), { code: 'ENOENT' }) })
  assert.equal(targets?.size, 0)
  const reads: string[] = []
  const cache = new ConversationCache(async host => {
    reads.push(host)
    return { [id]: null }
  }, () => {})
  const tasks = [task('local'), task(remote.environmentId)]
  const keys = new Set(tasks.map(t => t.tracking!.key))
  assert.equal(cache.pending(tasks[1], keys, 1), false)
  cache.refresh(tasks, keys, 1)
  await Promise.resolve()
  assert.deepEqual(reads, ['local'])
  cache.dispose()
  await assert.rejects(readJournal(remote.environmentId, [id], new AbortController().signal), /unsupported/)
})

test('an explicitly mapped environment uses its own alias and account, never its display name', async () => {
  const second = { environmentId: 'example-other', alias: 'example-backup', user: 'other-user' }
  const targets = await load([remote, second])
  assert.deepEqual(targets?.get(remote.environmentId), { alias: remote.alias, user: remote.user })
  assert.equal(targets?.get(second.environmentId)?.alias, second.alias)
  assert.equal(targets?.has(remote.alias), false)
  const reads: string[] = []
  const cache = new ConversationCache(async host => {
    reads.push(host)
    return { [id]: null }
  }, () => {}, host => Boolean(targets?.has(host)))
  const tasks = [task(remote.alias), task(remote.environmentId), task(second.environmentId)]
  cache.refresh(tasks, new Set(tasks.map(t => t.tracking!.key)), 1)
  await Promise.resolve()
  assert.deepEqual(reads, [remote.environmentId, second.environmentId])
  cache.dispose()
})

test('broken or unsafe local configuration fails closed, including mixed and duplicate entries', async () => {
  assert.equal(await loadRemoteTargets(path, async () => '{'), null)
  assert.equal(await loadRemoteTargets(path, async () => { throw Error('denied') }), null)
  assert.equal(await loadRemoteTargets('relative.json', async () => '{"remotes":[]}'), null)
  assert.equal((await load([]))?.size, 0)
  for (const invalid of [null, {}, { environmentId: 'local' }, { environmentId: 'runtime:example' },
    { environmentId: 'example-other', alias: '-oProxyCommand' }, { alias: 'example; echo' },
    { user: 'example\nuser' }, { user: '-v' }, { user: 123 }, { alias: 'example@remote' },
    { alias: 'example.test' }, { alias: 'example/remote' }, { command: 'unexpected' }]) {
    const candidate = invalid === null ? null : { ...remote, ...invalid }
    assert.equal(await load([remote, candidate]), null)
    if (invalid && Object.keys(invalid).length) assert.equal(await load([candidate]), null)
  }
  assert.equal(await load(Array.from({ length: 17 }, (_, i) => ({ ...remote, environmentId: 'example-' + i }))), null)
  await assert.rejects(readJournal(remote.environmentId, [id], new AbortController().signal,
    new Map([[remote.environmentId, { alias: '-v', user: 'example' }]])), /unsupported/)
})
