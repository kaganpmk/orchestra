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

import { cn, Codicon, haptic, host, useQuery } from '@hermes/plugin-sdk'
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
  en: { agentOne: '{n} agent', agentsTotal: '{n} agents', subagentOne: '{n} subagent', agents: '{n} subagents', running: 'running', ready: 'ready', review: 'review', blocked: 'blocked', done24: '24h', noSub: 'no sub-agent running', noSession: 'No active session', queued: 'Queued', sinceLast: 'since last message', clickToOpen: 'click to open the chat', min: 'm', hour: 'h', otherSession: 'other session' },
  tr: { agentsTotal: '{n} ajan', agents: '{n} alt ajan', running: 'çalışıyor', ready: 'hazır', review: 'inceleme', blocked: 'bloklu', done24: '24s', noSub: 'çalışan alt ajan yok', noSession: 'Aktif oturum yok', queued: 'Sırada', sinceLast: 'son mesajdan bu yana', clickToOpen: 'sohbete gitmek için tıkla', min: 'dk', hour: 'sa', otherSession: 'diğer oturum' },
  de: { agentsTotal: '{n} Agenten', agents: '{n} Sub-Agenten', running: 'aktiv', ready: 'bereit', review: 'Prüfung', blocked: 'blockiert', done24: '24 Std', noSub: 'kein Sub-Agent aktiv', noSession: 'Keine aktive Sitzung', queued: 'Warteschlange', sinceLast: 'seit der letzten Nachricht', clickToOpen: 'zum Öffnen des Chats klicken', min: 'Min', hour: 'Std', otherSession: 'andere Sitzung' },
  es: { agentsTotal: '{n} agentes', agents: '{n} subagentes', running: 'activos', ready: 'listo', review: 'revisión', blocked: 'bloqueado', done24: '24 h', noSub: 'ningún subagente activo', noSession: 'Sin sesión activa', queued: 'En cola', sinceLast: 'desde el último mensaje', clickToOpen: 'clic para abrir el chat', min: 'min', hour: 'h', otherSession: 'otra sesión' },
  fr: { agentsTotal: '{n} agents', agents: '{n} sous-agents', running: 'actifs', ready: 'prêt', review: 'revue', blocked: 'bloqué', done24: '24 h', noSub: 'aucun sous-agent actif', noSession: 'Aucune session active', queued: 'En attente', sinceLast: 'depuis le dernier message', clickToOpen: 'cliquer pour ouvrir la discussion', min: 'min', hour: 'h', otherSession: 'autre session' },
  it: { agentsTotal: '{n} agenti', agents: '{n} sub-agenti', running: 'attivi', ready: 'pronto', review: 'revisione', blocked: 'bloccato', done24: '24 h', noSub: 'nessun sub-agente attivo', noSession: 'Nessuna sessione attiva', queued: 'In coda', sinceLast: "dall'ultimo messaggio", clickToOpen: 'clicca per aprire la chat', min: 'min', hour: 'h', otherSession: 'altra sessione' },
  pt: { agentsTotal: '{n} agentes', agents: '{n} subagentes', running: 'ativos', ready: 'pronto', review: 'revisão', blocked: 'bloqueado', done24: '24 h', noSub: 'nenhum subagente ativo', noSession: 'Nenhuma sessão ativa', queued: 'Na fila', sinceLast: 'desde a última mensagem', clickToOpen: 'clique para abrir a conversa', min: 'min', hour: 'h', otherSession: 'outra sessão' },
  ru: { agentsTotal: '{n} агентов', agents: '{n} субагентов', running: 'в работе', ready: 'готово', review: 'проверка', blocked: 'заблокировано', done24: '24 ч', noSub: 'нет активных субагентов', noSession: 'Нет активной сессии', queued: 'В очереди', sinceLast: 'с последнего сообщения', clickToOpen: 'нажмите, чтобы открыть чат', min: 'мин', hour: 'ч', otherSession: 'другая сессия' },
  uk: { agentsTotal: '{n} агентів', agents: '{n} субагентів', running: 'в роботі', ready: 'готово', review: 'перевірка', blocked: 'заблоковано', done24: '24 год', noSub: 'немає активних субагентів', noSession: 'Немає активної сесії', queued: 'У черзі', sinceLast: 'з останнього повідомлення', clickToOpen: 'натисніть, щоб відкрити чат', min: 'хв', hour: 'год', otherSession: 'інша сесія' },
  ar: { agentsTotal: '{n} وكلاء', agents: '{n} وكلاء فرعيون', running: 'نشط', ready: 'جاهز', review: 'مراجعة', blocked: 'محظور', done24: '24 ساعة', noSub: 'لا يوجد وكيل فرعي نشط', noSession: 'لا توجد جلسة نشطة', queued: 'في الانتظار', sinceLast: 'منذ آخر رسالة', clickToOpen: 'انقر لفتح المحادثة', min: 'د', hour: 'س', otherSession: 'جلسة أخرى' },
  ja: { agentsTotal: '{n} エージェント', agents: '{n} サブエージェント', running: '実行中', ready: '待機', review: 'レビュー', blocked: 'ブロック', done24: '24時間', noSub: '実行中のサブエージェントなし', noSession: 'アクティブなセッションなし', queued: '待ち行列', sinceLast: '最後のメッセージから', clickToOpen: 'クリックでチャットを開く', min: '分', hour: '時間', otherSession: '別のセッション' },
  ko: { agentsTotal: '{n} 에이전트', agents: '{n} 하위 에이전트', running: '실행 중', ready: '대기', review: '검토', blocked: '차단됨', done24: '24시간', noSub: '실행 중인 하위 에이전트 없음', noSession: '활성 세션 없음', queued: '대기열', sinceLast: '마지막 메시지 이후', clickToOpen: '클릭하여 채팅 열기', min: '분', hour: '시간', otherSession: '다른 세션' },
  zh: { agentsTotal: '{n} 个代理', agents: '{n} 个子代理', running: '运行中', ready: '就绪', review: '审核', blocked: '阻塞', done24: '24小时', noSub: '没有运行中的子代理', noSession: '没有活动会话', queued: '排队中', sinceLast: '距最后一条消息', clickToOpen: '点击打开对话', min: '分', hour: '小时', otherSession: '其他会话' },
  'zh-hant': { agentsTotal: '{n} 個代理', agents: '{n} 個子代理', running: '執行中', ready: '就緒', review: '審核', blocked: '阻塞', done24: '24小時', noSub: '沒有執行中的子代理', noSession: '沒有活動工作階段', queued: '排隊中', sinceLast: '距最後一則訊息', clickToOpen: '點擊開啟對話', min: '分', hour: '小時', otherSession: '其他工作階段' },
  hu: { agentsTotal: '{n} ügynök', agents: '{n} alügynök', running: 'fut', ready: 'kész', review: 'ellenőrzés', blocked: 'blokkolt', done24: '24 óra', noSub: 'nincs futó alügynök', noSession: 'Nincs aktív munkamenet', queued: 'Sorban', sinceLast: 'az utolsó üzenet óta', clickToOpen: 'kattints a beszélgetés megnyitásához', min: 'perc', hour: 'óra', otherSession: 'másik munkamenet' },
  af: { agentsTotal: '{n} agente', agents: '{n} subagente', running: 'aktief', ready: 'gereed', review: 'hersiening', blocked: 'geblokkeer', done24: '24 u', noSub: 'geen subagent aktief nie', noSession: 'Geen aktiewe sessie nie', queued: 'In die ry', sinceLast: 'sedert die laaste boodskap', clickToOpen: 'klik om die gesprek oop te maak', min: 'min', hour: 'uur', otherSession: 'ander sessie' },
  ga: { agentsTotal: '{n} gníomhaire', agents: '{n} fo-ghníomhairí', running: 'ag rith', ready: 'réidh', review: 'athbhreithniú', blocked: 'blocáilte', done24: '24 u', noSub: 'níl aon fho-ghníomhaire ag rith', noSession: 'Níl aon seisiún gníomhach', queued: 'Sa scuaine', sinceLast: 'ón teachtaireacht dheireanach', clickToOpen: 'cliceáil chun an comhrá a oscailt', min: 'nóim', hour: 'u', otherSession: 'seisiún eile' }
}

