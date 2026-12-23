// The sidebar page. Session text only ever goes in through textContent, never as HTML.
import { decide, lastWritten } from '../src/follow.ts'
import { languageOf, languages, translator, type Key } from '../src/i18n/index.ts'
import { withPrefix } from '../src/names.ts'
import type { About, Chat, ChatList, Compaction, EntriesAnswer, EntryRow, Kind, Label, Packed, Piece, Step, StepsAnswer } from '../src/types.ts'
import type {} from '../src/protocol.ts'

const POLL_MS = 2000
const CHATS_MS = 10_000
const MAX_HITS = 5000
const KINDS: Kind[] = ['tool', 'sys', 'start', 'res', 'chat']
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
let say = translator(languageOf('auto', orca.locale))
const num = (n: number) => say.num(n)
const make = (tag: string, cls = '', text = ''): HTMLElement => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text) e.textContent = text
  return e
}
const dot = (kind: Kind) => {
  const d = make('i', 'dot')
  d.style.background = `var(--${kind})`
  return d
}

interface View { step: Step; box: HTMLElement; button: HTMLElement; body: HTMLElement | null; drawn: number; answer: EntriesAnswer | null }

const picker = $<HTMLButtonElement>('chat')
const menu = $('chats')
const scroller = $('scroll')
let chats: Chat[] = []
let workspace: string | null = null
let place = ''
let truncated = false
const picks = new Map<string, string>()
let chat: string | null = null
let epoch = ''
let rev = 0
let views: View[] = []
/** The step the header describes; null follows the latest. */
let focus: number | null = null
let unread = 0
let busy = false
let again = false
let failed = false
let compactions: Compaction[] = []
/** Name and your last message for each of this workspace's chats, the one you wrote in last first. */
let about: About[] = []
/** Chats whose log was looked for. */
let looked = new Set<string>()
const openIds = () => chats.flatMap((c) => (c.open && c.id) || [])
let suggested: string | null = null
/** The workspace changed and its chat is not shown yet. */
let moved = false
let ready = false
let follow = true

// ── chats ────────────────────────────────────────────────

const clock = (at: number | null, always = false) => {
  if (!at) return ''
  const d = new Date(at)
  const time = d.toLocaleTimeString(say.language, { hour: '2-digit', minute: '2-digit', hour12: false })
  return !always && d.toDateString() === new Date().toDateString() ? time : `${day(d)} ${time}`
}
const day = (d: Date) => d.toLocaleDateString(say.language, { month: 'short', day: 'numeric' })
const aboutOf = (c: Chat) => about.find((x) => x.id === c.id)
const nameOf = (c: Chat) => c.title || aboutOf(c)?.name || c.spare || (c.id ? say.t('untitled', { id: c.id.slice(0, 4) }) : say.t('newChat'))
const fullName = (c: Chat) => withPrefix(place, nameOf(c)) + nameOf(c)
const namePart = (c: Chat) => {
  const front = withPrefix(place, nameOf(c))
  // The dash stands apart, so it stays when the workspace's name is cut.
  return [...(front ? [make('span', 'prefix', front.slice(0, -3)), make('span', 'dash', ' - ')] : []), make('span', 'name', nameOf(c))]
}
const whenOf = (c: Chat) => (c.state === 'working' ? say.t('working') : clock(c.updatedAt, !c.open))

