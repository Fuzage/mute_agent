/**
 * dsh-mute-bridge —— DSH 会话事件 → MUTE 桌宠 的桥。
 *
 * 监听 DSH 的统一会话事件总线（session/event），把 Agent 进度归约为状态，
 * 写入两个文件供 MUTE 桌宠读取：
 *   ~/.dsh/mute-status.json    当前状态（state/phase/stage/message/detail/project）
 *   ~/.dsh/mute-events.jsonl   事件流（每行一条，含 seq/type/state/message/tool/toolArgs），
 *                               MUTE 每收到新行就换一次表情
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')

export const name = 'dsh-mute-bridge'
export const inject = ['sessions']
// 有效空配置（必须为 Schema 实例，`{}` 会让 DSH 配置系统校验崩溃）
import Schema from '@deepseek-ai/schemastery'
export const Config = Schema.object({})

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const STATUS_FILE = path.join(DSH_HOME, 'mute-status.json')
const EVENTS_FILE = path.join(DSH_HOME, 'mute-events.jsonl')

// ---- 状态归约（借鉴 dsh-dafeiyu 的 CompanionReducer，精简为单文件输出） ----

const statePriority = { WAITING: 60, ERROR: 50, WORKING: 30, THINKING: 20, IDLE: 0 }

function toolActivity(name) {
  const value = String(name || '').toLowerCase()
  if (/search|grep|find|glob|web|read|fetch|open/.test(value)) return 'searching'
  if (/write|edit|patch|replace|create|move|delete/.test(value)) return 'editing'
  if (/test|check|lint|build|verify/.test(value)) return 'testing'
  if (/shell|bash|exec|command|terminal|powershell/.test(value)) return 'commanding'
  return 'using-tool'
}

const activityStage = {
  searching: '搜索中',
  editing: '修改中',
  testing: '测试中',
  commanding: '执行中',
  'using-tool': '使用工具',
}

/** 从 tool/call 事件提取参数摘要（命令、查询、文件路径、任务描述），用于细粒度展示 */
function toolArgsOf(event, toolName = '') {
  try {
    const d = event?.data
    // 直接 arguments 字段（snake_case / camelCase 都试）
    const args = d?.arguments ?? d?.args
    if (typeof args === 'string' && args.trim()) {
      // 可能是 JSON 参数串（如 {"command": "..."}），先解析提取
      const parsed = tryParseJsonArgs(args.trim(), toolName)
      if (parsed) return parsed
      return summarize(args.trim(), 28)
    }
    if (args && typeof args === 'object') {
      const shown = displayPick(pickArgText(args, toolName))
      if (shown) return summarize(String(shown), 28)
    }
    // message.content 数组（可能含 toolCall 参数）
    const content = d?.message?.content
    if (Array.isArray(content)) {
      for (const item of content) {
        const t = item?.text || item?.input
          || (item?.toolCall?.arguments && typeof item.toolCall.arguments === 'string' ? item.toolCall.arguments : '')
        if (typeof t === 'string' && t.trim()) {
          const parsed = tryParseJsonArgs(t, toolName)
          if (parsed) return parsed
          return summarize(t.trim(), 28)
        }
      }
    }
    // message 里的结构化参数
    const msgArgs = d?.message?.arguments ?? d?.message?.args
    if (msgArgs && typeof msgArgs === 'object') {
      const shown = displayPick(pickArgText(msgArgs, toolName))
      if (shown) return summarize(String(shown), 28)
    }
    // 兜底：整个 arguments 字符串化（截断）
    if (args && typeof args === 'object') {
      const s = JSON.stringify(args)
      if (s && s.length > 2) return summarize(s, 28)
    }
  } catch { /* 提取失败不阻塞 */ }
  return undefined
}

/** 按优先级挑参数里最友好的一段文本；isSearch 工具（grep/find/glob/search）优先 pattern/query */
function pickArgText(obj, toolName = '') {
  if (!obj || typeof obj !== 'object') return undefined
  const isSearch = /grep|find|glob|search|web/.test(String(toolName || '').toLowerCase())
  const desc = obj.description || obj.task || obj.name || obj.title
  const fp = obj.file_path || obj.filePath || obj.path
  const cmd = obj.command || obj.cmd
  const q = obj.query || obj.pattern || obj.glob
  const job = obj.job_id || obj.jobId || obj.job  // job_output 后台任务
  if (desc) return { text: String(desc).trim(), kind: 'desc' }
  if (isSearch) {
    if (q) return { text: String(q).trim(), kind: 'query' }
    if (fp) return { text: String(fp).trim(), kind: 'path' }
  } else {
    if (fp) return { text: String(fp).trim(), kind: 'path' }
    if (cmd) return { text: String(cmd).trim(), kind: 'cmd' }
  }
  if (q) return { text: String(q).trim(), kind: 'query' }
  if (job) return { text: String(job).trim(), kind: 'job' }
  return undefined
}

