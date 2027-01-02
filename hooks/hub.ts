// Orchestra Hub v1: the file contract shared with orchestra-agy (Antigravity), in D:\Plugin\.orchestra-hub\PROTOCOL.md.
// Only two primitives cross processes safely on both sides: exclusive create and rename. Nothing here edits a hub file in place.
import type { EngineInterface } from 'claude-code'
import type { OrchestraLimit } from '../types'

export const HUB_DEFAULT = 'D:\\Plugin\\.orchestra-hub'
export const AGENT_TTL = 10 * 60_000
export const MAIN_TTL = 2 * 60_000
const WEEK = 7 * 86_400_000
const STALE_QUOTA = 30 * 60_000
const BOARD_KEEP = WEEK

export type HubStatus = 'green' | 'yellow' | 'red' | 'unknown'
export type HubBlock = { id: string; reason: string; until?: string }
export type HubPlatformQuota = {
  percent5h: number | null
  percentWeekly: number | null
  weeklyByModel?: Record<string, number>
  resets5hAt?: string | null
  resetsWeeklyAt?: string | null
  source: 'measured' | 'estimated' | 'refusals' | 'unknown'
  status: HubStatus
  blockedModels: HubBlock[]
}
export type HubQuotaFile = { v: 1; reporter: string; updatedAt: string; platforms: Record<string, HubPlatformQuota> }
export type HubClaim = { v: 1; path: string; owner: string; label: string; platform: string; pid: number | null; claimedAt: string; expiresAt: string }
export type HubMessage = { v: 1; id: string; at: string; from: string; platform: string; to: string; kind: string; hop: number; text: string; ref: string | null; task?: string; report?: string }

// The hub's folder for this session: ORCHESTRA_HUB or the default, null when it has no PROTOCOL.md (no hub on this machine).
let root: string | null | undefined
export async function hubRoot($: EngineInterface) {
  if (root === undefined) {
    const dir = ((await $.env.get('ORCHESTRA_HUB').catch(() => undefined)) ?? HUB_DEFAULT).replace(/[\\/]+$/, '')
    const found = await $.fs.exists(`${dir}\\PROTOCOL.md`).catch(() => undefined)
    // A failed check is not "no hub": ask again next time.
    if (found === undefined) return null
    root = found ? dir : null
  }
  return root
}
let off: ReadonlySet<string> | undefined
/** Providers the person turned off on this machine: the names quoted in the hub's providers-off.json, e.g. ["codex"]. */
export async function providersOff($: EngineInterface): Promise<ReadonlySet<string>> {
  const unknown = () => off ?? new Set(Object.keys(PROVIDER_PLATFORM))
  const dir = await hubRoot($)
  // root still undefined: the check itself failed, which does not prove there is no hub.
  if (dir === null) return root === undefined ? unknown() : new Set()
  const file = `${dir}\\providers-off.json`
  try {
    off = new Set((await $.fs.exists(file)) ? [...String(await $.fs.read(file)).matchAll(/"([a-z]+)"/g)].map(m => (m[1] === 'antigravity' ? 'agy' : m[1]!)) : [])
  } catch {
    // Unreadable right now: the last reading holds; with none yet, every external provider counts as off.
  }
  return unknown()
}

/** Tests point the module at their own folder. */
export const setHubRoot = (dir: string | null | undefined) => {
  root = dir
}

const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
const rand = (n: number) => hex(crypto.getRandomValues(new Uint8Array(Math.ceil(n / 2)))).slice(0, n)
export const SESSION = rand(8)
const iso = (ms: number) => new Date(ms).toISOString()

/** Absolute, "\" separators, lower case, no trailing "\", "." and ".." resolved: the key both sides hash. */
export const normalizePath = (path: string) => {
  const parts: string[] = []
  for (const part of path.replace(/\//g, '\\').split('\\')) {
    if (part === '..') parts.length > 1 && parts.pop()
    else if (part !== '.' && (part !== '' || parts.length === 0)) parts.push(part)
  }
  return parts.join('\\').replace(/\\+$/, '').toLowerCase()
}

/** The first 32 hex characters of the SHA-256 of the normalized path (UTF-8). */
export const claimId = async (normalized: string) =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized)))).slice(0, 32)

async function readJson<T>($: EngineInterface, path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await $.fs.read(path)) as T
  } catch {
    return undefined
  }
}