let drawn = ''
function drawChats(): void {
  const shown = chats.find((c) => c.id === chat && chat)
  picker.disabled = !chats.length
  const when = make('span', shown?.open ? 'when now muted' : 'when muted', !shown ? '' : shown.open ? whenOf(shown) : shown.updatedAt ? day(new Date(shown.updatedAt)) : '')
  picker.replaceChildren(...(shown ? namePart(shown) : [make('span', 'name', place)]), when, picker.querySelector('svg')!)
  picker.title = shown ? `${fullName(shown)} · ${whenOf(shown)}` : ''
  picker.setAttribute('aria-label', say.t('pickChat', { chat: picker.title }))
  if (!menu.hidden) drawMenu()
}
function chatRow(c: Chat): HTMLElement {
  const b = make('button', 'chat') as HTMLButtonElement
  b.disabled = !c.id
  const top = make('span', 'top')
  top.append(...namePart(c))
  b.append(top)
  if (c.open) top.append(make('span', 'muted', whenOf(c)))
  else {
    const known = aboutOf(c)
    const start = known?.start ? say.label(known.start) : !known && looked.has(c.id!) ? say.t('noLog') : ''
    b.append(make('span', 'more muted', [whenOf(c), start].filter(Boolean).join(' · ')))
  }
  b.title = [fullName(c), b.querySelector('.more')?.textContent ?? whenOf(c)].join('\n')
  if (c.id && c.id === chat) b.setAttribute('aria-current', 'true')
  b.dataset.id = c.id ?? ''
  b.onclick = () => {
    closeMenu()
    pick(c.id!)
  }
  return b
}
/** The order when the list was opened, so that no row moves under the pointer. */
let order: (string | null)[] = []
function drawMenu(): void {
  const rank = (c: Chat) => (order.includes(c.id) ? order.indexOf(c.id) : order.length)
  const all = [...chats].sort((a, b) => rank(a) - rank(b))
  const next = document.createDocumentFragment()
  for (const [title, some] of [['openChats', all.filter((c) => c.open)], ['pastChats', all.filter((c) => !c.open)]] as const)
    if (some.length) next.append(make('h2', '', say.t(title)), ...some.map(chatRow))
  if (truncated) next.append(make('p', 'note muted', say.t('olderLeft')))
  const now = [...next.children].map((e) => e.outerHTML).join()
  if (now === drawn) return
  drawn = now
  const [top, at] = [menu.scrollTop, (document.activeElement as HTMLElement | null)?.dataset.id]
  const inside = menu.contains(document.activeElement)
  menu.replaceChildren(next)
  menu.scrollTop = top
  if (inside && at) menu.querySelector<HTMLElement>(`[data-id="${at}"]`)?.focus({ preventScroll: true })
}
function openMenu(): void {
  order = chats.map((c) => c.id)
  drawn = ''
  menu.hidden = false
  picker.setAttribute('aria-expanded', 'true')
  drawMenu()
  const first = menu.querySelector<HTMLElement>('[aria-current]') ?? menu.querySelector<HTMLElement>('.chat:enabled')
  first?.focus()
}
function closeMenu(back = true): void {
  if (menu.hidden) return
  menu.hidden = true
  picker.setAttribute('aria-expanded', 'false')
  menu.replaceChildren()
  if (back) picker.focus()
}
picker.onclick = () => (menu.hidden ? openMenu() : closeMenu())
menu.onkeydown = (e) => {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]
  if (!by) return
  e.preventDefault()
  const rows = [...menu.querySelectorAll<HTMLElement>('.chat:enabled')]
  rows[(rows.indexOf(document.activeElement as HTMLElement) + by + rows.length) % rows.length]?.focus()
}
document.addEventListener('pointerdown', (e) => {
  if (!menu.contains(e.target as Node) && !picker.contains(e.target as Node)) closeMenu(false)
})
window.addEventListener('blur', () => closeMenu(false))

let lastChats = 0
let asking: Promise<void> | null = null
let askAgain = false
/** Refreshes the list. The view changes only when the workspace did, or nothing was picked yet. */
function loadChats(): Promise<void> {
  if (asking) {
    askAgain = true
    return asking
  }
  asking = (async () => {
    do {
      askAgain = false
      lastChats = Date.now()
      let got: ChatList
      try {
        got = await orca.plugin.request('chats')
      } catch {
        if (!chat) notice('chatsFailed', true)
        return
      }
      const now = got.workspace?.id ?? null
      if (now !== workspace) {
        moved = true
        about = []
        looked = new Set()
        closeMenu(false)
      }
      const old = chats.find((c) => c.id === chat)
      workspace = now
      chats = got.chats
      place = got.workspace?.name ?? ''
      truncated = got.truncated
      suggested = got.suggested
      // The open chats first: they decide what to show, and earlier sessions can be many.
      if (!about.length && openIds().length) await readAbout(openIds())
      else await readAbout()
      ready = true
      steer()
      // A shown chat stays in the list, even after it closes.
      if (!moved && old?.id === chat && !chats.some((c) => c.id === chat)) chats.push({ ...old!, open: false, state: null })
      drawChats()
      void readAbout()
    } while (askAgain)
  })().finally(() => (asking = null))
  return asking
}