let lang = 'en'

function t(key, vars) {
  const table = STRINGS[lang] || STRINGS.en
  let text = table[key] || STRINGS.en[key] || key
  if (vars) for (const [k, v] of Object.entries(vars)) text = text.replace(`{${k}}`, String(v))
  return text
}

function fmtAgents(n) {
  const table = STRINGS[lang] || STRINGS.en
  return n === 1 && table.agentOne ? t('agentOne', { n }) : t('agentsTotal', { n })
}

function fmtSubagents(n) {
  const table = STRINGS[lang] || STRINGS.en
  return n === 1 && table.subagentOne ? t('subagentOne', { n }) : t('agents', { n })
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
    return {
      boxes: [],
      runningCount: 0,
      counts: {},
      doneToday: 0,
      queue: [],
      lang: 'en',
      agentName: 'orchestrator',
      activeProfile: 'default',
      profileTitles: {}
    }
  }

  if (res.lang && STRINGS[res.lang]) lang = res.lang

  // Who is orchestrating right now. Older backends do not send these fields, so
  // every read falls back to the neutral defaults instead of breaking the pane.
  const agentName = String(res.agent_name || '').trim() || 'orchestrator'
  const activeProfile = String(res.profile || '').trim().toLowerCase() || 'default'
  const profileTitles = res.profile_titles && typeof res.profile_titles === 'object' ? res.profile_titles : {}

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
  const running = (res.agents || []).map(a => {
    const profileId = String(a.profile || a.assignee || '').trim()
    const profileName = String(a.profile_name || profileTitles[profileId] || '').trim()
    return {
      id: String(a.id || ''),
      title: String(a.title || ''),
      role: a.role || roleFromTitle(a.title, a.assignee),
      assignee: String(a.assignee || '').trim(),
      profile: profileId,
      profileName,
      elapsedBase: Number(a.elapsed || 0),
      receivedAt,
      sessionId: String(a.session || '')
    }
  })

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
    lang,
    agentName,
    activeProfile,
    profileTitles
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

