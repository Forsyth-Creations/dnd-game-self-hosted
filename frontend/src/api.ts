// Typed client for the dnd-core HTTP API. One thin layer over `fetch` that
// attaches the session bearer token and shapes errors consistently.

const TOKEN_KEY = 'dnd_token'

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}
export function setToken(token: string | null): void {
  // Map ids restart with each game, so a leftover selection could put the next
  // campaign's first map on the projector. Forget it whenever the session changes.
  if (token !== getToken()) setBoardMap(null)
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

// What the shared screens show. Kept in localStorage because the DM's window and
// the projected ones share a browser: a write reaches them at once through the
// `storage` event, and survives a reload of any window.
export const BOARD_KEY = 'dnd_board_map'
export const BOARD_PARTY_KEY = 'dnd_board_party'

/** The map on the board and spectate windows; null shows the title screen. */
export function getBoardMap(): number | null {
  const id = Number(localStorage.getItem(BOARD_KEY))
  return id > 0 ? id : null
}
/** Choose the map, which also takes the party view off the board. */
export function setBoardMap(id: number | null): void {
  localStorage.removeItem(BOARD_PARTY_KEY)
  if (id === null) localStorage.removeItem(BOARD_KEY)
  else localStorage.setItem(BOARD_KEY, String(id))
}
/** Whether the board shows the party over its map. Spectate is unaffected: it
 *  has the party and the map side by side already. */
export function boardShowsParty(): boolean {
  return localStorage.getItem(BOARD_PARTY_KEY) !== null
}
export function setBoardParty(on: boolean): void {
  if (on) localStorage.setItem(BOARD_PARTY_KEY, '1')
  else localStorage.removeItem(BOARD_PARTY_KEY)
}

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function req<T>(method: string, path: string, body?: unknown, attempt = 0): Promise<T> {
  const headers: Record<string, string> = {}
  const token = getToken()
  if (token) headers['authorization'] = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  // The device sheds API calls with 503 under load to keep the UI responsive
  // (frontend files are prioritized). Retry transparently a few times.
  if (res.status === 503 && attempt < 4) {
    await new Promise((r) => setTimeout(r, 120 * (attempt + 1)))
    return req<T>(method, path, body, attempt + 1)
  }

  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data = text ? JSON.parse(text) : undefined
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || res.statusText)
  }
  return data as T
}

// --- response shapes (mirror backend/core serde types) --------------------