async function readAbout(ids = chats.flatMap((c) => c.id ?? [])): Promise<void> {
  const at = workspace
  const got = ids.length ? await orca.plugin.request('about', { ids }).catch(() => null) : []
  if (at !== workspace || !got) return
  const before = looked.size
  for (const id of ids) looked.add(id)
  const next = [...got, ...about.filter((x) => !ids.includes(x.id))]
  const changed = looked.size > before || JSON.stringify(next) !== JSON.stringify(about)
  about = next
  if (lastWritten(about, openIds())) $('none').hidden = true
  if (changed) drawChats()
}
/** Goes where auto-follow says, or offers to while a text is open. */
function steer(): void {
  if (!ready) return
  const kept = workspace ? picks.get(workspace) ?? null : null
  const { go, offer } = decide({
    on: follow, reading: !$('detail').hidden, moved, chat, leader: lastWritten(about, openIds(), true), suggested,
    kept: chats.some((c) => c.id === kept) ? kept : null
  })
  $('go').hidden = !offer
  const to = chats.find((c) => c.id === offer)
  if (to) $('go').textContent = say.t('goTo', { chat: fullName(to) })
  if (go === undefined) return
  moved = false
  if (go !== chat || !go) show(go)
  if (!chat) notice(!workspace ? 'noWorkspace' : chats.length ? 'waitingId' : 'noChats')
  drawChats()
}

function show(id: string | null): void {
  closeEntry()
  chat = id
  clear()
  $('summary').hidden = true
  if (!id) return
  notice('loading')
  void sync()
}
function clear(): void {
  epoch = ''
  rev = 0
  views = []
  focus = null
  unread = 0
  compactions = []
  $('steps').replaceChildren()
  $('trailing').hidden = true
  drawMore()
}
let noticed: Key | null = null
function notice(key: Key | null, retry = false): void {
  failed = retry
  noticed = key
  $('notice').hidden = !key
  $('message').textContent = key ? say.t(key) : ''
  $('retry').hidden = !retry
}

// ── steps ────────────────────────────────────────────────

async function sync(): Promise<void> {
  if (busy) {
    again = true
    return
  }
  busy = true
  try {
    do {
      again = false
      const id = chat
      if (!id) return
      let first: Packed<StepsAnswer, 'steps'>
      const steps: Step[] = []
      try {
        let page = (first = await orca.plugin.request('steps', { id, epoch, since: rev }))
        steps.push(...(JSON.parse(page.steps) as Step[]))
        while (page.more && id === chat) {
          page = await orca.plugin.request('steps', { id, epoch: first.epoch, since: first.epoch === epoch ? rev : 0, skip: steps.length })
          steps.push(...(JSON.parse(page.steps) as Step[]))
        }
      } catch {
        if (id === chat && !views.length) notice('logFailed', true)
        continue
      }
      if (id !== chat) {
        again = true
        continue
      }
      apply(first, steps)
    } while (again)
  } finally {
    busy = false
  }
}

function apply(answer: Packed<StepsAnswer, 'steps'>, steps: Step[]): void {
  const fresh = answer.epoch !== epoch || !views.length
  const same = !fresh && answer.rev === rev
  if (fresh) clear()
  epoch = answer.epoch
  rev = answer.rev
  notice(
    answer.status === 'ok' ? null
    : answer.status === 'unsupported' ? 'unsupported'
    : answer.status === 'nolog' ? 'noLog'
    : 'noSteps'
  )
  $('summary').hidden = answer.status !== 'ok'
  if (answer.status !== 'ok') return
  if (same) return

  const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40
  const had = views.length
  const added = document.createDocumentFragment()
  for (const step of [...steps].sort((a, b) => a.n - b.n)) {
    const i = step.n - 1
    const view = views[i]
    if (view) view.step = step
    else {
      const next = newView(step, i)
      views[i] = next
      added.append(next.box)
    }
    drawStep(views[i]!)
    if (views[i]!.body) void drawBody(i)
  }
  $('steps').append(added)
  compactions = answer.compactions
  drawDividers()
  if (fresh) {
    toEnd()
    // The header and the open step grow once their rows arrive; then settle at the end again.
    void Promise.all([toggle(views.length - 1), drawSummary()]).then(() => {
      if (!unread) toEnd()
    })
    drawMore()
    return
  }
  if (views.length > had && !atEnd) unread += views.length - had
  drawMore()
  void drawSummary()
}