/** tmp in the same folder, then rename over the target: a reader never meets a half-written file. */
async function writeAtomic($: EngineInterface, path: string, data: unknown) {
  const tmp = `${path}.${SESSION}.${rand(6)}.tmp`
  await $.fs.write(tmp, JSON.stringify(data, null, 2))
  await $.fs.rename(tmp, path)
}

/** The other process may hold the file open for an instant on Windows: retry a rename that did not find it gone. */
async function renameRetry($: EngineInterface, from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      await $.fs.rename(from, to)
      return true
    } catch (err) {
      if (/ENOENT|no such|not found|missing/i.test(String(err)) || i >= 2) return false
      await $.clock.sleep(10 + i * 10)
    }
  }
}

/** Only files under the hub's parent folder (D:\Plugin) are coordinated. */
export async function inScope($: EngineInterface, normalized: string) {
  const dir = await hubRoot($)
  if (dir === null) return false
  const root = normalizePath(dir)
  const parent = root.replace(/\\[^\\]*$/, '')
  // The hub's own files (claims, board, quotas) are never claimed.
  return normalized.startsWith(`${parent}\\`) && normalized !== root && !normalized.startsWith(`${root}\\`)
}

async function keyOf($: EngineInterface, path: string) {
  const real = await $.fs
    .stat(path, { resolve: true })
    .then(s => (s as { realPath?: string }).realPath ?? path)
    .catch(() => path)
  return normalizePath(real)
}

const sanitize = (owner: string) => owner.replace(/[^\w-]/g, '_')

/**
 * Claims a file for owner. Answers undefined when it is ours now (new, renewed or taken over),
 * or the claim another owner holds. Not in scope or no hub: undefined, nothing written.
 */
export async function claimFile($: EngineInterface, path: string, owner: string, label: string, ttlMs: number): Promise<HubClaim | undefined> {
  const dir = await hubRoot($)
  if (dir === null) return undefined
  const key = await keyOf($, path)
  if (!(await inScope($, key))) return undefined
  const inheritedOwner = (await $.env.get('ORCHESTRA_CLAIM_OWNER').catch(() => undefined))?.trim() || undefined
  const id = await claimId(key)
  const file = `${dir}\\claims\\${id}.json`
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = await $.clock.now()
    const mine: HubClaim = { v: 1, path: key, owner, label, platform: 'claude', pid: null, claimedAt: iso(now), expiresAt: iso(now + ttlMs) }
    const made = await $.fs.write(file, JSON.stringify(mine, null, 2), { ifVersion: 0 })
    if (made.isSet) return undefined
    const held = await readJson<HubClaim>($, file)
    if (held === undefined) {
      // Gone between the create and the read, or written halfway: try again.
      await $.clock.sleep(15)
      continue
    }
    if (held.owner === owner) {
      await writeAtomic($, file, { ...mine, claimedAt: held.claimedAt })
      return undefined
    }
    // Delegated child process (e.g. spawned by orchestra-agy) inherits its parent's Hub claim owner.
    // Allow editing the pre-claimed file while leaving held.owner intact so the parent keeps renewing/releasing it.
    if (inheritedOwner && held.owner === inheritedOwner) {
      return undefined
    }
    if (Date.parse(held.expiresAt) > now) return held
    // Expired: one rename alone wins the take-over; the loser reads again.
    const stale = `${dir}\\claims\\${id}.${sanitize(owner)}.stale`
    if (await renameRetry($, file, stale)) {
      const taken = await $.fs.write(file, JSON.stringify(mine, null, 2), { ifVersion: 0 })
      await $.fs.remove(stale).catch(() => {})
      if (taken.isSet) return undefined
    }
  }
  // Could not settle it: fail open, as the guard does.
  return undefined
}

/** Removes owner's claim on path, only while it is still owner's. */
export async function releaseFile($: EngineInterface, path: string, owner: string) {
  const dir = await hubRoot($)
  if (dir === null) return
  const file = `${dir}\\claims\\${await claimId(await keyOf($, path))}.json`
  const held = await readJson<HubClaim>($, file)
  if (held?.owner === owner) await $.fs.remove(file).catch(() => {})
}

// --- Board: one file per message, named by time so the name is the cursor -------------------------------------