export interface WifiStatus {
  configured: boolean
  ssid?: string
  ip?: string
  // live runtime status (device only; absent on the dev host's basic fallback)
  mode?: 'ap' | 'sta'
  state?: 'connected' | 'connecting' | 'broadcasting' | 'offline'
  current_ip?: string
  link_up?: boolean
  rssi?: number
  // setup handoff: present when saving creds triggers a reboot onto the new net
  message?: string
  rebooting?: boolean
}
export interface WifiNetwork {
  ssid: string
  rssi: number
  secure: boolean
  channel: number
}
export interface WifiScan {
  networks: WifiNetwork[]
  supported: boolean
}
export interface StorageInfo {
  has_card: boolean
  total_bytes?: number
  used_bytes: number
  free_bytes?: number
  map_count: number
  archive_count: number
}
export interface TokenResp {
  token: string
  user_id: number
  is_dm: boolean
}
export interface AddUserResp {
  user_id: number
  join_code: string
}
export interface DiceRoll {
  expr: string
  rolls: number[]
  total: number
}
export interface BagItem {
  id: number
  name: string
  qty: number
  notes: string
}
export interface Bag {
  id: number
  name: string
  items: BagItem[]
}
export interface Purse {
  pp: number
  gp: number
  sp: number
  cp: number
}
export interface PlayerView {
  id: number
  name: string
  is_dm: boolean
  joined: boolean
  join_code?: string
  bags: Bag[]
  purse: Purse
  /** Absent until someone fills them in. */
  stats?: Stats
}
export interface Stats {
  class: string
  level: number
  hp: number
  hp_max: number
  ac: number
  /** STR, DEX, CON, INT, WIS, CHA. */
  abilities: number[]
}
/** A roll call for the shared screen. Only the DM receives queued ones and DCs. */
export interface Prompt {
  id: number
  title: string
  note: string
  /** Index into the abilities, when one applies. */
  ability?: number
  dc?: number
  /** Player ids; empty means everyone. */
  targets: number[]
  live: boolean
}
export interface FogMask {
  w: number
  h: number
  bits: string
}
/** A per-mille point on a map (x and y each 0–1000), independent of display size. */
export interface Point {
  x: number
  y: number
}
/** A party member's position marker on a map, with an optional proposed next spot. */
export interface Pin {
  user_id: number
  x: number
  y: number
  proposed?: Point
}
/** A DM-placed enemy/NPC token. `hidden` is true until the DM reveals it to players. */
export interface Enemy {
  id: number
  label: string
  x: number
  y: number
  hidden: boolean
}
export interface MapView {
  id: number
  name: string
  url: string
  revealed_all: boolean
  visible_to?: number[]
  fog?: FogMask
  pins: Pin[]
  enemies: Enemy[]
}
export interface LogEntry {
  id: number
  who: string
  kind: string
  detail: string
  roll?: DiceRoll
}
export interface Quote {
  id: number
  text: string
  said_by: string
  posted_by: string
  posted_by_id: number
}
export interface Contact {
  id: number
  name: string
  notes: string
  added_by: string
  added_by_id: number
}
export interface StateView {
  game_name: string
  me: { id: number; name: string; is_dm: boolean; bags: Bag[]; purse: Purse }
  players: PlayerView[]
  maps: MapView[]
  log: LogEntry[]
  quotes: Quote[]
  contacts: Contact[]
  scene: string
  prompts: Prompt[]
}
export interface ArchiveMeta {
  id: number
  name: string
}
export interface GamesSummary {
  active?: { name: string; players: number }
  archives: ArchiveMeta[]
}
export interface ArchivedPlayer {
  name: string
  bags: Bag[]
  purse: Purse
}
export interface ArchivedGame {
  name: string
  players: ArchivedPlayer[]
  quotes: Quote[]
  contacts: Contact[]
}

// --- endpoints ------------------------------------------------------------

