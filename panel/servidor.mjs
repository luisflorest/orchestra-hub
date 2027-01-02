// Panel de Orchestra: sirve la página y los datos en localhost. Solo LEE el hub y las carpetas .orchestra;
// lo único que escribe es historial.jsonl y lecturas.json, en <raíz>/orchestra-panel (sobreviven a las actualizaciones).
// Opciones: --raiz=<carpeta con .orchestra-hub>, --abrir (abre el navegador
// predeterminado; sin ella no abre nada: el plugin lo muestra en el navegador integrado de la app).
import { createServer } from 'node:http';
import { appendFile, mkdir, open, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { READERS } from './cuotas.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.argv.find((a) => a.startsWith('--raiz='))?.slice(7) || process.env.PANEL_ROOT || dirname(dirname(HERE));
const PORT = Number(process.env.PANEL_PORT) || 4777;
const DATA = process.env.PANEL_DATA || join(ROOT, 'orchestra-panel');
const HISTORY = join(DATA, 'historial.jsonl'), READINGS = join(DATA, 'lecturas.json');
const MIN = 60_000, HOUR = 60 * MIN, WEEK = 168 * HOUR;
const FRESH_MS = 30 * MIN;
const STALE_BOARD_MS = HOUR;
const SKIP = new Set(['node_modules', '.git', 'Tools', 'dist']);

const text = (p) => readFile(p, 'utf8').catch(() => '');
const ls = (p) => readdir(p).catch(() => []);
const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
async function head(p, bytes = 6000) {
  const f = await open(p).catch(() => null);
  if (!f) return '';
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(bytes), 0, bytes, 0);
    return buffer.toString('utf8', 0, bytesRead);
  } finally { await f.close(); }
}

export const levelOf = (pct) => (pct == null ? 'none' : pct > 95 ? 'critical' : pct > 80 ? 'warning' : 'good');

// Regla del protocolo del hub (§2): gana la lectura "measured" fresca más reciente; si no hay, la más
// reciente. Aquí además se prefiere una lectura con porcentaje a una que solo informa rechazos.
// `direct` son las lecturas del propio CLI: para Claude gana la más nueva (el hub también lo mide en vivo); para
// los demás gana siempre la directa, porque el hub los estima o repite un registro antiguo con fecha nueva.
export function mergeQuotas(files, now, direct = {}) {
  files = [...files, ...Object.entries(direct).map(([id, d]) => ({ updatedAt: d.at, platforms: { [id]: d.q }, direct: id !== 'claude' }))];
  const out = {};
  for (const id of new Set(files.flatMap((f) => Object.keys(f.platforms ?? {})))) {
    const c = files.filter((f) => f.platforms?.[id])
      .map((f) => ({ at: Date.parse(f.updatedAt) || 0, q: f.platforms[id], direct: f.direct }))
      .sort((a, b) => b.at - a.at);
    const { at, q } = c.find((x) => x.direct) ?? c.find((x) => x.q.source === 'measured' && now - x.at <= FRESH_MS)
      ?? c.find((x) => x.q.percentWeekly != null) ?? c[0];
    const value = (pct, reset) => (pct == null ? null : reset && Date.parse(reset) <= now ? 0 : pct);
    const weekly = value(q.percentWeekly, q.resetsWeeklyAt), h5 = value(q.percent5h, q.resets5hAt);
    const blocked = [...new Map(c.flatMap((x) => x.q.blockedModels ?? [])
      .filter((b) => !b.until || Date.parse(b.until) > now).map((b) => [b.id, b])).values()];
    const peak = weekly == null && h5 == null ? null : Math.max(weekly ?? 0, h5 ?? 0);
    out[id] = {
      weekly, h5, source: q.source, at, blocked, level: levelOf(peak),
      resetsWeeklyAt: q.resetsWeeklyAt ?? null, resets5hAt: q.resets5hAt ?? null,
      plan: q.plan ?? null, group: q.group ?? null,
      others: (q.others ?? []).map((o) => ({ name: o.name, weekly: value(o.percentWeekly, o.resetsWeeklyAt), h5: value(o.percent5h, o.resets5hAt) })),
    };
  }
  return out;
}

// Una sesión de Claude recién abierta publica su cuota como "unknown" hasta la primera respuesta.
// Mientras tanto se muestra la última lectura guardada en el historial, con su hora real.
export function fillFromHistory(quotas, history, now) {
  for (const [id, q] of Object.entries(quotas)) {
    if (q.weekly != null || q.source !== 'unknown') continue;
    const h = history.findLast((x) => x.p[id] != null);
    if (!h) continue;
    const reset = h.r?.[id] ?? null;
    q.weekly = reset && Date.parse(reset) <= now ? 0 : h.p[id];
    Object.assign(q, { source: 'saved', at: h.at, resetsWeeklyAt: reset, level: levelOf(Math.max(q.weekly, q.h5 ?? 0)) });
  }
  return quotas;
}

