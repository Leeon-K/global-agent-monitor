import { assert, test } from 'orca/testing'
import {
  createOrcaCliCollector,
  resolveOrcaCliBinary,
  type CliExecutor
} from './orca-cli'

const NOW = 1_760_000_000_000

test('resolveOrcaCliBinary prefers ORCA_CLI_COMMAND then existing standard paths then fallback', () => {
  assert.equal(
    resolveOrcaCliBinary({ ORCA_CLI_COMMAND: '/custom/bin/orca' }, () => false),
    '/custom/bin/orca'
  )
  assert.equal(
    resolveOrcaCliBinary({}, (p) => p === '/opt/homebrew/bin/orca'),
    '/opt/homebrew/bin/orca'
  )
  assert.equal(
    resolveOrcaCliBinary({}, () => false),
    'orca'
  )
})

test('collects local + multiple remote hosts concurrently and isolates offline/timed-out remote host', async () => {
  const invocations: string[] = []

  const executor: CliExecutor = async (_bin, args) => {
    const cmd = args.join(' ')
    invocations.push(cmd)

    if (cmd.startsWith('environment list')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            environments: [
              { id: 'env-h800', name: 'h800-lck' },
              { id: 'env-baige', name: 'baige-h100x2' },
              { id: 'env-b300', name: 'b300-lck' }
            ]
          }
        })
      }
    }

    if (cmd.startsWith('worktree ps --limit')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: 'wt-local-1',
                repo: 'global-agent-monitor',
                path: '/Users/dev/global-agent-monitor',
                branch: 'refs/heads/main',
                displayName: 'main',
                unread: false,
                lastActivityAt: NOW - 5_000,
                agents: [
                  {
                    paneKey: 'pane-local-1',
                    orcaSessionId: 'sess-local-working',
                    state: 'working',
                    agentType: 'antigravity',
                    taskTitle: '升级插件到 v0.2',
                    prompt: '按方案 A 升级插件，带 token=ghp_secret1234567890',
                    lastAssistantMessage: null,
                    toolName: 'execute',
                    toolInput: 'orca plugin test . --json',
                    stateStartedAt: NOW - 60_000,
                    updatedAt: NOW - 2_000,
                    activity: { unread: true }
                  }
                ]
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment h800-lck')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: 'wt-h800-1',
                repo: 'RoboServe',
                path: '/home/dev/RoboServe',
                branch: 'refs/heads/perf/h3',
                displayName: 'staging',
                unread: true,
                lastActivityAt: NOW - 10_000,
                agents: [
                  {
                    paneKey: 'pane-h800-1',
                    orcaSessionId: 'sess-h800-done',
                    state: 'done',
                    agentType: 'codex',
                    conversationName: '双卡 H800 并行加载',
                    prompt: '对比双 H800 权重并行读取耗时',
                    lastAssistantMessage: '已完成实测，加载耗时下降 42%。',
                    stateStartedAt: NOW - 180_000,
                    updatedAt: NOW - 10_000,
                    activity: { unread: true }
                  }
                ]
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment baige-h100x2')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: JSON.stringify({
          ok: false,
          error: {
            code: 'remote_runtime_unavailable',
            message: 'Could not connect to the remote Orca runtime.'
          }
        })
      }
    }

    if (cmd.includes('--environment b300-lck')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: '',
        timedOut: true,
        error: 'Command timed out'
      }
    }

    if (cmd.startsWith('bot list')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            bots: [
              { id: 'bot-1', name: 'Leeonn' },
              { id: 'bot-2', name: 'Workerr' }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot Leeonn --json')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-1',
            botName: 'Leeonn',
            items: [
              {
                uid: 'item-needs',
                number: 100,
                title: '审批 FP8 推理分支上线',
                status: 'needs_you',
                doneMeans: '主人确认质量指标后上线',
                question: { text: 'PSNR 降 0.1dB，是否继续？' },
                links: [{ kind: 'dispatch', ref: 'ctx_1', state: 'working', agent: 'codex' }],
                updatedAt: NOW - 1_000
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot Leeonn --status done,canceled')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-1',
            botName: 'Leeonn',
            items: [
              {
                uid: 'item-done',
                number: 98,
                title: 'v0.1 插件交付',
                status: 'done',
                doneMeans: '通过 validate/test/check',
                links: [],
                updatedAt: NOW - 500_000,
                closedAt: NOW - 500_000
              },
              {
                uid: 'item-canceled',
                number: 97,
                title: '废弃方案 B',
                status: 'canceled',
                doneMeans: null,
                links: [],
                updatedAt: NOW - 600_000,
                closedAt: NOW - 600_000
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('bot item list --bot Workerr --json')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            botId: 'bot-2',
            botName: 'Workerr',
            items: [
              {
                uid: 'item-prog',
                number: 93,
                title: '推理引擎 PyTorch 基线测试',
                status: 'in_progress',
                doneMeans: '完成无损等价验证',
                links: [
                  { kind: 'dispatch', ref: 'ctx_2', state: 'working', agent: 'codex' },
                  { kind: 'dispatch', ref: 'ctx_3', state: 'stopped', agent: 'antigravity' }
                ],
                updatedAt: NOW - 20_000
              }
            ]
          }
        })
      }
    }

    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { items: [] } }) }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor, timeoutMs: 2_000 })
  const res = await collector.collect()

  assert.equal(res.available, true)
  assert.equal(res.degradedReason, null)
  assert.equal(res.hosts.length, 4)

  const h800 = res.hosts.find((h) => h.name === 'h800-lck')
  const baige = res.hosts.find((h) => h.name === 'baige-h100x2')
  const b300 = res.hosts.find((h) => h.name === 'b300-lck')
  assert.equal(h800?.reachable, true)
  assert.equal(h800?.agentCount, 1)
  assert.equal(baige?.reachable, false)
  assert.match(baige?.error ?? '', /离线或不可达/)
  assert.equal(b300?.reachable, false)
  assert.match(b300?.error ?? '', /超时/)

  // Verify semantic mapping (done -> idle), branch normalization, secret redaction, lastAsked/lastSaid
  const localAgent = res.agents.find((a) => a.sessionId === 'sess-local-working')
  assert.ok(localAgent)
  assert.equal(localAgent.state, 'working')
  assert.equal(localAgent.branch, 'main')
  assert.ok(!localAgent.lastAsked?.includes('ghp_secret1234567890'))
  assert.match(localAgent.lastAsked ?? '', /已脱敏/)

  const remoteAgent = res.agents.find((a) => a.sessionId === 'sess-h800-done')
  assert.ok(remoteAgent)
  assert.equal(remoteAgent.state, 'idle') // NEVER "done"!
  assert.equal(remoteAgent.isRemote, true)
  assert.equal(remoteAgent.hostName, 'h800-lck')
  assert.equal(remoteAgent.branch, 'perf/h3')
  assert.equal(remoteAgent.unread, true)
  assert.match(remoteAgent.lastSaid ?? '', /加载耗时下降 42%/)

  // Verify Bot Items sorted by priority: needs_you -> in_progress -> done -> cancelled
  assert.deepEqual(
    res.botItems.map((b) => [b.botName, b.status]),
    [
      ['Leeonn', 'needs_you'],
      ['Workerr', 'in_progress'],
      ['Leeonn', 'done'],
      ['Leeonn', 'cancelled']
    ]
  )
  assert.equal(res.botItems[0].question, 'PSNR 降 0.1dB，是否继续？')
  assert.equal(res.botItems[1].dispatchCount, 2)
  assert.equal(res.botItems[1].activeDispatchCount, 1)
  assert.ok(invocations.length >= 7)
})

test('degrades cleanly when orca CLI binary is missing (ENOENT)', async () => {
  const executor: CliExecutor = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'spawn orca ENOENT',
    notFound: true,
    error: 'ENOENT'
  })

  const collector = createOrcaCliCollector({ bin: 'orca', executor })
  const res = await collector.collect()

  assert.equal(res.available, false)
  assert.match(res.degradedReason ?? '', /降级为纯本机 Host API 模式/)
  assert.equal(res.agents.length, 0)
  assert.equal(res.botItems.length, 0)
  assert.equal(res.hosts.length, 1)
  assert.equal(res.hosts[0].isLocal, true)
})