export const api = {
  wifiStatus: () => req<WifiStatus>('GET', '/api/wifi'),
  wifiScan: () => req<WifiScan>('GET', '/api/wifi/scan'),
  setWifi: (ssid: string, password: string, ip: string) =>
    req<WifiStatus>('POST', '/api/wifi', { ssid, password, ip }),
  // Wipe all persisted data and return the device to factory settings. On the
  // device this returns a { rebooting, message } ack; the host replies 204.
  factoryReset: () => req<Partial<WifiStatus> | undefined>('POST', '/api/factory-reset'),
  // Restart the device (no data wiped). Device acks { rebooting, message } then
  // reboots and rejoins the same network; the host dev server just acks.
  reboot: () => req<{ rebooting?: boolean; message?: string } | undefined>('POST', '/api/reboot'),
  // SD-card capacity + how much of it the table's data occupies.
  storage: () => req<StorageInfo>('GET', '/api/storage'),

  startGame: (game_name: string, dm_name: string) =>
    req<TokenResp>('POST', '/api/game', { game_name, dm_name }),
  endGame: () => req<void>('DELETE', '/api/game'),
  addUser: (name: string) => req<AddUserResp>('POST', '/api/game/users', { name }),
  regenJoinCode: (userId: number) =>
    req<AddUserResp>('POST', `/api/game/users/${userId}/join-code`),
  join: (code: string, name: string) => req<TokenResp>('POST', '/api/join', { code, name }),
  games: () => req<GamesSummary>('GET', '/api/games'),
  resumeGame: () => req<TokenResp>('POST', '/api/games/resume'),
  reopenArchive: (id: number) => req<TokenResp>('POST', `/api/archives/${id}/reopen`),
  state: () => req<StateView>('GET', '/api/state'),
  setScene: (scene: string) => req<{ scene: string }>('PUT', '/api/scene', { scene }),

  setStats: (userId: number, stats: Stats) =>
    req<Stats>('PUT', `/api/game/users/${userId}/stats`, stats),

  addPrompt: (p: Omit<Prompt, 'id'>) => req<Prompt>('POST', '/api/prompts', p),
  showPrompt: (id: number) => req<void>('PUT', `/api/prompts/${id}/show`),
  deletePrompt: (id: number) => req<void>('DELETE', `/api/prompts/${id}`),

  roll: (expr: string) => req<DiceRoll>('POST', '/api/dice', { expr }),

  setMoney: (purse: Purse) => req<Purse>('PUT', '/api/money', purse),

  createBag: (name: string) => req<Bag>('POST', '/api/bags', { name }),
  renameBag: (id: number, name: string) => req<Bag>('PUT', `/api/bags/${id}`, { name }),
  deleteBag: (id: number) => req<void>('DELETE', `/api/bags/${id}`),
  addBagItem: (bagId: number, name: string, qty: number, notes: string) =>
    req<BagItem>('POST', `/api/bags/${bagId}/items`, { name, qty, notes }),
  deleteBagItem: (bagId: number, itemId: number) =>
    req<void>('DELETE', `/api/bags/${bagId}/items/${itemId}`),

  setMapAcl: (id: number, visible_to: number[], revealed_all: boolean) =>
    req<void>('PUT', `/api/maps/${id}/acl`, { visible_to, revealed_all }),
  setMapFog: (id: number, enabled: boolean, w: number, h: number, bits: string) =>
    req<void>('PUT', `/api/maps/${id}/fog`, { enabled, w, h, bits }),
  deleteMap: (id: number) => req<void>('DELETE', `/api/maps/${id}`),

  // --- map tokens: player pins + DM enemies ---
  // Coordinates are per-mille (0–1000) of the image, so a marker lands in the
  // same spot at any display size.
  movePin: (mapId: number, userId: number, x: number, y: number) =>
    req<void>('PUT', `/api/maps/${mapId}/pins`, { user_id: userId, x, y }),
  proposePin: (mapId: number, userId: number, x: number, y: number) =>
    req<void>('PUT', `/api/maps/${mapId}/pins/${userId}/proposed`, { x, y }),
  clearProposal: (mapId: number, userId: number) =>
    req<void>('DELETE', `/api/maps/${mapId}/pins/${userId}/proposed`),
  clearPin: (mapId: number, userId: number) =>
    req<void>('DELETE', `/api/maps/${mapId}/pins/${userId}`),
  createEnemy: (mapId: number, label: string, x: number, y: number, hidden = true) =>
    req<Enemy>('POST', `/api/maps/${mapId}/enemies`, { label, x, y, hidden }),
  // `label` is left unchanged when omitted/blank; `hidden` when omitted.
  moveEnemy: (
    mapId: number,
    enemyId: number,
    opts: { x: number; y: number; label?: string; hidden?: boolean },
  ) => req<Enemy>('PUT', `/api/maps/${mapId}/enemies/${enemyId}`, opts),
  deleteEnemy: (mapId: number, enemyId: number) =>
    req<void>('DELETE', `/api/maps/${mapId}/enemies/${enemyId}`),

  addQuote: (text: string, said_by: string) =>
    req<Quote>('POST', '/api/quotes', { text, said_by }),
  deleteQuote: (id: number) => req<void>('DELETE', `/api/quotes/${id}`),

  addContact: (name: string, notes: string) =>
    req<Contact>('POST', '/api/contacts', { name, notes }),
  updateContact: (id: number, name: string, notes: string) =>
    req<Contact>('PUT', `/api/contacts/${id}`, { name, notes }),
  deleteContact: (id: number) => req<void>('DELETE', `/api/contacts/${id}`),

  // Map upload streams the raw file body; metadata rides in headers so the
  // backend can persist it straight to the SD card. Before sending we downscale
  // large photos (see `downscaleImage`) so a multi-MB phone snapshot doesn't
  // crawl over the ESP32's WiFi — that both keeps the upload under the server's
  // request timeout and shrinks what gets streamed back to every player later.
  //
  // `onProgress` reports the slow phases so the UI can show a live loading state:
  // `processing` while the browser downscales the image, `uploading` with a 0–1
  // fraction as bytes stream to the device, and `retrying` when the device shed
  // the request under load (see below).
  //
  // The device caps concurrent API requests and sheds the overflow with a fast
  // 503 (frontend files are prioritized). A big upload holds its slot for many
  // seconds, so it can collide with the 2s state polls and get shed — exactly
  // like any other API call. `req()` retries 503s transparently; the upload does
  // the same here, re-sending the *already-downscaled* blob (never re-decoding)
  // with a short backoff until a slot frees up.
  async uploadMap(
    file: File,
    name: string,
    onProgress?: (stage: UploadStage, fraction: number) => void,
  ): Promise<MapView> {
    onProgress?.('processing', 0)
    const { blob, ext } = await downscaleImage(file)
    const safeName = name.replace(/[^\x20-\x7e]/g, '').slice(0, 80)

    const MAX_503_RETRIES = 6
    for (let attempt = 0; ; attempt++) {
      onProgress?.('uploading', 0)
      try {
        return await sendMapUpload(blob, safeName, ext, onProgress)
      } catch (err) {
        if (err instanceof ApiError && err.status === 503 && attempt < MAX_503_RETRIES) {
          onProgress?.('retrying', 0)
          // Back off a little longer each try to let the device drain its queue.
          await new Promise((r) => setTimeout(r, 300 * (attempt + 1)))
          continue
        }
        throw err
      }
    }
  },
}