function drawDividers(): void {
  for (const v of views) v.box.querySelector('.divider')?.remove()
  $('trailing').hidden = true
  for (const c of compactions) {
    const text = [make('b', '', say.t('compacted')), ' ' + say.t('sizes', { before: c.before ?? say.t('noTotal'), after: c.after ?? say.t('nextStep') })]
    const at = views[c.at]
    if (at) {
      const line = make('div', 'divider')
      line.append(...text)
      at.box.prepend(line)
    } else {
      $('trailing').replaceChildren(...text)
      $('trailing').hidden = false
    }
  }
}

function newView(step: Step, i: number): View {
  const box = make('section')
  const button = make('button', 'step')
  button.setAttribute('aria-expanded', 'false')
  button.onclick = () => {
    focus = i === views.length - 1 ? null : i
    void toggle(i)
    void drawSummary()
  }
  box.append(button)
  return { step, box, button, body: null, drawn: 0, answer: null }
}
const change = (s: Step) => (s.added === null ? say.t('noTotal') : (s.added < 0 ? '−' : s.n > 1 ? '+' : '') + num(Math.abs(s.added)))
/** The last step has no total until its reply starts. */
const waiting = (i: number) =>
  i === views.length - 1 && views[i]?.step.total === null && chats.some((c) => c.id === chat && c.state === 'working')

function drawStep(v: View): void {
  const s = v.step
  const name = say.label(s.title)
  const title = make('span', 'title', name)
  v.button.title = name
  v.button.replaceChildren(make('span', 'index', `${s.n}`), title, make('span', 'number', waiting(s.n - 1) ? say.t('working') : change(s)))
}

async function toggle(i: number): Promise<void> {
  const v = views[i]
  if (!v) return
  if (v.body) {
    v.body.remove()
    v.body = null
  } else {
    v.body = make('div', 'body')
    v.drawn = 0
    v.box.append(v.body)
  }
  v.button.setAttribute('aria-expanded', String(!!v.body))
  if (v.body) await drawBody(i)
}

async function entries(i: number): Promise<EntriesAnswer | null> {
  const [id, was] = [chat, epoch]
  if (!id) return null
  const got = await orca.plugin.request('entries', { id, step: i }).catch(() => null)
  return id === chat && was === epoch && got?.epoch === epoch ? { ...got, items: JSON.parse(got.items) as EntryRow[] } : null
}

async function drawBody(i: number): Promise<void> {
  const v = views[i]!
  const ticket = ++v.drawn
  const got = await entries(i)
  if (!v.body || views[i] !== v || ticket !== v.drawn) return
  if (!got) {
    if (!v.body.childElementCount) v.body.append(make('p', 'note muted', say.t('stepFailed')))
    return
  }
  v.answer = got
  fillBody(v)
}
function fillBody(v: View): void {
  const got = v.answer
  if (!v.body || !got) return
  const s = v.step
  const notes: string[] = []
  if (s.added !== null && s.n > 1 && s.from !== s.n - 1) notes.push(s.from ? say.t('addedSince', { n: s.from }) : say.t('addedAll'))
  if (s.removed) notes.push(say.t('removed', { n: s.removed }))
  if (s.missing) notes.push(say.t('missing', { n: s.missing }))
  if (!got.items.length) notes.push(say.t('emptyStep'))
  if (got.more) notes.push(say.t('tooMany', { n: got.more }))
  const focused = [...v.body.querySelectorAll('.entry')].indexOf(document.activeElement!)
  v.body.replaceChildren(...notes.map((t) => make('p', 'note muted', t)), ...got.items.map((row) => entryButton(row, s.n)))
  if (focused >= 0) (v.body.querySelectorAll('.entry')[focused] as HTMLElement | undefined)?.focus({ preventScroll: true })
}
function entryButton(row: EntryRow, n: number): HTMLElement {
  const b = make('button', row.missing ? 'entry missing' : 'entry')
  const name = say.label(row.label)
  b.title = name
  b.append(dot(row.kind), make('span', 'name', name), make('span', 'number muted', row.tokens === null ? '' : say.t('about2', { n: row.tokens })))
  b.onclick = () => void openEntry(row, n, b)
  return b
}

