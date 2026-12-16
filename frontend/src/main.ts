import './style.css'
import {
  api,
  ApiError,
  getToken,
  setToken,
  getBoardMap,
  setBoardMap,
  boardShowsParty,
  setBoardParty,
  BOARD_KEY,
  BOARD_PARTY_KEY,
  type StateView,
  type MapView,
  type Pin,
  type Enemy,
  type FogMask,
  type Quote,
  type Contact,
  type Bag,
  type Purse,
  type PlayerView,
  type GamesSummary,
  type WifiStatus,
  type WifiNetwork,
  type StorageInfo,
  type Prompt,
  type Stats,
} from './api'
import { abilityMod, esc, signed } from './util'
import { mountToolkit, toolkitHtml } from './dmtools'
import {
  ABILITIES,
  ABILITY_SHORT,
  DIFFICULTIES,
  ROLLS,
  rollTitle,
  suggestRolls,
  type RollOption,
} from './rolls'

const app = document.querySelector<HTMLDivElement>('#app')!

// --- tiny helpers ---------------------------------------------------------

function $(sel: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector(sel)
}
function on(sel: string, ev: string, fn: (e: Event) => void, root: ParentNode = document) {
  const el = root.querySelector(sel)
  if (el) el.addEventListener(ev, fn)
}
// Access a named form field. Using `form.<name>` directly is unsafe: names like
// `name` collide with HTMLFormElement's own string properties.
function fld(f: HTMLFormElement, name: string): HTMLInputElement {
  return f.elements.namedItem(name) as HTMLInputElement
}
function mapSrc(m: MapView): string {
  const t = getToken() ?? ''
  return `${m.url}?token=${encodeURIComponent(t)}`
}
// Serialize map-image downloads. The device caps concurrent API requests at two
// slots; a map download holds one for its whole (multi-second) transfer. Firing
// several map <img>s at once pins both slots and starves /api/state into a 503
// storm (observed live). Funnelling every map load through this single-file chain
// means images use at most one slot at a time, always leaving one for state.
let mapLoadChain: Promise<void> = Promise.resolve()

// Point an <img> at a map image (via the queue above), retrying transient load
// failures. Map downloads share the device's API slots, so under load one can be
// shed with a 503 — and a plain <img> would just render broken with no recovery.
// An <img> error doesn't expose the status code, so we retry *any* failure a few
// times with backoff (cache-busting each attempt so the browser refetches), which
// recovers sheds and brief WiFi hiccups alike. The caller keeps ownership of
// `img.onload`; this only manages loading, `onerror`, and `src`.
function loadMapImage(img: HTMLImageElement, m: MapView): void {
  mapLoadChain = mapLoadChain.then(
    () =>
      new Promise<void>((release) => {
        let attempt = 0
        const MAX_RETRIES = 6
        let settled = false
        // Free the queue slot exactly once, whether the load succeeds or we give
        // up — never leave the chain wedged on a broken image.
        const done = () => {
          if (!settled) {
            settled = true
            release()
          }
        }
        img.addEventListener('load', done, { once: true })
        img.addEventListener('error', () => {
          if (attempt < MAX_RETRIES) {
            attempt++
            setTimeout(() => {
              img.src = `${mapSrc(m)}&_r=${attempt}`
            }, 300 * attempt)
          } else {
            done()
          }
        })
        img.src = mapSrc(m)
      }),
  )
}
// Human-readable byte size (base-1024, matching how SD cards are addressed).
function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}
// The house sigil: a hand-drawn faceted d20, all inline SVG so it needs no
// asset fetch. `cls` picks the size/role (`emblem` for the hero, `crest` for
// the in-game top bar).
function d20Sigil(cls: 'emblem' | 'crest'): string {
  const gid = `giltFace-${cls}`
  return `
    <svg class="${cls}" viewBox="0 0 100 100" role="img" aria-label="A twenty-sided die">
      <defs>
        <linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#2a2130"/>
          <stop offset="1" stop-color="#120d16"/>
        </linearGradient>
      </defs>
      <polygon class="d20-body" points="50,4 89.8,27 89.8,73 50,96 10.2,73 10.2,27" style="fill:url(#${gid})"/>
      <polygon class="d20-face" points="28,34 72,34 50,72"/>
      <path class="d20-edge" d="M50,4 L28,34 M50,4 L72,34 M28,34 L72,34
        M10.2,27 L28,34 M89.8,27 L72,34 M28,34 L10.2,73 M72,34 L89.8,73
        M28,34 L50,72 M72,34 L50,72 M10.2,73 L50,72 M89.8,73 L50,72 M50,72 L50,96"/>
      <text class="d20-num" x="50" y="53" text-anchor="middle" dominant-baseline="middle">20</text>
    </svg>`
}
function toast(msg: string, kind: 'ok' | 'err' = 'ok') {
  const t = document.createElement('div')
  t.className = `toast toast--${kind}`
  t.textContent = msg
  document.body.appendChild(t)
  setTimeout(() => t.classList.add('toast--show'), 10)
  setTimeout(() => {
    t.classList.remove('toast--show')
    setTimeout(() => t.remove(), 300)
  }, 2600)
}

// Persistent inline status panel for the map upload form. Unlike a toast this
// stays on screen: a `loading` state shows a spinner (and, while bytes stream, a
// progress bar), and an `error` state keeps the failure readable with a dismiss.
function setMapStatus(kind: 'loading' | 'error', msg: string, fraction?: number) {
  const el = $('#map-status')
  if (!el) return
  el.hidden = false
  el.className = `map-status map-status--${kind}`
  if (kind === 'loading') {
    const bar =
      fraction === undefined
        ? ''
        : `<div class="map-status__bar"><span style="width:${Math.round(fraction * 100)}%"></span></div>`
    el.innerHTML = `<span class="map-status__spin" aria-hidden="true"></span>
      <span class="map-status__msg">${esc(msg)}</span>${bar}`
  } else {
    el.innerHTML = `<span class="map-status__icon" aria-hidden="true">⚠</span>
      <span class="map-status__msg"><strong>Upload failed.</strong> ${esc(msg)}</span>
      <button type="button" class="map-status__x" aria-label="Dismiss">✕</button>`
    el.querySelector('.map-status__x')?.addEventListener('click', clearMapStatus)
  }
}
function clearMapStatus() {
  const el = $('#map-status')
  if (!el) return
  el.hidden = true
  el.innerHTML = ''
}

// --- polling --------------------------------------------------------------

let currentPaint: ((s: StateView) => void) | null = null
let pollTimer: number | undefined
let wifiTimer: number | undefined
// The most recent state view, kept so overlays opened outside the paint cycle
// (the map lightbox and its token layer) can resolve player names and identity.
let lastState: StateView | null = null

async function refresh() {
  if (!currentPaint) return
  try {
    const s = await api.state()
    if (!currentPaint) return // navigated away while the request was in flight
    lastState = s
    currentPaint(s)
    if (s.me.is_dm && !isBoard()) boardChannel?.postMessage(s)
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      // The board waits on its title screen and picks up the next game.
      if (isBoard()) return paintBoard(null)
      setToken(null)
      go('')
    }
  }
}
// Game-state poll cadence. Every tick spends one of the device's scarce API
// concurrency slots, so we keep this modest to leave headroom for the things
// that matter more under load — map-image downloads and uploads. 4s still feels
// live for a tabletop (bags, coin, log) without hammering the ESP32.
const STATE_POLL_MS = 4000
function startPolling(paint: (s: StateView) => void) {
  currentPaint = paint
  clearInterval(pollTimer)
  pollTimer = window.setInterval(refresh, STATE_POLL_MS)
  refresh()
}
function stopPolling() {
  currentPaint = null
  clearInterval(pollTimer)
  clearInterval(wifiTimer)
  wifiTimer = undefined
}

// --- wifi indicator (gameplay topbar) -------------------------------------

/// Four signal bars of increasing height; `level` (0..4) of them lit.
function wifiBars(level: number): string {
  const bars = [0, 1, 2, 3]
    .map((i) => {
      const h = 4 + i * 3
      return `<rect x="${1 + i * 5}" y="${16 - h}" width="3.4" height="${h}" rx="1"
        fill="currentColor" opacity="${i < level ? 1 : 0.22}"></rect>`
    })
    .join('')
  return `<svg viewBox="0 0 20 16" width="20" height="16" aria-hidden="true">${bars}</svg>`
}

/// Map a wifi status into bar count, a human label, and a tone class. Only a
/// connected station has a meaningful signal; AP/offline states report as such.
function wifiSignal(w: WifiStatus): { level: number; label: string; tone: string } {
  if (w.mode !== 'sta' || w.state !== 'connected') {
    if (w.state === 'connecting') return { level: 0, label: 'Connecting…', tone: 'warn' }
    if (w.mode === 'ap') return { level: 0, label: 'Setup mode', tone: 'warn' }
    return { level: 0, label: 'Offline', tone: 'bad' }
  }
  const r = w.rssi
  if (r === undefined) return { level: 3, label: 'Connected', tone: 'ok' }
  if (r >= -55) return { level: 4, label: 'Excellent', tone: 'ok' }
  if (r >= -65) return { level: 3, label: 'Good', tone: 'ok' }
  if (r >= -75) return { level: 2, label: 'Fair', tone: 'warn' }
  if (r >= -85) return { level: 1, label: 'Weak', tone: 'warn' }
  return { level: 1, label: 'Very weak', tone: 'bad' }
}

function wifiIndicatorHtml(): string {
  return `<span class="wifi-wrap">
      <button class="wifi-chip" id="wifi-indicator" type="button" aria-haspopup="dialog"
        aria-expanded="false" title="Wi-Fi signal"><span id="wifi-bars">${wifiBars(0)}</span></button>
      <div class="wifi-pop" id="wifi-pop" role="dialog" aria-label="Wi-Fi signal" hidden></div>
    </span>`
}

function updateWifiChip(sig: { level: number; label: string; tone: string }) {
  const chip = $('#wifi-indicator')
  if (!chip) return
  chip.className = `wifi-chip wifi-chip--${sig.tone}`
  const bars = $('#wifi-bars', chip)
  if (bars) bars.innerHTML = wifiBars(sig.level)
  chip.setAttribute('title', `Wi-Fi: ${sig.label}`)
}

function wifiPopHtml(w: WifiStatus): string {
  const sig = wifiSignal(w)
  const row = (k: string, v: string) =>
    `<div class="wifi-row"><span class="muted">${k}</span><span>${v}</span></div>`
  const out = [
    `<div class="wifi-pop-head"><span class="wifi-chip wifi-chip--${sig.tone}">${wifiBars(
      sig.level,
    )}</span><div><strong>${esc(sig.label)}</strong>${
      w.rssi !== undefined ? ` <span class="muted">· ${w.rssi} dBm</span>` : ''
    }</div></div>`,
  ]
  if (w.ssid) out.push(row('Network', esc(w.ssid)))
  const ip = w.current_ip ?? w.ip
  if (ip) out.push(row('IP address', esc(ip)))
  return out.join('')
}

/// Wire the topbar wifi chip: paint its bars from `/api/wifi`, toggle a popover
/// on click, and refresh every 5s. The refresh timer is cleared by stopPolling
/// on navigation. Outside-click / Escape close is registered once, globally.
function mountWifiIndicator() {
  const chip = $('#wifi-indicator')
  const pop = $('#wifi-pop')
  if (!chip || !pop) return
  const paint = async () => {
    try {
      const w = await api.wifiStatus()
      updateWifiChip(wifiSignal(w))
      if (!pop.hidden) pop.innerHTML = wifiPopHtml(w)
    } catch {
      updateWifiChip({ level: 0, label: 'Unavailable', tone: 'bad' })
      if (!pop.hidden) pop.innerHTML = `<p class="muted" style="margin:0">Signal unavailable.</p>`
    }
  }
  chip.addEventListener('click', (e) => {
    e.stopPropagation()
    const open = pop.hidden
    pop.hidden = !open
    chip.setAttribute('aria-expanded', String(open))
    if (open) void paint()
  })
  void paint()
  clearInterval(wifiTimer)
  // WiFi signal barely changes and isn't gameplay-critical, so poll it rarely to
  // free API slots for map images and state. Opening the popover repaints it
  // immediately (see the click handler above), so the chip is fresh when looked at.
  wifiTimer = window.setInterval(paint, 30000)
}

function closeWifiPop() {
  const pop = document.querySelector('#wifi-pop') as HTMLElement | null
  if (pop && !pop.hidden) {
    pop.hidden = true
    document.querySelector('#wifi-indicator')?.setAttribute('aria-expanded', 'false')
  }
}

// --- table scene / theme (DM-set, reflected on every screen) --------------

const SCENES: { id: string; label: string; icon: string }[] = [
  { id: '', label: 'Default', icon: '📜' },
  { id: 'battle', label: 'In battle', icon: '⚔️' },
  { id: 'trade', label: 'Trading', icon: '🪙' },
  { id: 'explore', label: 'Exploring', icon: '🧭' },
  { id: 'dungeon', label: 'Dungeon', icon: '🕯️' },
  { id: 'rest', label: 'Resting', icon: '🏕️' },
  { id: 'social', label: 'Social', icon: '🎭' },
  { id: 'travel', label: 'Travel', icon: '🐎' },
  { id: 'boss', label: 'Boss', icon: '🐉' },
  { id: 'mystery', label: 'Mystery', icon: '🔮' },
]
const SCENE_IDS = new Set(SCENES.map((s) => s.id))
const sceneOf = (scene: string) => (SCENE_IDS.has(scene) ? scene : '')

/// Theme the whole page for the current scene via a body data-attribute the CSS
/// keys off. Unknown scenes fall back to the default parchment theme.
function applyScene(scene: string) {
  const known = sceneOf(scene)
  if (known) document.body.dataset.scene = known
  else delete document.body.dataset.scene
}

function sceneCardHtml(): string {
  return `
    <section class="card">
      <h2><span class="rune">🎬</span> Scene</h2>
      <p class="muted" style="margin:.1rem 0 .7rem">Set the mood — every screen at the table follows.</p>
      <div class="scene-picker" id="scene-picker">
        ${SCENES.map(
          (s) =>
            `<button class="scene-chip" type="button" data-scene="${s.id}"><span class="scene-ico">${s.icon}</span>${esc(
              s.label,
            )}</button>`,
        ).join('')}
      </div>
    </section>`
}

function markActiveScene(scene: string) {
  const known = sceneOf(scene)
  document.querySelectorAll<HTMLElement>('#scene-picker .scene-chip').forEach((b) => {
    b.classList.toggle('is-active', (b.dataset.scene ?? '') === known)
  })
}

function wireScenePicker(root: ParentNode) {
  const picker = $('#scene-picker', root)
  if (!picker) return
  picker.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest('.scene-chip') as HTMLElement | null
    if (!btn) return
    const scene = btn.dataset.scene ?? ''
    // Theme optimistically so it feels instant, then persist for the table.
    applyScene(scene)
    markActiveScene(scene)
    paintSceneBadge(scene)
    try {
      await api.setScene(scene)
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not set scene', 'err')
    }
  })
}

/// A small themed pill in the topbar naming the current scene (hidden on Default).
function paintSceneBadge(scene: string) {
  const el = $('#scene-badge')
  if (!el) return
  const known = sceneOf(scene)
  const meta = SCENES.find((s) => s.id === known)
  if (!known || !meta) {
    el.setAttribute('hidden', '')
    return
  }
  el.removeAttribute('hidden')
  el.innerHTML = `<span class="scene-ico">${meta.icon}</span>${esc(meta.label)}`
}

// --- shared widgets -------------------------------------------------------

function diceWidgetHtml(): string {
  const quick = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100', '2d6']
  return `
    <section class="card">
      <h2><span class="rune">⚄</span> Dice</h2>
      <form id="dice-form" class="dice">
        <input id="dice-expr" name="expr" placeholder="e.g. 2d20+5" value="d20" autocomplete="off" />
        <button class="btn btn--gold" type="submit">Roll</button>
      </form>
      <div class="chips">
        ${quick.map((q) => `<button class="chip" data-die="${q}">${q}</button>`).join('')}
      </div>
      <div id="dice-out" class="dice-out"></div>
    </section>`
}
function wireDice(root: ParentNode) {
  const doRoll = async (expr: string) => {
    try {
      const r = await api.roll(expr)
      const out = $('#dice-out', root)!
      out.innerHTML = `<div class="dice-result"><span class="dice-total">${r.total}</span>
        <span class="dice-detail">${esc(r.expr)} · [${r.rolls.join(', ')}]</span></div>`
      refresh()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'roll failed', 'err')
    }
  }
  on(
    '#dice-form',
    'submit',
    (e) => {
      e.preventDefault()
      const v = ($('#dice-expr', root) as HTMLInputElement).value.trim()
      if (v) doRoll(v)
    },
    root,
  )
  root.querySelectorAll('.chip').forEach((c) =>
    c.addEventListener('click', () => doRoll((c as HTMLElement).dataset.die!)),
  )
}

