// Lee la cuota directo del CLI de cada proveedor. Ninguna de estas consultas usa un modelo ni gasta cuota.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const iso = (ms) => (ms > 0 ? new Date(ms).toISOString() : null);
const quota = (h5, r5, weekly, rw, extra) => ({ percent5h: h5, percentWeekly: weekly, resets5hAt: r5, resetsWeeklyAt: rw, source: 'measured', blockedModels: [], ...extra });

/** "Dec 27, 3:40pm", "Jan 1, 2027, 2pm" o "3:40pm", en la hora local de este equipo. */
export function claudeDate(s, now) {
  const m = s.match(/^(?:([A-Z][a-z]{2}) (\d{1,2}), (?:(\d{4}), )?)?(\d{1,2})(?::(\d\d))?(am|pm)/);
  if (!m) return null;
  const d = new Date(now);
  if (m[1]) d.setMonth('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3, Number(m[2]));
  if (m[3]) d.setFullYear(Number(m[3]));
  d.setHours(Number(m[4]) % 12 + (m[6] === 'pm' ? 12 : 0), Number(m[5] ?? 0), 0, 0);
  if (d < now - 36e5 && !m[3]) m[1] ? d.setFullYear(d.getFullYear() + 1) : d.setDate(d.getDate() + 1);
  return iso(+d);
}

export function parseClaude(out, now) {
  const text = JSON.parse(out).result;
  const read = (name) => text.match(new RegExp(`^${name}: ([\\d.]+)% used(?:.*?· resets (.+?) \\()?`, 'm'));
  const s = read('Current session'), w = read('Current week \\(all models\\)');
  if (!w) throw new Error('respuesta sin cuota semanal');
  return quota(s ? Number(s[1]) : null, s?.[2] ? claudeDate(s[2], now) : null, Number(w[1]), w[2] ? claudeDate(w[2], now) : null);
}

export function parseCodex(out) {
  const r = out.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).find((m) => m.id === 2);
  if (!r?.result?.rateLimits) throw new Error(r?.error?.message ?? 'respuesta sin cuota');
  const { primary, secondary, planType } = r.result.rateLimits;
  const win = (mins) => [primary, secondary].find((w) => w?.windowDurationMins === mins);
  const h = win(300), w = win(10080);
  if (!h && !w) throw new Error('respuesta sin ventanas de cuota');
  return quota(h?.usedPercent ?? null, iso(h?.resetsAt * 1000), w?.usedPercent ?? null, iso(w?.resetsAt * 1000), { plan: planType ?? undefined });
}

export function parseAntigravity(out) {
  const groups = (JSON.parse(out).command?.data?.groups ?? []).map((g) => {
    const read = (win) => {
      const b = g.buckets?.find((x) => x.window === win);
      return b?.remaining_fraction == null ? [null, null] : [Math.round((1 - b.remaining_fraction) * 100), iso(Date.parse(b.reset_time ?? ''))];
    };
    return { name: g.name, q: quota(...read('5h'), ...read('weekly')) };
  });
  // Las cifras de la tarjeta son las de Gemini, que es lo que Orchestra gasta; el otro grupo va aparte.
  const main = groups.find((g) => /gemini/i.test(g.name)) ?? groups[0];
  if (main?.q.percentWeekly == null) throw new Error('respuesta sin cuota semanal');
  return { ...main.q, group: main.name, others: groups.filter((g) => g !== main).map(({ name, q }) => ({ name, percent5h: q.percent5h, percentWeekly: q.percentWeekly, resets5hAt: q.resets5hAt, resetsWeeklyAt: q.resetsWeeklyAt })) };
}

function run(cmd, args, { input, until, ms = 45_000 } = {}) {
  // Sin las variables de la sesión que abrió el panel: el CLI debe usar su propio inicio de sesión.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(?!_CONFIG_DIR$)/i.test(k)));
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: tmpdir(), env, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('no respondió a tiempo')); }, ms);
    p.stdout.setEncoding('utf8').on('data', (d) => { out += d; if (until?.test(out)) { p.kill(); clearTimeout(timer); resolve(out); } });
    p.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e.code === 'ENOENT' ? new Error('programa no encontrado') : e); });
    p.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').at(-1).slice(0, 160) || `terminó con código ${code}`)); });
    p.stdin?.on('error', () => {});
    p.stdin?.write(input);
  });
}

const claudeExe = join(homedir(), '.local', 'bin', 'claude.exe');
const rpc = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'orchestra-panel', version: '1' } } },
  { method: 'initialized' },
  { id: 2, method: 'account/rateLimits/read' },
].map((m) => JSON.stringify(m) + '\n').join('');

export const READERS = {
  // --tools "" y sin configuración: si /usage dejara de ser un comando local, no podría hacer nada en el equipo.
  claude: async () => parseClaude(await run(existsSync(claudeExe) ? claudeExe : 'claude',
    ['-p', '/usage', '--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--no-session-persistence']), Date.now()),
  codex: async () => parseCodex(await run('codex', ['app-server'], { input: rpc, until: /^\{"id":2,.*\n/m })),
  antigravity: async () => parseAntigravity(await run('agy', ['usage', '--json'])),
};
