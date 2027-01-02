import { expect, test } from 'claude-code/testing'
import * as hub from './hub'

const HUB = 'D:\\Plugin\\.orchestra-hub'
const NOW = Date.parse('2099-03-04T05:06:00Z')

/**
 * A stand-in $ for the hub module: a disk with the two primitives the protocol rests on (exclusive create with
 * ifVersion 0, rename that fails once the source is gone), a fixed clock and no environment variables.
 * Each call yields first, so two callers interleave as two processes would.
 */
const fake = (envMap: Record<string, string | undefined> = {}) => {
  const files = new Map<string, string>([[`${HUB}\\PROTOCOL.md`, '# v1']])
  const tick = () => new Promise(resolve => setTimeout(resolve, 0))
  const $ = {
    env: { get: async (k: string) => envMap[k] },
    clock: { now: async () => NOW, sleep: async () => tick() },
    fs: {
      exists: async (p: string) => {
        await tick()
        return files.has(p)
      },
      read: async (p: string) => {
        await tick()
        if (!files.has(p)) throw new Error('ENOENT: missing')
        return files.get(p)!
      },
      write: async (p: string, text: string, o?: { ifVersion?: number }) => {
        await tick()
        if (o?.ifVersion === 0 && files.has(p)) return { isSet: false, version: 1 }
        files.set(p, text)
        return o === undefined ? undefined : { isSet: true, version: 1 }
      },
      rename: async (from: string, to: string) => {
        await tick()
        if (!files.has(from)) throw new Error('ENOENT: no such file')
        files.set(to, files.get(from)!)
        files.delete(from)
      },
      remove: async (p: string) => {
        files.delete(p)
      },
      stat: async () => {
        throw new Error('ENOENT')
      },
      list: async (dir: string) =>
        [...files.keys()]
          .filter(k => k.startsWith(`${dir}\\`) && !k.slice(dir.length + 1).includes('\\'))
          .map(k => ({ name: k.slice(dir.length + 1), kind: 'file', size: 0, mtimeMs: 0, isLink: false })),
    },
  }
  return { $: $ as never, files }
}

test('two takers of an expired hub claim race and exactly one wins', async () => {
  hub.setHubRoot(HUB)
  const { $, files } = fake()
  const path = 'D:\\Plugin\\app\\src\\main.ts'
  const key = hub.normalizePath(path)
  const file = `${HUB}\\claims\\${await hub.claimId(key)}.json`
  // Antigravity held it and stopped renewing: it expired a minute ago.
  files.set(file, JSON.stringify({ v: 1, path: key, owner: 'antigravity:s1:builder', label: 'builder', platform: 'antigravity', pid: 9, claimedAt: '2099-03-04T04:00:00Z', expiresAt: '2099-03-04T05:05:00Z' }))
  const [a, b] = await Promise.all([
    hub.claimFile($, path, 'claude:x:agent-a', 'a', hub.AGENT_TTL),
    hub.claimFile($, path, 'claude:y:agent-b', 'b', hub.AGENT_TTL),
  ])
  expect([a, b].filter(r => r === undefined).length).toBe(1)
  const winner = JSON.parse(files.get(file)!)
  expect(['claude:x:agent-a', 'claude:y:agent-b']).toContain(winner.owner)
  expect([a, b].find(r => r !== undefined)?.owner).toBe(winner.owner)
  expect([...files.keys()].some(k => k.endsWith('.stale'))).toBe(false)
})