function logHtml(s: StateView): string {
  if (!s.log.length) return `<p class="muted">No events yet.</p>`
  return (
    `<ul class="log">` +
    s.log
      .slice()
      .reverse()
      .map((l) => {
        const icon = l.kind === 'roll' ? '⚄' : l.kind === 'join' ? '➕' : l.kind === 'map' ? '🗺' : '•'
        return `<li><span class="log-icon">${icon}</span><span class="log-who">${esc(
          l.who,
        )}</span> ${esc(l.detail)}</li>`
      })
      .join('') +
    `</ul>`
  )
}

// --- fog of war -----------------------------------------------------------
// The ESP32 can't process images, so fog is a low-res bit grid the DM paints in
// the browser and the client composites over the map. NOTE: the full image is
// still sent to players — the fog is a visual overlay, not a cryptographic one.
// That's fine for a table of friends but shouldn't guard genuinely secret art.

function decodeFog(fog: FogMask): Uint8Array {
  const out = new Uint8Array(fog.w * fog.h)
  let bin = ''
  try {
    bin = atob(fog.bits)
  } catch {
    return out
  }
  for (let i = 0; i < out.length; i++) {
    const byte = i >> 3 < bin.length ? bin.charCodeAt(i >> 3) : 0
    out[i] = (byte >> (i & 7)) & 1
  }
  return out
}
function packFog(mask: Uint8Array, w: number, h: number): string {
  const bytes = new Uint8Array(Math.ceil((w * h) / 8))
  for (let i = 0; i < w * h; i++) if (mask[i]) bytes[i >> 3] |= 1 << (i & 7)
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return btoa(s)
}
// Draw `img` into `canvas`, then cover hidden cells with fog. `preview` fog is
// translucent (for the DM, who needs to see what's underneath); player fog is
// opaque. Scaling the tiny mask up with smoothing gives a soft, feathered edge.
function drawFogged(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  fog: FogMask | undefined,
  preview: boolean,
) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  if (!fog || fog.w < 1 || fog.h < 1) return
  const mask = decodeFog(fog)
  const off = document.createElement('canvas')
  off.width = fog.w
  off.height = fog.h
  const octx = off.getContext('2d')!
  const idata = octx.createImageData(fog.w, fog.h)
  const alpha = preview ? 150 : 255
  for (let i = 0; i < mask.length; i++) {
    idata.data[i * 4] = 9
    idata.data[i * 4 + 1] = 8
    idata.data[i * 4 + 2] = 14
    idata.data[i * 4 + 3] = mask[i] === 0 ? alpha : 0
  }
  octx.putImageData(idata, 0, 0)
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(off, 0, 0, fog.w, fog.h, 0, 0, canvas.width, canvas.height)
}
// A canvas that loads the map image and paints fog once it's ready.
function makeMapCanvas(m: MapView, preview: boolean): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.className = 'map-canvas'
  canvas.width = 1
  canvas.height = 1
  const img = new Image()
  img.onload = () => {
    const maxW = 1024
    const nw = img.naturalWidth || 1
    const nh = img.naturalHeight || 1
    const scale = Math.min(1, maxW / nw)
    canvas.width = Math.max(1, Math.round(nw * scale))
    canvas.height = Math.max(1, Math.round(nh * scale))
    drawFogged(canvas, img, m.fog, preview)
  }
  loadMapImage(img, m)
  return canvas
}

// --- map tokens: player pins + DM enemies ---------------------------------
// Party positions and DM enemy tokens are drawn as markers layered over the map
// image. Positions are stored per-mille (0–1000) of the image, so a marker sits
// in the same spot at any display size. Interactive editing (drag to move, tap
// to place/propose) happens in the map lightbox — a big surface; thumbnails show
// the same markers read-only. Coordinates are converted to CSS percentages so a
// marker tracks the image as it scales.

const PIN_PALETTE = ['#6bd5e8', '#e8a765', '#c79be0', '#9fc06f', '#f2c14e', '#7f9bf0', '#e56d8c', '#8fe0ea']
function pinColor(userId: number): string {
  return PIN_PALETTE[userId % PIN_PALETTE.length]
}
function tokenInitial(name: string): string {
  const t = name.trim()
  return (t ? t[0] : '?').toUpperCase()
}
function nameOf(userId: number): string {
  return lastState?.players.find((x) => x.id === userId)?.name ?? 'Player'
}
// True while a marker is being dragged, so a background state poll doesn't
// rebuild the layer out from under the user's finger.
let tokenDragging = false

/// Convert a pointer position to per-mille map coordinates within `layer`.
function layerCoords(layer: HTMLElement, clientX: number, clientY: number): { x: number; y: number } {
  const r = layer.getBoundingClientRect()
  const clamp = (v: number) => Math.max(0, Math.min(1000, Math.round(v)))
  return {
    x: clamp(((clientX - r.left) / Math.max(1, r.width)) * 1000),
    y: clamp(((clientY - r.top) / Math.max(1, r.height)) * 1000),
  }
}

interface DragOpts {
  onMove: (x: number, y: number) => Promise<unknown>
  onTap?: () => void
}
/// Make a marker draggable within `layer`. A small movement counts as a tap
/// (fires `onTap`); a real drag repositions optimistically and commits `onMove`
/// on release. Callers only attach this when the viewer is allowed to move it.
function makeDraggable(el: HTMLElement, layer: HTMLElement, opts: DragOpts) {
  let dragging = false
  let moved = false
  let sx = 0
  let sy = 0
  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation()
    e.preventDefault()
    dragging = true
    moved = false
    sx = e.clientX
    sy = e.clientY
    tokenDragging = true
    el.setPointerCapture(e.pointerId)
    el.classList.add('token--drag')
  })
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return
    if (Math.abs(e.clientX - sx) > 4 || Math.abs(e.clientY - sy) > 4) moved = true
    const { x, y } = layerCoords(layer, e.clientX, e.clientY)
    el.style.left = `${x / 10}%`
    el.style.top = `${y / 10}%`
  })
  el.addEventListener('pointerup', async (e) => {
    if (!dragging) return
    dragging = false
    tokenDragging = false
    el.classList.remove('token--drag')
    if (!moved) {
      opts.onTap?.()
      return
    }
    const { x, y } = layerCoords(layer, e.clientX, e.clientY)
    try {
      await opts.onMove(x, y)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not move', 'err')
      refresh()
    }
  })
}

/// A small popover of actions anchored to a marker (reveal, rename, remove…).
function tokenMenu(anchor: HTMLElement, items: { label: string; danger?: boolean; onClick: () => void }[]) {
  document.querySelectorAll('.token-menu').forEach((n) => n.remove())
  const menu = document.createElement('div')
  menu.className = 'token-menu'
  for (const it of items) {
    const b = document.createElement('button')
    b.className = `btn btn--sm${it.danger ? ' btn--danger' : ''}`
    b.textContent = it.label
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      menu.remove()
      it.onClick()
    })
    menu.appendChild(b)
  }
  anchor.appendChild(menu)
  const close = (e: Event) => {
    if (!menu.contains(e.target as Node)) {
      menu.remove()
      document.removeEventListener('pointerdown', close, true)
    }
  }
  setTimeout(() => document.addEventListener('pointerdown', close, true), 0)
}

/// A small inline text-input popover anchored to a marker. Used instead of
/// `window.prompt`, which browsers suppress while an element is in native
/// full-screen — this renders inside the lightbox, so it works there.
function inlineEdit(
  anchor: HTMLElement,
  opts: { placeholder?: string; value?: string; onSubmit: (v: string) => void },
) {
  document.querySelectorAll('.token-menu').forEach((n) => n.remove())
  const menu = document.createElement('div')
  menu.className = 'token-menu token-menu--input'
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = opts.placeholder ?? ''
  input.value = opts.value ?? ''
  const save = document.createElement('button')
  save.className = 'btn btn--gold btn--sm'
  save.textContent = 'Save'
  menu.appendChild(input)
  menu.appendChild(save)
  anchor.appendChild(menu)
  input.focus()
  input.select()
  const close = (e: Event) => {
    if (!menu.contains(e.target as Node)) {
      menu.remove()
      document.removeEventListener('pointerdown', close, true)
    }
  }
  const submit = () => {
    const v = input.value.trim()
    menu.remove()
    document.removeEventListener('pointerdown', close, true)
    opts.onSubmit(v)
  }
  save.addEventListener('click', (e) => {
    e.stopPropagation()
    submit()
  })
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      submit()
    }
  })
  setTimeout(() => document.addEventListener('pointerdown', close, true), 0)
}

/// (Re)draw all markers for `map` into `layer` (and connector lines into
/// `lines`). When `interactive`, markers the viewer may move get drag/tap
/// handlers; otherwise they're purely visual (thumbnails). Skipped mid-drag so a
/// poll can't yank a marker being dragged.
function renderTokenMarkers(
  layer: HTMLElement,
  lines: SVGSVGElement | null,
  map: MapView,
  interactive: boolean,
) {
  if (tokenDragging) return
  const me = lastState?.me
  layer.querySelectorAll('.token').forEach((n) => n.remove())
  if (lines) lines.innerHTML = ''

  // Players must not see enemies standing on still-fogged ground — a revealed
  // enemy in a hidden section of the map stays out of sight until the fog lifts.
  // The DM (who sees through the fog) always sees every enemy. Fog is decoded
  // client-side (the core keeps the mask opaque), so this filtering lives here.
  const fog = map.fog
  const fogMask =
    !me?.is_dm && fog && fog.w >= 1 && fog.h >= 1 ? decodeFog(fog) : null
  const fogHides = (x: number, y: number): boolean => {
    if (!fogMask || !fog) return false
    const cx = Math.min(fog.w - 1, Math.max(0, Math.floor((x / 1000) * fog.w)))
    const cy = Math.min(fog.h - 1, Math.max(0, Math.floor((y / 1000) * fog.h)))
    return fogMask[cy * fog.w + cx] === 0
  }

  // DM enemy tokens sit beneath the party pins.
  for (const en of map.enemies) {
    if (fogHides(en.x, en.y)) continue
    const el = document.createElement('div')
    el.className = `token token--enemy${en.hidden ? ' token--hidden' : ''}`
    el.style.left = `${en.x / 10}%`
    el.style.top = `${en.y / 10}%`
    el.innerHTML = `<span class="token-face">${en.label ? esc(tokenInitial(en.label)) : '☠'}</span>`
    el.title = `${en.label || 'Enemy'}${en.hidden ? ' (hidden)' : ''}`
    layer.appendChild(el)
    if (interactive && me?.is_dm) {
      makeDraggable(el, layer, {
        onMove: (x, y) => api.moveEnemy(map.id, en.id, { x, y }).then(() => refresh()),
        onTap: () => enemyMenu(el, map, en),
      })
    }
  }

  for (const pin of map.pins) {
    const color = pinColor(pin.user_id)
    const name = nameOf(pin.user_id)
    const mine = me ? pin.user_id === me.id : false
    const canMove = interactive && (mine || !!me?.is_dm)

    // Proposed "might move here" ghost + a connector back to the current spot.
    if (pin.proposed) {
      if (lines) {
        const l = document.createElementNS('http://www.w3.org/2000/svg', 'line')
        l.setAttribute('x1', String(pin.x / 10))
        l.setAttribute('y1', String(pin.y / 10))
        l.setAttribute('x2', String(pin.proposed.x / 10))
        l.setAttribute('y2', String(pin.proposed.y / 10))
        l.setAttribute('class', 'token-line')
        l.setAttribute('stroke', color)
        lines.appendChild(l)
      }
      const g = document.createElement('div')
      g.className = 'token token--proposed'
      g.style.left = `${pin.proposed.x / 10}%`
      g.style.top = `${pin.proposed.y / 10}%`
      g.style.setProperty('--pin', color)
      g.innerHTML = `<span class="token-face">${esc(tokenInitial(name))}</span>`
      g.title = `${name} — proposed move`
      layer.appendChild(g)
      if (canMove) {
        makeDraggable(g, layer, {
          onMove: (x, y) => api.proposePin(map.id, pin.user_id, x, y).then(() => refresh()),
        })
      }
    }

    const el = document.createElement('div')
    el.className = `token token--pin${mine ? ' token--mine' : ''}`
    el.style.left = `${pin.x / 10}%`
    el.style.top = `${pin.y / 10}%`
    el.style.setProperty('--pin', color)
    el.innerHTML = `<span class="token-face">${esc(tokenInitial(name))}</span>`
    el.title = name
    layer.appendChild(el)
    if (canMove) {
      makeDraggable(el, layer, {
        onMove: (x, y) => api.movePin(map.id, pin.user_id, x, y).then(() => refresh()),
        onTap: () => pinMenu(el, map, pin, mine),
      })
    }
  }
}

/// DM action menu for an enemy token.
function enemyMenu(anchor: HTMLElement, map: MapView, en: Enemy) {
  tokenMenu(anchor, [
    {
      label: en.hidden ? '👁 Reveal to players' : '🙈 Hide from players',
      onClick: () =>
        api
          .moveEnemy(map.id, en.id, { x: en.x, y: en.y, hidden: !en.hidden })
          .then(() => refresh())
          .catch((e) => toast(e instanceof Error ? e.message : 'could not update', 'err')),
    },
    {
      label: '✎ Rename',
      onClick: () =>
        inlineEdit(anchor, {
          placeholder: 'Enemy name',
          value: en.label,
          onSubmit: (label) => {
            if (!label) return
            api
              .moveEnemy(map.id, en.id, { x: en.x, y: en.y, label })
              .then(() => refresh())
              .catch((e) => toast(e instanceof Error ? e.message : 'could not rename', 'err'))
          },
        }),
    },
    {
      label: '✕ Remove',
      danger: true,
      onClick: () =>
        api
          .deleteEnemy(map.id, en.id)
          .then(() => refresh())
          .catch((e) => toast(e instanceof Error ? e.message : 'could not remove', 'err')),
    },
  ])
}

/// Action menu for a pin (the owner's own, or any pin for the DM).
function pinMenu(anchor: HTMLElement, map: MapView, pin: Pin, mine: boolean) {
  const items: { label: string; danger?: boolean; onClick: () => void }[] = []
  // Only the pin's owner can propose a move for themselves (it's their intent).
  if (mine) {
    items.push({
      label: pin.proposed ? '⚑ Move proposal' : '⚑ Propose a move',
      onClick: () => {
        setLightboxMode('propose')
        toast('Tap the map to show where you might go')
      },
    })
  }
  if (pin.proposed) {
    items.push({
      label: '⚑ Clear proposal',
      onClick: () =>
        api
          .clearProposal(map.id, pin.user_id)
          .then(() => refresh())
          .catch((e) => toast(e instanceof Error ? e.message : 'could not clear', 'err')),
    })
  }
  items.push({
    label: '✕ Remove pin',
    danger: true,
    onClick: () =>
      api
        .clearPin(map.id, pin.user_id)
        .then(() => refresh())
        .catch((e) => toast(e instanceof Error ? e.message : 'could not remove', 'err')),
  })
  tokenMenu(anchor, items)
}

/// Structural signature of the maps list for the thumbnail paint guard —
/// everything the map *cards* depend on EXCEPT token positions. Moving a pin
/// changes tokens but not this, so the guarded rebuild (which reloads every map
/// image) doesn't fire on every move; token overlays refresh separately and
/// cheaply via [`paintThumbTokens`].
function mapStructSig(maps: MapView[]): string {
  return JSON.stringify(
    maps.map((m) => ({
      id: m.id,
      name: m.name,
      revealed_all: m.revealed_all,
      visible_to: m.visible_to,
      fog: m.fog,
    })),
  )
}

/// Attach a read-only token overlay (connector SVG + marker layer) to `host`,
/// which is made a positioning context so markers sit over its map canvas.
function attachThumbOverlay(host: HTMLElement, mapId: number) {
  host.classList.add('token-host')
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  lines.setAttribute('class', 'token-lines')
  lines.setAttribute('viewBox', '0 0 100 100')
  lines.setAttribute('preserveAspectRatio', 'none')
  lines.setAttribute('data-lines', String(mapId))
  const layer = document.createElement('div')
  layer.className = 'token-layer'
  layer.setAttribute('data-tokens', String(mapId))
  host.appendChild(lines)
  host.appendChild(layer)
}