let summaryTicket = 0
async function drawSummary(): Promise<void> {
  let i = focus ?? views.length - 1
  // While the last step runs it has no total yet: show the one before.
  const running = focus === null && waiting(i) ? views.findLastIndex((x) => x.step.total !== null) : -1
  if (running >= 0) i = running
  const v = views[i]
  if (!v) return
  const ticket = ++summaryTicket
  views.forEach((x, k) => (k === (focus ?? views.length - 1) ? x.button.setAttribute('aria-current', 'true') : x.button.removeAttribute('aria-current')))
  $('which').textContent = running >= 0 ? say.t('running', { n: views.length, m: v.step.n })
    : focus === null ? say.t('latest', { n: v.step.n }) : say.t('stepOf', { n: v.step.n, all: views.length })
  $('latest').hidden = focus === null
  const { total } = v.step
  $('total').textContent = total === null ? say.t(waiting(i) ? 'working' : 'noTotal') : say.t('tokens', { n: total })
  const got = await entries(i)
  if (!got || ticket !== summaryTicket) return
  const used = KINDS.filter((k) => got.cats[k] > 0)
  $('bar').replaceChildren(...used.map((k) => {
    const part = make('i')
    part.style.flex = `${got.cats[k]} 0 0`
    part.style.background = `var(--${k})`
    return part
  }))
  const about = (n: number) => say.t('about2', { n: n < 1000 ? n : `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k` })
  $('bar').setAttribute('aria-label', used.map((k) => `${say.t(`kind.${k}`)} ${about(got.cats[k])}`).join(', '))
  $('legend').replaceChildren(...used.map((k) => {
    const li = make('li')
    li.append(dot(k), make('span', 'name', say.t(`kind.${k}`)), ...(total === null ? [] : [make('span', 'number muted', about(got.cats[k]))]))
    return li
  }))
}

const toEnd = () => (scroller.scrollTop = scroller.scrollHeight)
function drawMore(): void {
  $('more').hidden = !unread
  $('more').textContent = say.t('more', { n: unread })
}
scroller.onscroll = () => {
  if (unread && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40) {
    unread = 0
    drawMore()
  }
}
$('more').onclick = toEnd
$('latest').onclick = () => {
  focus = null
  void drawSummary()
  toEnd()
}

// ── one entry ────────────────────────────────────────────

let reading = 0
let full = ''
let parts: { at: number; node: Text }[] = []
let hits: Range[] = []
let hit = 0
let opener: HTMLElement | null = null
let shown: { row: EntryRow; n: number } | null = null
const query = $<HTMLInputElement>('query')
const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
const HighlightSet = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight

