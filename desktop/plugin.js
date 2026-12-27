/**
 * Orchestra — live parallel-agent status for the Hermes desktop sidebar.
 *
 * One box per live chat session, titled with that session's real topic. Inside a
 * box only the sub-agents that are RUNNING right now are listed.
 *
 * Interaction
 *   hover → the box grows in place (height only), every sub-agent's task is
 *           revealed in full, and the border turns bright to show focus.
 *   click → opens that chat session.
 *
 * Timers are counted locally: a session's clock starts the first time the panel
 * sees it and ticks every second; a sub-agent's clock starts at its
 * `started_at`. Nothing is fetched per tick.
 *
 * Cost control: the poll is 4 s while agents are running and 12 s when the board
 * is idle, it stops entirely while the window is in the background, and the
 * backend caches its SQLite connections and session topics.
 */

import { Badge, cn, Codicon, haptic, host, StatusDot, useQuery } from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { useEffect, useState } from 'react'

const ID = 'orchestra'

const ROLE_MAP = {
  researcher: 'explorer',
  writer: 'fixer',
  auditor: 'proctor',
  default: 'orchestrator'
}
const ROLE_NAMES = ['explorer', 'oracle', 'observer', 'fixer', 'designer', 'proctor', 'arbiter', 'paladin', 'hunter']