/// Refresh the read-only token markers on already-built map thumbnails. Cheap
/// (no image reload), so it runs on every paint to keep positions live.
function paintThumbTokens(maps: MapView[]) {
  for (const m of maps) {
    const layer = document.querySelector<HTMLElement>(`.token-layer[data-tokens="${m.id}"]`)
    const lines = document.querySelector<SVGSVGElement>(`.token-lines[data-lines="${m.id}"]`)
    if (layer) renderTokenMarkers(layer, lines, m, false)
  }
}

// Toggle the browser's native full-screen for an element (with webkit fallback).
function toggleFullscreen(el: HTMLElement) {
  const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
  const e = el as HTMLElement & { webkitRequestFullscreen?: () => void }
  if (d.fullscreenElement || d.webkitFullscreenElement) {
    ;(d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d)
  } else {
    ;(e.requestFullscreen ?? e.webkitRequestFullscreen)?.call(e)
  }
}
// The lightbox's live editing context — the map being viewed, its token layer,
// the connector-lines SVG, and the current tap mode. One at a time (a single
// lightbox). `preview` remembers whether to draw the DM's translucent fog so a
// live re-sync repaints the canvas the same way.
type TokenMode = 'idle' | 'place' | 'propose'
interface ActiveLightbox {
  map: MapView
  preview: boolean
  layer: HTMLElement
  lines: SVGSVGElement
  hint: HTMLElement
  mode: TokenMode
  /** Party member the DM is placing in `place` mode; null means the viewer. */
  placeUser: number | null
}
let activeLightbox: ActiveLightbox | null = null

function closeLightbox() {
  const box = $('#lightbox')
  if (!box) return
  const d = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void }
  if (d.fullscreenElement || d.webkitFullscreenElement) {
    ;(d.exitFullscreen ?? d.webkitExitFullscreen)?.call(d)
  }
  box.setAttribute('hidden', '')
  box.innerHTML = ''
  activeLightbox = null
}
// The map itself is interactive (place/move tokens), so only the backdrop or an
// explicit control closes the lightbox — never a click on the map or toolbar.
function wireLightbox() {
  on('#lightbox', 'click', (e) => {
    const t = e.target as HTMLElement
    if (t.id === 'lightbox' || t.closest('[data-close]')) closeLightbox()
  })
}

/// Offer the DM a button for each party member not yet on the open map.
function paintPartyTools() {
  const row = $('#party-tools')
  if (!row || !activeLightbox || !lastState) return
  const { map, placeUser } = activeLightbox
  const missing = lastState.players.filter(
    (p) => !p.is_dm && !map.pins.some((pin) => pin.user_id === p.id),
  )
  row.hidden = !missing.length
  row.innerHTML = missing
    .map(
      (p) =>
        `<button class="btn btn--sm${p.id === placeUser ? ' is-on' : ''}" data-place="${p.id}">📍 Place ${esc(p.name)}</button>`,
    )
    .join('')
}

/// Set the lightbox tap mode and reflect it in the toolbar + hint line.
function setLightboxMode(mode: TokenMode, placeUser: number | null = null) {
  if (!activeLightbox) return
  activeLightbox.mode = mode
  activeLightbox.placeUser = placeUser
  paintPartyTools()
  document.querySelectorAll<HTMLElement>('.token-tools [data-mode]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.mode === mode)
  })
  const idle = lastState?.me.is_dm
    ? 'Drag any token to move it. Add enemies and reveal them from the map card.'
    : 'Drag your pin to move it. Tap it to propose a move or remove it.'
  const hints: Record<TokenMode, string> = {
    idle,
    place:
      placeUser === null
        ? 'Tap the map to set your position.'
        : `Tap the map to place ${nameOf(placeUser)}.`,
    propose: 'Tap the map to show where you might go.',
  }
  activeLightbox.hint.textContent = hints[mode]
}

/// Re-sync an open lightbox from fresh state after a poll: repaint its markers,
/// or close it if the map is no longer visible to the viewer.
function syncActiveLightbox(s: StateView) {
  if (!activeLightbox || tokenDragging) return
  const fresh = s.maps.find((m) => m.id === activeLightbox!.map.id)
  if (!fresh) {
    closeLightbox()
    return
  }
  activeLightbox.map = fresh
  renderTokenMarkers(activeLightbox.layer, activeLightbox.lines, fresh, true)
  paintPartyTools()
}

// Open the enlarged map overlay with its interactive token layer. `preview`
// shows the DM's translucent fog; players get opaque fog.
function openLightbox(m: MapView, preview = false) {
  const box = $('#lightbox')
  if (!box) return
  // Thumbnails (and their click handlers) are only rebuilt when the map's
  // *structure* changes (see mapStructSig), which excludes pins/enemies — so the
  // `m` captured by the handler can be stale. Re-resolve from the latest state so
  // the lightbox opens with current token positions.
  m = lastState?.maps.find((x) => x.id === m.id) ?? m
  box.innerHTML = ''

  const inner = document.createElement('div')
  inner.className = 'lightbox-inner'

  // Role-aware toolbar: a player places/proposes their own pin; the DM runs the
  // enemies and moves everyone's pins, but has no pin of their own to place.
  const me = lastState?.me
  const tools = document.createElement('div')
  tools.className = 'token-tools'
  const myPin = me ? m.pins.find((p) => p.user_id === me.id) : undefined
  const btns: string[] = []
  if (me && !me.is_dm) {
    btns.push(`<button class="btn btn--sm" data-mode="place">📍 ${myPin ? 'Move' : 'Place'} my pin</button>`)
    if (myPin) btns.push(`<button class="btn btn--sm" data-mode="propose">⚑ Propose spot</button>`)
  }
  const rowHtml = btns.length ? `<div class="token-tools-row">${btns.join('')}</div>` : ''
  const partyHtml = me?.is_dm ? `<div class="token-tools-row" id="party-tools" hidden></div>` : ''
  tools.innerHTML = `${rowHtml}${partyHtml}<span class="token-hint muted"></span>`

  const stage = document.createElement('div')
  stage.className = 'token-stage'
  const c = makeMapCanvas(m, preview)
  c.classList.add('map-canvas--full')
  stage.appendChild(c)
  const layer = document.createElement('div')
  layer.className = 'token-layer token-layer--live'
  const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  lines.setAttribute('class', 'token-lines')
  lines.setAttribute('viewBox', '0 0 100 100')
  lines.setAttribute('preserveAspectRatio', 'none')
  stage.appendChild(lines)
  stage.appendChild(layer)
  inner.appendChild(tools)
  inner.appendChild(stage)
  box.appendChild(inner)

  // Controls (top-right).
  const controls = document.createElement('div')
  controls.className = 'lightbox-controls'
  controls.innerHTML = `<button class="btn btn--gold btn--sm" data-fs>⛶ Full screen</button>
    <button class="btn btn--ghost btn--sm" data-close>✕ Close</button>`
  controls.querySelector('[data-fs]')!.addEventListener('click', (e) => {
    e.stopPropagation()
    toggleFullscreen(box)
  })
  box.appendChild(controls)

  activeLightbox = { map: m, preview, layer, lines, hint: tools.querySelector('.token-hint') as HTMLElement, mode: 'idle', placeUser: null }

  // Toolbar wiring.
  tools.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation()
      const mode = b.dataset.mode as TokenMode
      setLightboxMode(activeLightbox?.mode === mode ? 'idle' : mode)
    }),
  )
  tools.querySelector('#party-tools')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-place]')
    if (!b) return
    const id = Number(b.dataset.place)
    if (activeLightbox?.placeUser === id) setLightboxMode('idle')
    else setLightboxMode('place', id)
  })
  // Tapping empty map space acts on the current mode (place / propose).
  layer.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement
    if (t.closest('.token') || t.closest('.token-menu')) return
    if (!activeLightbox || activeLightbox.mode === 'idle' || !me) return
    const { x, y } = layerCoords(layer, (e as PointerEvent).clientX, (e as PointerEvent).clientY)
    const mode = activeLightbox.mode
    try {
      if (mode === 'place') await api.movePin(m.id, activeLightbox.placeUser ?? me.id, x, y)
      else await api.proposePin(m.id, me.id, x, y)
      setLightboxMode('idle')
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not update', 'err')
    }
  })

  renderTokenMarkers(layer, lines, m, true)
  setLightboxMode('idle')
  box.removeAttribute('hidden')
}
// Open the overlay and immediately request native full-screen (the click that
// calls this is the required user gesture).
function openMapFullscreen(m: MapView, preview = false) {
  openLightbox(m, preview)
  const box = $('#lightbox')
  if (box) toggleFullscreen(box)
}

// The DM's fog painter: a modal over the map with a reveal/hide brush.
function openFogEditor(m: MapView) {
  const overlay = document.createElement('div')
  overlay.className = 'modal'
  overlay.innerHTML = `
    <div class="modal-panel modal-panel--wide">
      <div class="modal-head"><strong>Reveal areas — ${esc(m.name)}</strong>
        <button class="btn btn--ghost btn--sm" data-close>✕</button></div>
      <p class="muted fog-hint">Paint to reveal. Whatever you leave dark stays hidden from players.</p>
      <div class="fog-stage"><canvas class="fog-canvas"></canvas></div>
      <div class="fog-tools">
        <span class="seg">
          <button class="chip is-on" data-mode="reveal">Reveal</button>
          <button class="chip" data-mode="hide">Hide</button>
        </span>
        <label class="fog-brush">Brush <input type="range" min="6" max="90" value="30" data-brush/></label>
        <button class="btn btn--sm" data-all>Reveal all</button>
        <button class="btn btn--sm" data-none>Hide all</button>
        <span class="fog-spacer"></span>
        <button class="btn btn--ghost btn--sm" data-off>Turn off fog</button>
        <button class="btn btn--gold btn--sm" data-save>Save</button>
      </div>
    </div>`
  document.body.appendChild(overlay)

  const canvas = overlay.querySelector('canvas') as HTMLCanvasElement
  const ctx = canvas.getContext('2d')!
  let w = 0
  let h = 0
  let mask: Uint8Array = new Uint8Array(0)
  let mode: 'reveal' | 'hide' = 'reveal'
  let brush = 30
  let painting = false
  const img = new Image()

  const redraw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const off = document.createElement('canvas')
    off.width = w
    off.height = h
    const octx = off.getContext('2d')!
    const idata = octx.createImageData(w, h)
    for (let i = 0; i < mask.length; i++) {
      idata.data[i * 4] = 9
      idata.data[i * 4 + 1] = 8
      idata.data[i * 4 + 2] = 14
      idata.data[i * 4 + 3] = mask[i] === 0 ? 150 : 0
    }
    octx.putImageData(idata, 0, 0)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(off, 0, 0, w, h, 0, 0, canvas.width, canvas.height)
  }

  img.onload = () => {
    const stage = overlay.querySelector('.fog-stage') as HTMLElement
    const nw = img.naturalWidth || 1
    const nh = img.naturalHeight || 1
    const maxW = Math.min(stage.clientWidth || 640, nw)
    const maxH = Math.round(window.innerHeight * 0.58)
    let cw = maxW
    let ch = Math.round((maxW * nh) / nw)
    if (ch > maxH) {
      ch = maxH
      cw = Math.round((maxH * nw) / nh)
    }
    canvas.width = cw
    canvas.height = ch
    if (m.fog && m.fog.w > 0 && m.fog.h > 0) {
      w = m.fog.w
      h = m.fog.h
      mask = decodeFog(m.fog)
    } else {
      const LONG = 80
      if (nw >= nh) {
        w = LONG
        h = Math.max(1, Math.round((LONG * nh) / nw))
      } else {
        h = LONG
        w = Math.max(1, Math.round((LONG * nw) / nh))
      }
      mask = new Uint8Array(w * h) // all hidden to start
    }
    redraw()
  }
  loadMapImage(img, m)

  const paintAt = (clientX: number, clientY: number) => {
    if (!w || !h) return
    const rect = canvas.getBoundingClientRect()
    const x = (clientX - rect.left) * (canvas.width / rect.width)
    const y = (clientY - rect.top) * (canvas.height / rect.height)
    const cellW = canvas.width / w
    const cellH = canvas.height / h
    const val = mode === 'reveal' ? 1 : 0
    const rCols = Math.ceil(brush / cellW) + 1
    const rRows = Math.ceil(brush / cellH) + 1
    const col0 = Math.floor(x / cellW)
    const row0 = Math.floor(y / cellH)
    for (let r = row0 - rRows; r <= row0 + rRows; r++) {
      for (let c = col0 - rCols; c <= col0 + rCols; c++) {
        if (r < 0 || c < 0 || r >= h || c >= w) continue
        const dx = (c + 0.5) * cellW - x
        const dy = (r + 0.5) * cellH - y
        if (dx * dx + dy * dy <= brush * brush) mask[r * w + c] = val
      }
    }
    redraw()
  }

  const onDown = (e: PointerEvent) => {
    painting = true
    canvas.setPointerCapture(e.pointerId)
    paintAt(e.clientX, e.clientY)
    e.preventDefault()
  }
  const onMove = (e: PointerEvent) => {
    if (painting) paintAt(e.clientX, e.clientY)
  }
  const onUp = () => {
    painting = false
  }
  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)

  const close = () => {
    window.removeEventListener('pointerup', onUp)
    overlay.remove()
  }
  overlay.querySelector('[data-close]')!.addEventListener('click', close)
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close()
  })
  overlay.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) =>
    b.addEventListener('click', () => {
      mode = b.dataset.mode as 'reveal' | 'hide'
      overlay.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('is-on', x === b))
    }),
  )
  ;(overlay.querySelector('[data-brush]') as HTMLInputElement).addEventListener('input', (e) => {
    brush = Number((e.target as HTMLInputElement).value)
  })
  overlay.querySelector('[data-all]')!.addEventListener('click', () => {
    mask.fill(1)
    redraw()
  })
  overlay.querySelector('[data-none]')!.addEventListener('click', () => {
    mask.fill(0)
    redraw()
  })
  overlay.querySelector('[data-off]')!.addEventListener('click', async () => {
    try {
      await api.setMapFog(m.id, false, 0, 0, '')
      toast('Fog removed — the whole map is visible.')
      close()
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not update', 'err')
    }
  })
  overlay.querySelector('[data-save]')!.addEventListener('click', async () => {
    if (!w || !h) return
    try {
      await api.setMapFog(m.id, true, w, h, packFog(mask, w, h))
      toast('Reveal saved.')
      close()
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not save', 'err')
    }
  })
}

// --- party bags (read-only view of everyone else's inventory) -------------

// One bag's items as a read-only list (or an "empty" note).
function bagItemsHtml(bag: Bag, small: boolean): string {
  if (!bag.items.length) return `<p class="muted">Empty.</p>`
  const cls = small ? 'bag bag--sm' : 'bag'
  return (
    `<ul class="${cls}">` +
    bag.items
      .map(
        (i) => `<li><span class="qty-badge">${i.qty}×</span><span class="bag-name">${esc(
          i.name,
        )}</span>${i.notes ? `<span class="muted">${esc(i.notes)}</span>` : ''}</li>`,
      )
      .join('') +
    `</ul>`
  )
}

function partyBagsHtml(s: StateView): string {
  const others = s.players.filter((p) => p.joined && !p.is_dm && p.id !== s.me.id)
  if (!others.length) return `<p class="muted">No other adventurers have joined yet.</p>`
  return others
    .map((p) => {
      const bags = p.bags ?? []
      const carried = bags.reduce((n, b) => n + b.items.length, 0)
      const inner = !carried
        ? `<p class="muted">Carrying nothing yet.</p>`
        : bags
            .filter((b) => b.items.length)
            .map(
              (b) =>
                `<div class="party-subbag"><span class="party-bagname">${esc(
                  b.name,
                )}</span>${bagItemsHtml(b, true)}</div>`,
            )
            .join('')
      return `<div class="party-bag"><h3><span class="rune">🎒</span> ${esc(p.name)}</h3>${inner}</div>`
    })
    .join('')
}

// --- coffers (party money) ------------------------------------------------

const COIN_KEYS = ['pp', 'gp', 'sp', 'cp'] as const

/// Render a purse as coloured coin chips, hiding empty denominations.
function purseChips(p: Purse): string {
  const parts = COIN_KEYS.filter((k) => p[k] > 0).map(
    (k) => `<span class="coin coin--${k}">${p[k].toLocaleString()} ${k}</span>`,
  )
  return parts.length ? parts.join('') : `<span class="muted">empty</span>`
}