test('a live hub claim of another owner is refused, our own is renewed, and a file outside D:\\Plugin is not coordinated', async () => {
  hub.setHubRoot(HUB)
  const { $, files } = fake()
  expect(await hub.claimFile($, 'D:/Plugin/app/a.ts', 'antigravity:s1:main', 'main', hub.MAIN_TTL)).toBeUndefined()
  expect((await hub.claimFile($, 'd:\\plugin\\APP\\a.ts', 'claude:x:nav', 'nav', hub.AGENT_TTL))?.platform).toBe('claude')
  expect(await hub.claimFile($, 'D:\\Plugin\\app\\b.ts', 'claude:x:nav', 'nav', hub.AGENT_TTL)).toBeUndefined()
  expect(await hub.claimFile($, 'D:\\Plugin\\app\\b.ts', 'claude:x:nav', 'nav', hub.AGENT_TTL)).toBeUndefined()
  const before = files.size
  expect(await hub.claimFile($, 'C:\\elsewhere\\c.ts', 'claude:x:nav', 'nav', hub.AGENT_TTL)).toBeUndefined()
  expect(files.size).toBe(before)
  // The hub's own files are never claimed, or every board post would claim itself.
  expect(await hub.claimFile($, `${HUB}\\board\\x.json`, 'claude:x:nav', 'nav', hub.AGENT_TTL)).toBeUndefined()
  expect(files.size).toBe(before)
  await hub.releaseFile($, 'D:\\Plugin\\app\\b.ts', 'claude:x:other')
  expect(files.size).toBe(before)
  await hub.releaseFile($, 'D:\\Plugin\\app\\b.ts', 'claude:x:nav')
  expect(files.size).toBe(before - 1)
})

test('the board cursor reads messages in name order whatever order they were written, each once, only those for Claude', async () => {
  hub.setHubRoot(HUB)
  const { $, files } = fake()
  const put = (ms: number, platform: string, to: string, text: string) => {
    const id = `${ms}-${platform}-abc123`
    files.set(`${HUB}\\board\\${id}.json`, JSON.stringify({ v: 1, id, at: new Date(ms).toISOString(), from: `${platform}:s:main`, platform, to, kind: 'note', hop: 0, text, ref: null }))
  }
  const t = Date.parse('2099-03-04T05:00:00Z')
  put(t + 3000, 'antigravity', 'claude', 'third')
  put(t + 1000, 'antigravity', '*', 'first')
  put(t + 2000, 'antigravity', 'opencode', 'not for claude')
  put(t + 1500, 'claude', 'antigravity', 'our own')
  // A half-written file of the other side is skipped by name and never read.
  files.set(`${HUB}\\board\\${t + 2500}-antigravity-ffffff.json.123.tmp`, '{"v":1,')
  const first = await hub.readMessages($, String(t).padStart(13, '0'))
  expect(first.messages.map(m => m.text)).toEqual(['first', 'third'])
  put(t + 2600, 'antigravity', 'claude:x:main', 'late but older than the cursor')
  put(t + 4000, 'antigravity', 'claude', 'fourth')
  const second = await hub.readMessages($, first.cursor)
  expect(second.messages.map(m => m.text)).toEqual(['fourth'])
  // What Claude posts lands under board\ with a name the other side's cursor orders the same way.
  const id = await hub.postMessage($, { from: 'claude:x:main', to: 'antigravity', kind: 'note', hop: 0, text: 'hi', ref: null })
  expect(id).toMatch(/^\d{13}-claude-[0-9a-f]{6}$/)
  expect(JSON.parse(files.get(`${HUB}\\board\\${id}.json`)!).platform).toBe('claude')
})