export function parseBoard(md, ageMs) {
  return [...md.matchAll(/^- (running|finished) · \*\*(.+?)\*\* \((.*)$/gm)].map(([, status, label, rest]) => ({
    label,
    state: status === 'finished' ? 'terminada' : ageMs > STALE_BOARD_MS ? 'sin actualizar' : 'en curso',
    report: rest.match(/ — report: (\S+\.md)\s*$/)?.[1] ?? null,
  }));
}

export function parseReview(md, file) {
  const t = md.match(/^# (.+) — (FAILED|finished)\s*$/m);
  const task = md.match(/^## Task\s*\n([\s\S]*?)(?=\n## |$)/m)?.[1] ?? '';
  if (!t || !(/^review|revis/i.test(t[1]) || task.startsWith('Review the work of agent'))) return null;
  const d = basename(file).match(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/);
  const agent = md.match(/^- Agent: (.+?) · (.+?) · /m);
  const target = task.match(/Review the work of agent "(.+?)" \((.+?)\)/);
  const summary = (md.match(/^## Summary\s*\n+([^\n]+)/m)?.[1] ?? '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^- /, '').replace(/[*`]/g, '');
  return {
    at: d ? Date.UTC(d[1], d[2] - 1, d[3], d[4], d[5]) : 0,
    label: t[1], failed: t[2] === 'FAILED', provider: agent?.[1] ?? '', model: agent?.[2] ?? '',
    target: target?.[1] ?? null, targetProvider: target?.[2] ?? null,
    summary: summary.length > 260 ? `${summary.slice(0, 260).replace(/\s+\S*$/, '')}…` : summary,
  };
}

export function countLaunches(rows, now) {
  const out = {};
  for (const r of rows) {
    if (!r?.provider || !(now - Date.parse(r.at) <= WEEK)) continue;
    const id = r.provider === 'agy' ? 'antigravity' : r.provider;
    out[id] ??= { ok: 0, fail: 0 };
    out[id][r.result === 'ok' ? 'ok' : 'fail']++;
  }
  return out;
}

// Mismo orden que usa Orchestra (opencodeScore en orchestra-hub/hooks/register.tsx): parte del lugar en
// OPENCODE_RANK y se ajusta con las fallas y la demora de los últimos 7 días. Si cambia allá, cambiar aquí.
/** El motivo de una falla en dos palabras (mismo criterio que shortError en register.tsx). */
export const shortError = (why) =>
  /deprecat/i.test(why) ? 'retirado'
  : /high demand|rate.?limit|overload|too many|\b429\b|temporarily/i.test(why) ? 'saturado'
  : /credit|billing|payment|subscription|prepay/i.test(why) ? 'requiere pago'
  : /unauthori|forbidden|\b40[13]\b|not logged|auth/i.test(why) ? 'sin acceso'
  : /unavailable|not available|does not exist|not found|\b404\b/i.test(why) ? 'no disponible'
  : /timeout|timed out|hung|no output|HooksError|process\.run/i.test(why) || why === '' ? 'no responde'
  : 'error';

export function rankModels(store, rank, now) {
  const models = (store.catalog ?? []).filter((m) => m.provider === 'opencode').map(({ id }) => {
    const h = store.health?.[`opencode:${id}`], place = rank.indexOf(id);
    const recent = (h?.hist ?? []).filter((x) => now - x.at < WEEK);
    const rate = recent.length ? recent.filter((x) => x.ok).length / recent.length : 1;
    const times = recent.filter((x) => x.ok && x.s != null).map((x) => x.s).sort((a, b) => a - b);
    let score = place < 0 ? rank.length + 2 : place;
    if (recent.length >= 2) score += (1 - rate) * 6;
    if (place < 0 && recent.length >= 3 && rate === 1) score -= 4;
    if (times.length) score += times[Math.floor(times.length / 2)] / 60;
    const block = [store.blocked?.[`opencode:${id}`], store.blocked?.opencode].find((b) => b?.until > now);
    const ok = h?.ok === true && !block;
    const state = block ? `bloqueado · ${shortError(block.reason ?? '')}` : !h ? 'sin revisar aún' : h.ok ? 'responde' : shortError(h.why ?? '');
    return { id, score, ok, state, s: h?.s ?? null, at: h?.at ?? null, via: h?.via === 'run' ? 'encargo' : 'probe', okDays: recent.filter((x) => x.ok).length, tries: recent.length };
  }).sort((a, b) => a.score - b.score);
  const up = models.filter((m) => m.ok);
  return { total: models.length, available: up.length, list: [...up, ...models.filter((m) => !m.ok)], at: Math.max(0, ...models.map((m) => m.at ?? 0)) };
}

async function readModels(now) {
  const dir = join(homedir(), '.claude', 'plugins', 'store');
  const files = await Promise.all((await ls(dir)).filter((n) => /^orchestra_orchestra-hub-.*\.json$/.test(n))
    .map(async (n) => ({ p: join(dir, n), t: (await stat(join(dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
  const store = files.length && json(await text(files.sort((a, b) => b.t - a.t)[0].p));
  if (!store) return null;
  const src = await text(join(dirname(HERE), 'hooks', 'register.tsx'));
  const list = src.match(/const OPENCODE_RANK = \[([\s\S]*?)\n\]/)?.[1] ?? '';
  return rankModels(store, [...list.matchAll(/^\s*'([^']+)'/gm)].map((m) => m[1]), now);
}

async function findOrchestra(dir, depth = 6) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return (await Promise.all(entries.filter((e) => e.isDirectory() && !SKIP.has(e.name)).map(async (e) => {
    const p = join(dir, e.name);
    return [...(e.name === '.orchestra' ? [p] : []), ...(depth > 1 ? await findOrchestra(p, depth - 1) : [])];
  }))).flat();
}

/** Proveedores apagados por la persona en este computador: ni se consulta su CLI ni se muestran. */
export const parseOff = (s) => new Set([...s.matchAll(/"([a-z]+)"/g)].map((m) => (m[1] === 'agy' ? 'antigravity' : m[1])));
let lastOff = null;
const providersOff = async () => {
  // Sin archivo, ninguno; si no se puede leer en este momento, vale la última lectura; sin ninguna previa, todos.
  const s = await readFile(join(ROOT, '.orchestra-hub', 'providers-off.json'), 'utf8').catch((e) => (e.code === 'ENOENT' ? '' : null));
  return s === null ? (lastOff ?? new Set(['claude', 'codex', 'antigravity', 'opencode', 'copilot', 'kimi'])) : (lastOff = parseOff(s));
};

async function readQuotas(now) {
  const dir = join(ROOT, '.orchestra-hub', 'quotas');
  const names = (await ls(dir)).filter((n) => n.endsWith('.json'));
  const quotas = mergeQuotas((await Promise.all(names.map((n) => text(join(dir, n))))).map(json).filter(Boolean), now, readings);
  for (const id of await providersOff()) delete quotas[id];
  return quotas;
}

let readings = {};
let refreshing = null;
/** Lee la cuota en los CLI; dos pedidos a la vez comparten la misma lectura. Devuelve los que fallaron y por qué. */
const refresh = (ids = Object.keys(READERS)) => (refreshing ??= (async () => {
  const failed = {}, off = await providersOff();
  await Promise.all(ids.filter((id) => !off.has(id)).map(async (id) => {
    try { readings[id] = { q: await READERS[id](), at: new Date().toISOString() }; } catch (e) { failed[id] = e.message; }
  }));
  await writeFile(READINGS, JSON.stringify(readings));
  await snapshot();
  return failed;
})().finally(() => { refreshing = null; }));

async function collect() {
  const now = Date.now();
  const hub = join(ROOT, '.orchestra-hub');
  const [quotas, claimNames, dirs, histText, models] = await Promise.all([
    readQuotas(now), ls(join(hub, 'claims')), findOrchestra(ROOT), text(HISTORY), readModels(now)]);

  const claims = (await Promise.all(claimNames.filter((n) => n.endsWith('.json'))
    .map(async (n) => json(await text(join(hub, 'claims', n)))))).filter(Boolean);
  const active = claims.filter((c) => Date.parse(c.expiresAt) > now)
    .map(({ path, label, platform, expiresAt }) => ({ path, label, platform, expiresAt }));

  const tasks = [], launches = [], reports = [];
  await Promise.all(dirs.map(async (dir) => {
    const project = relative(ROOT, dirname(dir)).replace(/[\\/]?\.orchestra.*$/, '') || basename(ROOT);
    launches.push(...(await text(join(dir, 'launches.jsonl'))).split('\n').map(json).filter(Boolean));
    for (const n of await ls(join(dir, 'reports'))) if (n.endsWith('.md')) reports.push({ project, file: join(dir, 'reports', n) });
    const board = join(dir, 'BOARD.md');
    const info = await stat(board).catch(() => null);
    if (!info) return;
    for (const t of parseBoard(await text(board), now - info.mtimeMs)) {
      // El tablero escribe "finished" también cuando el agente falló; el título del informe lo aclara.
      if (t.state === 'terminada' && t.report && /^# .+ — FAILED/m.test(await head(join(dirname(dir), t.report), 400))) t.state = 'fallida';
      tasks.push({ project, label: t.label, state: t.state, at: info.mtimeMs });
    }
  }));

  reports.sort((a, b) => basename(b.file).localeCompare(basename(a.file)));
  const reviews = [];
  for (let i = 0; i < reports.length && reviews.length < 8; i += 40) {
    const found = await Promise.all(reports.slice(i, i + 40).map(async (r) => {
      const v = parseReview(await head(r.file), r.file);
      return v && { ...v, project: r.project };
    }));
    reviews.push(...found.filter(Boolean));
  }

  const history = histText.split('\n').map(json).filter((h) => h && now - h.at <= WEEK);
  return {
    now, hubFound: Object.keys(quotas).length > 0, quotas: fillFromHistory(quotas, history, now), history, models,
    launches: countLaunches(launches, now), tasks, reviews: reviews.slice(0, 8),
    claims: { active, expired: claims.length - active.length },
  };
}

let last = null;
async function snapshot() {
  const now = Date.now();
  const known = Object.entries(await readQuotas(now)).filter(([, q]) => q.weekly != null);
  const p = Object.fromEntries(known.map(([id, q]) => [id, q.weekly]));
  const r = Object.fromEntries(known.map(([id, q]) => [id, q.resetsWeeklyAt]));
  const key = JSON.stringify(p);
  if (key === '{}' || (last?.key === key && now - last.at < 15 * MIN)) return;
  await appendFile(HISTORY, JSON.stringify({ at: now, p, r }) + '\n');
  last = { key, at: now };
}

const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0;

async function start() {
  const version = json(await text(join(dirname(HERE), '.claude-plugin', 'plugin.json')))?.version ?? '0';
  const url = `http://localhost:${PORT}`, local = `http://127.0.0.1:${PORT}`;
  const always = process.argv.includes('--abrir');
  const openBrowser = () => spawn('cmd', ['/c', 'start', '', url], { windowsHide: true });
  const hosts = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
  await mkdir(DATA, { recursive: true });
  readings = json(await text(READINGS)) ?? {};
  const server = createServer(async (req, res) => {
    const send = (code, type, body) => res.writeHead(code, {
      'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    }).end(body);
    // Evita que una web externa lea los datos apuntando su dominio a 127.0.0.1.
    if (!hosts.has(req.headers.host)) return send(403, 'text/plain', 'Solo localhost');
    try {
      if (req.method === 'POST') {
        // Una página de otro sitio no puede enviar esta cabecera sin permiso del servidor, y aquí no se da.
        if (req.headers['x-panel'] !== '1') return send(403, 'text/plain', 'Falta la cabecera x-panel');
        if (req.url === '/api/refrescar') {
          await refreshing; // la automática no incluye a Claude
          return send(200, 'application/json', JSON.stringify({ failed: await refresh() }));
        }
        if (req.url === '/api/cerrar') { send(200, 'text/plain', 'Cerrando'); return setTimeout(() => process.exit(0), 100); }
      }
      if (req.url === '/') return send(200, 'text/html', await readFile(join(HERE, 'index.html')));
      if (req.url === '/api/datos') return send(200, 'application/json', JSON.stringify(await collect()));
      if (req.url === '/api/version') return send(200, 'application/json', JSON.stringify({ version }));
      send(404, 'text/plain', 'No existe');
    } catch (e) {
      console.error(e);
      send(500, 'text/plain', 'Error al leer los datos');
    }
  });
  let replaced = false;
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    // Ya hay un panel: si es de una versión anterior del plugin, este lo reemplaza.
    const other = await fetch(`${local}/api/version`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!replaced && other?.version && newer(version, other.version)) {
      replaced = true;
      await fetch(`${local}/api/cerrar`, { method: 'POST', headers: { 'x-panel': '1' } }).catch(() => {});
      return setTimeout(() => server.listen(PORT, '127.0.0.1'), 1000);
    }
    console.log(`El puerto ${PORT} ya está en uso: probablemente el panel ya está abierto en ${url}`);
    if (always) openBrowser();
  });
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`Panel de Orchestra en ${url}\nCierra esta ventana para detenerlo.`);
    const tick = () => snapshot().catch((e) => console.error('No se pudo guardar el historial:', e.message));
    // Claude no: lo mide en vivo cada sesión abierta. Codex y Antigravity no tienen otra fuente confiable.
    const auto = () => refresh(['codex', 'antigravity']).catch((e) => console.error('No se pudo leer la cuota:', e.message));
    tick(); auto();
    setInterval(tick, MIN);
    setInterval(auto, 30 * MIN);
    if (always) openBrowser();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) start();
