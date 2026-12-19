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

test('showBotItem parses item show events, links, reports, question options, and chatHandle without --bot flag', async () => {
  const seenArgs: string[][] = []
  const executor: CliExecutor = async (_bin, args) => {
    seenArgs.push([...args])
    return {
      exitCode: 0,
      stderr: '',
      stdout: JSON.stringify({
        ok: true,
        result: {
          item: {
            uid: 'uid-100',
            number: 100,
            owner: { botId: 'bot-1', name: 'Leeonn' },
            title: '升级全局 Agent 总览 v0.3',
            description: '- [x] 设计协议\n- [ ] 补齐测试',
            doneMeans: '完成进度条与独立详情页并通过全量校验',
            status: 'needs_you',
            chat: {
              id: '47cce41b-f94a-42da-9e66-2ab68a81691a',
              kind: 'chat',
              title: 'Compare Deepseek Harness And Orca'
            },
            question: {
              text: '是否优先开放远程对话直达？',
              options: ['方案 A：直接切远端对话', { label: '方案 B', description: '仅提示主机名' }]
            },
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_87707614cd10',
                title: '实现 v0.3.0',
                state: 'completed',
                agent: 'antigravity',
                startedAt: NOW - 120_000,
                settledAt: NOW - 5_000,
                report: {
                  subject: 'v0.3 实现完成',
                  body: '包含任务卡进度条和独立详情页。'
                }
              },
              {
                kind: 'pr',
                ref: 'org/repo#42',
                pr: { url: 'https://github.com/org/repo/pull/42' }
              }
            ],
            createdAt: NOW - 300_000,
            updatedAt: NOW - 1_000
          },
          events: [
            {
              id: 'e1',
              kind: 'made',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { title: '升级全局 Agent 总览 v0.3', status: 'planned' },
              at: NOW - 300_000
            },
            {
              id: 'e2',
              kind: 'status',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { from: 'planned', to: 'in_progress' },
              at: NOW - 200_000
            },
            {
              id: 'e3',
              kind: 'commented',
              actor: { kind: 'bot', botId: 'bot-1' },
              data: { text: '- [x] 设计协议\n- [x] 补齐测试' },
              at: NOW - 10_000
            }
          ]
        }
      })
    }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor })
  const res = await collector.showBotItem!(100)

  assert.deepEqual(seenArgs[0], ['bot', 'item', 'show', '100', '--json'])
  assert.equal(res.ok, true)
  assert.ok(res.detail)
  assert.equal(res.detail.item.chatId, '47cce41b-f94a-42da-9e66-2ab68a81691a')
  assert.equal(res.detail.item.chatHandle, 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a')
  assert.deepEqual(res.detail.questionOptions, [
    '方案 A：直接切远端对话',
    '方案 B — 仅提示主机名'
  ])
  assert.equal(res.detail.item.links[0].reportSubject, 'v0.3 实现完成')
  assert.equal(res.detail.item.links[1].prUrl, 'https://github.com/org/repo/pull/42')
  assert.equal(res.detail.events.length, 3)
  assert.equal(res.detail.events[1].summary, '状态变更：待开始 → 进行中')
})

test('switchTerminal invokes local and remote orca terminal switch and translates stale handle errors', async () => {
  const seenArgs: string[][] = []
  const executor: CliExecutor = async (_bin, args) => {
    seenArgs.push([...args])
    if (args.includes('term_stale')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'terminal_handle_stale', message: 'terminal_handle_stale' }
        })
      }
    }
    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { switched: true } }) }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor })

  const localRes = await collector.switchTerminal!({
    terminalHandle: 'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a'
  })
  assert.equal(localRes.ok, true)
  assert.deepEqual(seenArgs[0], [
    'terminal',
    'switch',
    '--terminal',
    'orca_session_id:47cce41b-f94a-42da-9e66-2ab68a81691a',
    '--json'
  ])

  const remoteRes = await collector.switchTerminal!({
    terminalHandle: 'orca_session_id:a589c785-a3c0-42fa-b51b-82e0b3378a96',
    environment: 'h800-lck'
  })
  assert.equal(remoteRes.ok, true)
  assert.deepEqual(seenArgs[1], [
    'terminal',
    'switch',
    '--environment',
    'h800-lck',
    '--terminal',
    'orca_session_id:a589c785-a3c0-42fa-b51b-82e0b3378a96',
    '--json'
  ])

  const staleRes = await collector.switchTerminal!({ terminalHandle: 'term_stale' })
  assert.equal(staleRes.ok, false)
  assert.match(staleRes.errorMessage ?? '', /句柄已失效/)
})