/** 文件路径 → 友好短路径（去盘符/前缀，保留最后两段）：D:\DeepseekWork\mute_agent\build.js → mute_agent\build.js */
function friendlyPath(text) {
  const s = String(text || '').replace(/[\\/]+/gu, '\\').replace(/^[A-Za-z]:\\/u, '')
  const parts = s.split('\\').filter(Boolean)
  if (parts.length <= 2) return parts.join('\\')
  return parts.slice(-2).join('\\')
}

/** 提取结果按类型做展示优化（路径缩短；description/command/query 原样） */
function displayPick(pick) {
  if (!pick) return undefined
  return pick.kind === 'path' ? friendlyPath(pick.text) : pick.text
}

/** 尝试把 JSON 参数串解析成友好摘要；失败返回 undefined */
function tryParseJsonArgs(text, toolName) {
  try {
    const obj = JSON.parse(text)
    if (!obj || typeof obj !== 'object') return undefined
    const shown = displayPick(pickArgText(obj, toolName))
    return shown ? summarize(String(shown), 28) : undefined
  } catch { return undefined }
}

/** 从 JSON 参数串里提取完整 description（优先）或回退文本，不截断 —— MUTE 第二行完整展示用 */
function tryParseJsonDescription(text, toolName) {
  try {
    const obj = JSON.parse(text)
    if (!obj || typeof obj !== 'object') return undefined
    return displayPick(pickArgText(obj, toolName))
  } catch { return undefined }
}

function summarize(text, max) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) + '…' : flat
}

function toolCallIdOf(event, fallback = '') {
  const content = event?.data?.message?.content
  const contentCallId = Array.isArray(content)
    ? content.find((item) => item?.toolCallId)?.toolCallId
    : undefined
  return String(event?.data?.message?.source?.callId
    ?? contentCallId
    ?? event?.data?.message?.toolCallId
    ?? event?.data?.message?.callId
    ?? event?.data?.callId
    ?? fallback)
}

function isUserQuestionTool(name) {
  const value = String(name || '').toLowerCase()
  const tokens = value.split(/[^a-z0-9]+/u).filter(Boolean)
  const asks = new Set(['ask', 'asking', 'request', 'requests', 'requesting', 'require', 'requires', 'prompt', 'needs', 'need', 'seek', 'seeks', 'get', 'gets'])
  const filler = new Set(['for', 'from', 'the', 'a', 'an'])
  const userWords = new Set(['user', 'human', 'me'])
  const nouns = new Set(['question', 'questions', 'input', 'answer', 'answers', 'decision', 'decisions', 'confirmation', 'approval', 'permission', 'authorization', 'authorisation', 'consent', 'clarify', 'clarification', 'help'])
  const hasUserNoun = tokens.some((token, index) =>
    userWords.has(token) && nouns.has(tokens[index + 1] ?? ''))
  const hasNounFromUser = tokens.some((token, index) =>
    nouns.has(token) && tokens[index + 1] === 'from' && userWords.has(tokens[index + 2] ?? ''))
  const hasAsk = tokens.some((token, index) => {
    if (!asks.has(token)) return false
    let cursor = index + 1
    while (cursor < tokens.length && (filler.has(tokens[cursor]) || userWords.has(tokens[cursor]))) {
      if (userWords.has(tokens[cursor])) {
        const next = tokens[cursor + 1]
        return !next || nouns.has(next)
      }
      cursor += 1
    }
    return cursor < tokens.length && nouns.has(tokens[cursor])
  })
  const strong = tokens.some((token) =>
    token === 'authorize' || token === 'authorise' || token === 'consent')
  return hasUserNoun || hasNounFromUser || hasAsk || strong
}

function sessionIdOf(session) {
  return String(session?.header?.id ?? session?.id ?? 'unknown-session')
}