// --------------------------------------------------------------------------- i18n
// Every language Hermes ships a catalog for (agent/i18n.py SUPPORTED_LANGUAGES).
const STRINGS = {
  en: { agentsTotal: '{n} agents', agents: '{n} subagents', ready: 'ready', review: 'review', blocked: 'blocked', done24: '24h', noSub: 'no sub-agent running', noSession: 'No active session', queued: 'Queued', sinceLast: 'since last message', clickToOpen: 'click to open the chat', min: 'm', hour: 'h', otherSession: 'other session' },
  tr: { agentsTotal: '{n} ajan', agents: '{n} alt ajan', ready: 'hazır', review: 'inceleme', blocked: 'bloklu', done24: '24s', noSub: 'çalışan alt ajan yok', noSession: 'Aktif oturum yok', queued: 'Sırada', sinceLast: 'son mesajdan bu yana', clickToOpen: 'sohbete gitmek için tıkla', min: 'dk', hour: 'sa', otherSession: 'diğer oturum' },
  de: { agentsTotal: '{n} Agenten', agents: '{n} Sub-Agenten', ready: 'bereit', review: 'Prüfung', blocked: 'blockiert', done24: '24 Std', noSub: 'kein Sub-Agent aktiv', noSession: 'Keine aktive Sitzung', queued: 'Warteschlange', sinceLast: 'seit der letzten Nachricht', clickToOpen: 'zum Öffnen des Chats klicken', min: 'Min', hour: 'Std', otherSession: 'andere Sitzung' },
  es: { agentsTotal: '{n} agentes', agents: '{n} subagentes', ready: 'listo', review: 'revisión', blocked: 'bloqueado', done24: '24 h', noSub: 'ningún subagente activo', noSession: 'Sin sesión activa', queued: 'En cola', sinceLast: 'desde el último mensaje', clickToOpen: 'clic para abrir el chat', min: 'min', hour: 'h', otherSession: 'otra sesión' },
  fr: { agentsTotal: '{n} agents', agents: '{n} sous-agents', ready: 'prêt', review: 'revue', blocked: 'bloqué', done24: '24 h', noSub: 'aucun sous-agent actif', noSession: 'Aucune session active', queued: 'En attente', sinceLast: 'depuis le dernier message', clickToOpen: 'cliquer pour ouvrir la discussion', min: 'min', hour: 'h', otherSession: 'autre session' },
  it: { agentsTotal: '{n} agenti', agents: '{n} sub-agenti', ready: 'pronto', review: 'revisione', blocked: 'bloccato', done24: '24 h', noSub: 'nessun sub-agente attivo', noSession: 'Nessuna sessione attiva', queued: 'In coda', sinceLast: "dall'ultimo messaggio", clickToOpen: 'clicca per aprire la chat', min: 'min', hour: 'h', otherSession: 'altra sessione' },
  pt: { agentsTotal: '{n} agentes', agents: '{n} subagentes', ready: 'pronto', review: 'revisão', blocked: 'bloqueado', done24: '24 h', noSub: 'nenhum subagente ativo', noSession: 'Nenhuma sessão ativa', queued: 'Na fila', sinceLast: 'desde a última mensagem', clickToOpen: 'clique para abrir a conversa', min: 'min', hour: 'h', otherSession: 'outra sessão' },
  ru: { agentsTotal: '{n} агентов', agents: '{n} субагентов', ready: 'готово', review: 'проверка', blocked: 'заблокировано', done24: '24 ч', noSub: 'нет активных субагентов', noSession: 'Нет активной сессии', queued: 'В очереди', sinceLast: 'с последнего сообщения', clickToOpen: 'нажмите, чтобы открыть чат', min: 'мин', hour: 'ч', otherSession: 'другая сессия' },
  uk: { agentsTotal: '{n} агентів', agents: '{n} субагентів', ready: 'готово', review: 'перевірка', blocked: 'заблоковано', done24: '24 год', noSub: 'немає активних субагентів', noSession: 'Немає активної сесії', queued: 'У черзі', sinceLast: 'з останнього повідомлення', clickToOpen: 'натисніть, щоб відкрити чат', min: 'хв', hour: 'год', otherSession: 'інша сесія' },
  ar: { agentsTotal: '{n} وكلاء', agents: '{n} وكلاء فرعيون', ready: 'جاهز', review: 'مراجعة', blocked: 'محظور', done24: '24 ساعة', noSub: 'لا يوجد وكيل فرعي نشط', noSession: 'لا توجد جلسة نشطة', queued: 'في الانتظار', sinceLast: 'منذ آخر رسالة', clickToOpen: 'انقر لفتح المحادثة', min: 'د', hour: 'س', otherSession: 'جلسة أخرى' },
  ja: { agentsTotal: '{n} エージェント', agents: '{n} サブエージェント', ready: '待機', review: 'レビュー', blocked: 'ブロック', done24: '24時間', noSub: '実行中のサブエージェントなし', noSession: 'アクティブなセッションなし', queued: '待ち行列', sinceLast: '最後のメッセージから', clickToOpen: 'クリックでチャットを開く', min: '分', hour: '時間', otherSession: '別のセッション' },
  ko: { agentsTotal: '{n} 에이전트', agents: '{n} 하위 에이전트', ready: '대기', review: '검토', blocked: '차단됨', done24: '24시간', noSub: '실행 중인 하위 에이전트 없음', noSession: '활성 세션 없음', queued: '대기열', sinceLast: '마지막 메시지 이후', clickToOpen: '클릭하여 채팅 열기', min: '분', hour: '시간', otherSession: '다른 세션' },
  zh: { agentsTotal: '{n} 个代理', agents: '{n} 个子代理', ready: '就绪', review: '审核', blocked: '阻塞', done24: '24小时', noSub: '没有运行中的子代理', noSession: '没有活动会话', queued: '排队中', sinceLast: '距最后一条消息', clickToOpen: '点击打开对话', min: '分', hour: '小时', otherSession: '其他会话' },
  'zh-hant': { agentsTotal: '{n} 個代理', agents: '{n} 個子代理', ready: '就緒', review: '審核', blocked: '阻塞', done24: '24小時', noSub: '沒有執行中的子代理', noSession: '沒有活動工作階段', queued: '排隊中', sinceLast: '距最後一則訊息', clickToOpen: '點擊開啟對話', min: '分', hour: '小時', otherSession: '其他工作階段' },
  hu: { agentsTotal: '{n} ügynök', agents: '{n} alügynök', ready: 'kész', review: 'ellenőrzés', blocked: 'blokkolt', done24: '24 óra', noSub: 'nincs futó alügynök', noSession: 'Nincs aktív munkamenet', queued: 'Sorban', sinceLast: 'az utolsó üzenet óta', clickToOpen: 'kattints a beszélgetés megnyitásához', min: 'perc', hour: 'óra', otherSession: 'másik munkamenet' },
  af: { agentsTotal: '{n} agente', agents: '{n} subagente', ready: 'gereed', review: 'hersiening', blocked: 'geblokkeer', done24: '24 u', noSub: 'geen subagent aktief nie', noSession: 'Geen aktiewe sessie nie', queued: 'In die ry', sinceLast: 'sedert die laaste boodskap', clickToOpen: 'klik om die gesprek oop te maak', min: 'min', hour: 'uur', otherSession: 'ander sessie' },
  ga: { agentsTotal: '{n} gníomhaire', agents: '{n} fo-ghníomhairí', ready: 'réidh', review: 'athbhreithniú', blocked: 'blocáilte', done24: '24 u', noSub: 'níl aon fho-ghníomhaire ag rith', noSession: 'Níl aon seisiún gníomhach', queued: 'Sa scuaine', sinceLast: 'ón teachtaireacht dheireanach', clickToOpen: 'cliceáil chun an comhrá a oscailt', min: 'nóim', hour: 'u', otherSession: 'seisiún eile' }
}