export async function postMessage($: EngineInterface, msg: Omit<HubMessage, 'v' | 'id' | 'at' | 'platform'>) {
  const dir = await hubRoot($)
  if (dir === null) return undefined
  const now = await $.clock.now()
  const id = `${String(now).padStart(13, '0')}-claude-${rand(6)}`
  await writeAtomic($, `${dir}\\board\\${id}.json`, { v: 1, id, at: iso(now), platform: 'claude', ...msg })
  return id
}

/**
 * The messages after cursor addressed to Claude (to "claude", "*" or one of our owners), in name order.
 * Messages Claude wrote are skipped; files older than a week are removed on the way.
 */
export async function readMessages($: EngineInterface, cursor: string): Promise<{ messages: HubMessage[]; cursor: string }> {
  const dir = await hubRoot($)
  if (dir === null) return { messages: [], cursor }
  const now = await $.clock.now()
  const names = (await $.fs.list(`${dir}\\board`).catch(() => []))
    .map(e => e.name)
    .filter(n => /^\d{13}-[\w-]+\.json$/.test(n))
    .sort()
  const messages: HubMessage[] = []
  let last = cursor
  for (const name of names) {
    if (Number(name.slice(0, 13)) < now - BOARD_KEEP) {
      await $.fs.remove(`${dir}\\board\\${name}`).catch(() => {})
      continue
    }
    if (name <= cursor) continue
    const msg = await readJson<HubMessage>($, `${dir}\\board\\${name}`)
    if (msg === undefined) break // half-written or unreadable: stop here and read it next round
    last = name
    if (msg.v !== 1 || msg.platform === 'claude') continue
    if (msg.to === 'claude' || msg.to === '*' || msg.to.startsWith('claude:')) messages.push(msg)
  }
  return { messages, cursor: last }
}

// --- Quotas ------------------------------------------------------------------------------------------------------

const PROVIDER_PLATFORM: Record<string, string> = { agy: 'antigravity', codex: 'codex', opencode: 'opencode', copilot: 'copilot', kimi: 'kimi' }

/** §5.1: the status of one platform's numbers. */
export const statusOf = (q: Pick<HubPlatformQuota, 'percent5h' | 'percentWeekly' | 'resetsWeeklyAt' | 'blockedModels'> & { status?: HubStatus; allBlocked?: boolean }, now: number): HubStatus => {
  if (q.allBlocked) return 'red'
  if (q.percent5h === null && q.percentWeekly === null) return q.blockedModels.length > 0 ? 'yellow' : (q.status ?? 'unknown')
  const week = q.percentWeekly ?? 0
  const five = q.percent5h ?? 0
  if (week >= 90 || five >= 90) return 'red'
  if (week >= 75 || five >= 75 || (week >= 40 && paceOf(week, q.resetsWeeklyAt, now) >= 1.3)) return 'yellow'
  return 'green'
}

/** Weekly use against an even spend of the week: 1 is on pace, above it is ahead of it. */
export const paceOf = (week: number, resetsWeeklyAt: string | null | undefined, now: number) => {
  if (!resetsWeeklyAt) return 1
  const elapsed = Math.min(1, Math.max(0.01, (now - (Date.parse(resetsWeeklyAt) - WEEK)) / WEEK))
  return week / (elapsed * 100)
}

/** quotas\claude.json: Claude's own windows, measured, and the refusals this side saw from each CLI. */
export const claudeQuotaFile = (limits: OrchestraLimit[], blocks: Record<string, { reason: string; until: number }>, now: number): HubQuotaFile => {
  const live = (l: OrchestraLimit | undefined) => (l === undefined ? null : l.resetsAt !== undefined && Date.parse(l.resetsAt) <= now ? 0 : Math.round(l.percentUsed))
  const find = (kind: string) => limits.find(l => l.kind === kind)
  const five = find('five_hour')
  const week = find('seven_day')
  const byModel = Object.fromEntries(
    (['opus', 'sonnet'] as const).flatMap(m => {
      const v = live(find(`seven_day_${m}`))
      return v === null ? [] : [[m, v]]
    }),
  )
  const percentWeekly = Math.max(live(week) ?? -1, ...Object.values(byModel))
  const claude: HubPlatformQuota = {
    percent5h: live(five),
    percentWeekly: percentWeekly < 0 ? null : percentWeekly,
    ...(Object.keys(byModel).length > 0 ? { weeklyByModel: byModel } : {}),
    ...(five?.resetsAt ? { resets5hAt: five.resetsAt } : {}),
    ...(week?.resetsAt ? { resetsWeeklyAt: week.resetsAt } : {}),
    source: limits.length > 0 ? 'measured' : 'unknown',
    status: 'unknown',
    blockedModels: [],
  }
  claude.status = statusOf(claude, now)
  const platforms: Record<string, HubPlatformQuota> = { claude }
  for (const [key, b] of Object.entries(blocks)) {
    if (b.until <= now) continue
    const [provider, ...rest] = key.split(':')
    const platform = PROVIDER_PLATFORM[provider ?? '']
    if (platform === undefined) continue
    const entry = (platforms[platform] ??= { percent5h: null, percentWeekly: null, source: 'refusals', status: 'unknown', blockedModels: [] })
    entry.blockedModels.push({ id: rest.length > 0 ? rest.join(':') : '*', reason: b.reason, until: iso(b.until) })
  }
  for (const [name, q] of Object.entries(platforms)) {
    if (name !== 'claude') q.status = statusOf({ ...q, allBlocked: q.blockedModels.some(b => b.id === '*') }, now)
  }
  return { v: 1, reporter: 'claude', updatedAt: iso(now), platforms }
}