function projectNameOf(session, event) {
  const text = String(
    session?.header?.title ?? session?.header?.name ?? session?.title
    ?? session?.name ?? session?.header?.cwd ?? session?.cwd
    ?? session?.context?.cwd ?? event?.data?.projectName ?? event?.data?.cwd ?? ''
  ).trim()
  if (!text) return undefined
  const parts = text.split(/[\\/]/u).filter(Boolean)
  const candidate = parts.length > 1 ? parts.at(-1) : text
  return candidate.replace(/\s+/gu, ' ').slice(0, 40) || undefined
}

function progressOf(todos) {
  if (!Array.isArray(todos) || todos.length === 0) return undefined
  const completed = todos.filter((todo) => ['completed', 'complete', 'done'].includes(todo?.status)).length
  const currentIndex = todos.findIndex((todo) => todo?.status === 'in_progress')
  return { completed, total: todos.length, current: currentIndex >= 0 ? currentIndex + 1 : undefined }
}

function detailFor(record) {
  const parts = []
  if (record.project) parts.push(record.project)
  if (record.progress?.total) parts.push(`已完成 ${record.progress.completed}/${record.progress.total} 步`)
  if (record.task) parts.push(record.task)
  else if (record.payload.stage) parts.push(record.payload.stage)
  return parts.join(' · ') || record.payload.stage || 'DSH 任务'
}

class Reducer {
  constructor() {
    this.sessions = new Map()
    this.clock = 0
    this.selected = undefined
    this.outputSignature = undefined
    // 最近的工具调用完整参数缓存：callId -> 完整 arguments（含 description）。
    // assistant/message 事件先于 tool/call 到达，先缓存，tool/call 时取用。
    this.toolArgsCache = new Map()
  }

