import { hostKey } from './utils'

// Only window-scoped, no-screenshot accessibility actions. Never use coordinates,
// key events, a search result, or an element reference from a previous jump.
export interface DesktopTarget {
  hostId: string
  hostName: string
  project: string
  workspace: string
  workspaceKey: string
  chat?: { title: string; session: string; uniquePrompt: string | null }
  openLocal?: () => Promise<boolean>
  cancelled: () => boolean
}

export interface JumpResult {
  ok: boolean
  workspaceOpened: boolean
  message: string
}

type RecordValue = Record<string, unknown>
type LocalCommand = (args: string[]) => Promise<RecordValue>
const app = 'com.stablyai.orca'
const list = (value: unknown) => Array.isArray(value) ? value as RecordValue[] : []
const unique = <T>(items: T[]) => items.length === 1 ? items[0] : undefined

// A worktree is a sibling of its project header, with nested name and host
// text nodes. Restrict the match to one row, never the plugin's own labels.
function workspaceIndex(tree: string, target: DesktopTarget): string | undefined {
  const lines = tree.split('\n')
  const results: string[] = []
  let depth = -1
  let project = false
  let name: string | undefined
  let host = false
  const finish = () => {
    if (name && host) results.push(name)
    name = undefined
    host = false
  }
  for (const line of lines) {
    const node = /^(\t*)(\d+) (.+)$/.exec(line)
    if (!node) continue
    const [, tabs, index, label] = node
    if (/^(列表框 工作树|list box Worktrees)$/.test(label)) {
      finish()
      depth = tabs.length + 1
      project = false
      continue
    }
    if (depth < 0) continue
    if (tabs.length < depth) break
    if (tabs.length === depth) {
      finish()
      if (!/^text( \(selected\))?$/.test(label)) {
        project = label.startsWith('button (expanded) ' + target.project + ' ' + target.project + ' 的项目操作')
      }
    } else if (project) {
      if (label === 'text ' + target.workspace) name = index
      if (label === 'text ' + target.hostName) host = true
    }
  }
  finish()
  return unique(results)
}

function chatTab(tree: string, title: string) {
  const candidates = []
  for (const line of tree.split('\n')) {
    const m = /^\t*(\d+) sortable (\(selected\) )?(?:需要关注 |工作中 |未读： )?(.+)$/.exec(line)
    if (m && (m[3] === title + ' 关闭选项卡 ' + title || m[3] === title + ' Close tab ' + title)) {
      candidates.push({ index: m[1], selected: Boolean(m[2]) })
    }
  }
  return unique(candidates)
}

// Orca 1.4.315's sortable chat tabs often expose no selected flag.
// Use only the last user-message navigation button of a single conversation,
// never a substring of the transcript, sidebar, agent output, or plugin.
function confirmed(tree: string, chat: NonNullable<DesktopTarget['chat']>) {
  const tab = chatTab(tree, chat.title)
  if (!tab) return false
  if (tab.selected) return true
  if (!chat.uniquePrompt || /\bsortable \(selected\)/.test(tree)) return false
  const prompts = tree.split('\n').map(line =>
    /^\t*\d+ button 第 (\d+) 条消息，共 \1 条[：:](.+)$/.exec(line)
  ).filter(m => m !== null)
  return prompts.length === 1 && prompts[0]?.[2].replace(/\s+/g, ' ').trim().startsWith(chat.uniquePrompt)
}

export async function navigateDesktop(
  target: DesktopTarget,
  run: LocalCommand,
  verify: () => Promise<boolean>
): Promise<JumpResult> {
  const location = target.hostName + ' · ' + target.workspace
  let opened = false
  const fail = (message: string) => ({ ok: false, workspaceOpened: opened, message })
  const manual = () => fail('已切到 ' + target.workspace + '，请在对话栏点选')
  const changed = () => ({ ...fail('窗口已变化，已停止定位 ' + target.workspace), workspaceOpened: false })
  const deadline = Date.now() + 9000
  const stopped = () => target.cancelled() || Date.now() > deadline
  const readWindow = async () => {
    const win = unique(list((await run(['window', 'list'])).windows))
    if (win?.focused !== true || win.live !== true || win.kind !== 'main') return null
    const active = (win.view as RecordValue)?.activeWorkspace as RecordValue | undefined
    if (!active?.hostId || !active.workspaceKey || typeof active.hostId !== 'string') return null
    return JSON.stringify([hostKey(active.hostId), active.workspaceKey])
  }
  const expected = JSON.stringify([target.hostId, target.workspaceKey])
  const initial = await readWindow()
  if (!initial) return fail('请在单个 Orca 主窗口中重试')
  if (!await verify()) return fail(location + ' 暂不可达或对话已变更，请刷新')
  if (stopped() || await readWindow() !== initial) return changed()
  const windows = await run(['computer', 'list-windows', '--app', app])
  const window = unique(list(windows.windows))
  const pid = (windows.app as RecordValue)?.pid
  if (!window || !Number.isInteger(window.id) || !pid || window.isMinimized || window.isOffscreen) return changed()
  const scope = ['--app', app, '--window-id', String(window.id), '--no-screenshot']
  const tree = async (sidebar = false, root?: string): Promise<string> => {
    const filter = root ? ['--element-index', root] : sidebar ? ['--query', '工作树'] : []
    const snapshot = (await run(['computer', 'get-app-state', ...scope, ...filter])).snapshot as RecordValue
    if (snapshot?.window && (snapshot.window as RecordValue).id === window.id &&
        (snapshot.app as RecordValue)?.pid === pid && (snapshot.app as RecordValue)?.bundleId === app &&
        typeof snapshot.treeText === 'string') {
      // A long conversation can truncate the full window at 1200 nodes.
      // Query only to locate the list, then require its complete subtree.
      if (sidebar && !root) {
        const rootNode = unique([...snapshot.treeText.matchAll(/^\t*(\d+) 列表框 工作树$/gm)])
        return rootNode && !stopped() ? tree(true, rootNode[1]) : ''
      }
      if ((snapshot.truncation as RecordValue)?.truncated === false) return snapshot.treeText
    }
    return ''
  }
  const click = async (index: string, before: string) => {
    if (await readWindow() !== before || stopped()) return false
    const result = await run(['computer', 'click', ...scope, '--element-index', index])
    return (result.action as RecordValue)?.targetWindowId === window.id
  }
  if (initial !== expected) {
    if (target.hostId === 'local') {
      if (await readWindow() !== initial || stopped()) return changed()
      if (!await target.openLocal?.()) return fail('窗口未确认打开工作区')
    } else {
      const index = workspaceIndex(await tree(true), target)
      if (!index) return fail('请在 ' + target.hostName + ' 展开 ' + target.project + '，选择 ' + target.workspace)
      if (!await click(index, initial)) return changed()
    }
  }
  if (await readWindow() !== expected || stopped()) return fail('未确认切到 ' + location + '，请手动选择')
  opened = true
  if (!target.chat) return { ok: true, workspaceOpened: true, message: '已切到 ' + location }
  const chat = target.chat
  const before = await tree()
  const tab = chatTab(before, chat.title)
  if (!tab) return await readWindow() === expected ? manual() : changed()
  if (!confirmed(before, chat)) {
    if (!await click(tab.index, expected)) return changed()
    if (await readWindow() !== expected || stopped()) return changed()
    const after = await tree()
    if (!confirmed(after, chat)) return await readWindow() === expected ? manual() : changed()
  }
  if (await readWindow() !== expected || stopped()) return changed()
  return { ok: true, workspaceOpened: true, message: '已跳转到 ' + target.workspace + ' 的对话' }
}
