import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countLaunches, fillFromHistory, levelOf, mergeQuotas, parseBoard, parseOff, parseReview, rankModels } from './servidor.mjs';
import { claudeDate, parseAntigravity, parseClaude, parseCodex } from './cuotas.mjs';

const now = Date.parse('2026-12-25T12:00:00Z');
const file = (updatedAt, id, q) => ({ updatedAt, platforms: { [id]: { blockedModels: [], ...q } } });

test('alertas: ámbar sobre 80, rojo sobre 95', () => {
  assert.deepEqual([null, 80, 81, 95, 96].map(levelOf), ['none', 'good', 'warning', 'warning', 'critical']);
});
test('cuotas: un rechazo sin porcentaje no tapa la lectura; un reset pasado vuelve a 0', () => {
  const q = mergeQuotas([
    file('2026-12-25T11:59:00Z', 'codex', { percentWeekly: null, source: 'refusals', blockedModels: [{ id: '*', until: '2026-12-25T13:00:00Z' }, { id: 'x', until: '2026-12-25T11:00:00Z' }] }),
    file('2026-12-25T09:00:00Z', 'codex', { percentWeekly: 18, source: 'measured' }),
    file('2026-12-25T11:00:00Z', 'nuevo', { percentWeekly: 90, resetsWeeklyAt: '2026-12-25T11:30:00Z', source: 'measured' }),
  ], now);
  assert.equal(q.codex.weekly, 18);
  assert.deepEqual(q.codex.blocked.map((b) => b.id), ['*']);
  assert.equal(q.nuevo.weekly, 0);
});
test('cuota desconocida: usa la última guardada; si ya se renovó, 0', () => {
  const q = () => ({ claude: { weekly: null, h5: null, source: 'unknown', at: now } });
  const h = (r) => [{ at: 5, p: { claude: 85 }, r: { claude: r } }, { at: 9, p: { codex: 1 } }];
  const a = fillFromHistory(q(), h('2026-12-26T00:00:00Z'), now).claude;
  assert.deepEqual([a.weekly, a.level, a.at], [85, 'warning', 5]);
  assert.equal(fillFromHistory(q(), h('2026-12-25T00:00:00Z'), now).claude.weekly, 0);
  assert.equal(fillFromHistory(q(), [], now).claude.weekly, null);
});
test('modelos: orden de Orchestra, sin los caídos ni los bloqueados', () => {
  const ok = (s) => ({ ok: true, s, at: now - 1000 }), bad = { ok: false, at: now - 1000 };
  const h = (...hist) => ({ ...hist.at(-1), hist });
  const r = rankModels({
    catalog: [...'abcde'].map((id) => ({ provider: 'opencode', id })).concat({ provider: 'codex', id: 'x' }),
    health: { 'opencode:a': h(bad, bad, ok(6)), 'opencode:b': h(ok(6)), 'opencode:c': h(ok(6), bad), 'opencode:d': h(ok(6)), 'opencode:e': h(ok(6), ok(6), ok(6)) },
    blocked: { 'opencode:d': { until: now + 1000 } },
  }, ['a', 'b'], now);
  assert.deepEqual([r.total, r.available, r.list.map((m) => m.id)], [5, 3, ['e', 'b', 'a', 'd', 'c']]);
  assert.deepEqual([r.list[2].okDays, r.list[2].tries, r.list[3].state], [1, 3, 'bloqueado · no responde']);
});
test('tablero: "running" viejo queda sin actualizar', () => {
  const md = '- finished · **a** (G, Codex x, effort low): t — now: done — report: .orchestra/reports/r.md\n- running · **b** (G, Codex x, effort low): t — now: x\n## Notes\n- **a** → **b**: hola';
  assert.deepEqual(parseBoard(md, 2 * 3600e3).map((t) => [t.state, t.report]), [['terminada', '.orchestra/reports/r.md'], ['sin actualizar', null]]);
  assert.equal(parseBoard(md, 1000)[1].state, 'en curso');
});
test('revisiones: reconoce al revisor y descarta el resto', () => {
  const md = (n) => `# ${n} — finished\n\n- Agent: OpenCode · m · effort -\n\n## Task\nReview the work of agent "x" (Codex). Read\n\n## Summary\nTodo **bien**.\n`;
  const r = parseReview(md('review-x'), '20261210-1950-opencode-2.md');
  assert.deepEqual([r.target, r.targetProvider, r.summary, new Date(r.at).toISOString()], ['x', 'Codex', 'Todo bien.', '2026-12-10T19:50:00.000Z']);
  assert.equal(parseReview('# mat-u3 — finished\n\n## Task\nEscribe\n', 'a.md'), null);
});
test('lanzamientos: solo 7 días y agy cuenta como antigravity', () => {
  const at = '2026-12-24T00:00:00Z';
  assert.deepEqual(countLaunches([{ at, provider: 'agy', result: 'ok' }, { at, provider: 'agy', result: 'stopped' }, { at: '2026-12-01T00:00:00Z', provider: 'codex', result: 'ok' }], now), { antigravity: { ok: 1, fail: 1 } });
});
test('lectura directa: gana al hub en Codex aunque sea más antigua; en Claude gana la más nueva', () => {
  const hub = [file('2026-12-25T11:59:00Z', 'codex', { percentWeekly: 17, source: 'measured' }), file('2026-12-25T11:59:00Z', 'claude', { percentWeekly: 20, source: 'measured' })];
  const d = (percentWeekly) => ({ at: '2026-12-25T10:00:00Z', q: { percentWeekly, source: 'measured' } });
  const q = mergeQuotas(hub, now, { codex: d(3), claude: d(9) });
  assert.deepEqual([q.codex.weekly, q.claude.weekly], [3, 20]);
});
test('Claude: porcentajes y fechas de /usage', () => {
  const t = +new Date(2026, 11, 27, 15, 0);
  const local = (...a) => new Date(...a).toISOString();
  const q = parseClaude(JSON.stringify({ result: 'x\n\nCurrent session: 45% used · 4h 29m of 5h · resets Dec 27, 3:40pm (America/Santiago)\nCurrent week (all models): 20% used · day 3 of 7 · resets Jan 1, 2027, 2pm (America/Santiago)\n' }), t);
  assert.deepEqual([q.percent5h, q.resets5hAt, q.percentWeekly, q.resetsWeeklyAt], [45, local(2026, 11, 27, 15, 40), 20, local(2027, 0, 1, 14)]);
  assert.equal(claudeDate('Jan 2, 12am', t), local(2027, 0, 2, 0));
  assert.equal(claudeDate('1am', t), local(2026, 11, 28, 1));
  assert.throws(() => parseClaude('{"result":"hola"}', t));
});
test('Codex y Antigravity: ventanas por duración y grupo Gemini primero', () => {
  const c = parseCodex('{"id":1,"result":{}}\n{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":7,"windowDurationMins":300,"resetsAt":1798412963},"secondary":{"usedPercent":4,"windowDurationMins":10080,"resetsAt":1798999763},"planType":"plus"}}}\n');
  assert.deepEqual([c.percent5h, c.percentWeekly, c.plan], [7, 4, 'plus']);
  assert.throws(() => parseCodex('{"id":2,"error":{"message":"sin sesión"}}'), /sin sesión/);
  const b = (window, remaining_fraction, reset_time) => ({ window, remaining_fraction, reset_time });
  const a = parseAntigravity(JSON.stringify({ command: { data: { groups: [{ name: 'Claude and GPT models', buckets: [b('weekly', 1)] }, { name: 'Gemini Models', buckets: [b('weekly', 0.414, '2026-12-29T11:04:16Z'), b('5h', 0.7254)] }] } } }));
  assert.deepEqual([a.percentWeekly, a.percent5h, a.resetsWeeklyAt, a.others[0].percentWeekly], [59, 27, '2026-12-29T11:04:16.000Z', 0]);
});
test('proveedores apagados: nombres entre comillas, agy es antigravity; sin archivo, ninguno', () => {
  assert.deepEqual([...parseOff('["codex", "agy"]')], ['codex', 'antigravity']);
  assert.equal(parseOff('').size, 0);
});