test('v0.3.1: concurrently collects local and remote repo list alongside worktree ps, preserving 0-conversation remote projects and isolating offline hosts', async () => {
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
              { id: 'env-b300', name: 'b300-lck' },
              { id: 'env-empty', name: 'baidu-infra-h800-00' },
              { id: 'env-offline', name: 'baige-h100x2' }
            ]
          }
        })
      }
    }

    if (cmd === 'repo list --json') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            repos: [
              {
                id: 'local-repo-1',
                path: '/Users/leeon/Desktop/coding/global-agent-monitor',
                displayName: 'global-agent-monitor',
                kind: 'git'
              },
              {
                id: 'local-repo-2',
                path: '/Users/leeon/Desktop/coding/roboserve',
                displayName: 'roboserve',
                kind: 'folder'
              }
            ]
          }
        })
      }
    }

    if (cmd === 'repo list --environment b300-lck --json') {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            repos: [
              {
                id: '4356ad34-79fc-4152-8428-349e9327007a',
                path: '/root/workspace/roboserve-noca-8700',
                displayName: 'roboserve-noca-8700',
                kind: 'folder'
              },
              {
                id: '7d65ae2b-3b78-43f5-a5c0-a3e3d7b52057',
                path: '/home/lichangkang/b300-develop',
                displayName: 'b300-develop',
                kind: 'folder'
              }
            ]
          }
        })
      }
    }

    if (cmd.startsWith('worktree ps --environment b300-lck')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                workspaceKind: 'git',
                worktreeId: '4356ad34-79fc-4152-8428-349e9327007a::/root/workspace/roboserve-noca-8700',
                repoId: '4356ad34-79fc-4152-8428-349e9327007a',
                repo: 'roboserve-noca-8700',
                path: '/root/workspace/roboserve-noca-8700',
                branch: '',
                displayName: 'roboserve-noca-8700',
                lastActivityAt: NOW - 30_000,
                agents: [
                  {
                    paneKey: 'structured-agent-session-8821ea77-253d-4a2d-8508-a701a624f611',
                    address: 'orca_session_id:8821ea77-253d-4a2d-8508-a701a624f611',
                    orcaSessionId: '8821ea77-253d-4a2d-8508-a701a624f611',
                    state: 'done',
                    agentType: 'antigravity',
                    prompt: '怎么training free的只跑4步去噪？',
                    conversationName: '核对 B300 8772 部署与算法文档对齐',
                    lastAssistantMessage: '推理时天然可以不重训直接把 ODE 步数改小到 4 步。',
                    updatedAt: NOW - 25_000
                  }
                ]
              },
              {
                workspaceKind: 'git',
                worktreeId: '7d65ae2b-3b78-43f5-a5c0-a3e3d7b52057::/home/lichangkang/b300-develop',
                repoId: '7d65ae2b-3b78-43f5-a5c0-a3e3d7b52057',
                repo: 'b300-develop',
                path: '/home/lichangkang/b300-develop',
                branch: '',
                displayName: 'b300-develop',
                lastActivityAt: NOW - 10_000,
                agents: []
              }
            ]
          }
        })
      }
    }

    if (cmd.includes('--environment baidu-infra-h800-00')) {
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          ok: true,
          result: { worktrees: [], repos: [] }
        })
      }
    }

    if (cmd.includes('--environment baige-h100x2')) {
      return {
        exitCode: 1,
        stderr: '',
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'remote_runtime_unavailable', message: 'offline' }
        })
      }
    }

    if (cmd.startsWith('worktree ps --limit')) {
      return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { worktrees: [] } }) }
    }

    if (cmd.startsWith('bot list')) {
      return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: { bots: [] } }) }
    }

    return { exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, result: {} }) }
  }

  const collector = createOrcaCliCollector({ bin: '/mock/orca', executor, timeoutMs: 2_000 })
  const res = await collector.collect()

  assert.equal(res.available, true)
  assert.ok(invocations.includes('repo list --json'))
  assert.ok(invocations.includes('repo list --environment b300-lck --json'))
  assert.ok(invocations.includes('repo list --environment baidu-infra-h800-00 --json'))
  assert.ok(invocations.includes('repo list --environment baige-h100x2 --json'))

  // Both local and remote repos (including 0-conversation b300-develop) are collected
  const repos = res.repos ?? []
  assert.equal(repos.length, 4)
  const b300Develop = repos.find((r) => r.displayName === 'b300-develop')
  assert.ok(b300Develop)
  assert.equal(b300Develop.hostId, 'env-b300')
  assert.equal(b300Develop.hostLabel, 'b300-lck')
  assert.equal(b300Develop.isRemote, true)
  assert.equal(b300Develop.path, '/home/lichangkang/b300-develop')

  // Host counts reflect projectCount & offline isolation
  const b300Host = res.hosts.find((h) => h.name === 'b300-lck')
  const emptyHost = res.hosts.find((h) => h.name === 'baidu-infra-h800-00')
  const offlineHost = res.hosts.find((h) => h.name === 'baige-h100x2')
  assert.equal(b300Host?.reachable, true)
  assert.equal(b300Host?.projectCount, 2)
  assert.equal(b300Host?.agentCount, 1)
  assert.equal(emptyHost?.reachable, true)
  assert.equal(emptyHost?.projectCount, 0)
  assert.equal(emptyHost?.agentCount, 0)
  assert.equal(offlineHost?.reachable, false)

  // Remote idle conversation retains conversationName title and repoId
  const b300Agent = res.agents.find((a) => a.hostName === 'b300-lck')
  assert.ok(b300Agent)
  assert.equal(b300Agent.state, 'idle')
  assert.equal(b300Agent.title, '核对 B300 8772 部署与算法文档对齐')
  assert.equal(b300Agent.repoId, '4356ad34-79fc-4152-8428-349e9327007a')
})