/// Total value expressed in gold pieces (pp=10gp, sp=0.1gp, cp=0.01gp).
function purseGp(p: Purse): number {
  return p.pp * 10 + p.gp + p.sp / 10 + p.cp / 100
}

function sumPurses(players: PlayerView[]): Purse {
  return players.reduce(
    (a, p) => ({
      pp: a.pp + p.purse.pp,
      gp: a.gp + p.purse.gp,
      sp: a.sp + p.purse.sp,
      cp: a.cp + p.purse.cp,
    }),
    { pp: 0, gp: 0, sp: 0, cp: 0 },
  )
}

function coffersCardHtml(): string {
  return `
    <section class="card">
      <h2><span class="rune">🪙</span> Coffers</h2>
      <div id="coffers-party"></div>
      <form id="money-form" class="money-form">
        <span class="money-form-label">My purse</span>
        <label class="coin-field coin--pp">PP<input name="pp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--gp">GP<input name="gp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--sp">SP<input name="sp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <label class="coin-field coin--cp">CP<input name="cp" type="number" min="0" value="0" inputmode="numeric" /></label>
        <button class="btn btn--gold btn--sm" type="submit">Save</button>
      </form>
    </section>`
}

function wireCoffers(root: ParentNode) {
  const form = $('#money-form', root) as HTMLFormElement | null
  if (!form) return
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const val = (k: string) => Math.max(0, Math.floor(Number(fld(form, k).value) || 0))
    try {
      await api.setMoney({ pp: val('pp'), gp: val('gp'), sp: val('sp'), cp: val('cp') })
      form.dataset.init = '' // let the next paint re-sync inputs from the server
      refresh()
      toast('Purse updated.')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not update purse', 'err')
    }
  })
}

function paintCoffers(s: StateView) {
  // Party breakdown + total. Everyone at the table who holds coin: the DM and
  // joined players. Guarded so a 2s poll doesn't thrash the DOM.
  const partyEl = $('#coffers-party')
  if (partyEl) {
    const holders = s.players.filter((p) => p.joined || p.is_dm)
    const total = sumPurses(holders)
    const sig = JSON.stringify(holders.map((p) => [p.id, p.name, p.purse]))
    if (partyEl.dataset.sig !== sig) {
      partyEl.dataset.sig = sig
      const rows = holders
        .map(
          (p) =>
            `<div class="coffer-row"><span class="coffer-who">${esc(p.name)}${
              p.is_dm ? ' <span class="muted">· DM</span>' : ''
            }</span><span class="coins">${purseChips(p.purse)}</span></div>`,
        )
        .join('')
      partyEl.innerHTML = `
        <div class="coffers-total">
          <div><span class="muted">Party total</span>
            <span class="coffers-gp">≈ ${purseGp(total).toLocaleString(undefined, {
              maximumFractionDigits: 2,
            })} gp</span></div>
          <div class="coins">${purseChips(total)}</div>
        </div>
        <div class="coffers-list">${rows || `<p class="muted">No coin yet.</p>`}</div>`
    }
  }
  // Seed my editor once (or after I save) so polling never clobbers mid-edit.
  const form = $('#money-form') as HTMLFormElement | null
  if (form && !form.dataset.init) {
    form.dataset.init = '1'
    COIN_KEYS.forEach((k) => {
      const inp = fld(form, k)
      if (inp) inp.value = String(s.me.purse[k])
    })
  }
}

// --- my bags (the player's own, editable containers) ----------------------
// Rebuilt only when the bags actually change, so a 2s poll never wipes out an
// add-item field the player is mid-way through typing.

function paintMyBags(s: StateView) {
  const el = $('#bags')
  if (!el) return
  const bags = s.me.bags ?? []
  const sig = JSON.stringify(bags)
  if (el.dataset.sig === sig) return
  el.dataset.sig = sig

  if (!bags.length) {
    el.innerHTML = `<p class="muted">No bags yet — add one below to start stashing loot.</p>`
    return
  }
  const canDiscard = bags.length > 1
  el.innerHTML = bags
    .map((b) => {
      const items = b.items.length
        ? `<ul class="bag">` +
          b.items
            .map(
              (i) => `<li><span class="qty-badge">${i.qty}×</span><span class="bag-name">${esc(
                i.name,
              )}</span>${i.notes ? `<span class="muted">${esc(i.notes)}</span>` : ''}
              <button class="btn btn--ghost btn--sm" data-del-item="${i.id}" data-bag="${b.id}">✕</button></li>`,
            )
            .join('') +
          `</ul>`
        : `<p class="muted">Empty.</p>`
      return `<div class="bagbox">
        <div class="bagbox-head">
          <span class="bagbox-name"><span class="rune">🎒</span> ${esc(b.name)}</span>
          <span class="bagbox-tools">
            <button class="btn btn--ghost btn--sm" data-rename-bag="${b.id}" title="Rename bag">✎</button>
            ${
              canDiscard
                ? `<button class="btn btn--ghost btn--sm" data-del-bag="${b.id}" title="Discard bag">✕</button>`
                : ''
            }
          </span>
        </div>
        ${items}
        <form class="bagform" data-add-item="${b.id}">
          <input name="name" placeholder="Item" required />
          <input name="qty" type="number" min="1" value="1" class="qty" />
          <input name="notes" placeholder="Notes" />
          <button class="btn btn--sm" type="submit">Add</button>
        </form>
      </div>`
    })
    .join('')

  el.querySelectorAll<HTMLFormElement>('form[data-add-item]').forEach((f) =>
    f.addEventListener('submit', async (e) => {
      e.preventDefault()
      if (!fld(f, 'name').value.trim()) return
      try {
        await api.addBagItem(
          Number(f.dataset.addItem),
          fld(f, 'name').value,
          Number(fld(f, 'qty').value) || 1,
          fld(f, 'notes').value,
        )
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not add', 'err')
      }
    }),
  )
  el.querySelectorAll<HTMLElement>('[data-del-item]').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        await api.deleteBagItem(Number(b.dataset.bag), Number(b.dataset.delItem))
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not remove', 'err')
      }
    }),
  )
  el.querySelectorAll<HTMLElement>('[data-rename-bag]').forEach((b) =>
    b.addEventListener('click', async () => {
      const bag = bags.find((x) => x.id === Number(b.dataset.renameBag))
      const name = prompt('Rename bag:', bag?.name ?? '')
      if (name === null || !name.trim()) return
      try {
        await api.renameBag(Number(b.dataset.renameBag), name.trim())
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not rename', 'err')
      }
    }),
  )
  el.querySelectorAll<HTMLElement>('[data-del-bag]').forEach((b) =>
    b.addEventListener('click', async () => {
      const bag = bags.find((x) => x.id === Number(b.dataset.delBag))
      const n = bag?.items.length ?? 0
      const msg = n
        ? `Discard “${bag?.name}” and the ${n} item${n === 1 ? '' : 's'} inside?`
        : `Discard “${bag?.name}”?`
      if (!confirm(msg)) return
      try {
        await api.deleteBag(Number(b.dataset.delBag))
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not discard', 'err')
      }
    }),
  )
}

// --- quotes thread --------------------------------------------------------

function quotesWidgetHtml(): string {
  return `
    <section class="card">
      <h2><span class="rune">💬</span> Quotes</h2>
      <form id="quote-form" class="bagform">
        <input name="text" placeholder="“Memorable line…”" required />
        <input name="said_by" placeholder="Who said it?" />
        <button class="btn" type="submit">Post</button>
      </form>
      <div id="quotes"></div>
    </section>`
}
function wireQuotes(root: ParentNode) {
  on(
    '#quote-form',
    'submit',
    async (e) => {
      e.preventDefault()
      const f = e.target as HTMLFormElement
      if (!fld(f, 'text').value.trim()) return
      try {
        await api.addQuote(fld(f, 'text').value, fld(f, 'said_by').value)
        f.reset()
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not post', 'err')
      }
    },
    root,
  )
}
function paintQuotes(s: StateView) {
  const el = $('#quotes')
  if (!el) return
  el.innerHTML = s.quotes.length
    ? `<ul class="quotes">` +
      s.quotes
        .slice()
        .reverse()
        .map((q: Quote) => {
          const canDel = q.posted_by_id === s.me.id || s.me.is_dm
          return `<li class="quote"><blockquote>“${esc(q.text)}”</blockquote>
            <div class="quote-meta">${
              q.said_by ? `<span class="quote-said">— ${esc(q.said_by)}</span>` : ''
            }<span class="muted">via ${esc(q.posted_by)}</span>${
            canDel ? `<button class="btn btn--ghost btn--sm" data-del-quote="${q.id}">✕</button>` : ''
          }</div></li>`
        })
        .join('') +
      `</ul>`
    : `<p class="muted">No quotes yet — immortalize the party's best lines.</p>`
  el.querySelectorAll<HTMLElement>('[data-del-quote]').forEach((b) =>
    b.addEventListener('click', async () => {
      try {
        await api.deleteQuote(Number(b.dataset.delQuote))
        refresh()
      } catch (e) {
        toast(e instanceof Error ? e.message : 'could not delete', 'err')
      }
    }),
  )
}

// --- contacts directory ---------------------------------------------------

function contactsWidgetHtml(): string {
  return `
    <section class="card">
      <h2><span class="rune">📇</span> Contacts</h2>
      <form id="contact-form" class="bagform">
        <input name="name" placeholder="Name (NPC, ally…)" required />
        <input name="notes" placeholder="Notes" />
        <button class="btn" type="submit">Add</button>
      </form>
      <div id="contacts"></div>
    </section>`
}
function wireContacts(root: ParentNode) {
  on(
    '#contact-form',
    'submit',
    async (e) => {
      e.preventDefault()
      const f = e.target as HTMLFormElement
      if (!fld(f, 'name').value.trim()) return
      try {
        await api.addContact(fld(f, 'name').value, fld(f, 'notes').value)
        f.reset()
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not add', 'err')
      }
    },
    root,
  )
}
function paintContacts(s: StateView) {
  const el = $('#contacts')
  if (!el) return
  el.innerHTML = s.contacts.length
    ? `<ul class="contacts">` +
      s.contacts
        .slice()
        .reverse()
        .map((c: Contact) => {
          const canDel = c.added_by_id === s.me.id || s.me.is_dm
          return `<li class="contact">
            <div class="row"><strong>${esc(c.name)}</strong>
              <span class="contact-actions">
                <button class="btn btn--ghost btn--sm" data-edit-contact="${c.id}">✎</button>
                ${
                  canDel
                    ? `<button class="btn btn--ghost btn--sm" data-del-contact="${c.id}">✕</button>`
                    : ''
                }</span></div>
            <div class="contact-notes">${c.notes ? esc(c.notes) : '<span class="muted">No notes yet.</span>'}</div>
            <span class="muted contact-by">added by ${esc(c.added_by)}</span></li>`
        })
        .join('') +
      `</ul>`
    : `<p class="muted">No contacts yet — keep track of the folk you meet.</p>`
  el.querySelectorAll<HTMLElement>('[data-del-contact]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('Delete this contact?')) return
      try {
        await api.deleteContact(Number(b.dataset.delContact))
        refresh()
      } catch (e) {
        toast(e instanceof Error ? e.message : 'could not delete', 'err')
      }
    }),
  )
  el.querySelectorAll<HTMLElement>('[data-edit-contact]').forEach((b) =>
    b.addEventListener('click', () => {
      const c = s.contacts.find((x) => x.id === Number(b.dataset.editContact))
      if (c) openContactEditor(c)
    }),
  )
}
function openContactEditor(c: Contact) {
  const overlay = document.createElement('div')
  overlay.className = 'modal'
  overlay.innerHTML = `
    <div class="modal-panel">
      <div class="modal-head"><strong>Edit contact</strong>
        <button class="btn btn--ghost btn--sm" data-close>✕</button></div>
      <label>Name<input data-name value="${esc(c.name)}" /></label>
      <label>Notes<textarea data-notes rows="6">${esc(c.notes)}</textarea></label>
      <div class="modal-foot">
        <button class="btn btn--ghost btn--sm" data-close>Cancel</button>
        <button class="btn btn--gold btn--sm" data-save>Save</button></div>
    </div>`
  document.body.appendChild(overlay)
  const close = () => overlay.remove()
  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close))
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close()
  })
  overlay.querySelector('[data-save]')!.addEventListener('click', async () => {
    const name = (overlay.querySelector('[data-name]') as HTMLInputElement).value.trim()
    const notes = (overlay.querySelector('[data-notes]') as HTMLTextAreaElement).value
    if (!name) {
      toast('Name is required', 'err')
      return
    }
    try {
      await api.updateContact(c.id, name, notes)
      close()
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not save', 'err')
    }
  })
}

// --- landing --------------------------------------------------------------

function renderLanding() {
  stopPolling()
  applyScene('')
  app.innerHTML = `
    <div class="hall">
      <div class="tome">
        <div class="tome-crest">${d20Sigil('emblem')}</div>
        <header class="tome-head">
          <p class="tome-eyebrow">Est. at your table</p>
          <h1 class="title">The Adventurer's Table</h1>
          <p class="subtitle">Your party's grimoire, kept by candlelight and hosted at home.</p>
        </header>
        <div class="spread">
          <section class="leaf">
            <h2 class="rubric"><span class="rune">🎲</span> Take up the screen</h2>
            <p class="leaf-flavor">Open a new campaign and run the table as Dungeon Master.</p>
            <form id="start-form" class="stack">
              <label>Campaign name<input name="game" placeholder="Curse of Strahd" required /></label>
              <label>Your name<input name="dm" placeholder="Dungeon Master" required /></label>
              <button class="btn btn--gold" type="submit">Begin the campaign</button>
            </form>
          </section>
          <div class="binding" aria-hidden="true"></div>
          <section class="leaf">
            <h2 class="rubric"><span class="rune">🛡</span> Pull up a chair</h2>
            <p class="leaf-flavor">Join a party already gathered with the code your DM shared.</p>
            <form id="join-form" class="stack">
              <label>Join code<input name="code" placeholder="ABC123" required style="text-transform:uppercase" /></label>
              <label>Your name<input name="name" placeholder="Tavern-goer" /></label>
              <button class="btn btn--ink" type="submit">Join the party</button>
            </form>
          </section>
        </div>
        <div id="games-panel"></div>
        <footer class="tome-foot"><span class="tome-foot-mark">✦</span></footer>
      </div>
    </div>`

  on('#start-form', 'submit', async (e) => {
    e.preventDefault()
    const f = e.target as HTMLFormElement
    try {
      const r = await api.startGame(fld(f, 'game').value, fld(f, 'dm').value)
      setToken(r.token)
      go('dm')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not start', 'err')
    }
  })
  on('#join-form', 'submit', async (e) => {
    e.preventDefault()
    const f = e.target as HTMLFormElement
    try {
      const r = await api.join(fld(f, 'code').value, fld(f, 'name').value)
      setToken(r.token)
      go('play')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not join', 'err')
    }
  })

  void loadGames()
}

/// Populate the landing's "Your tables" panel: the game currently running (with
/// a Resume-as-DM action so a DM who lost their session can get back in) and the
/// previously-ended games (each reopenable as DM so their progress isn't lost).
async function loadGames() {
  const el = $('#games-panel')
  if (!el) return
  let g: GamesSummary
  try {
    g = await api.games()
  } catch {
    el.innerHTML = ''
    return
  }
  const rows: string[] = []
  if (g.active) {
    const n = g.active.players
    rows.push(`<div class="game-row game-row--active">
      <div class="game-meta"><span class="game-badge game-badge--live">Now playing</span>
        <strong>${esc(g.active.name)}</strong>
        <span class="muted">${n} player${n === 1 ? '' : 's'}</span></div>
      <button class="btn btn--gold btn--sm" data-resume="1">Resume as DM</button></div>`)
  }
  for (const a of [...g.archives].reverse()) {
    rows.push(`<div class="game-row">
      <div class="game-meta"><span class="game-badge">Past</span><strong>${esc(a.name)}</strong></div>
      <button class="btn btn--ink btn--sm" data-reopen="${a.id}">Reopen as DM</button></div>`)
  }
  if (!rows.length) {
    el.innerHTML = ''
    return
  }
  el.innerHTML = `<section class="card games-card">
    <h2><span class="rune">📖</span> Your tables</h2>
    ${rows.join('')}
  </section>`

  el.querySelector('[data-resume]')?.addEventListener('click', async () => {
    try {
      const t = await api.resumeGame()
      setToken(t.token)
      go('dm')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not resume', 'err')
    }
  })
  el.querySelectorAll<HTMLElement>('[data-reopen]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (
        !confirm(
          'Reopen this game as DM?\n\nThe party, their loot and coin, quotes, and contacts return. ' +
            'Maps are not restored, and players will need a fresh join code.',
        )
      )
        return
      try {
        const t = await api.reopenArchive(Number(b.dataset.reopen))
        setToken(t.token)
        toast('Game reopened — welcome back.')
        go('dm')
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not reopen', 'err')
      }
    }),
  )
}