const PANE_STYLE = `
@keyframes orchestra-live-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ui-green) 50%, transparent); }
  70% { box-shadow: 0 0 0 5px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}
@keyframes orchestra-spin {
  to { transform: rotate(360deg); }
}
.orchestra-dot-live {
  background: var(--ui-green);
  animation: orchestra-live-pulse 2.4s cubic-bezier(0.2, 0.6, 0.3, 1) infinite;
}
.orchestra-spinner {
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  border: 1.5px solid color-mix(in srgb, var(--ui-base) 18%, transparent);
  border-top-color: var(--ui-green);
  animation: orchestra-spin 0.95s linear infinite;
}
:root[data-renderer-animations-paused] .orchestra-dot-live,
:root[data-renderer-animations-paused] .orchestra-spinner {
  animation-play-state: paused !important;
}
@media (prefers-reduced-motion: reduce) {
  .orchestra-dot-live,
  .orchestra-spinner {
    animation: none !important;
  }
}
.orchestra-shell {
  border-radius: 11px;
  border: 1px solid var(--ui-stroke-secondary);
  background: color-mix(in srgb, var(--ui-bg-editor) 55%, var(--ui-bg-sidebar));
  overflow: hidden;
}
.orchestra-shell-head {
  background: color-mix(in srgb, var(--ui-bg-sidebar) 88%, var(--ui-base) 4%);
  border-bottom: 1px solid color-mix(in srgb, var(--ui-stroke-secondary) 75%, transparent);
}
:root.dark .orchestra-shell {
  background: color-mix(in srgb, var(--ui-bg-chrome) 86%, var(--ui-bg-editor));
}
:root.dark .orchestra-shell-head {
  background: color-mix(in srgb, var(--ui-bg-sidebar) 70%, #000);
}
.orchestra-count {
  display: inline-grid;
  place-items: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 5px;
  border: 1px solid var(--ui-stroke-secondary);
  background: color-mix(in srgb, var(--ui-base) 4.5%, transparent);
  font-size: 0.59375rem;
  line-height: 1;
  box-sizing: border-box;
}
.orchestra-sub-list {
  margin-top: 6px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, var(--ui-stroke-secondary) 70%, transparent);
  background: color-mix(in srgb, var(--ui-bg-chrome) 70%, var(--ui-bg-card));
  padding: 2px 8px;
  display: flex;
  flex-direction: column;
}
:root.dark .orchestra-sub-list {
  background: color-mix(in srgb, #000 32%, var(--ui-bg-card));
  border-color: rgba(255, 255, 255, 0.055);
}
.orchestra-sub-item {
  position: relative;
  padding: 5px 0 5px 8px;
  border-bottom: 1px solid color-mix(in srgb, var(--ui-stroke-secondary) 45%, transparent);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.orchestra-sub-item:last-child {
  border-bottom: none;
}
.orchestra-sub-item::before {
  content: "";
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 2px;
  border-radius: 9999px;
  background: var(--ui-green);
  opacity: 0.72;
}
`