test('quotas merge: newest measured numbers win, live refusals of both sides add up, status follows §5.1', async () => {
  const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
  const until = new Date(NOW + 3_600_000).toISOString()
  const merged = hub.mergeQuotas(
    [
      { v: 1, reporter: 'claude', updatedAt: at(1), platforms: { codex: { percent5h: null, percentWeekly: null, source: 'refusals', status: 'unknown', blockedModels: [{ id: 'gpt-6.2-astra', reason: 'usage limit', until }] } } },
      { v: 1, reporter: 'antigravity', updatedAt: at(5), platforms: { codex: { percent5h: 20, percentWeekly: 80, source: 'measured', status: 'yellow', blockedModels: [{ id: 'gpt-6-luna', reason: 'old', until: at(10) }] } } },
    ],
    NOW,
  )
  expect(merged.codex?.percentWeekly).toBe(80)
  expect(merged.codex?.blockedModels.map(b => b.id)).toEqual(['gpt-6.2-astra'])
  expect(merged.codex?.status).toBe('yellow')
  const claude = hub.claudeQuotaFile([{ kind: 'seven_day', percentUsed: 91 }, { kind: 'five_hour', percentUsed: 10 }], { agy: { reason: 'refused', until: NOW + 60_000 } }, NOW)
  expect(claude.platforms.claude?.status).toBe('red')
  expect(claude.platforms.antigravity?.status).toBe('red')
  // Antigravity writes null for what it does not know: free OpenCode keeps its reporter's status, null resets mean on pace.
  const open = hub.mergeQuotas(
    [{ v: 1, reporter: 'antigravity', updatedAt: at(1), platforms: {
      opencode: { percent5h: null, percentWeekly: null, resets5hAt: null, resetsWeeklyAt: null, source: 'estimated', status: 'green', blockedModels: [] },
      antigravity: { percent5h: null, percentWeekly: 50, resets5hAt: null, resetsWeeklyAt: null, source: 'estimated', status: 'green', blockedModels: [] },
    } }],
    NOW,
  )
  expect(open.opencode?.status).toBe('green')
  expect(open.antigravity?.status).toBe('green')
})

test('an unreadable providers-off.json turns every external provider off until it is read once, then the last reading holds', async () => {
  hub.setHubRoot(HUB)
  const { $, files } = fake()
  const file = `${HUB}\\providers-off.json`
  const broken = { ...$, fs: { ...($ as any).fs, exists: async () => true, read: async () => { throw new Error('EBUSY') } } } as never
  expect([...(await hub.providersOff(broken))]).toContain('codex')
  expect([...(await hub.providersOff(broken))]).toContain('agy')
  // The check for the hub itself fails: unknown, not "no hub".
  hub.setHubRoot(undefined)
  const noCheck = { ...$, fs: { ...($ as any).fs, exists: async () => { throw new Error('EBUSY') } } } as never
  expect([...(await hub.providersOff(noCheck))]).toContain('codex')
  hub.setHubRoot(null)
  expect((await hub.providersOff($)).size).toBe(0)
  hub.setHubRoot(HUB)
  files.set(file, '["codex"]')
  expect([...(await hub.providersOff($))]).toEqual(['codex'])
  expect([...(await hub.providersOff(broken))]).toEqual(['codex'])
})

test('delegated worker inheriting ORCHESTRA_CLAIM_OWNER can edit its parent-claimed file while leaving the claim intact', async () => {
  hub.setHubRoot(HUB)
  const parentOwner = 'antigravity:agy-123:claude-1-abc'
  const { $, files } = fake({ ORCHESTRA_CLAIM_OWNER: parentOwner })
  const path = 'D:\\Plugin\\magister-ia\\cuaderno\\estilos.css'
  const key = hub.normalizePath(path)
  const file = `${HUB}\\claims\\${await hub.claimId(key)}.json`
  files.set(
    file,
    JSON.stringify({
      v: 1,
      path: key,
      owner: parentOwner,
      label: 'MWG CSS & JS Designer',
      platform: 'antigravity',
      pid: 999,
      claimedAt: '2099-03-04T05:00:00Z',
      expiresAt: '2099-03-04T05:15:00Z',
    }),
  )
  // Delegated Claude process with matching ORCHESTRA_CLAIM_OWNER is allowed and leaves parent owner intact
  expect(await hub.claimFile($, path, 'claude:sess99:main', 'main', hub.AGENT_TTL)).toBeUndefined()
  expect(JSON.parse(files.get(file)!).owner).toBe(parentOwner)

  // Unrelated Claude session without ORCHESTRA_CLAIM_OWNER is still blocked by the parent claim
  const other = fake()
  other.files.set(file, files.get(file)!)
  const blocked = await hub.claimFile(other.$, path, 'claude:other:main', 'main', hub.AGENT_TTL)
  expect(blocked?.owner).toBe(parentOwner)
})