  handle(session, event) {
    if (!event || typeof event.type !== 'string') return []
    const sessionId = sessionIdOf(session)
    const record = this.#record(sessionId)
    record.lastSeq = Number(event.seq ?? record.lastSeq)
    record.project = projectNameOf(session, event) ?? record.project

    switch (event.type) {
      case 'assistant/message': {
        // 模型产出的消息可能含 tool-call block，缓存其完整 arguments（含 description）
        const content = event?.data?.message?.content
        if (Array.isArray(content)) {
          for (const block of content) {
            if (block && block.type === 'tool-call' && block.id) {
              try {
                const raw = typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {})
                this.toolArgsCache.set(String(block.id), raw)
              } catch { /* 忽略 */ }
            }
          }
          // 缓存只保留最近的若干条，避免无限增长
          if (this.toolArgsCache.size > 64) {
            const keys = [...this.toolArgsCache.keys()]
            for (const k of keys.slice(0, this.toolArgsCache.size - 64)) this.toolArgsCache.delete(k)
          }
        }
        // assistant/message 本身不驱动状态变化（thinking 状态已由 step/start 覆盖）
        return []
      }

      case 'turn/start':
        record.turnActive = true
        record.openTools.clear()
        record.waitingCallId = undefined
        record.task = undefined
        record.progress = undefined
        this.#update(record, 'THINKING', { phase: 'turn-start', stage: '准备阶段', message: '新的任务来了' })
        return this.#render(event)

      case 'step/start':
      case 'assistant/chunk':
      case 'assistant/message':
        if (!record.turnActive || record.openTools.size > 0) return []
        if (record.state === 'THINKING' && record.payload.phase === 'thinking') return []
        this.#update(record, 'THINKING', { phase: 'thinking', stage: '分析阶段', message: '思考中…' })
        return this.#render(event)

      case 'tool/call': {
        const callId = toolCallIdOf(event, `seq-${String(event.seq ?? 'unknown')}`)
        const name = String(event.data?.name ?? event.data?.message?.name ?? 'tool')
        record.openTools.set(callId, name)
        if (isUserQuestionTool(name)) {
          record.waitingCallId = callId
          this.#update(record, 'WAITING', { phase: 'user-question', stage: '等待确认', toolName: name, message: '需要你确认' })
          return this.#render(event)
        }
        const activity = toolActivity(name)
        // 优先从缓存取完整参数（含 description）；否则用事件里的 arguments 提取
        let args = undefined
        let fullDescription = undefined
        const cached = callId && this.toolArgsCache.get(callId)
        if (cached) {
          const parsed = tryParseJsonArgs(cached, name)
          if (parsed) args = parsed
          fullDescription = tryParseJsonDescription(cached, name)
        }
        if (!args) args = toolArgsOf(event, name)
        if (!fullDescription) fullDescription = tryParseJsonDescription(String(event.data?.arguments ?? event.data?.args ?? ''), name)
        record.tool = name
        record.toolArgs = args
        record.toolDescription = fullDescription
        this.#update(record, 'WORKING', {
          phase: 'tool-call', activity, stage: activityStage[activity],
          toolName: name, toolArgs: args, toolDescription: fullDescription,
          message: args ? `${activityStage[activity]} · ${name} ${args}` : `正在${activityStage[activity]}`,
        })
        return this.#render(event)
      }

      case 'tool/result':
        return this.#toolResult(record, event)

      case 'user/message':
        return this.#userMessage(record, event)

      case 'todo/write':
        return this.#todo(record, event)

      case 'turn/end':
        return this.#turnEnd(record, event)

      case 'approval/asked':
        record.waitingApprovalId = String(event.data?.id ?? '')
        this.#update(record, 'WAITING', { phase: 'approval', stage: '等待审批', toolName: String(event.data?.toolName ?? 'approval'), message: '等你批准' })
        return this.#render(event)

      case 'approval/decided':
        return this.#approvalDecided(record, event)

      default:
        return []
    }
  }

  #toolResult(record, event) {
    const callId = toolCallIdOf(event)
    if (callId) record.openTools.delete(callId)
    if (callId && callId === record.waitingCallId) record.waitingCallId = undefined
    return this.#resumeAfterTool(record, event)
  }
  #userMessage(record, event) {
    if (!record.waitingCallId) return []
    record.openTools.delete(record.waitingCallId)
    record.waitingCallId = undefined
    return this.#resumeAfterTool(record, event)
  }
  #approvalDecided(record, event) {
    const id = String(event.data?.id ?? '')
    if (!record.waitingApprovalId || id !== record.waitingApprovalId) return []
    record.waitingApprovalId = undefined
    return this.#resumeAfterTool(record, event)
  }
  #resumeAfterTool(record, event) {
    if (record.waitingCallId && record.openTools.has(record.waitingCallId)) return this.#render(event)
    const next = record.openTools.size > 0 ? 'WORKING' : 'THINKING'
    this.#update(record, next, {
      phase: 'tool-result',
      activity: next === 'WORKING' ? toolActivity(record.openTools.values().next().value) : undefined,
      stage: next === 'WORKING' ? activityStage[toolActivity(record.openTools.values().next().value)] : '整理阶段',
      message: next === 'WORKING' ? '继续处理中' : '整理结果中',
    })
    if (!event.data?.error) return this.#render(event)
    return this.#pulse(record, event, 'ERROR', 1800, '出错了', '工具或任务失败')
  }

  #todo(record, event) {
    const todos = Array.isArray(event.data?.todos) ? event.data.todos : []
    const current = todos.find((todo) => todo?.status === 'in_progress')
      ?? todos.find((todo) => todo?.status === 'pending')
    const progress = progressOf(todos)
    if (!current?.content && !progress) return []
    const nextTask = current?.content ? String(current.content) : record.task
    const unchanged = nextTask === record.task
      && progress?.completed === record.progress?.completed
      && progress?.total === record.progress?.total
    if (unchanged) return []
    record.task = nextTask
    record.progress = progress
    record.updatedAt = ++this.clock
    this.#update(record, 'WORKING', { phase: 'todo', stage: '执行阶段', message: '执行中' })
    return this.#render(event)
  }

  #turnEnd(record, event) {
    record.turnActive = false
    record.openTools.clear()
    record.waitingCallId = undefined
    record.waitingApprovalId = undefined
    const kind = String(event.data?.reason?.kind ?? 'completed')

    if (kind === 'blocked') {
      this.#update(record, 'WAITING', { phase: 'turn-end', stage: '等待确认', message: '等你确认' })
      return this.#render(event)
    }
    if (kind === 'aborted') {
      this.#update(record, 'IDLE', { phase: 'turn-end', stage: '已停止', message: '已停止' })
      return this.#render(event)
    }
    if (kind !== 'completed') {
      this.#update(record, 'ERROR', { phase: 'turn-end', stage: '需要处理', message: kind === 'max-tokens' ? '超出长度限制' : '出错了' })
      return this.#render(event)
    }
    this.#update(record, 'IDLE', { phase: 'turn-end', stage: '已完成', message: '本轮完成' })
    return this.#pulse(record, event, 'SUCCESS', 2200, '任务完成', '本轮已完成')
  }

  #pulse(record, event, state, ttlMs, message, detail) {
    this.#writeEvent({
      seq: event.seq,
      type: event.type,
      state,
      phase: 'turn-end',
      stage: state === 'SUCCESS' ? '已完成' : '出错',
      message,
      detail: detailFor(record),
      project: record.project,
      ttlMs,
    })
    return this.#render(event)
  }

  #update(record, state, payload) {
    record.state = state
    record.payload = payload
    record.updatedAt = ++this.clock
  }

  #record(sessionId) {
    let record = this.sessions.get(sessionId)
    if (record) return record
    record = {
      id: sessionId,
      state: 'IDLE',
      payload: { phase: 'session-created', message: 'DSH 空闲中' },
      turnActive: false,
      openTools: new Map(),
      waitingCallId: undefined,
      waitingApprovalId: undefined,
      task: undefined,
      progress: undefined,
      project: undefined,
      lastSeq: -1,
      updatedAt: ++this.clock,
    }
    this.sessions.set(sessionId, record)
    if (this.sessions.size > 256) {
      const victim = [...this.sessions.values()].filter(r => r !== record && r.state === 'IDLE')[0]
      if (victim) this.sessions.delete(victim.id)
    }
    return record
  }

  #select() {
    const records = [...this.sessions.values()]
    if (records.length === 0) return { record: { id: 'dsh-host', state: 'IDLE', payload: { phase: 'no-session', message: 'DSH 空闲中' }, updatedAt: ++this.clock } }
    records.sort((left, right) => {
      const priority = (statePriority[right.state] ?? 0) - (statePriority[left.state] ?? 0)
      return priority || right.updatedAt - left.updatedAt || left.id.localeCompare(right.id)
    })
    return { record: records[0] }
  }

  #render(event) {
    const selection = this.#select()
    const record = selection.record
    const sig = [record.id, record.state, record.payload.activity ?? '', record.payload.toolName ?? '', record.payload.toolArgs ?? '', record.payload.toolDescription ?? '', record.payload.message ?? '', record.project ?? '', record.task ?? '', record.progress?.completed ?? '', record.progress?.total ?? ''].join('|')
    const changed = sig !== this.outputSignature
    this.outputSignature = sig
    // 状态变化 → 写事件行（MUTE 每行换一次表情）
    if (changed && event) {
      this.#writeEvent({
        seq: event.seq,
        type: event.type,
        state: record.state,
        phase: record.payload.phase,
        stage: record.payload.stage,
        message: record.payload.message,
        tool: record.payload.toolName,
        toolArgs: record.payload.toolArgs,
        toolDescription: record.payload.toolDescription,
        detail: detailFor(record),
        project: record.project,
        task: record.task,
        progress: record.progress,
      })
    }
    return []
  }

  #writeEvent(entry) {
    try {
      fs.appendFileSync(EVENTS_FILE, JSON.stringify({ ...entry, ts: Date.now() }) + '\n')
    } catch { /* 尽力而为 */ }
    // 状态文件始终写最新（截断，避免无限增长）
    try {
      const latest = this.#readLatestStatus()
      fs.writeFileSync(STATUS_FILE, JSON.stringify({
        ...latest,
        ...entry,
        updatedAt: Date.now(),
        eventsFile: EVENTS_FILE,
      }, null, 2))
    } catch { /* 尽力而为 */ }
  }

  #readLatestStatus() {
    try {
      return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'))
    } catch { return {} }
  }
}

// ---- 插件挂载 ----
function mount(ctx, config = {}, eventCtx = ctx) {
  const reducer = new Reducer()
  // 确保目录存在
  try { fs.mkdirSync(DSH_HOME, { recursive: true }) } catch {}
  // 写初始状态
  try {
    fs.writeFileSync(STATUS_FILE, JSON.stringify({
      state: 'IDLE',
      phase: 'plugin-start',
      stage: '等待任务',
      message: 'MUTE 已连接 DSH',
      detail: 'DSH · 等待下一次任务',
      updatedAt: Date.now(),
      eventsFile: EVENTS_FILE,
    }, null, 2))
  } catch {}

  // 监听所有会话事件（root bus，global:true）
  const offEvent = eventCtx.on('session/event', (session, event) => {
    try { reducer.handle(session, event) }
    catch (error) { ctx.logger?.error?.('dsh-mute-bridge handle failed', error) }
  }, { global: true })

  ctx.effect(() => () => { offEvent?.() })
}

export function apply(ctx, config = {}) {
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], (sessionsCtx) => mount(sessionsCtx, config, ctx))
    return
  }
  mount(ctx, config)
}