let lastQuota = ''
/** Writes quotas\claude.json when its content changed. */
export async function publishQuotas($: EngineInterface, file: HubQuotaFile) {
  const dir = await hubRoot($)
  if (dir === null) return
  const content = JSON.stringify(file.platforms)
  if (content === lastQuota) return
  await writeAtomic($, `${dir}\\quotas\\claude.json`, file)
  lastQuota = content
}

/** §2: every reporter's file merged: newest measured numbers first, the union of live blocks, status recomputed. */
export const mergeQuotas = (files: HubQuotaFile[], now: number): Record<string, HubPlatformQuota> => {
  const out: Record<string, HubPlatformQuota> = {}
  const fresh = files.filter(f => f.v === 1 && now - Date.parse(f.updatedAt) < STALE_QUOTA)
  const names = new Set(fresh.flatMap(f => Object.keys(f.platforms)))
  for (const name of names) {
    const seen = fresh
      .filter(f => f.platforms[name] !== undefined)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map(f => f.platforms[name]!)
    const numbers = seen.find(q => q.source === 'measured') ?? seen[0]!
    const blockedModels = seen
      .flatMap(q => q.blockedModels)
      .filter(b => b.until === undefined || Date.parse(b.until) > now)
      .filter((b, i, all) => all.findIndex(x => x.id === b.id) === i)
    const merged = { ...numbers, blockedModels }
    out[name] = { ...merged, status: statusOf({ ...merged, allBlocked: blockedModels.some(b => b.id === '*') }, now) }
  }
  return out
}

export async function readQuotas($: EngineInterface) {
  const dir = await hubRoot($)
  if (dir === null) return {}
  const names = (await $.fs.list(`${dir}\\quotas`).catch(() => [])).map(e => e.name).filter(n => /^[\w-]+\.json$/.test(n))
  const files = (await Promise.all(names.map(n => readJson<HubQuotaFile>($, `${dir}\\quotas\\${n}`)))).filter((f): f is HubQuotaFile => f !== undefined)
  const skip = new Set([...(await providersOff($))].map(p => PROVIDER_PLATFORM[p] ?? p))
  return Object.fromEntries(Object.entries(mergeQuotas(files, await $.clock.now())).filter(([name]) => !skip.has(name)))
}

/** One prompt line per other platform, in coarse steps so the prompt cache holds. */
export const hubLines = (merged: Record<string, HubPlatformQuota>) =>
  Object.entries(merged)
    .filter(([name]) => name !== 'claude')
    .map(([name, q]) => {
      const week = q.percentWeekly === null ? '' : ` week ${Math.floor(q.percentWeekly / 10) * 10}%+`
      const blocked = q.blockedModels.length > 0 ? `, refused: ${q.blockedModels.map(b => b.id).slice(0, 4).join(', ')}` : ''
      return `- ${name} (hub, ${q.source}): ${q.status}${week}${blocked}`
    })

// --- Hop (§6) -------------------------------------------------------------------------------------------------------

export const HOP_MARK = /<!--\s*orchestra-hop:\s*(\d+)/
export const hopMarker = (hop: number) => `<!-- orchestra-hop: ${hop} from=claude -->`