/** The slow/transient phases of a map upload, reported to `uploadMap`'s `onProgress`. */
export type UploadStage = 'processing' | 'uploading' | 'retrying'

/**
 * Stream one map-upload attempt to the device via XHR. Separated from
 * [`api.uploadMap`] so the caller can retry it (on a 503 shed) without redoing
 * the expensive downscale. Uses XHR rather than `fetch` because it's the only
 * API that exposes upload progress — vital on the ESP32's slow WiFi where a
 * multi-hundred-KB upload takes many seconds and would otherwise look frozen.
 */
function sendMapUpload(
  blob: Blob,
  safeName: string,
  ext: string,
  onProgress?: (stage: UploadStage, fraction: number) => void,
): Promise<MapView> {
  const token = getToken()
  return new Promise<MapView>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/maps')
    xhr.setRequestHeader('x-map-name', safeName)
    xhr.setRequestHeader('x-map-ext', ext)
    xhr.setRequestHeader('content-type', blob.type || 'application/octet-stream')
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`)
    // The device is slow but not infinitely so; give up rather than hang the UI.
    xhr.timeout = 60000

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.('uploading', e.loaded / e.total)
    }
    xhr.onload = () => {
      // The device may reply with a non-JSON body (a bare error string, an empty
      // 500, or an out-of-space message). Parse defensively so the user sees the
      // real status instead of a cryptic "Unexpected token" from JSON.
      const text = xhr.responseText
      let data: { error?: string } | undefined
      try {
        data = text ? JSON.parse(text) : undefined
      } catch {
        data = undefined
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        if (data && typeof (data as MapView).id === 'number') {
          resolve(data as unknown as MapView)
        } else {
          reject(new ApiError(xhr.status, 'device returned an unreadable response'))
        }
      } else {
        const msg =
          (data && data.error) ||
          (text && text.slice(0, 200)) ||
          xhr.statusText ||
          `HTTP ${xhr.status}`
        reject(new ApiError(xhr.status, msg))
      }
    }
    xhr.onerror = () => reject(new ApiError(0, 'network error — could not reach the device'))
    xhr.ontimeout = () =>
      reject(new ApiError(0, 'upload timed out — the device may be busy or the file too large'))
    xhr.send(blob)
  })
}

/** Longest edge (px) we downscale map images to before upload. */
const MAP_MAX_EDGE = 1600
/** JPEG quality for re-encoded map images. */
const MAP_JPEG_QUALITY = 0.8
/** Below this, an image already-small-enough is uploaded untouched. */
const MAP_REENCODE_MIN_BYTES = 500 * 1024

/**
 * Shrink a large raster image in the browser so uploads stay fast on the
 * device's limited WiFi. Draws the file into a canvas capped at
 * [`MAP_MAX_EDGE`] on its longest side and re-encodes to JPEG.
 *
 * Left untouched (returned as-is): vector/animated formats we can't safely
 * rasterize (SVG, GIF), and images that are already both small in bytes and
 * within the pixel cap. On any decode failure we fall back to the original file
 * so an upload never fails just because downscaling couldn't run.
 */
async function downscaleImage(file: File): Promise<{ blob: Blob; ext: string }> {
  const origExt = (file.name.split('.').pop() || 'png').toLowerCase()

  // SVG is vector (tiny already) and GIF may be animated — canvas would flatten
  // both. Skip re-encoding and pass them through unchanged.
  if (origExt === 'svg' || origExt === 'gif' || file.type === 'image/svg+xml') {
    return { blob: file, ext: origExt }
  }

  try {
    const bitmap = await loadBitmap(file)
    const { width, height } = bitmap
    const longest = Math.max(width, height)
    const scale = longest > MAP_MAX_EDGE ? MAP_MAX_EDGE / longest : 1

    // Already within the pixel cap and modest in size — nothing to gain.
    if (scale === 1 && file.size <= MAP_REENCODE_MIN_BYTES) {
      closeBitmap(bitmap)
      return { blob: file, ext: origExt }
    }

    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      closeBitmap(bitmap)
      return { blob: file, ext: origExt }
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    closeBitmap(bitmap)

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', MAP_JPEG_QUALITY),
    )
    // If re-encoding somehow produced nothing or bloated the file, keep the
    // original. (A small PNG can out-compress JPEG; don't make it worse.)
    if (!blob || blob.size >= file.size) {
      return { blob: file, ext: origExt }
    }
    return { blob, ext: 'jpg' }
  } catch {
    return { blob: file, ext: origExt }
  }
}

/**
 * Decode a file to a drawable bitmap, preferring the zero-copy `createImageBitmap`.
 *
 * Mobile browsers (notably iOS Safari) *have* `createImageBitmap` but throw on
 * large photos — a multi-megapixel phone snapshot exceeds their decode budget.
 * When that happens we fall back to the `<img>` decoder, which routes through the
 * browser's native image pipeline and handles those large files. This is the
 * difference between a phone actually downscaling its photo versus silently
 * uploading the full-size original.
 */
async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file)
    } catch {
      // Fall through to the <img> decoder below rather than giving up.
    }
  }
  return await decodeViaImage(file)
}

/** Decode a file to a drawable `<img>`. Used when `createImageBitmap` is absent or fails. */
async function decodeViaImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image decode failed'))
      img.src = url
    })
    // `decode()` isn't universally available; where it is, it guarantees the
    // pixels are ready to draw. `onload` already fired, so ignore any rejection.
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => {})
    }
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

function closeBitmap(bitmap: ImageBitmap | HTMLImageElement): void {
  if (typeof ImageBitmap !== 'undefined' && bitmap instanceof ImageBitmap) {
    bitmap.close()
  }
}