async function openEntry(row: EntryRow, n: number, from: HTMLElement): Promise<void> {
  const ticket = ++reading
  const id = chat
  if (!id) return
  opener = from
  full = ''
  parts = []
  $('text').replaceChildren()
  query.value = ''
  find()
  shown = { row, n }
  drawEntry()
  $('copy').textContent = say.t('copy')
  $<HTMLButtonElement>('copy').disabled = true
  $('detail').hidden = false
  $('list').inert = true
  $('reader').scrollTop = 0
  $('back').focus()
  const tell = (key: Key) => {
    const p = make('p', 'muted', say.t(key))
    p.dataset.text = key
    $('text').append(p)
  }
  if (row.missing) return tell('why')
  try {
    for (let at: number | null = 0; at !== null; ) {
      const piece: Piece | null = await orca.plugin.request('text', { id, ref: row.ref, from: at })
      if (ticket !== reading) return
      if (!piece) return tell('why')
      append(piece.text)
      at = piece.next
    }
  } catch {
    if (ticket === reading) tell('textFailed')
    return
  }
  if (!full) tell('noText')
  $<HTMLButtonElement>('copy').disabled = !full
  if (query.value) find()
}
function drawEntry(): void {
  if (!shown) return
  const { row, n } = shown
  $('label').textContent = say.label(row.label)
  $('meta').textContent = [
    say.t('stepN', { n }),
    row.tokens === null ? '' : say.t('about2', { n: say.t('tokens', { n: row.tokens }) }),
    row.missing ? '' : say.t('characters', { n: row.chars })
  ].filter(Boolean).join(' · ')
  $('notes').replaceChildren(...(row.notes ?? []).map((l) => make('p', '', say.label(l))))
}
/** Long text goes in as blocks cut at line ends, so the page stays quick. */
function append(text: string): void {
  let at = 0
  while (at < text.length) {
    let end = at + 20_000
    if (end >= text.length) end = text.length
    else {
      const line = text.indexOf('\n', end)
      end = line >= 0 && line < end + 20_000 ? line + 1 : end
      const last = text.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end++
    }
    const node = document.createTextNode(text.slice(at, end))
    // Only a block that starts on a new line gets its own box; the rest joins the last one.
    const startsLine = !full || full.endsWith('\n')
    let box = $('text').lastElementChild
    if (!box || startsLine) $('text').append((box = make('div')))
    box.append(node)
    parts.push({ at: full.length, node })
    full += node.data
    at = end
  }
}
function closeEntry(): void {
  reading++
  if ($('detail').hidden) return
  $('detail').hidden = true
  $('list').inert = false
  $('text').replaceChildren()
  full = ''
  parts = []
  shown = null
  $('go').hidden = true
  find()
  if (opener?.isConnected) opener.focus({ preventScroll: true })
}
function find(): void {
  hits = []
  hit = 0
  if (query.value && full) {
    const wanted = new RegExp(query.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
    const place = (at: number, k: number) => {
      while (k + 1 < parts.length && parts[k + 1]!.at <= at) k++
      return k
    }
    let k = 0
    for (const m of full.matchAll(wanted)) {
      const [from, to] = [m.index!, m.index! + m[0].length]
      k = place(from, k)
      const last = place(to - 1, k)
      const range = document.createRange()
      range.setStart(parts[k]!.node, from - parts[k]!.at)
      range.setEnd(parts[last]!.node, to - parts[last]!.at)
      if (hits.push(range) >= MAX_HITS) break
    }
  }
  if (HighlightSet) highlights?.set('hit', new HighlightSet(...hits))
  go(0)
}
function go(by: number): void {
  if (hits.length) hit = (hit + by + hits.length) % hits.length
  const range = hits[hit]
  $('hits').textContent = !query.value ? '' : hits.length ? `${num(hit + 1)}/${num(hits.length)}${hits.length >= MAX_HITS ? '+' : ''}` : say.t('noHits')
  for (const id of ['previous', 'next']) $<HTMLButtonElement>(id).hidden = !hits.length
  if (HighlightSet) highlights?.set('now', new HighlightSet(...(range ? [range] : [])))
  if (!range) return
  const reader = $('reader')
  const [box, at] = [reader.getBoundingClientRect(), range.getBoundingClientRect()]
  if (at.top < box.top || at.bottom > box.bottom) reader.scrollTop += at.top - box.top - box.height / 3
}
async function copy(): Promise<void> {
  const text = full
  let ok = await navigator.clipboard?.writeText(text).then(() => true, () => false)
  if (!ok) {
    const area = document.createElement('textarea')
    area.value = text
    area.style.cssText = 'position:fixed;opacity:0'
    $('detail').append(area)
    area.select()
    ok = document.execCommand('copy')
    area.remove()
    $('copy').focus()
  }
  $('copy').textContent = say.t(ok ? 'copied' : 'copyFailed')
  const ticket = reading
  setTimeout(() => ticket === reading && ($('copy').textContent = say.t('copy')), 1500)
}
/** Back to the list; auto-follow then catches up. */
function leave(): void {
  closeEntry()
  steer()
}
$('back').onclick = leave
$('go').onclick = leave
$('copy').onclick = () => void copy()
$('previous').onclick = () => go(-1)
$('next').onclick = () => go(1)
let typing = 0
query.oninput = () => {
  clearTimeout(typing)
  typing = window.setTimeout(find, 120)
}
query.onkeydown = (e) => {
  if (e.key !== 'Enter' || e.isComposing) return
  e.preventDefault()
  go(e.shiftKey ? -1 : 1)
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing) return
  if (!menu.hidden) closeMenu()
  else if (!$('detail').hidden) leave()
})

// ── language and auto-follow ─────────────────────────────