function AgentRow({ agent, now, hovered, activeProfile, agentName }) {
  // A sub-agent may run under a different profile than the one orchestrating.
  // Only then is the profile worth naming; otherwise the role alone is enough.
  const agentProfileId = String(agent.assignee || agent.profile || '').trim().toLowerCase()
  const agentProfileName = String(agent.profileName || '').trim()
  const sameProfile =
    !agentProfileId ||
    agentProfileId === '?' ||
    agentProfileId === activeProfile ||
    (agentProfileName && agentProfileName.toLowerCase() === String(agentName || '').toLowerCase())
  const profileDisplay = agentProfileName || agent.assignee || agent.profile || ''
  const elapsed = fmtElapsed(agent.elapsedBase + (now - agent.receivedAt) / 1000)
  const task = stripRole(agent.title) || agent.id

  return jsxs('div', {
    className: 'orchestra-sub-item',
    children: [
      // Line 1: the profile/role label, the clock on the right.
      jsxs('div', {
        className: 'flex items-baseline gap-1.5 min-w-0',
        children: [
          sameProfile
            ? jsx('span', {
                className: 'min-w-0 truncate text-[0.625rem] leading-snug text-(--ui-accent) font-medium',
                children: agent.role
              })
            : jsxs('span', {
                className: 'min-w-0 truncate text-[0.625rem] leading-snug',
                children: [
                  jsx('span', { className: 'text-(--ui-text-secondary)', children: profileDisplay }),
                  jsx('span', { className: 'text-(--ui-text-quaternary)', children: ' / ' }),
                  jsx('span', { className: 'text-(--ui-accent) font-medium', children: agent.role })
                ]
              }),
          jsx('span', {
            className:
              'ml-auto shrink-0 font-mono tabular-nums text-[0.5625rem] leading-snug text-(--ui-text-quaternary)',
            children: elapsed
          })
        ]
      }),
      // Line 2: the task gets the full width of the 270px panel instead of
      // fighting the label for it.
      jsx('div', {
        className: 'flex items-start',
        children: jsx('span', {
          className: cn(
            'min-w-0 flex-1 leading-snug transition-colors duration-150',
            hovered ? 'whitespace-normal break-words text-(--ui-text-primary)' : 'truncate text-(--ui-text-secondary)'
          ),
          style: { fontSize: '0.65625rem' },
          title: agent.title,
          children: task
        })
      })
    ]
  })
}