let lang = 'en'

function t(key, vars) {
  const table = STRINGS[lang] || STRINGS.en
  let text = table[key] || STRINGS.en[key] || key
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v))
  return text
}

// --------------------------------------------------------------------------- helpers

function fmtElapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}${t('min')} ${String(s % 60).padStart(2, '0')}s`
  const h = Math.floor(m / 60)
  return `${h}${t('hour')} ${m % 60}${t('min')}`
}

function clean(text, limit = 110) {
  let out = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#*_>`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (limit && out.length > limit) out = `${out.slice(0, limit - 1).trimEnd()}…`
  return out
}

/** "arbiter: review the parser" -> "arbiter"; falls back to the profile's first role. */
function roleFromTitle(title, assignee) {
  const m = String(title || '').match(/^\s*\[?([a-z]{4,12})\]?\s*[:\-–—]\s*/i)
  const candidate = m && m[1].toLowerCase()
  if (candidate && ROLE_NAMES.includes(candidate)) return candidate
  return ROLE_MAP[assignee] || String(assignee || '?')
}

function stripRole(title) {
  return String(title || '').replace(/^\s*\[?[a-z]{4,12}\]?\s*[:\-–—]\s*/i, '')
}

/** Open the chat behind a box through the plugin SDK. */
function openSession(id) {
  if (!id) return
  try {
    host.openSession(id)
  } catch {
    /* the host refused; nothing else to try */
  }
}

// --------------------------------------------------------------------------- clocks
// The clock is "time since the last message", so it is never stored: every poll
// carries the server's `since_last` (seconds) and the moment the response landed,
// and the render adds the time elapsed since then. A new message drops
// `since_last` back to ~0 and the counter follows on the next poll.
// --------------------------------------------------------------------------- data