const language = $<HTMLSelectElement>('language')
let choice = 'auto'
function drawLanguage(): void {
  say = translator(languageOf(choice, orca.locale))
  document.documentElement.lang = say.language
  document.title = 'Context'
  for (const e of document.querySelectorAll<HTMLElement>('[data-text]')) e.textContent = say.t(e.dataset.text as Key)
  for (const e of document.querySelectorAll<HTMLElement>('[data-label]')) {
    const text = say.t(e.dataset.label as Key)
    e.setAttribute('aria-label', text)
    if (e instanceof HTMLInputElement) e.placeholder = text
    else e.title = text
  }
  const option = (value: string, name: string) => {
    const o = document.createElement('option')
    o.value = value
    o.textContent = name
    return o
  }
  language.replaceChildren(option('auto', say.t('auto')), ...Object.entries(languages).map(([k, l]) => option(k, l.name)))
  language.value = choice
  $('copy').textContent = say.t('copy')
  if (noticed) $('message').textContent = say.t(noticed)
  drawChats()
  for (const v of views) {
    drawStep(v)
    fillBody(v)
  }
  drawDividers()
  drawMore()
  void drawSummary()
  drawEntry()
  go(0)
  steer()
}
function drawFollow(): void {
  $<HTMLInputElement>('follow').checked = follow
  $('off').hidden = follow
}
function setFollow(on: boolean): void {
  follow = on
  save('autoFollow', on)
  drawFollow()
  steer()
}
function save(key: 'language' | 'autoFollow', value: string | boolean): void {
  orca.settings.set(key, value).then(() => ($('unsaved').hidden = true), () => ($('unsaved').hidden = false))
}
async function loadSettings(): Promise<void> {
  // Without a stored value, or if it cannot be read, keep what is in use.
  const [l, f] = await Promise.all([orca.settings.get('language').catch(() => null), orca.settings.get('autoFollow').catch(() => null)])
  if (typeof f === 'boolean' && f !== follow) {
    follow = f
    drawFollow()
    steer()
  }
  if (typeof l === 'string' && l !== choice) {
    choice = l
    drawLanguage()
  }
}
language.onchange = () => {
  choice = language.value
  save('language', choice)
  drawLanguage()
}
$<HTMLInputElement>('follow').onchange = () => setFollow($<HTMLInputElement>('follow').checked)
$('on').onclick = () => setFollow(true)
$('gear').onclick = () => {
  $('menu').hidden = !$('menu').hidden
  $('gear').setAttribute('aria-expanded', String(!$('menu').hidden))
}

// ── keeping up ───────────────────────────────────────────

function pick(id: string): void {
  if (workspace) picks.set(workspace, id)
  if (id !== chat) show(id)
  setFollow(false)
  drawChats()
}
/** To the newest step of the chat you wrote in last, and follow from there. */
async function locate(): Promise<void> {
  await readAbout()
  const to = lastWritten(about, openIds())
  $('none').hidden = !!to
  if (!to) return
  if (to !== chat) show(to)
  else {
    focus = null
    unread = 0
    drawMore()
    void drawSummary()
    toEnd()
  }
  setFollow(true)
  drawChats()
}
$('locate').onclick = () => void locate()
$('retry').onclick = () => {
  notice('loading')
  void (chat ? sync() : loadChats())
}
orca.on('workspace.changed', () => void loadChats())
orca.on('agent.status.changed', (p) => {
  if (p.sessionId && p.sessionId === chat) void sync()
  const known = chats.find((c) => c.id && c.id === p.sessionId)
  if (known && known.state !== p.state) {
    known.state = p.state
    drawChats()
    const last = views.at(-1)
    if (last && known.id === chat) {
      drawStep(last)
      void drawSummary()
    }
  }
  // A chat just started here is not in the list yet.
  const since = Date.now() - lastChats
  if (since > CHATS_MS || (p.sessionId && !known && p.workspaceId === workspace && since > POLL_MS)) void loadChats()
})
let finding = false
setInterval(() => {
  if (document.hidden) return
  if (!failed) void sync()
  if (!ready || finding) return
  finding = true
  void readAbout().then(steer).finally(() => (finding = false))
}, POLL_MS)

drawFollow()
drawLanguage()
notice('loading')
void loadSettings().catch(() => {}).then(loadChats)
orca.settings.onDidChange(() => void loadSettings().catch(() => {}))
