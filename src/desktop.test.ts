import { assert, test } from 'orca/testing'
import { navigateDesktop, type DesktopTarget } from './desktop'

const prompt = '核对插件的完整端到端跳转和安全回退流程'
const sidebar = [
  '1 列表框 工作树',
  '\t2 button (expanded) remoteA-develop remoteA-develop 的项目操作',
  '\t3 text',
  '\t\t4 container',
  '\t\t\t5 text develop',
  '\t\t\t6 text example-remote'
].join('\n')
const tab = '\t7 sortable 工作中 Example 关闭选项卡 Example'
const target: DesktopTarget = {
  hostId: 'env', hostName: 'example-remote', workspaceKey: 'wt', workspace: 'develop',
  project: 'remoteA-develop', chat: { title: 'Example', session: 'a', uniquePrompt: prompt },
  cancelled: () => false
}

async function simulate(mode: string) {
  let active = false
  let selected = false
  let snapshots = 0
  const clicks: string[] = []
  const options = mode === 'local' ? {
    ...target, hostId: 'local', openLocal: async () => { active = true; return true }
  } : target
  const result = await navigateDesktop(options, async args => {
    if (args[0] === 'window') {
      const activeWorkspace = active ? { workspaceKey: 'wt', hostId: 'runtime:' + options.hostId }
        : { workspaceKey: 'other', hostId: 'local' }
      return { windows: [{ live: true, kind: 'main', focused: mode !== 'focus' || !snapshots, view: { activeWorkspace } }] }
    }
    const app = { pid: 12, bundleId: 'com.stablyai.orca' }
    const window = { id: 42 }
    if (args[1] === 'list-windows') return { app, windows: mode === 'multi' ? [window, window] : [window] }
    assert.ok(args.includes('--no-screenshot'))
    assert.ok(!args.includes('--restore-window'))
    assert.equal(args[args.indexOf('--window-id') + 1], '42')
    if (args[1] === 'click') {
      const index = args[args.indexOf('--element-index') + 1]
      clicks.push(index)
      if (index === '5') active = mode !== 'mismatch'
      if (index === '7') selected = true
      return { action: { targetWindowId: 42 } }
    }
    assert.equal(args[1], 'get-app-state')
    snapshots++
    let treeText = sidebar
    if (mode === 'collapsed') treeText = sidebar.replace('(expanded)', '')
    if (mode === 'wrong-host') treeText = sidebar.replace('example-remote', 'other')
    if (mode === 'duplicate') treeText += '\n' + sidebar
    if (active) treeText += '\n' + tab + (mode === 'namesake' ? '\n' + tab : '')
    if (selected) treeText += mode === 'unverified' ? '\n8 text ' + prompt : '\n8 button 第 2 条消息，共 2 条：' + prompt
    return { snapshot: { app, window, treeText, truncation: { truncated: mode === 'truncated' } } }
  }, async () => mode !== 'offline')
  return { result, clicks }
}

test('desktop confirms remote worktree + unique chat and local workspace.open + chat', async () => {
  for (const mode of ['remote', 'local']) {
    const { result, clicks } = await simulate(mode)
    assert.equal(result.ok, true)
    assert.deepEqual(clicks, mode === 'remote' ? ['5', '7'] : ['7'])
  }
})

test('desktop refuses stale, ambiguous or missing UI and never trusts click delivery alone', async () => {
  for (const mode of ['offline', 'collapsed', 'wrong-host', 'duplicate', 'focus', 'multi', 'truncated']) {
    const { result, clicks } = await simulate(mode)
    assert.equal(result.ok, false)
    assert.deepEqual(clicks, [])
  }
  for (const mode of ['namesake', 'mismatch', 'unverified']) {
    const { result, clicks } = await simulate(mode)
    assert.equal(result.ok, false)
    assert.equal(result.workspaceOpened, mode !== 'mismatch')
    assert.deepEqual(clicks, mode === 'unverified' ? ['5', '7'] : ['5'])
  }
})