function SessionBox({ box, now, hovered, onHover, agentName, activeProfile }) {
  const n = box.agents.length
  const mainWorking = box.status === 'working'
  // Show the spinner only when the lead agent is paused/idle while sub-agents
  // are actively working; when the lead itself is running, keep the live pulse dot.
  const delegating = !mainWorking && n > 0
  const isLive = mainWorking || n > 0
  const edgeColor = hovered
    ? 'var(--ui-stroke-primary, var(--ui-text-tertiary))'
    : isLive
      ? 'var(--ui-stroke-secondary)'
      : 'color-mix(in srgb, var(--ui-stroke-secondary) 70%, transparent)'
  const cardStyle = isLive
    ? {
        background: hovered ? 'var(--chrome-action-hover)' : 'var(--ui-bg-card)',
        borderTopColor: edgeColor,
        borderRightColor: edgeColor,
        borderBottomColor: edgeColor,
        borderLeftWidth: '2px',
        borderLeftColor: 'var(--ui-accent)',
        paddingLeft: '9px',
        boxShadow: hovered ? 'none' : 'inset 0 1px 0 rgba(255, 255, 255, 0.035)'
      }
    : {
        background: hovered
          ? 'var(--chrome-action-hover)'
          : 'color-mix(in srgb, var(--ui-bg-card) 42%, transparent)',
        borderTopColor: edgeColor,
        borderRightColor: edgeColor,
        borderBottomColor: edgeColor,
        borderLeftColor: edgeColor
      }

  return jsxs('div', {
    className: cn(
      'flex cursor-pointer flex-col gap-1 rounded-lg border px-2.5 py-2 transition-colors duration-150',
      // Hover grows the card in place; the cap keeps a long card from pushing the
      // list around (which made the pointer leave and the card flicker).
      hovered ? 'relative z-10 max-h-[70vh] overflow-y-auto' : ''
    ),
    style: cardStyle,
    onMouseEnter: () => onHover(box.id),
    onMouseLeave: () => onHover(null),
    onClick: () => openSession(box.id),
    children: [
      jsxs('div', {
        className: 'flex items-center gap-1.5',
        children: [
          delegating
            ? jsx('span', {
                'aria-hidden': 'true',
                className: 'orchestra-spinner inline-block shrink-0'
              })
            : jsx('span', {
                'aria-hidden': 'true',
                className: cn('inline-block size-1.5 shrink-0 rounded-full', isLive ? 'orchestra-dot-live' : ''),
                style: isLive ? undefined : { background: 'var(--ui-text-quaternary)' }
              }),
          jsx('span', {
            className: 'shrink-0 text-[0.75rem] font-semibold text-(--ui-text-primary)',
            style: { letterSpacing: '-0.01em' },
            children: agentName
          }),
          n > 0
            ? jsx('span', {
                className: 'orchestra-count shrink-0 font-mono tabular-nums text-(--ui-text-secondary)',
                title: fmtSubagents(n),
                children: String(n)
              })
            : null,
          jsx('span', {
            className: 'ml-auto shrink-0 font-mono tabular-nums text-[0.625rem] text-(--ui-text-quaternary)',
            title: t('sinceLast'),
            children: fmtElapsed(box.elapsedBase + (now - box.receivedAt) / 1000)
          }),
          jsx('span', {
            'aria-hidden': 'true',
            className: 'shrink-0 text-[0.625rem] leading-none',
            style: {
              color: hovered ? 'var(--ui-text-primary)' : 'var(--ui-text-tertiary)',
              opacity: hovered ? 1 : 0,
              transform: hovered ? 'translate(0, 0)' : 'translate(-2px, 2px)',
              transition: 'opacity 150ms ease, transform 150ms ease, color 150ms ease'
            },
            children: '↗'
          })
        ]
      }),
      box.topic
        ? jsx('div', {
            className: cn(
              delegating ? 'pl-4' : 'pl-3',
              'text-[0.6875rem] leading-snug text-(--ui-text-secondary)',
              hovered ? 'whitespace-normal break-words' : 'truncate'
            ),
            title: box.topic,
            children: box.topic
          })
        : null,
      // No sub-agent running → no placeholder row; the card stays compact.
      n > 0
        ? jsx('div', {
            className: 'orchestra-sub-list',
            children: box.agents.map(a => jsx(AgentRow, { agent: a, now, hovered, activeProfile, agentName }, a.id))
          })
        : null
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
  const agentName = (data && data.agentName) || 'orchestrator'
  const activeProfile = (data && data.activeProfile) || 'default'
  const [hoveredId, setHoveredId] = useState(null)
  const now = Date.now()
  useTick(boxes.length > 0)

  // Single-line header strip: show active agent + subagent counts, hide zero counters.
  const anyMainWorking = boxes.some(b => b.status === 'working')
  const headerMetrics = []
  if (agentCount > 0) {
    headerMetrics.push({
      key: 'agents',
      text: fmtAgents(agentCount),
      className: anyMainWorking ? 'font-medium' : 'font-medium text-(--ui-text-secondary)',
      style: anyMainWorking ? { color: 'var(--ui-green)' } : undefined
    })
  }
  if (runningCount > 0) {
    headerMetrics.push({
      key: 'subagents',
      text: fmtSubagents(runningCount),
      className: 'font-medium',
      style: { color: 'var(--ui-green)' }
    })
  }
  if ((counts.review || 0) > 0) {
    headerMetrics.push({
      key: 'review',
      text: `${t('review')} ${counts.review}`,
      className: 'text-(--ui-text-secondary)'
    })
  }
  if ((counts.ready || 0) > 0) {
    headerMetrics.push({
      key: 'ready',
      text: `${t('ready')} ${counts.ready}`,
      className: 'text-(--ui-text-tertiary)'
    })
  }

  const metricNodes = []
  headerMetrics.forEach((m, i) => {
    if (i > 0) {
      metricNodes.push(
        jsx(
          'span',
          { className: 'select-none text-(--ui-text-quaternary) opacity-45', children: '·' },
          `sep-${m.key}`
        )
      )
    }
    metricNodes.push(
      jsx(
        'span',
        { className: m.className, style: m.style, children: m.text },
        m.key
      )
    )
  })

  const hasActivity = runningCount > 0 || boxes.some(b => b.status === 'working')

  return jsxs('div', {
    className: 'flex h-full flex-col overflow-hidden p-2',
    children: [
      jsx('style', { children: PANE_STYLE }),
      jsxs('div', {
        className: 'orchestra-shell flex min-h-0 flex-1 flex-col',
        children: [
          jsxs('div', {
            className: 'orchestra-shell-head flex shrink-0 items-center gap-1.5 px-2.5 py-2',
            children: [
              jsx('span', {
                'aria-hidden': 'true',
                className: cn('inline-block size-1.5 shrink-0 rounded-full', hasActivity ? 'orchestra-dot-live' : ''),
                style: hasActivity ? undefined : { background: 'var(--ui-text-quaternary)' }
              }),
              jsx('span', {
                className: 'shrink-0 text-[0.75rem] font-semibold text-(--ui-text-primary)',
                style: { letterSpacing: '-0.01em' },
                children: 'Orchestra'
              }),
              metricNodes.length > 0
                ? jsx('div', {
                    className:
                      'ml-auto flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 font-mono text-[0.625rem] tabular-nums',
                    children: metricNodes
                  })
                : null
            ]
          }),
          jsx('div', {
            className: 'min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-2',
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
                    className: 'flex flex-col gap-2',
                    children: boxes.map(b =>
                      jsx(
                        SessionBox,
                        { box: b, now, hovered: hoveredId === b.id, onHover: setHoveredId, agentName, activeProfile },
                        b.id
                      )
                    )
                  })
          }),
          queue.length > 0
            ? jsxs('div', {
                className: 'flex shrink-0 flex-col gap-0.5 border-t border-(--ui-stroke-secondary) px-2.5 py-2',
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
    ]
  })
}

function OrchestraChip({ ctx }) {
  const { data } = useBoard(ctx)
  const n = (data && data.runningCount) || 0
  const total = (data && data.agentCount) || 0
  const label = `${fmtAgents(total)} · ${fmtSubagents(n)}`

  return jsxs('button', {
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
    children: [
      jsx(Codicon, { name: 'hubot', size: '0.75rem', className: 'leading-none' }),
      jsx('span', { className: 'tabular-nums', children: `${total}·${n}` })
    ]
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