async function fetchBoard(ctx) {
  let res = null
  try {
    res = await ctx.rest('/status')
  } catch {
    res = null
  }
  if (!res || res.ok === false) {
    return { boxes: [], runningCount: 0, counts: {}, doneToday: 0, queue: [], lang: 'en' }
  }

  if (res.lang && STRINGS[res.lang]) lang = res.lang

  const topics = {}
  const sinceLast = {}
  for (const s of res.sessions || []) {
    if (!s || !s.id) continue
    if (s.topic) topics[String(s.id)] = clean(s.topic)
    // The clock counts from the user's message, not from the last activity:
    // every tool result moves `since_last` back to zero.
    const since = typeof s.since_user === 'number' ? s.since_user : s.since_last
    if (typeof since === 'number') sinceLast[String(s.id)] = since
  }

  const receivedAt = Date.now()
  const running = (res.agents || []).map(a => ({
    id: String(a.id || ''),
    title: String(a.title || ''),
    role: a.role || roleFromTitle(a.title, a.assignee),
    elapsedBase: Number(a.elapsed || 0),
    receivedAt,
    sessionId: String(a.session || '')
  }))

  const boxes = (res.sessions || []).map(s => ({
    id: String(s.id || ''),
    topic: topics[s.id] || '',
    status: s.status,
    elapsedBase: typeof sinceLast[s.id] === 'number' ? sinceLast[s.id] : 0,
    receivedAt,
    agents: running.filter(a => a.sessionId && a.sessionId === s.id)
  }))

  // Cards with no session marker cannot be attributed: give them their own box
  // instead of guessing a session (a Rust card used to show up under the chat
  // that happened to be first).
  const orphans = running.filter(a => !a.sessionId)
  if (orphans.length) {
    boxes.push({
      id: 'other',
      topic: t('otherSession'),
      status: 'working',
      elapsedBase: 0,
      receivedAt,
      agents: orphans
    })
  }

  // A session that is not streaming right now can still own running cards.
  for (const agent of running) {
    if (!agent.sessionId || boxes.some(b => b.id === agent.sessionId)) continue
    boxes.push({
      id: agent.sessionId,
      topic: topics[agent.sessionId] || '',
      status: 'idle',
      elapsedBase: 0,
      receivedAt,
      agents: [agent]
    })
  }

  // Only sessions that are actually working (or own a running card) get a box.
  const visible = boxes.filter(b => b.agents.length > 0 || b.status === 'working')

  return {
    boxes: visible,
    runningCount: running.length,
    agentCount: visible.length,
    counts: res.counts || {},
    doneToday: (res.counts && res.counts.done_24h) || 0,
    queue: (res.queue || [])
      .filter(q => ['ready', 'review', 'blocked'].includes(q.status))
      .slice(0, 3)
      .map(q => ({ id: q.id, title: q.title, status: q.status })),
    lang
  }
}

function useBoard(ctx) {
  return useQuery({
    queryKey: ['orchestra', 'board'],
    queryFn: () => fetchBoard(ctx),
    // 4 s while agents are running, 12 s when the board is idle.
    refetchInterval: query => {
      const data = query && query.state && query.state.data
      return data && data.runningCount > 0 ? 4000 : 12000
    },
    // No polling while the window is in the background.
    refetchIntervalInBackground: false,
    staleTime: 2000
  })
}

/** One re-render per second so the local clocks move without refetching. */
function useTick(active) {
  const [, setN] = useState(0)
  useEffect(() => {
    if (!active) return undefined
    const timer = setInterval(() => setN(n => (n + 1) % 1000000), 1000)
    return () => clearInterval(timer)
  }, [active])
}

// --------------------------------------------------------------------------- view

/**
 * Tree connector drawn with borders instead of box-drawing glyphs: a glyph's
 * vertical stroke is sized for a 1.0 line-height, so with `leading-snug` the
 * rows never connect and the tree looks broken.
 */
function TreeBranch({ last }) {
  return jsxs('span', {
    className: 'relative w-3 shrink-0 self-stretch text-(--ui-text-quaternary)',
    children: [
      jsx('span', {
        // The stub points at the first line's centre (7px), not the row's middle:
        // a wrapped row would otherwise put the connector between two lines.
        className: cn('absolute left-0 top-0 w-px bg-current', last ? 'h-[7px]' : 'bottom-0')
      }),
      jsx('span', { className: 'absolute left-0 top-[7px] h-px w-2 bg-current' })
    ]
  })
}