// --- setup (wifi provisioning) -------------------------------------------

// Map an RSSI (dBm) to a 1–4 bar level and a plain-language word.
function signalLevel(rssi: number): number {
  if (rssi >= -55) return 4
  if (rssi >= -65) return 3
  if (rssi >= -72) return 2
  return 1
}
function rssiWord(rssi: number): string {
  return ['—', 'Weak', 'Fair', 'Good', 'Excellent'][signalLevel(rssi)]
}
function signalBars(rssi: number): string {
  const n = signalLevel(rssi)
  let bars = ''
  for (let i = 1; i <= 4; i++) bars += `<i${i <= n ? ' class="on"' : ''}></i>`
  return `<span class="sig sig--${n}" title="${rssi} dBm (${rssiWord(rssi)})">${bars}</span>`
}

function statusCardHtml(w: WifiStatus): string {
  const dot = (cls: string) => `<span class="dot dot--${cls}"></span>`
  // No live fields (basic core fallback): summarize the saved config instead.
  if (!w.state) {
    return w.configured
      ? `<div class="status-row">${dot('ok')}<div><div class="status-title">Saved network: <strong>${esc(
          w.ssid ?? '',
        )}</strong></div>${
          w.ip ? `<div class="muted status-sub">preferred IP ${esc(w.ip)}</div>` : ''
        }</div></div>`
      : `<p class="muted">No network configured yet.</p>`
  }
  if (w.mode === 'sta' && w.state === 'connected') {
    return `<div class="status-row">${dot('ok')}
      <div>
        <div class="status-title">Connected to <strong>${esc(w.ssid ?? 'network')}</strong></div>
        <div class="muted status-sub">${w.current_ip ? `IP ${esc(w.current_ip)}` : ''}${
          typeof w.rssi === 'number' ? ` · ${rssiWord(w.rssi)} signal (${w.rssi} dBm)` : ''
        }</div>
      </div>
      ${typeof w.rssi === 'number' ? signalBars(w.rssi) : ''}
    </div>`
  }
  if (w.state === 'connecting') {
    return `<div class="status-row">${dot('warn')}<div><div class="status-title">Connecting to <strong>${esc(
      w.ssid ?? '',
    )}</strong>…</div></div></div>`
  }
  if (w.mode === 'ap' || w.state === 'broadcasting') {
    return `<div class="status-row">${dot('warn')}<div>
      <div class="status-title">Setup mode</div>
      <div class="muted status-sub">Hosting its own network${
        w.current_ip ? ` at ${esc(w.current_ip)}` : ''
      }. Pick your WiFi below to get it online.</div>
    </div></div>`
  }
  return `<div class="status-row">${dot('bad')}<div><div class="status-title">Offline</div></div></div>`
}

function netRowHtml(n: WifiNetwork): string {
  return `<button type="button" class="net-row" data-ssid="${esc(n.ssid)}" data-secure="${
    n.secure ? '1' : '0'
  }">
    <span class="net-name">${esc(n.ssid)}${
      n.secure ? ' <span class="lock" title="Password required">🔒</span>' : ''
    }</span>
    ${signalBars(n.rssi)}
  </button>`
}

async function loadWifiStatus() {
  const el = document.querySelector('#wifi-status')
  if (!el) return
  try {
    const w = await api.wifiStatus()
    el.innerHTML = statusCardHtml(w)
    // Prefill the preferred-IP field from the saved config if untouched.
    const form = document.querySelector<HTMLFormElement>('#wifi-form')
    if (form && w.ip && !fld(form, 'ip').value) fld(form, 'ip').value = w.ip
  } catch {
    el.innerHTML = `<p class="muted">Connection status unavailable.</p>`
  }
}

async function loadWifiScan() {
  const el = document.querySelector('#netlist')
  if (!el) return
  el.innerHTML = `<p class="muted">Scanning for networks…</p>`
  try {
    const s = await api.wifiScan()
    if (!s.networks.length) {
      el.innerHTML = s.supported
        ? `<p class="muted">No networks found. Try Rescan, or type your network name below.</p>`
        : `<p class="muted">This device can't scan right now — enter your network name below.</p>`
      return
    }
    // Strongest first.
    const nets = [...s.networks].sort((a, b) => b.rssi - a.rssi)
    el.innerHTML = nets.map(netRowHtml).join('')
  } catch {
    el.innerHTML = `<p class="muted">Couldn't scan for networks. Enter your network name below.</p>`
  }
}

function selectNetwork(ssid: string, secure: boolean) {
  const form = document.querySelector<HTMLFormElement>('#wifi-form')
  if (!form) return
  fld(form, 'ssid').value = ssid
  const pw = fld(form, 'password')
  pw.value = ''
  pw.required = secure
  pw.placeholder = secure ? 'Network password' : '(open network — no password needed)'
  document
    .querySelectorAll('.net-row')
    .forEach((r) => r.classList.toggle('net-row--sel', (r as HTMLElement).dataset.ssid === ssid))
  if (secure) pw.focus()
  else form.querySelector<HTMLButtonElement>('button[type=submit]')?.focus()
}