function AgentRow({ agent, now, hovered, last }) {
  return jsxs('div', {
    className: 'flex items-stretch py-[1px]',
    children: [
      jsx(TreeBranch, { last }),
      jsx('span', {
        className: 'w-[3.6rem] shrink-0 self-start truncate pr-1.5 font-mono text-[0.625rem] leading-snug text-(--ui-accent)',
        children: agent.role
      }),
      jsx('span', {
        className: cn(
          'min-w-0 flex-1 self-start text-[0.625rem] leading-snug text-(--ui-text-secondary)',
          hovered ? 'whitespace-normal break-words' : 'truncate'
        ),
        title: agent.title,
        children: stripRole(agent.title) || agent.id
      }),
      jsx('span', {
        className: 'ml-1 shrink-0 self-start font-mono text-[0.5625rem] leading-snug text-(--ui-text-quaternary)',
        children: fmtElapsed(agent.elapsedBase + (now - agent.receivedAt) / 1000)
      })
    ]
  })
}

function SessionBox({ box, now, hovered, onHover }) {
  const n = box.agents.length
  return jsxs('div', {
    className: cn(
      'flex cursor-pointer flex-col gap-0.5 rounded-md border px-2 py-1.5 transition-colors',
      // Hover grows the card in place; the cap keeps a long card from pushing the
      // list around (which made the pointer leave and the card flicker).
      hovered ? 'relative z-10 max-h-[70vh] overflow-y-auto bg-(--chrome-action-hover)' : '',
      hovered ? 'border-(--ui-text-primary)' : 'border-(--ui-stroke-secondary)'
    ),
    onMouseEnter: () => onHover(box.id),
    onMouseLeave: () => onHover(null),
    onClick: () => openSession(box.id),
    children: [
      jsxs('div', {
        className: 'flex items-center gap-1.5',
        children: [
          jsx(StatusDot, { className: 'shrink-0' }),
          jsx('span', {
            className: 'shrink-0 text-[0.6875rem] font-medium text-(--ui-text-primary)',
            children: 'orchestrator'
          }),
          jsx('span', {
            className: 'shrink-0 text-[0.5625rem] uppercase text-(--ui-text-quaternary)',
            children: box.status === 'waiting' ? '⏸' : ''
          }),
          jsx('span', {
            className: 'ml-auto shrink-0 font-mono text-[0.625rem] text-(--ui-text-quaternary)',
            title: t('sinceLast'),
            children: fmtElapsed(box.elapsedBase + (now - box.receivedAt) / 1000)
          })
        ]
      }),
      box.topic
        ? jsx('div', {
            className: cn(
              'pl-3 text-[0.6875rem] leading-snug text-(--ui-text-secondary)',
              hovered ? 'whitespace-normal break-words' : 'truncate'
            ),
            title: box.topic,
            children: box.topic
          })
        : null,
      n > 0
        ? jsx('div', {
            className: 'mt-0.5 flex flex-col',
            children: box.agents.map((a, i) => jsx(AgentRow, { agent: a, now, hovered, last: i === n - 1 }, a.id))
          })
        : jsxs('div', {
            className: 'flex items-stretch py-[1px]',
            children: [
              jsx(TreeBranch, { last: true }),
              jsx('span', {
                className: 'self-start text-[0.5625rem] leading-snug text-(--ui-text-quaternary)',
                children: t('noSub')
              })
            ]
          })
    ]
  })
}