async function renderSetup() {
  stopPolling()
  applyScene('')
  app.innerHTML = `
    <div class="wrap wrap--narrow">
      <header class="hero">${d20Sigil('emblem')}<h1 class="title">Settings</h1></header>
      <section class="card" id="wifi-status"><p class="muted">Checking connection…</p></section>
      <section class="card">
        <div class="netlist-head">
          <h2><span class="rune">📶</span> Available networks</h2>
          <button class="btn btn--ghost btn--sm" id="rescan" type="button">↻ Rescan</button>
        </div>
        <div id="netlist" class="netlist"><p class="muted">Scanning for networks…</p></div>
      </section>
      <section class="card">
        <h2><span class="rune">🔐</span> Connect</h2>
        <form id="wifi-form" class="stack">
          <label>Network name (SSID)<input name="ssid" required autocomplete="off" /></label>
          <label>Password<input name="password" type="password" autocomplete="off" placeholder="Network password" /></label>
          <label>Preferred IP address (optional)
            <input name="ip" placeholder="e.g. 192.168.1.50" inputmode="decimal" />
          </label>
          <p class="muted" style="margin:0">Leave the IP blank for automatic (DHCP). If the device can't
            claim it on your network, it falls back to DHCP.</p>
          <button class="btn btn--gold" type="submit">Save &amp; Connect</button>
        </form>
      </section>
      <section class="card">
        <div class="netlist-head">
          <h2><span class="rune">💾</span> SD card</h2>
          <button class="btn btn--ghost btn--sm" id="sd-refresh" type="button">↻ Refresh</button>
        </div>
        <div id="sd-status"><p class="muted">Checking storage…</p></div>
      </section>
      <section class="card">
        <h2><span class="rune">🔌</span> Device</h2>
        <p class="muted" style="margin:.2rem 0 .8rem">Restart the table's computer. Your saved game and
          network are kept — it will be back in a few seconds.</p>
        <button class="btn" id="reboot" type="button">↻ Restart device</button>
      </section>
      <section class="card card--danger">
        <h2><span class="rune">☠</span> Factory reset</h2>
        <p class="muted" style="margin:.2rem 0 .8rem">Zeroize the device: erase the saved network, the
          current game and party, all uploaded maps, and every archived game. The table returns to
          first-time setup. This cannot be undone.</p>
        <button class="btn btn--danger" id="zeroize" type="button">Zeroize — erase everything</button>
      </section>
      <footer class="foot"><a href="#">← Back</a></footer>
    </div>`

  // Pick a scanned network → fill the form (event delegation on the container,
  // which survives the innerHTML swaps done by loadWifiScan/rescan).
  document.querySelector('#netlist')?.addEventListener('click', (e) => {
    const row = (e.target as HTMLElement).closest('.net-row') as HTMLElement | null
    if (!row) return
    selectNetwork(row.dataset.ssid ?? '', row.dataset.secure === '1')
  })
  on('#rescan', 'click', () => void loadWifiScan())
  on('#sd-refresh', 'click', () => void loadStorage())
  on('#wifi-form', 'submit', async (e) => {
    e.preventDefault()
    const f = e.target as HTMLFormElement
    const ssid = fld(f, 'ssid').value.trim()
    if (!ssid) {
      toast('Choose or enter a network', 'err')
      return
    }
    try {
      const res = await api.setWifi(ssid, fld(f, 'password').value, fld(f, 'ip').value.trim())
      if (res.rebooting) {
        // The device is restarting to join the chosen network; this setup
        // network is about to disappear, so polling status would only fail.
        // Replace the page with a standing explanation instead.
        showRebootingNotice(res.message, res.ssid ?? ssid)
      } else {
        toast('Saved. The device will reconnect.')
        setTimeout(() => void loadWifiStatus(), 800)
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not save', 'err')
    }
  })

  on('#zeroize', 'click', async () => {
    if (
      !confirm(
        'Zeroize this device?\n\nThis erases the saved network, the current game and party, ' +
          'all maps, and all archives, then returns the table to first-time setup. This cannot be undone.',
      )
    )
      return
    try {
      const res = await api.factoryReset()
      // Drop our session — the game it belonged to no longer exists.
      setToken(null)
      if (res?.rebooting) {
        showRebootingNotice(res.message, res.ssid ?? 'DnD-Table-Setup')
      } else {
        // Host / non-rebooting target: just confirm and send them home.
        toast('Device erased and reset to factory settings.')
        setTimeout(() => go(''), 800)
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not reset', 'err')
    }
  })
  on('#reboot', 'click', async () => {
    if (!confirm('Restart the device now? It will be back in a few seconds.')) return
    try {
      const res = await api.reboot()
      // The device restarts and rejoins the same network at the same address, so
      // show a notice and poll until it answers again, then reload Settings.
      stopPolling()
      app.innerHTML = `
        <div class="wrap wrap--narrow">
          <header class="hero">${d20Sigil('emblem')}<h1 class="title">Restarting…</h1></header>
          <section class="card"><div class="status-row"><span class="dot dot--warn"></span><div>
            <div class="status-title">The table is restarting</div>
            <p class="muted" style="margin:.35rem 0 0">${esc(
              res?.message ?? 'This page will reconnect in a few seconds.',
            )}</p>
          </div></div></section>
        </div>`
      const waitForBack = () =>
        api
          .wifiStatus()
          .then(() => renderSetup())
          .catch(() => setTimeout(waitForBack, 2000))
      setTimeout(waitForBack, 6000)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not restart', 'err')
    }
  })

  void loadWifiStatus()
  void loadWifiScan()
  void loadStorage()
}

/// Fetch and render the SD-card capacity panel on the Settings page. Shows a
/// usage bar (the table's data vs. total capacity) when a card is present, and a
/// friendly note on the dev host / flash build where there's no card to measure.
async function loadStorage() {
  const el = document.querySelector('#sd-status')
  if (!el) return
  try {
    const s = await api.storage()
    el.innerHTML = storageHtml(s)
  } catch {
    el.innerHTML = `<p class="muted">Storage status unavailable.</p>`
  }
}

function storageHtml(s: StorageInfo): string {
  const parts = [`${s.map_count} map${s.map_count === 1 ? '' : 's'}`]
  if (s.archive_count) parts.push(`${s.archive_count} archived game${s.archive_count === 1 ? '' : 's'}`)
  const breakdown = `<p class="muted" style="margin:.5rem 0 0">Holding ${parts.join(', ')}.</p>`

  if (!s.has_card || s.total_bytes === undefined) {
    // No sized card (dev host or the flash smoke build): show usage only.
    return `
      <div class="status-row"><span class="dot dot--warn"></span><div>
        <div class="status-title">No SD card detected</div>
        <p class="muted" style="margin:.35rem 0 0">The table is using <strong>${esc(
          fmtBytes(s.used_bytes),
        )}</strong> of data. Capacity is only reported when a microSD card is fitted.</p>
      </div></div>
      ${breakdown}`
  }

  const total = s.total_bytes
  const used = Math.min(s.used_bytes, total)
  const pct = total > 0 ? Math.min(100, Math.max(used > 0 ? 1 : 0, (used / total) * 100)) : 0
  const free = s.free_bytes ?? total - used
  const nearFull = pct >= 90
  return `
    <div class="sd-figures">
      <div><span class="sd-num">${esc(fmtBytes(free))}</span><span class="sd-cap">free of ${esc(
        fmtBytes(total),
      )}</span></div>
    </div>
    <div class="meter${nearFull ? ' meter--warn' : ''}" role="progressbar"
      aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"
      aria-label="SD card usage">
      <span class="meter-fill" style="width:${pct}%"></span>
    </div>
    <p class="muted" style="margin:.45rem 0 0">${esc(
      fmtBytes(used),
    )} used by the table${nearFull ? ' — the card is nearly full.' : '.'}</p>
    ${breakdown}`
}

/// The device is rebooting (joining a new network, or after a factory reset), so
/// the network we're talking to is about to vanish. Replace the UI with a
/// standing notice — there's nothing more to do here and polling would just fail.
function showRebootingNotice(message: string | undefined, fallbackNet: string) {
  stopPolling()
  const note =
    message ??
    `This network is closing and the table is restarting. ` +
      `Reconnect your device to “${fallbackNet}”, then reopen the app to find the table there.`
  app.innerHTML = `
    <div class="wrap wrap--narrow">
      <header class="hero">${d20Sigil('emblem')}<h1 class="title">Almost there…</h1></header>
      <section class="card">
        <div class="status-row"><span class="dot dot--warn"></span><div>
          <div class="status-title">The table is restarting…</div>
          <p class="muted" style="margin:.35rem 0 0">${esc(note)}</p>
        </div></div>
      </section>
    </div>`
}

// --- DM dashboard ---------------------------------------------------------

function renderDM() {
  app.innerHTML = `
    <div class="wrap">
      <header class="topbar">
        <div>${d20Sigil('crest')}<h1 class="title" id="game-name">Campaign</h1><span class="badge badge--dm">Dungeon Master</span></div>
        <div class="topbar-actions"><span class="scene-badge" id="scene-badge" hidden></span>${wifiIndicatorHtml()}<button class="btn btn--ghost" id="end-game">End game</button></div>
      </header>
      <div class="console">
        <aside class="rail">
          <section class="card">
            <h2><span class="rune">⚔</span> The Party</h2>
            <div id="players"></div>
            <form id="add-player" class="dice">
              <input name="name" placeholder="Add a player…" required />
              <button class="btn" type="submit">Add</button>
            </form>
          </section>
          ${sceneCardHtml()}
          ${diceWidgetHtml()}
        </aside>
        <main class="main">
          ${boardCardHtml()}
          ${callCardHtml()}
          ${toolkitHtml()}
          <section class="card">
            <h2><span class="rune">🗺</span> Maps</h2>
            <form id="map-form" class="dice">
              <input type="file" id="map-file" accept="image/*" required />
              <input name="mapname" placeholder="Map name (optional)" />
              <button class="btn btn--gold" type="submit">Upload</button>
            </form>
            <div id="map-status" class="map-status" hidden></div>
            <div id="maps" class="maps"></div>
          </section>
          <section class="card">
            <h2><span class="rune">🎒</span> Party Bags</h2>
            <div id="party-bags"></div>
          </section>
          ${coffersCardHtml()}
          <div class="grid grid--2">
            ${quotesWidgetHtml()}
            ${contactsWidgetHtml()}
          </div>
          <section class="card">
            <h2><span class="rune">📜</span> Chronicle</h2>
            <div id="log"></div>
          </section>
        </main>
      </div>
    </div>
    <div id="lightbox" class="lightbox" hidden></div>`

  wireDice(app)
  wireQuotes(app)
  wireContacts(app)
  wireCoffers(app)
  wireScenePicker(app)
  wireBoardControls()
  wireCalls()
  refreshToolkit = mountToolkit(app, () => lastState, getBoardMap)
  wireLightbox()
  mountWifiIndicator()
  on('#end-game', 'click', async () => {
    if (!confirm('End the game and delete all maps?')) return
    try {
      await api.endGame()
    } catch { /* ignore */ }
    setToken(null)
    go('')
  })
  on('#add-player', 'submit', async (e) => {
    e.preventDefault()
    const f = e.target as HTMLFormElement
    const input = fld(f, 'name')
    try {
      await api.addUser(input.value)
      input.value = ''
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not add', 'err')
    }
  })
  // Reissue a player's join code. Delegated on the container, which survives the
  // 2s paintDM innerHTML swaps.
  on('#players', 'click', async (e) => {
    const edit = (e.target as HTMLElement).closest<HTMLElement>('[data-stats]')
    if (edit) return openStatsEditor(Number(edit.dataset.stats))
    const btn = (e.target as HTMLElement).closest('.regen-code') as HTMLElement | null
    if (!btn) return
    const id = Number(btn.dataset.regen)
    const name = btn.dataset.name ?? 'this player'
    if (!confirm(`Reissue a join code for ${name}? Their current code (if any) stops working.`)) return
    try {
      const res = await api.regenJoinCode(id)
      refresh()
      // Show the new code so the DM can hand it over immediately (it's hidden in
      // the roster once a player has joined).
      toast(`New join code for ${name}: ${res.join_code}`)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not reissue code', 'err')
    }
  })
  on('#map-form', 'submit', async (e) => {
    e.preventDefault()
    const form = e.target as HTMLFormElement
    const file = ($('#map-file') as HTMLInputElement).files?.[0]
    if (!file) return
    const nm = ($('#map-form [name=mapname]') as HTMLInputElement).value || file.name
    const btn = form.querySelector<HTMLButtonElement>('button[type=submit]')

    if (btn) btn.disabled = true
    setMapStatus('loading', `Preparing “${file.name}” (${fmtBytes(file.size)})…`)
    try {
      await api.uploadMap(file, nm, (stage, frac) => {
        if (stage === 'processing') {
          setMapStatus('loading', 'Preparing image…')
        } else if (stage === 'retrying') {
          setMapStatus('loading', 'Device busy — waiting for a free slot…')
        } else {
          setMapStatus('loading', `Uploading to device… ${Math.round(frac * 100)}%`, frac)
        }
      })
      form.reset()
      clearMapStatus()
      refresh()
      toast('Map uploaded — hidden until you reveal it.')
    } catch (err) {
      // Keep the failure on screen (not a fleeting toast) so the DM can read it.
      const msg = err instanceof Error ? err.message : 'upload failed'
      setMapStatus('error', msg)
    } finally {
      if (btn) btn.disabled = false
    }
  })

  // Enemy roster actions, delegated on the stable #maps container (the roster
  // itself is re-rendered each poll by paintEnemyAdmin). Not in native
  // full-screen here, so window.prompt/confirm are fine.
  on('#maps', 'click', async (e) => {
    const t = e.target as HTMLElement
    const enemyOf = (mapId: number, enId: number) =>
      lastState?.maps.find((mm) => mm.id === mapId)?.enemies.find((x) => x.id === enId)

    const add = t.closest('[data-add-enemy-card]') as HTMLElement | null
    if (add) {
      const mapId = Number(add.dataset.map)
      const name = prompt('Name this enemy (e.g. Goblin):', '')
      if (name === null) return
      try {
        await api.createEnemy(mapId, name.trim(), 500, 500, true)
        refresh()
        toast('Enemy added — hidden. Drag it on the map, then reveal it when ready.')
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not add enemy', 'err')
      }
      return
    }
    const rev = t.closest('[data-en-reveal]') as HTMLElement | null
    if (rev) {
      const mapId = Number(rev.dataset.map)
      const en = enemyOf(mapId, Number(rev.dataset.en))
      if (!en) return
      try {
        await api.moveEnemy(mapId, en.id, { x: en.x, y: en.y, hidden: !en.hidden })
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not update', 'err')
      }
      return
    }
    const ren = t.closest('[data-en-rename]') as HTMLElement | null
    if (ren) {
      const mapId = Number(ren.dataset.map)
      const en = enemyOf(mapId, Number(ren.dataset.en))
      if (!en) return
      const name = prompt('Rename enemy:', en.label)
      if (name === null || !name.trim()) return
      try {
        await api.moveEnemy(mapId, en.id, { x: en.x, y: en.y, label: name.trim() })
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not rename', 'err')
      }
      return
    }
    const del = t.closest('[data-en-del]') as HTMLElement | null
    if (del) {
      const mapId = Number(del.dataset.map)
      const en = enemyOf(mapId, Number(del.dataset.en))
      if (!en) return
      if (!confirm(`Remove ${en.label || 'this enemy'}?`)) return
      try {
        await api.deleteEnemy(mapId, en.id)
        refresh()
      } catch (err) {
        toast(err instanceof Error ? err.message : 'could not remove', 'err')
      }
    }
  })

  startPolling(paintDM)
}

/// Render the DM's per-map enemy roster: a clear list where each enemy can be
/// revealed/hidden, renamed, or removed, plus an Add button. Guarded on the
/// enemy data so the 4s poll doesn't rebuild (and flicker) it needlessly. The
/// action buttons are handled by one delegated listener on #maps (see renderDM).
function paintEnemyAdmin(s: StateView) {
  for (const m of s.maps) {
    const host = document.querySelector<HTMLElement>(`.enemies-admin[data-enemies="${m.id}"]`)
    if (!host) continue
    const sig = JSON.stringify(m.enemies)
    if (host.dataset.sig === sig) continue
    host.dataset.sig = sig
    const chips = m.enemies
      .map((en) => {
        const shown = !en.hidden
        return `<div class="enemy-chip${shown ? ' is-shown' : ''}">
          <span class="enemy-dot" aria-hidden="true">☠</span>
          <span class="enemy-name">${en.label ? esc(en.label) : '<span class="muted">Unnamed</span>'}</span>
          <button class="btn btn--sm ${shown ? 'btn--gold' : ''}" data-en-reveal data-map="${m.id}" data-en="${en.id}"
            title="${shown ? 'Players can see this — click to hide' : 'Hidden from players — click to reveal'}">${
              shown ? '👁 Shown' : '🚫 Hidden'
            }</button>
          <button class="btn btn--ghost btn--sm" data-en-rename data-map="${m.id}" data-en="${en.id}" title="Rename">✎</button>
          <button class="btn btn--ghost btn--sm" data-en-del data-map="${m.id}" data-en="${en.id}" title="Remove">✕</button>
        </div>`
      })
      .join('')
    host.innerHTML = `<div class="enemies-head">
        <span class="enemies-title"><span class="rune">☠</span> Enemies</span>
        <button class="btn btn--sm" data-add-enemy-card data-map="${m.id}">＋ Add enemy</button>
      </div>
      ${chips || `<p class="muted enemies-empty">None yet. Add one, then drag it into place on the map.</p>`}`
  }
}

function paintDM(s: StateView) {
  $('#game-name')!.textContent = s.game_name
  // Players
  const players = s.players
    .filter((p) => !p.is_dm)
    .map((p) => {
      const status = p.joined
        ? `<span class="badge badge--ok">joined</span>`
        : `<span class="badge">code: <strong>${esc(p.join_code ?? '')}</strong></span>`
      const brief = p.stats ? `HP ${p.stats.hp}/${p.stats.hp_max} · AC ${p.stats.ac}` : 'No stats yet'
      return `<div class="row"><span class="row-name">${esc(p.name)}<small class="muted row-stats">${brief}</small></span>
        <span class="row-actions">${status}<button class="btn btn--sm" data-stats="${p.id}">Stats</button><button class="btn btn--ghost btn--sm regen-code"
          data-regen="${p.id}" data-name="${esc(p.name)}" title="Reissue this player's join code">↻</button></span></div>`
    })
    .join('')
  $('#players')!.innerHTML = players || `<p class="muted">No players yet. Add one and share the code.</p>`

  // Maps with fog + ACL controls. Rebuilding the map canvases on every 2s poll
  // would reload every image and flicker, so only re-render when something the
  // cards depend on actually changed.
  const playerList = s.players.filter((p) => !p.is_dm)
  const mapsEl = $('#maps')!
  const sig = JSON.stringify({ m: mapStructSig(s.maps), p: playerList.map((p) => [p.id, p.name]) })
  if (mapsEl.dataset.sig !== sig) {
    mapsEl.dataset.sig = sig
    mapsEl.innerHTML =
      s.maps
        .map((m) => {
          const checks = playerList
            .map(
              (p) => `<label class="tick"><input type="checkbox" data-map="${m.id}" data-user="${p.id}"
              ${m.visible_to?.includes(p.id) ? 'checked' : ''} ${m.revealed_all ? 'disabled' : ''}/>${esc(p.name)}</label>`,
            )
            .join('')
          const fogBadge = m.fog ? `<span class="badge badge--dm">partly hidden</span>` : ''
          return `<div class="map-card">
          <div class="map-canvas-holder" data-holder="${m.id}"></div>
          <div class="map-body">
            <div class="row"><strong>${esc(m.name)}</strong>
              <button class="btn btn--ghost btn--sm" data-del-map="${m.id}">Delete</button></div>
            <div class="row row--tools">
              <button class="btn btn--sm" data-board="${m.id}" type="button">📽 Show on board</button>
              <button class="btn btn--sm" data-fog="${m.id}">✏ Reveal areas</button>
              <button class="btn btn--sm" data-fs="${m.id}">⛶ Positions &amp; tokens</button>${fogBadge}</div>
            <label class="tick tick--strong"><input type="checkbox" data-reveal="${m.id}" ${m.revealed_all ? 'checked' : ''}/>Reveal to everyone</label>
            <div class="ticks-row">${checks}</div>
            <div class="enemies-admin" data-enemies="${m.id}"></div>
          </div>
        </div>`
        })
        .join('') || `<p class="muted">No maps yet. Upload one above.</p>`

    // Inject the fogged preview canvases (DM sees hidden area shaded, not gone)
    // and a read-only token overlay above each.
    s.maps.forEach((m) => {
      const holder = mapsEl.querySelector<HTMLElement>(`[data-holder="${m.id}"]`)
      if (holder) {
        holder.appendChild(makeMapCanvas(m, true))
        attachThumbOverlay(holder, m.id)
      }
    })

    // Wire fog editor, ACL controls, and delete (elements are fresh).
    mapsEl.querySelectorAll<HTMLElement>('[data-fog]').forEach((b) =>
      b.addEventListener('click', () => {
        const map = s.maps.find((x) => x.id === Number(b.dataset.fog))
        if (map) openFogEditor(map)
      }),
    )
    mapsEl.querySelectorAll<HTMLElement>('[data-board]').forEach((b) =>
      b.addEventListener('click', () => {
        setBoardMap(Number(b.dataset.board))
        paintBoardControls()
      }),
    )
    mapsEl.querySelectorAll<HTMLElement>('[data-fs]').forEach((b) =>
      b.addEventListener('click', () => {
        const map = s.maps.find((x) => x.id === Number(b.dataset.fs))
        if (map) openMapFullscreen(map, true)
      }),
    )
    mapsEl.querySelectorAll<HTMLInputElement>('input[data-reveal]').forEach((cb) =>
      cb.addEventListener('change', () => saveAcl(cb.dataset.reveal!)),
    )
    mapsEl.querySelectorAll<HTMLInputElement>('input[data-map]').forEach((cb) =>
      cb.addEventListener('change', () => saveAcl(cb.dataset.map!)),
    )
    mapsEl.querySelectorAll<HTMLElement>('[data-del-map]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm('Delete this map?')) return
        await api.deleteMap(Number(b.dataset.delMap))
        refresh()
      }),
    )
  }

  paintThumbTokens(s.maps)
  paintEnemyAdmin(s)
  paintBoardControls()
  paintCalls(s)
  refreshToolkit()
  syncActiveLightbox(s)
  applyScene(s.scene)
  markActiveScene(s.scene)
  paintSceneBadge(s.scene)
  $('#party-bags')!.innerHTML = partyBagsHtml(s)
  paintCoffers(s)
  paintQuotes(s)
  paintContacts(s)
  $('#log')!.innerHTML = logHtml(s)
}

async function saveAcl(mapId: string) {
  const id = Number(mapId)
  const reveal = $(`#maps input[data-reveal="${id}"]`) as HTMLInputElement
  const revealed_all = reveal.checked
  const visible_to = Array.from(
    document.querySelectorAll<HTMLInputElement>(`#maps input[data-map="${id}"]:checked`),
  ).map((cb) => Number(cb.dataset.user))
  try {
    await api.setMapAcl(id, visible_to, revealed_all)
    refresh()
  } catch (e) {
    toast(e instanceof Error ? e.message : 'could not update', 'err')
  }
}

// --- Player view ----------------------------------------------------------

function renderPlay() {
  app.innerHTML = `
    <div class="wrap">
      <header class="topbar">
        <div>${d20Sigil('crest')}<h1 class="title" id="game-name">Campaign</h1><span class="badge" id="me-name"></span></div>
        <div class="topbar-actions"><span class="scene-badge" id="scene-badge" hidden></span>${wifiIndicatorHtml()}<button class="btn btn--ghost" id="leave">Leave</button></div>
      </header>
      <div class="console">
        <aside class="rail">
          <section class="card">
            <h2><span class="rune">🛡</span> My Character</h2>
            <div id="my-stats"></div>
            <button class="btn btn--sm bag-new" id="edit-stats" type="button">Edit stats</button>
          </section>
          ${diceWidgetHtml()}
          <section class="card">
            <h2><span class="rune">🎒</span> Bags of Holding</h2>
            <div id="bags"></div>
            <button class="btn btn--sm bag-new" id="new-bag" type="button">＋ New bag of holding</button>
          </section>
        </aside>
        <main class="main">
          <section class="card">
            <h2><span class="rune">🗺</span> Maps</h2>
            <div id="maps" class="maps"></div>
          </section>
          <section class="card">
            <h2><span class="rune">⚔</span> Party Bags</h2>
            <div id="party-bags"></div>
          </section>
          ${coffersCardHtml()}
          <div class="grid grid--2">
            ${quotesWidgetHtml()}
            ${contactsWidgetHtml()}
          </div>
          <section class="card">
            <h2><span class="rune">📜</span> Chronicle</h2>
            <div id="log"></div>
          </section>
        </main>
      </div>
    </div>
    <div id="lightbox" class="lightbox" hidden></div>`

  wireDice(app)
  wireQuotes(app)
  wireContacts(app)
  wireCoffers(app)
  wireLightbox()
  mountWifiIndicator()
  on('#leave', 'click', () => {
    setToken(null)
    go('')
  })
  on('#edit-stats', 'click', () => lastState && openStatsEditor(lastState.me.id))
  on('#new-bag', 'click', async () => {
    const name = prompt('Name your new bag of holding:', 'Bag of Holding')
    if (name === null) return
    try {
      await api.createBag(name.trim() || 'Bag of Holding')
      refresh()
      toast('New bag added to your kit.')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not add bag', 'err')
    }
  })

  startPolling(paintPlay)
}

function paintPlay(s: StateView) {
  $('#game-name')!.textContent = s.game_name
  $('#me-name')!.textContent = s.me.name
  const mine = s.players.find((p) => p.id === s.me.id)?.stats
  $('#my-stats')!.innerHTML = `<p class="muted hero-class">${esc(classLine(mine))}</p>${statBlockHtml(mine)}`

  // Fogged map thumbnails. Guard against needless rebuilds (which reload images)
  // by only re-rendering when the maps actually change.
  const mapsEl = $('#maps')!
  const sig = mapStructSig(s.maps)
  if (mapsEl.dataset.sig !== sig) {
    mapsEl.dataset.sig = sig
    if (!s.maps.length) {
      mapsEl.innerHTML = `<p class="muted">The DM hasn't revealed any maps yet.</p>`
    } else {
      mapsEl.innerHTML = ''
      s.maps.forEach((m) => {
        const fig = document.createElement('figure')
        fig.className = 'map-thumb'
        // Wrap the canvas so the token overlay covers only the image, not caption.
        const host = document.createElement('div')
        host.appendChild(makeMapCanvas(m, false))
        attachThumbOverlay(host, m.id)
        fig.appendChild(host)
        const cap = document.createElement('figcaption')
        cap.textContent = m.name
        fig.appendChild(cap)
        const fsBtn = document.createElement('button')
        fsBtn.className = 'map-fs'
        fsBtn.title = 'Full screen'
        fsBtn.textContent = '⛶'
        fsBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          openMapFullscreen(m, false)
        })
        fig.appendChild(fsBtn)
        fig.addEventListener('click', () => openLightbox(m, false))
        mapsEl.appendChild(fig)
      })
    }
  }

  paintThumbTokens(s.maps)
  syncActiveLightbox(s)
  applyScene(s.scene)
  paintSceneBadge(s.scene)
  $('#party-bags')!.innerHTML = partyBagsHtml(s)
  paintCoffers(s)
  paintQuotes(s)
  paintContacts(s)
  paintMyBags(s)

  $('#log')!.innerHTML = logHtml(s)
}