function OrchestraPane({ ctx }) {
  const { data } = useBoard(ctx)
  const boxes = (data && data.boxes) || []
  const counts = (data && data.counts) || {}
  const queue = (data && data.queue) || []
  const runningCount = (data && data.runningCount) || 0
  const agentCount = (data && data.agentCount) || 0
  const [hoveredId, setHoveredId] = useState(null)
  const now = Date.now()
  useTick(boxes.length > 0)

  return jsxs('div', {
    className: 'flex h-full flex-col gap-2 overflow-hidden p-2.5',
    children: [
      jsxs('div', {
        className: 'flex items-center gap-1.5',
        children: [
          jsx(Codicon, { name: 'server-process', size: '0.9rem', className: 'text-(--ui-text-tertiary)' }),
          jsx('span', { className: 'text-[0.75rem] font-medium', children: 'Orchestra' }),
          jsx(Badge, { className: 'ml-auto tabular-nums', children: `${t('agentsTotal', { n: agentCount })} · ${t('agents', { n: runningCount })}` })
        ]
      }),
      jsxs('div', {
        className: 'flex flex-wrap gap-x-1.5 text-[0.5625rem] text-(--ui-text-quaternary)',
        children: [
          jsx('span', { children: `${t('ready')} ${counts.ready || 0}` }),
          jsx('span', { children: `${t('review')} ${counts.review || 0}` }),
          jsx('span', { children: `${t('blocked')} ${counts.blocked || 0}` }),
          jsx('span', { children: `${t('done24')} ${(data && data.doneToday) || 0}` })
        ]
      }),
      jsx('div', {
        className: 'min-h-0 flex-1 overflow-y-auto overscroll-y-contain',
        children:
          boxes.length === 0
            ? jsxs('div', {
                className: 'flex flex-col items-center gap-1 py-6 text-center',
                children: [
                  jsx(Codicon, { name: 'circle-slash', size: '1rem', className: 'text-(--ui-text-quaternary)' }),
                  jsx('div', {
                    className: 'text-[0.6875rem] text-(--ui-text-quaternary)',
                    children: t('noSession')
                  })
                ]
              })
            : jsx('div', {
                className: 'flex flex-col gap-1.5',
                children: boxes.map(b =>
                  jsx(SessionBox, { box: b, now, hovered: hoveredId === b.id, onHover: setHoveredId }, b.id)
                )
              })
      }),
      queue.length > 0
        ? jsxs('div', {
            className: 'flex flex-col gap-0.5 border-t border-(--ui-stroke-secondary) pt-1.5',
            children: [
              jsx('div', {
                className: 'text-[0.5625rem] uppercase text-(--ui-text-quaternary)',
                children: t('queued')
              }),
              ...queue.map(item =>
                jsxs(
                  'div',
                  {
                    className: 'flex items-center gap-1 text-[0.625rem] text-(--ui-text-tertiary)',
                    children: [
                      jsx('span', { className: 'shrink-0 font-mono', children: item.status }),
                      jsx('span', { className: 'truncate', title: item.title, children: stripRole(item.title) || item.id })
                    ]
                  },
                  item.id
                )
              )
            ]
          })
        : null
    ]
  })
}

function OrchestraChip({ ctx }) {
  const { data } = useBoard(ctx)
  const n = (data && data.runningCount) || 0
  const total = (data && data.agentCount) || 0
  const label = `${t('agentsTotal', { n: total })} · ${t('agents', { n })}`

  return jsx('button', {
    className: cn(
      'inline-flex h-full items-center gap-1 px-1.5 text-[0.6875rem] transition-colors',
      n > 0
        ? 'text-(--ui-accent) hover:bg-(--chrome-action-hover)'
        : 'text-(--ui-text-quaternary) hover:bg-(--chrome-action-hover) hover:text-(--ui-text-secondary)'
    ),
    type: 'button',
    title: label,
    onClick: () => {
      haptic('tap')
      host.notify({ kind: 'info', message: label })
    },
    children: `⚙ ${total}·${n}`
  })
}

export default {
  id: ID,
  name: 'Orchestra',
  register(ctx) {
    ctx.register({
      id: 'pane',
      area: 'panes',
      title: 'orchestra',
      order: 5,
      data: { placement: 'right', width: '270px' },
      render: () => jsx(OrchestraPane, { ctx })
    })

    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 120,
      render: () => jsx(OrchestraChip, { ctx })
    })
  }
}