// --- character stats ------------------------------------------------------

function classLine(st: Stats | undefined): string {
  if (!st) return ''
  return [st.level ? `Level ${st.level}` : '', st.class].filter(Boolean).join(' ')
}

function statBlockHtml(st: Stats | undefined): string {
  if (!st) return '<p class="muted hero-empty">No stats yet</p>'
  const pct = st.hp_max ? Math.min(100, Math.round((st.hp / st.hp_max) * 100)) : 0
  const tone = pct <= 25 ? 'bad' : pct <= 50 ? 'warn' : 'ok'
  return `<div class="hero-vitals">
      <div class="hp"><span class="hp-num">HP <b>${st.hp}</b> / ${st.hp_max}</span>
        <div class="hp-bar hp-bar--${tone}"><span style="width:${pct}%"></span></div></div>
      <div class="ac"><small>AC</small><b>${st.ac}</b></div>
    </div>
    <div class="abilities">${st.abilities
      .map(
        (v, i) =>
          `<div title="${ABILITIES[i]}"><small>${ABILITY_SHORT[i]}</small><b>${signed(abilityMod(v))}</b><span>${v}</span></div>`,
      )
      .join('')}</div>`
}

function openStatsEditor(userId: number) {
  const p = lastState?.players.find((x) => x.id === userId)
  if (!p) return
  const st = p.stats ?? { class: '', level: 1, hp: 10, hp_max: 10, ac: 10, abilities: [10, 10, 10, 10, 10, 10] }
  const num = (name: string, label: string, value: number, min: number, max: number) =>
    `<label>${label}<input name="${name}" type="number" min="${min}" max="${max}" value="${value}" required /></label>`
  const overlay = document.createElement('div')
  overlay.className = 'modal'
  overlay.innerHTML = `
    <form class="modal-panel">
      <div class="modal-head"><strong>${esc(p.name)}</strong>
        <button class="btn btn--ghost btn--sm" type="button" data-close aria-label="Close">✕</button></div>
      <div class="stat-grid">${num('hp', 'HP now', st.hp, 0, 9999)}${num('hp_max', 'HP max', st.hp_max, 0, 9999)}${num('ac', 'AC', st.ac, 0, 99)}</div>
      <div class="stat-grid">${ABILITIES.map((a, i) => num(`a${i}`, ABILITY_SHORT[i], st.abilities[i], 1, 30).replace('<label', `<label title="${a}"`)).join('')}</div>
      <p class="muted tool-note">Enter the full scores (like 14). Modifiers are worked out for you.</p>
      <div class="stat-grid stat-grid--class">${num('level', 'Level', st.level, 0, 20)}
        <label>Class<input name="class" maxlength="60" value="${esc(st.class)}" placeholder="Elf Ranger" /></label></div>
      <div class="modal-foot"><button class="btn btn--gold btn--sm" type="submit">Save</button></div>
    </form>`
  document.body.appendChild(overlay)
  const form = overlay.querySelector('form')!
  const close = () => overlay.remove()
  overlay.querySelector('[data-close]')!.addEventListener('click', close)
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close()
  })
  fld(form, 'hp').select()
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const n = (name: string) => Math.floor(Number(fld(form, name).value))
    try {
      await api.setStats(userId, {
        class: fld(form, 'class').value,
        level: n('level'),
        hp: n('hp'),
        hp_max: n('hp_max'),
        ac: n('ac'),
        abilities: ABILITIES.map((_, i) => n(`a${i}`)),
      })
      close()
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not save', 'err')
    }
  })
}

// --- roll calls: the DM composes and queues pop-ups -----------------------

let refreshToolkit: () => void = () => {}

const CALL_TABS = [
  ['save', 'Saving throw', 'Something is happening to them. Which part of them resists it?'],
  ['skill', 'Skill check', 'They are trying something a skill covers.'],
  ['ability', 'Ability check', 'They are trying something no skill covers.'],
  ['message', 'Message', 'Any text, such as “Roll initiative!” or “Take a short rest”.'],
] as const

function callCardHtml(): string {
  return `
    <section class="card" id="calls">
      <h2><span class="rune">📣</span> Call for a Roll</h2>
      <label>What’s happening?<input id="call-q" autocomplete="off" placeholder="e.g. sneak past the guard, dodge a fireball" /></label>
      <div class="pick-row" id="call-tabs">${CALL_TABS.map(
        ([id, label]) => `<button class="pick" type="button" data-kind="${id}">${label}</button>`,
      ).join('')}</div>
      <p class="muted tool-note" id="call-help"></p>
      <div class="roll-options" id="call-options"></div>
      <form id="call-form" class="call-form">
        <label>Shown to players<input name="title" maxlength="100" required placeholder="Pick a roll above, or type your own" /></label>
        <label>Extra detail (optional)<input name="note" maxlength="200" placeholder="e.g. The floor is icy: roll with disadvantage" /></label>
        <div class="call-line">
          <label>DC (only you see it)<input name="dc" type="number" min="1" max="40" placeholder="–" /></label>
          <div class="pick-row">${DIFFICULTIES.map(
            (x) => `<button class="pick" type="button" data-dc="${x.dc}">${x.label} ${x.dc}</button>`,
          ).join('')}</div>
        </div>
        <div><span class="field-label">Who rolls?</span><div class="pick-row" id="call-who"></div></div>
        <div class="board-actions">
          <button class="btn btn--gold" type="submit" data-live>Show now</button>
          <button class="btn" type="submit">Add to queue</button>
        </div>
      </form>
      <div id="call-queue"></div>
    </section>`
}

function wireCalls() {
  const form = $('#call-form') as HTMLFormElement
  const query = $('#call-q') as HTMLInputElement
  const optionsEl = $('#call-options')!
  let kind: (typeof CALL_TABS)[number][0] = 'save'
  let options: RollOption[] = []
  let chosen: RollOption | null = null

  const draw = () => {
    const text = query.value.trim()
    options = text ? suggestRolls(text) : ROLLS.filter((r) => r.kind === kind)
    document.querySelectorAll<HTMLElement>('#call-tabs [data-kind]').forEach((b) =>
      b.classList.toggle('is-on', !text && b.dataset.kind === kind),
    )
    $('#call-help')!.textContent = !text
      ? CALL_TABS.find(([id]) => id === kind)![2]
      : options.length
        ? 'Best matches first:'
        : 'No match. Try another word, or pick a type above.'
    optionsEl.innerHTML = options
      .map(
        (r, i) => `<button class="roll-option${r === chosen ? ' is-on' : ''}" type="button" data-i="${i}">
          <strong>${r.name}</strong>${r.kind === 'skill' ? ` <small>${ABILITIES[r.ability]}</small>` : ''}<span>${r.when}</span></button>`,
      )
      .join('')
  }
  query.addEventListener('input', draw)
  on('#call-tabs', 'click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-kind]')
    if (!b) return
    kind = b.dataset.kind as typeof kind
    query.value = ''
    if (kind === 'message') {
      chosen = null
      fld(form, 'title').value = ''
      fld(form, 'title').focus()
    }
    draw()
  })
  optionsEl.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]')
    if (!b) return
    chosen = options[Number(b.dataset.i)]
    fld(form, 'title').value = rollTitle(chosen)
    draw()
  })
  form.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.pick')
    if (!b) return
    if (b.dataset.dc) fld(form, 'dc').value = b.dataset.dc
    else if (b.dataset.who === 'all') {
      form.querySelectorAll('[data-who]').forEach((x) => x.classList.toggle('is-on', x === b))
    } else {
      b.classList.toggle('is-on')
      const any = form.querySelector('[data-who].is-on:not([data-who="all"])')
      form.querySelector('[data-who="all"]')!.classList.toggle('is-on', !any)
    }
  })
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const live = !!(e as SubmitEvent).submitter?.hasAttribute('data-live')
    const dc = Number(fld(form, 'dc').value)
    const targets = Array.from(
      form.querySelectorAll<HTMLElement>('[data-who].is-on:not([data-who="all"])'),
    ).map((x) => Number(x.dataset.who))
    try {
      await api.addPrompt({
        title: fld(form, 'title').value,
        note: fld(form, 'note').value,
        ability: chosen?.ability,
        dc: dc || undefined,
        targets,
        live,
      })
      form.reset()
      form.querySelectorAll<HTMLElement>('[data-who]').forEach((x) =>
        x.classList.toggle('is-on', x.dataset.who === 'all'),
      )
      query.value = ''
      chosen = null
      draw()
      refresh()
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not add that', 'err')
    }
  })
  on('#call-queue', 'click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')
    if (!b) return
    const id = Number(b.dataset.id)
    const next = lastState?.prompts.find((p) => !p.live)
    try {
      if (b.dataset.act === 'show') await api.showPrompt(id)
      else await api.deletePrompt(id)
      if (b.dataset.act === 'next' && next) await api.showPrompt(next.id)
    } catch (err) {
      toast(err instanceof Error ? err.message : 'could not update', 'err')
    }
    refresh()
  })
  draw()
}

function paintCalls(s: StateView) {
  const players = s.players.filter((p) => !p.is_dm)
  // Rebuild the "who" buttons only when the roster changes, to keep the selection.
  const who = $('#call-who')!
  const sig = JSON.stringify(players.map((p) => [p.id, p.name]))
  if (who.dataset.sig !== sig) {
    who.dataset.sig = sig
    who.innerHTML =
      `<button class="pick is-on" type="button" data-who="all">Everyone</button>` +
      players.map((p) => `<button class="pick" type="button" data-who="${p.id}">${esc(p.name)}</button>`).join('')
  }
  const queued = s.prompts.filter((p) => !p.live)
  const row = (p: Prompt) => {
    const names = p.targets.length ? p.targets.map(nameOf).join(', ') : 'Everyone'
    const act = (a: string, label: string, gold = false) =>
      `<button class="btn btn--sm${gold ? ' btn--gold' : ''}" type="button" data-act="${a}" data-id="${p.id}">${label}</button>`
    return `<div class="call-row${p.live ? ' is-live' : ''}">
        <span><strong>${esc(p.title)}</strong><small class="muted">${p.live ? 'On screen · ' : ''}${esc(names)}${p.dc ? ` · DC ${p.dc}` : ''}</small></span>
        <span class="row-actions">${
          p.live
            ? (queued.length ? act('next', 'Done, show next', true) : '') + act('done', 'Done')
            : act('show', 'Show') + act('remove', '✕')
        }</span></div>`
  }
  const live = s.prompts.find((p) => p.live)
  $('#call-queue')!.innerHTML = s.prompts.length
    ? `<h3 class="queue-head">Queue</h3>${live ? row(live) : ''}${queued.map(row).join('')}`
    : ''
}

// --- projector board: DM side ---------------------------------------------
// The board is this same app opened at `#board` in a second window, which the DM
// puts on the projector. Both windows share the DM's session.

let boardWin: Window | null = null
const BOARD_FULLSCREEN_MSG = 'dnd-board-fullscreen'

function boardCardHtml(): string {
  return `
    <section class="card">
      <h2><span class="rune">📽</span> Game Board</h2>
      <p class="muted board-status" id="board-status"></p>
      <div class="board-actions">
        <button class="btn btn--gold" id="board-open" type="button">Open board window</button>
        <button class="btn" id="spectate-open" type="button">Open spectate window</button>
        <button class="btn" id="board-fs" type="button">⛶ Full screen it</button>
        <button class="btn" id="board-party" type="button">Show party on board</button>
        <button class="btn" id="board-hide" type="button">Title screen</button>
      </div>
      <div class="table-tools">
        <span class="field-label">Spectate window</span>
        <label>Map size<input id="map-size" type="range" min="25" max="100" /></label>
        <label>Card size<input id="card-size" type="range" min="60" max="220" /></label>
        <button class="btn btn--sm" id="seats-reset" type="button">Reset layout</button>
      </div>
    </section>`
}

/// Open (or re-focus) the board window, then try to put it on the other screen.
/// Opening comes first: waiting on the screen permission could outlive the
/// click and get the popup blocked.
async function openBoardWindow(route: 'board' | 'spectate') {
  const win = window.open(`${location.pathname}#${route}`, `dnd-${route}`, 'popup,width=1280,height=720')
  if (!win) {
    toast('The browser blocked the board window. Allow pop-ups for this site.', 'err')
    return
  }
  boardWin = win
  win.focus()
  type Scr = { availLeft: number; availTop: number; availWidth: number; availHeight: number }
  const w = window as Window & {
    getScreenDetails?: () => Promise<{ screens: Scr[]; currentScreen: Scr }>
  }
  if (!w.getScreenDetails || !(screen as Screen & { isExtended?: boolean }).isExtended) return
  try {
    const d = await w.getScreenDetails()
    const other = d.screens.find((x) => x !== d.currentScreen)
    if (!other) return
    win.moveTo(other.availLeft, other.availTop)
    win.resizeTo(other.availWidth, other.availHeight)
  } catch {
    // Permission declined: the DM drags the window across by hand.
  }
}

/// Full-screen the board from the DM's window. Browsers only allow it on a click
/// in the target window, unless the click is delegated (Chromium). Elsewhere the
/// board's own button does the job.
function fullscreenBoard() {
  if (!boardWin || boardWin.closed) {
    toast('Open the board or spectate window first.', 'err')
    return
  }
  boardWin.postMessage(BOARD_FULLSCREEN_MSG, {
    targetOrigin: location.origin,
    delegate: 'fullscreen',
  } as WindowPostMessageOptions)
  boardWin.focus()
}

function wireBoardControls() {
  const size = (sel: string, key: 'mapSize' | 'cardSize') =>
    on(sel, 'input', (e) => updateLayout((l) => (l[key] = Number((e.target as HTMLInputElement).value))))
  size('#map-size', 'mapSize')
  size('#card-size', 'cardSize')
  on('#seats-reset', 'click', () => {
    localStorage.removeItem(layoutKey())
    paintBoardControls()
  })
  on('#board-open', 'click', () => void openBoardWindow('board'))
  on('#spectate-open', 'click', () => void openBoardWindow('spectate'))
  on('#board-party', 'click', () => {
    setBoardParty(!boardShowsParty())
    paintBoardControls()
  })
  on('#board-fs', 'click', fullscreenBoard)
  on('#board-hide', 'click', () => {
    setBoardMap(null)
    paintBoardControls()
  })
}

/// Reflect which map is on the board in the board card and on each map card.
function paintBoardControls() {
  const status = $('#board-status')
  if (!status || !lastState) return
  const layout = readLayout()
  ;($('#map-size') as HTMLInputElement).value = String(layout.mapSize)
  ;($('#card-size') as HTMLInputElement).value = String(layout.cardSize)
  const party = boardShowsParty()
  const m = lastState.maps.find((x) => x.id === getBoardMap())
  status.textContent = party
    ? `The board is showing the party. The spectate window ${m ? `still shows “${m.name}”` : 'has no map yet'}.`
    : m
    ? `Showing “${m.name}” on the board and spectate windows. Fog and hidden enemies stay hidden.`
    : 'Showing the title screen. Choose “Show on board” on a map below.'
  ;($('#board-hide') as HTMLButtonElement).disabled = !m && !party
  $('#board-party')!.classList.toggle('btn--gold', party)
  $('#board-party')!.textContent = party ? 'Back to the map' : 'Show party on board'
  document.querySelectorAll<HTMLElement>('#maps [data-board]').forEach((b) => {
    const live = Number(b.dataset.board) === m?.id
    b.classList.toggle('btn--gold', live)
    b.textContent = live ? '📽 On the board' : '📽 Show on board'
  })
}

// --- projector board: the board itself ------------------------------------

const isBoard = () => document.body.classList.contains('is-board')

// The DM's window hands each fresh state to the board, so a move shows up at
// once. The board still polls for itself in case the DM's window is closed.
const boardChannel = 'BroadcastChannel' in window ? new BroadcastChannel('dnd-board') : null

/// What the table may see. The board runs on the DM's session, so the server
/// doesn't filter for it: drop hidden enemies, and drop the DM role so fog is
/// treated as it is for players.
function tableView(s: StateView): StateView {
  return {
    ...s,
    me: { ...s.me, id: 0, is_dm: false },
    maps: s.maps.map((m) => ({ ...m, enemies: m.enemies.filter((e) => !e.hidden) })),
    prompts: s.prompts.filter((p) => p.live).map((p) => ({ ...p, dc: undefined })),
  }
}

interface ShownMap {
  id: number
  img: HTMLImageElement
  ready: boolean
  fogSig: string | null
}
let shownMap: ShownMap | null = null
/// `#spectate` is the table display: the map with the party seated around it.
/// `#board` shows only what the DM picks.
let spectating = false

/// Every player's character, sized for a shared screen.
function partyHtml(s: StateView): string {
  const players = s.players.filter((p) => !p.is_dm)
  if (!players.length) return '<p class="muted">The party hasn’t gathered yet.</p>'
  return players
    .map(
      (p) => `<article class="hero-card" style="--pin:${pinColor(p.id)}">
        <header><span class="hero-disc">${esc(tokenInitial(p.name))}</span>
          <div><h2>${esc(p.name)}</h2><p>${esc(classLine(p.stats)) || '&nbsp;'}</p></div></header>
        ${statBlockHtml(p.stats)}
      </article>`,
    )
    .join('')
}

/// The live roll call, over whatever the screen is showing.
function paintCall(s: StateView | null) {
  const el = $('#board-call')!
  // On the table display each player gets the call at their own seat instead.
  const seated = spectating && !!s?.players.some((x) => !x.is_dm)
  const p = seated ? undefined : s?.prompts.find((x) => x.live)
  el.hidden = !p
  if (!s || !p) {
    el.innerHTML = ''
    el.dataset.sig = ''
    return
  }
  const who = s.players.filter((x) => !x.is_dm && (!p.targets.length || p.targets.includes(x.id)))
  const { ability } = p
  // Rebuild only on change, so the entrance animation plays once.
  const sig = JSON.stringify([p, who.map((x) => [x.name, x.stats?.abilities])])
  if (el.dataset.sig === sig) return
  el.dataset.sig = sig
  el.innerHTML = `<div class="call-pop" role="alert">
      ${d20Sigil('crest')}
      <p class="call-who">${p.targets.length ? esc(who.map((x) => x.name).join(', ')) : 'Everyone'}</p>
      <h1>${esc(p.title)}</h1>
      ${p.note ? `<p class="call-note">${esc(p.note)}</p>` : ''}
      ${
        ability === undefined
          ? ''
          : `<div class="call-mods">${who
              .map(
                (x) =>
                  `<span style="--pin:${pinColor(x.id)}">${esc(x.name)} <b>${
                    x.stats ? signed(abilityMod(x.stats.abilities[ability])) : 'd20'
                  }</b></span>`,
              )
              .join('')}</div>
             <p class="call-hint">Roll a d20 + your ${ABILITIES[ability]} modifier, plus proficiency if you have it</p>`
      }
    </div>`
}

// --- table display: movable, rotatable player cards -----------------------
// For a projector pointing down at the table. Each card is dragged to where its
// player sits and turned to face them. The layout is kept in this browser.

interface Seat {
  /** Centre of the card, as a fraction of the window. */
  x: number
  y: number
  /** Degrees clockwise; 0 reads correctly from the bottom edge. */
  rot: number
}
interface TableLayout {
  seats: Record<number, Seat>
  mapSize: number
  cardSize: number
}
const freshLayout = (): TableLayout => ({ seats: {}, mapSize: 60, cardSize: 100 })
let seatDragging = false

// The DM's window sets the sizes and the table window sets the seats, so always
// read the stored layout rather than keeping a copy that could overwrite the other's.
const TABLE_KEY = 'dnd_table:'
const layoutKey = () => TABLE_KEY + (lastState?.game_name ?? '')
function readLayout(): TableLayout {
  try {
    return { ...freshLayout(), ...(JSON.parse(localStorage.getItem(layoutKey()) ?? '{}') as Partial<TableLayout>) }
  } catch {
    return freshLayout()
  }
}
function updateLayout(change: (l: TableLayout) => void) {
  const l = readLayout()
  change(l)
  localStorage.setItem(layoutKey(), JSON.stringify(l))
}

type Edge = 'bottom' | 'top' | 'left' | 'right'
/// Turn that makes a card readable to someone sitting at each edge.
const FACING: Record<Edge, number> = { bottom: 0, left: 90, top: 180, right: 270 }

function nearestEdge(x: number, y: number): Edge {
  const gaps: [Edge, number][] = [
    ['bottom', innerHeight - y],
    ['top', y],
    ['left', x],
    ['right', innerWidth - x],
  ]
  return gaps.reduce((a, b) => (b[1] < a[1] ? b : a))[0]
}

/// Starting seats: spread the party over the two long sides, then the ends.
function defaultSeat(index: number, total: number): Seat {
  const sides: Edge[] = ['bottom', 'top', 'bottom', 'top', 'left', 'right']
  const sideOf = (i: number) => sides[i % sides.length]
  const side = sideOf(index)
  const peers = Array.from({ length: total }, (_, i) => i).filter((i) => sideOf(i) === side)
  const along = (peers.indexOf(index) + 1) / (peers.length + 1)
  const rot = FACING[side]
  if (side === 'bottom') return { x: along, y: 1, rot }
  if (side === 'top') return { x: along, y: 0, rot }
  return { x: side === 'left' ? 0 : 1, y: along, rot }
}

/// Put a card at its seat, kept fully on screen whichever way it's turned.
function placeSeat(el: HTMLElement, seat: Seat) {
  const a = (seat.rot * Math.PI) / 180
  const w = el.offsetWidth
  const h = el.offsetHeight
  const halfW = (Math.abs(Math.cos(a)) * w + Math.abs(Math.sin(a)) * h) / 2 + 8
  const halfH = (Math.abs(Math.sin(a)) * w + Math.abs(Math.cos(a)) * h) / 2 + 8
  const hold = (v: number, half: number, size: number) => Math.max(half, Math.min(size - half, v))
  el.style.left = `${hold(seat.x * innerWidth, halfW, innerWidth)}px`
  el.style.top = `${hold(seat.y * innerHeight, halfH, innerHeight)}px`
  el.style.transform = `translate(-50%, -50%) rotate(${seat.rot}deg)`
}

function seatHtml(p: PlayerView, call: Prompt | undefined): string {
  const mod =
    call?.ability === undefined
      ? ''
      : `<p>d20 ${p.stats ? `<b>${signed(abilityMod(p.stats.abilities[call.ability]))}</b>` : `+ ${ABILITIES[call.ability]}`} <small>+ proficiency if you have it</small></p>`
  return `<button class="seat-turn" type="button" title="Drag to rotate, click for a quarter turn" aria-label="Rotate ${esc(p.name)}">⟳</button>
    ${call ? `<div class="seat-call" role="alert"><h3>${esc(call.title)}</h3>${call.note ? `<p>${esc(call.note)}</p>` : ''}${mod}</div>` : ''}
    <header><span class="hero-disc">${esc(tokenInitial(p.name))}</span>
      <div><h2>${esc(p.name)}</h2><p>${esc(classLine(p.stats))}</p></div></header>
    ${statBlockHtml(p.stats)}`
}

function paintSeats(s: StateView | null) {
  const host = $('#seats')!
  host.hidden = !spectating || !s
  if (host.hidden || !s || seatDragging) return
  const layout = readLayout()
  $('#board')!.style.setProperty('--map-scale', String(layout.mapSize / 100))
  host.style.setProperty('--card-scale', String(layout.cardSize / 100))

  const players = s.players.filter((p) => !p.is_dm)
  const live = s.prompts.find((p) => p.live)
  host.querySelectorAll<HTMLElement>('.seat').forEach((el) => {
    if (!players.some((p) => String(p.id) === el.dataset.seat)) el.remove()
  })
  players.forEach((p, i) => {
    let el = host.querySelector<HTMLElement>(`.seat[data-seat="${p.id}"]`)
    if (!el) {
      el = document.createElement('article')
      el.className = 'hero-card seat'
      el.dataset.seat = String(p.id)
      el.style.setProperty('--pin', pinColor(p.id))
      host.appendChild(el)
      wireSeat(el, p.id)
    }
    const call = live && (!live.targets.length || live.targets.includes(p.id)) ? live : undefined
    el.classList.toggle('is-called', !!call)
    const html = seatHtml(p, call)
    if (el.dataset.html !== html) {
      el.dataset.html = html
      el.innerHTML = html
    }
    placeSeat(el, layout.seats[p.id] ?? defaultSeat(i, players.length))
  })
}

/// Drag a card to move it, or its ⟳ handle to turn it. Moving a card to another
/// edge turns it to face the person sitting there.
function wireSeat(el: HTMLElement, id: number) {
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0) return
    down.preventDefault()
    const turning = !!(down.target as HTMLElement).closest('.seat-turn')
    const cx = parseFloat(el.style.left)
    const cy = parseFloat(el.style.top)
    const seat: Seat = {
      x: cx / innerWidth,
      y: cy / innerHeight,
      rot: Number(/rotate\((-?[\d.]+)deg/.exec(el.style.transform)?.[1] ?? 0),
    }
    let edge = nearestEdge(cx, cy)
    let moved = false
    seatDragging = true
    el.setPointerCapture(down.pointerId)
    el.classList.add('is-held')

    const move = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return
      moved = true
      if (turning) {
        // The handle sits at the top of the card, so point the top at the mouse.
        const angle = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI + 90
        seat.rot = (Math.round(angle / 15) * 15 + 360) % 360
      } else {
        const x = cx + e.clientX - down.clientX
        const y = cy + e.clientY - down.clientY
        seat.x = Math.max(0, Math.min(1, x / innerWidth))
        seat.y = Math.max(0, Math.min(1, y / innerHeight))
        const now = nearestEdge(x, y)
        if (now !== edge) seat.rot = FACING[now]
        edge = now
      }
      placeSeat(el, seat)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      el.classList.remove('is-held')
      seatDragging = false
      if (turning && !moved) seat.rot = (seat.rot + 90) % 360
      if (turning || moved) {
        updateLayout((l) => (l.seats[id] = seat))
      }
      paintSeats(lastState)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  })
}

window.addEventListener('resize', () => {
  if (isBoard() && spectating) paintSeats(lastState)
})

function renderBoard(spectate: boolean) {
  stopPolling()
  spectating = spectate
  seatDragging = false
  shownMap = null
  app.innerHTML = `
    <div class="board${spectate ? ' board--table' : ''}" id="board">
      <div class="board-title" id="board-title">
        ${d20Sigil('emblem')}
        <h1 class="title" id="board-name">The Adventurer's Table</h1>
      </div>
      <div class="board-stage" id="board-stage" hidden>
        <canvas id="board-canvas"></canvas>
        <svg class="token-lines" id="board-lines" viewBox="0 0 100 100" preserveAspectRatio="none"></svg>
        <div class="token-layer" id="board-tokens"></div>
      </div>
      <div class="party-view" id="board-party-view" hidden></div>
      <div class="board-call" id="board-call" hidden></div>
      <div class="seats" id="seats" hidden></div>
      ${spectate ? '' : '<button class="btn btn--gold board-fs" id="board-fs-self" type="button">⛶ Full screen (F)</button>'}
    </div>`
  on('#board-fs-self', 'click', () => toggleFullscreen(document.documentElement))
  on('#board', 'dblclick', (e) => {
    if (!(e.target as HTMLElement).closest('button, .seat')) toggleFullscreen(document.documentElement)
  })
  on('#board', 'pointermove', wakeBoardControls)
  wakeBoardControls()
  void keepScreenAwake()
  startPolling(paintBoard)
}

/// Draw the board. `null` means no game is running (or the session ended).
function paintBoard(s: StateView | null) {
  const stage = $('#board-stage')
  const title = $('#board-title')
  if (!stage || !title) return
  const view = s && tableView(s)
  lastState = view // the token renderer reads names and the viewer's role here
  applyScene(view?.scene ?? '')
  $('#board-name')!.textContent = view?.game_name ?? "The Adventurer's Table"

  paintCall(view)
  paintSeats(view)
  const party = $('#board-party-view')!
  const showParty = !!view && !spectating && boardShowsParty()
  party.hidden = !showParty
  if (showParty) party.innerHTML = partyHtml(view)

  const m = showParty ? undefined : view?.maps.find((x) => x.id === getBoardMap())
  if (m && shownMap?.id !== m.id) {
    const next: ShownMap = { id: m.id, img: new Image(), ready: false, fogSig: null }
    shownMap = next
    next.img.onload = () => {
      if (shownMap !== next) return // the DM has moved on to another map
      next.ready = true
      paintBoard(lastState)
    }
    loadMapImage(next.img, m)
  }
  if (!m) shownMap = null

  const ready = !!m && !!shownMap?.ready
  stage.hidden = !ready
  title.hidden = ready || showParty
  if (!m || !shownMap || !ready) return

  // Redraw the picture only when the map or its fog changed.
  const fogSig = JSON.stringify(m.fog ?? null)
  if (shownMap.fogSig !== fogSig) {
    shownMap.fogSig = fogSig
    const { img } = shownMap
    const nw = img.naturalWidth || 1
    const nh = img.naturalHeight || 1
    // Keep enough pixels for soft fog edges without an enormous canvas.
    const long = Math.max(nw, nh)
    const scale = Math.min(4096, Math.max(1600, long)) / long
    const canvas = $('#board-canvas') as HTMLCanvasElement
    canvas.width = Math.max(1, Math.round(nw * scale))
    canvas.height = Math.max(1, Math.round(nh * scale))
    stage.style.setProperty('--ar', String(nw / nh))
    drawFogged(canvas, img, m.fog, false)
  }
  renderTokenMarkers(
    $('#board-tokens')!,
    document.querySelector<SVGSVGElement>('#board-lines'),
    m,
    false,
  )
}

/// Show the cursor and full-screen button, then hide them once the mouse rests.
let boardIdleTimer: number | undefined
function wakeBoardControls() {
  const board = $('#board')
  if (!board) return
  board.classList.remove('is-idle')
  clearTimeout(boardIdleTimer)
  boardIdleTimer = window.setTimeout(() => board.classList.add('is-idle'), 4000)
}

/// Stop the projector from sleeping mid-session (where the browser allows it).
async function keepScreenAwake() {
  try {
    await navigator.wakeLock?.request('screen')
  } catch {
    // Unsupported or refused; the computer's own power settings apply.
  }
}

boardChannel?.addEventListener('message', (e) => {
  if (isBoard()) paintBoard(e.data as StateView)
})
window.addEventListener('message', (e) => {
  if (!isBoard() || e.origin !== location.origin || e.data !== BOARD_FULLSCREEN_MSG) return
  // Refused when the click wasn't delegated: show the board's own button.
  if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(wakeBoardControls)
})
window.addEventListener('storage', (e) => {
  const ours = [BOARD_KEY, BOARD_PARTY_KEY].includes(e.key ?? '') || e.key?.startsWith(TABLE_KEY)
  if (e.key !== null && !ours) return
  if (isBoard()) paintBoard(lastState)
  else paintBoardControls()
})
document.addEventListener('visibilitychange', () => {
  // The browser drops the wake lock whenever the window is hidden.
  if (isBoard() && document.visibilityState === 'visible') void keepScreenAwake()
})
document.addEventListener('keydown', (e) => {
  if (isBoard() && e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    toggleFullscreen(document.documentElement)
  }
})

// --- router ---------------------------------------------------------------

function go(route: string) {
  const next = route ? `#${route}` : ''
  if (location.hash === next) handleRoute()
  else location.hash = next // triggers hashchange -> handleRoute
}

async function handleRoute() {
  const hash = location.hash.replace(/^#/, '')
  // The floating gear links into Settings; hide it while already there.
  document.querySelector('#settings-gear')?.classList.toggle('is-hidden', hash === 'setup')
  const screenName = { board: 'Game Board', spectate: 'Spectate' }[hash]
  document.body.classList.toggle('is-board', !!screenName)
  document.title = `${screenName ? `${screenName} — ` : ''}The Adventurer's Table`
  if (hash === 'setup') return renderSetup()
  if (screenName) return renderBoard(hash === 'spectate')

  // Token-gated routes.
  if (getToken()) {
    if (hash === 'dm') return renderDM()
    if (hash === 'play') return renderPlay()
    // No explicit role route — ask the server who we are.
    try {
      const s = await api.state()
      return s.me.is_dm ? renderDM() : renderPlay()
    } catch {
      setToken(null)
    }
  }
  renderLanding()
}

// Dismiss the wifi popover on an outside click or Escape (registered once).
document.addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.wifi-wrap')) closeWifiPop()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeWifiPop()
})

window.addEventListener('hashchange', handleRoute)
handleRoute()
