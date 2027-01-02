import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  component: 'Pane',
  requestId: 'orchestra',
  props: { title: 'Orchestra', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 } },
} as const

const FOLDS: Record<string, string> = { claude: 'Claude', codex: 'Codex', agy: 'Gemini (AGY)', opencode: 'OpenCode', copilot: 'Copilot', kimi: 'Kimi', activity: 'Actividad' }
const esc = (text: string) => text.replace(/[()]/g, '\\$&')

/** Opens every folded provider (and Activity) the pane shows; an open one stays open. */
const expandAll = async (ui: any) => {
  for (const [key, title] of Object.entries(FOLDS)) {
    if (await ui.find({ type: 'Text', text: new RegExp(`^▸ ${esc(title)}`) })) await ui.press({ key: `fold-${key}` })
  }
}

test('a spawned agent and a board note show in the pane on every surface', async ($, on) => {
  mock.clock(on, { now: Date.parse('2099-01-01T08:00:00Z') })
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'a1' }))
  await $.agent.spawn({ prompt: 'Make the buttons', description: 'buttons', subagentType: 'orchestra:builder' })

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', text: 'nav.html is mine' })
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('nav.html is mine')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE })
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /buttons/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /esfuerzo medium/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the pane shows what is left of the 5-hour and weekly limits and when they reset', async ($, on) => {
  mock.clock(on, { now: Date.parse('2099-01-01T08:00:00Z') })
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2099-01-01T12:00:00Z' },
      { kind: 'seven_day', percentUsed: 92, resetsAt: '2099-01-05T12:00:00Z' },
    ],
    changed: ['rateLimits'],
  })
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /5h .*77% libre/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Sem .*8% libre/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /se reinicia .*\(en \d+d/ })).toBeDefined()
  await ui.unmount()
})

test('the pane shows the hand-offs, the file each agent edits and who waits on whom', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `a${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'nav', description: 'nav', subagentType: 'orchestra:builder' })
  await $.agent.spawn({ prompt: 'footer', description: 'footer', subagentType: 'orchestra:builder' })

  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'a1' })
  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'a2' })
  expect(String(refused.text ?? refused.deny ?? '')).toContain('nav')
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: 'add the footer link', agentId: 'a2' })
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'a1' })
  expect(String(board.result)).toContain('For you:\nfooter → nav: add the footer link')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE })
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /✎ edita src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /footer → nav: wants src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /footer → nav: add the footer link/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /orchestrator → nav/ })).toBeDefined()
    await ui.unmount()
  }
})

const CODEX_CACHE = JSON.stringify({
  models: [
    { slug: 'gpt-6.1-sol', description: 'Workhorse', context_window: 500000, visibility: 'list', supported_reasoning_levels: [{ effort: 'medium' }, { effort: 'high' }] },
    { slug: 'hidden', visibility: 'hide' },
  ],
})

const CODEX_STREAM = [
  { type: 'turn.started' },
  { type: 'item.started', item: { type: 'command_execution', command: "/bin/zsh -lc 'npm test'" } },
  { type: 'item.completed', item: { type: 'file_change', changes: [{ path: '/p/src/api.ts', kind: 'update' }] } },
  { type: 'item.completed', item: { type: 'agent_message', text: 'Changed src/api.ts.\nTO nav: api.ts now exports fetchMenu' } },
  { type: 'turn.completed', usage: { input_tokens: 42000 } },
]
  .map(l => JSON.stringify(l))
  .join('\n')

test('an external Codex agent runs in the background, shows in the pane, claims what it edits and reports on the board', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on)
  on('process.run', (_$, e) => ({ value: {
    exitCode: e.argv.join(' ').includes('codex') ? 0 : 1,
    stdout: e.argv.join(' ').includes('codex') ? CODEX_CACHE : '',
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  } }) as never)
  let argv: readonly string[] = []
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  on('process.spawn', async function* (_$, e) {
    argv = e.argv
    yield { stream: 'stdout' as const, text: CODEX_STREAM.slice(0, 150) }
    await gate
    yield { stream: 'stdout' as const, text: `${CODEX_STREAM.slice(150)}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)
    return { text: e.text } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const unknown = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', task: 'x', label: 'g' })
  expect(String(unknown.result)).toContain('not installed')

  const started = await $.tool.call({
    tool: 'mcp__orchestra__delegate',
    provider: 'codex',
    model: 'gpt-6.1-sol',
    effort: 'high',
    fast: true,
    label: 'codex-api',
    task: 'Add fetchMenu to src/api.ts',
    files: ['/p/src/api.ts'],
  })
  expect(String(started.result)).toContain('Started Codex agent "codex-api"')
  expect(argv.join(' ')).toContain('model_reasoning_effort="high"')
  expect(argv.join(' ')).toContain('service_tier="priority"')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /1 en curso · Codex 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● codex-api/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gpt-6\.1-sol · esfuerzo high · fast/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /encargo de orchestrator: Add fetchMenu/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✎ edita src\/api\.ts/ })).toBeDefined()
  await ui.unmount()

  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/api.ts', agentId: 'claude-1' })
  expect(String(refused.deny ?? '')).toContain('codex-api')

  release()
  await new Promise(resolve => setTimeout(resolve, 50))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('codex-api → nav: api.ts now exports fetchMenu')
  expect(String(board.result)).toMatch(/codex-api → orchestrator: Report: \.orchestra\/reports\/[\d-]+-codex-1\.md\. Changed src\/api\.ts\./)
  expect(argv.join(' ')).toMatch(/-o \.orchestra\/reports\/[\d-]+-codex-1\.md/)
  expect(submitted.join('\n')).toContain('external agent "codex-api"')
  const after = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE })
  await expandAll(after)
  expect(await after.find({ type: 'Text', text: /↔ orchestrator, nav/ })).toBeDefined()
  await after.unmount()
})

test('an Antigravity (Gemini) agent streams its tool steps into the pane and its answer onto the board', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on, {
    catalog: [{ provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini 3.8 Flash (High)', window: 1_000_000, efforts: [] }],
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  let argv: readonly string[] = []
  let release = () => {}
  const gate = new Promise<void>(resolve => (release = resolve))
  on('process.spawn', async function* (_$, e) {
    argv = e.argv
    const step = { conversation_id: 'c', step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_to_file', tool_info: { parameters: { TargetFile: '/p/docs/survey.md' } } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'init', init: { model: 'gemini-3.8-flash-high' } })}\n${JSON.stringify({ event: 'step_update', step_update: step })}\n` }
    await gate
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Wrote docs/survey.md' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-3.8-flash-high', label: 'gemini-survey', task: 'Survey the repo into docs/survey.md' })
  expect(String(started.result)).toContain('effort high')
  expect(argv.join(' ')).toContain('--model gemini-3.8-flash-high')
  expect(argv.join(' ')).not.toContain('--effort')
  expect(argv.join(' ')).toContain('--sandbox --dangerously-skip-permissions')
  await new Promise(resolve => setTimeout(resolve, 20))

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE })

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /Gemini \(AGY\) 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /● gemini-survey/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /write_to_file docs\/survey\.md/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1000k/ })).toBeDefined()
  await ui.unmount()

  release()
  await new Promise(resolve => setTimeout(resolve, 50))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('gemini-survey → orchestrator: Report: .orchestra/reports/')
  expect(String(board.result)).toContain('Wrote docs/survey.md')
})

test('agents sit in groups with their goal, split by Claude, Codex and Gemini, on the terminal and the desktop', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on, {
    catalog: [{ provider: 'codex', id: 'gpt-6-luna', name: 'Fast', window: 272_000, efforts: ['medium'] }],
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('process.spawn', async function* () {
    await new Promise(() => {})
    return { value: { code: 0, signal: null } } as never
  })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `a${++n}` }))
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'group', group: 'UI', text: 'Builds the nav bar and footer' })
  await $.agent.spawn({ prompt: 'nav', description: 'UI: nav bar', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'check', description: 'QA: review', subagentType: 'orchestra:reviewer' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'footer', task: 'Build the footer', group: 'UI' })

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'UI', text: 'use the new tokens', agentId: 'a2' } as never)
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'a1' } as never)
  expect(String(board.result)).toContain('review → UI: use the new tokens')
  expect(String(board.result)).toContain('UI: Builds the nav bar and footer')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /▣ UI/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ UI · 2\/2 en curso/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Builds the nav bar and footer/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ QA/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ · 2 en curso · 0 listos · nav bar, review$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^ · 1 en curso · 0 listos · footer$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /en curso · Claude 2 · Codex 1/ })).toBeDefined()
    await ui.unmount()
  }
})

test('agents nobody grouped get a group and a goal by themselves', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-haiku-5-5', agentId: `b${++n}` }))
  await $.agent.spawn({ prompt: 'Fix the typos in README', description: 'typos', subagentType: 'orchestra:polisher' } as never)
  await $.agent.spawn({ prompt: 'Build the checkout form', description: 'Shop: checkout', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Wire the form to the API', description: 'api wiring', subagentType: 'general-purpose', parentAgentId: 'b2' } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /▣ Polish/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Fixes wording, typos and formatting/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /▣ Shop · \d\/2 en curso/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Working on: Build the checkout form/ })).toBeDefined()
    await ui.unmount()
  }
})

const memoryFs = (on: Parameters<Parameters<typeof test>[1]>[1]) => {
  const files = new Map<string, string>()
  // The engine hands hooks absolute paths under the session's folder; keys stay project-relative.
  const key = (path: string) => path.replace(/\\/g, '/').replace(/^.*?(?=\.orchestra\/)/, '')
  on('fs.exists', (_$, e) => ({ value: files.has(key(e.path)) }) as never)
  on('fs.read', (_$, e) => (files.has(key(e.path)) ? { value: files.get(key(e.path)) } : { deny: 'missing' }) as never)
  on('fs.write', (_$, e) => {
    files.set(key(e.path), e.text)
    return { value: undefined } as never
  })
  return files
}

const bootWith = async ($: Parameters<Parameters<typeof test>[1]>[0], on: Parameters<Parameters<typeof test>[1]>[1], catalog: unknown[]) => {
  mock.clock(on, { now: Date.parse('2099-03-04T05:06:00Z') })
  mock.store(on, { catalog })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
}

test('an external agent leaves a Markdown report for its reader, the board file stays current, and another model reviews it', async ($, on) => {
  const files = memoryFs(on)
  await bootWith($, on, [{ provider: 'codex', id: 'gpt-6.1-sol', name: 'Workhorse', window: 500_000, efforts: ['high'] }])
  const reviews: string[] = []
  on('agent.spawn', (_$, e) => {
    const raw = e as never as Record<string, unknown>
    reviews.push(`${String(raw.subagentType ?? raw.subagent_type)} | ${e.description} | ${e.prompt}`)
    return { model: 'claude-sonnet-5-5', agentId: `r${reviews.length}` }
  })
  const submitted: string[] = []
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)
    return { text: e.text } as never
  })
  on('process.spawn', async function* (_$, e) {
    const out = e.argv[e.argv.indexOf('-o') + 1] ?? ''
    files.set(out, '## Summary\nAdded fetchMenu.\n## Messages\nTO UI: menu API ready')
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'short' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'api', task: 'Add fetchMenu', group: 'API', reportTo: 'UI', review: 'claude', files: ['/p/src/api.ts'] } as never)
  expect(files.get('.orchestra/BOARD.md') ?? '').toContain('**api** (API, Codex')
  await new Promise(resolve => setTimeout(resolve, 60))

  const report = [...files.entries()].find(([path]) => path.startsWith('.orchestra/reports/'))
  expect(report?.[0]).toBe('.orchestra/reports/20990304-0506-codex-1.md')
  expect(report?.[1]).toContain('# api — finished')
  expect(report?.[1]).toContain('report for: UI · reviewed by: Claude')
  expect(report?.[1]).toContain('Added fetchMenu.')
  expect(files.get('.orchestra/.gitignore')).toBe('*\n')
  expect(files.get('.orchestra/BOARD.md') ?? '').toContain('**api** → **UI**: menu API ready')

  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('api → UI: Report: .orchestra/reports/20990304-0506-codex-1.md')
  expect(submitted.join('\n')).toContain('Review: started an orchestra:reviewer')
  expect(reviews[0]).toMatch(/^orchestra:reviewer \| API: review api \| Review the work of agent "api".*codex-1\.md/)

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)

  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /▤ informe: \.orchestra\/reports\/20990304-0506-codex-1\.md/ })).toBeDefined()
  await ui.unmount()
})

test('an agent that ends without any report is marked failed and still leaves a report file with its activity', async ($, on) => {
  const files = memoryFs(on)
  await bootWith($, on, [{ provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini', window: 1_000_000, efforts: [] }])
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('process.spawn', async function* () {
    const step = { state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: {} } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'step_update', step_update: step })}\n${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', label: 'gemini-web', task: 'Audit the web folder', write: false } as never)
  await new Promise(resolve => setTimeout(resolve, 60))

  const report = [...files.entries()].find(([path]) => path.startsWith('.orchestra/reports/'))?.[1] ?? ''
  expect(report).toContain('# gemini-web — FAILED')
  expect(report).toContain('ended without a report (last step: run_command)')
  expect(report).toContain('- run_command')
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' })
  expect(String(board.result)).toContain('gemini-web → orchestrator: FAILED (ended without a report')
})

const OPENCODE_MODELS = 'github-copilot/claude-sonnet-5.5\nopencode/big-pickle\nopencode/deepseek-v4.1-flash-free\nopencode/nemotron-3-ultra-free\n'
const KIMI_TOML = '[models."kimi-code/k3"]\nprovider = "managed:kimi-code"\nmax_context_size = 1048576\ndisplay_name = "K3"\n\n[thinking]\nenabled = true\n'

test('OpenCode, Copilot and Kimi models are read from their CLIs, and a model the account refuses stops being offered', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: Date.parse('2099-03-04T05:06:00Z') })
  mock.store(on)
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const stdout = cmd.includes('opencode models') ? OPENCODE_MODELS : cmd.includes('copilot --version') ? '1.2.0' : cmd.includes('kimi-code/config.toml') ? KIMI_TOML : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'c1' }))
  on('tool.call', () => ({ result: 'ok' }))
  const runs: string[] = []
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    runs.push(cmd)
    if (cmd.includes('--model claude-sonnet-5.5')) {
      yield { stream: 'stderr' as const, text: 'Error: Model "claude-sonnet-5.5" from --model flag is not available.\n' }
      return { value: { code: 1, signal: null } } as never
    }
    if (cmd.includes('copilot')) {
      yield { stream: 'stdout' as const, text: `${JSON.stringify({ type: 'assistant.message', data: { model: 'gpt-5.6-luna', content: 'Reviewed.' } })}\n${JSON.stringify({ type: 'result', exitCode: 0, usage: { premiumRequests: 1 } })}\n` }
      return { value: { code: 0, signal: null } } as never
    }
    const lines = [
      { type: 'tool_use', part: { tool: 'write', state: { input: { path: 'src/hello.ts', content: 'x' } } } },
      { type: 'step_finish', part: { tokens: { input: 1200, cache: { read: 300 } } } },
      { type: 'text', part: { text: 'Wrote src/hello.ts\nTO orchestrator: done' } },
    ]
    yield { stream: 'stdout' as const, text: `${JSON.stringify(lines[0])}\n` }
    await new Promise(resolve => setTimeout(resolve, 30))
    yield { stream: 'stdout' as const, text: `${lines.slice(1).map(l => JSON.stringify(l)).join('\n')}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const oc = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', model: 'nope', task: 'x' } as never)
  expect(String(oc.result)).toContain('Available: opencode/big-pickle, opencode/deepseek-v4.1-flash-free, opencode/nemotron-3-ultra-free.')
  const kimi = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', model: 'nope', task: 'x' } as never)
  expect(String(kimi.result)).toContain('Available: kimi-code/k3.')

  const started = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', model: 'opencode/big-pickle', label: 'pickle', task: 'Write src/hello.ts' } as never)
  expect(String(started.result)).toContain('Started OpenCode agent "pickle"')
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(runs[0]).toContain('opencode run --format json --auto -m opencode/big-pickle')
  // A relative path from OpenCode is claimed as the absolute one Claude agents edit.
  await $.agent.spawn({ prompt: 'p', description: 'other', subagentType: 'orchestra:builder' } as never)
  const refused = await $.tool.call({ tool: 'Edit', file_path: '/p/src/hello.ts', agentId: 'c1' } as never)
  expect(String(refused.deny ?? '')).toContain('pickle')
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /▾ OpenCode/ })).toBeDefined()
  await ui.unmount()
  await new Promise(resolve => setTimeout(resolve, 60))
  const board = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)
  expect(String(board.result)).toContain('pickle → orchestrator: Report:')

  // Copilot is always auto: a named model and an effort are dropped, never passed.
  const cp = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'copilot', model: 'claude-sonnet-5.5', effort: 'high', label: 'cp', task: 'Review' } as never)
  expect(String(cp.result)).toContain('model auto')
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(runs[1]).toContain('copilot -p')
  expect(runs[1]).not.toContain('--model')
  expect(runs[1]).not.toContain('--reasoning-effort')
  const after = await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)
  expect(String(after.result)).toContain('cp → orchestrator: Report:')
  expect(String(after.result)).toContain('Reviewed.')
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'copilot', write: false, label: 'cp2', task: 'Review' } as never)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(runs[2]).toContain('--deny-tool=write')
  // An OpenCode task that names no model runs on the first ranked model installed: the free DeepSeek one.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'opencode', label: 'ds', task: 'Draft', write: false } as never)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(runs[3]).toContain('-m opencode/deepseek-v4.1-flash-free')
  // Two Copilot tasks ran (cp and cp2): each spent a premium request.
  const pane = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)
  await expandAll(pane)
  expect(await pane.find({ type: 'Text', text: /2 solicitudes premium este mes · contadas por el mod/ })).toBeDefined()
  await pane.unmount()
})

test('a model out of credits is left out alone, not its whole CLI, and a sign-in refusal shuts the CLI', async ($, on) => {
  memoryFs(on)
  await bootWith($, on, [
    // Flash is listed first and fits Sonnet's tier, yet the retry must go to Gemini 4 Hydrogen high.
    { provider: 'agy', id: 'gemini-3.8-flash-high', name: 'Gemini Flash', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'gemini-4-hydrogen-medium', name: 'Hydrogen M', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen H', window: 1_000_000, efforts: [] },
    { provider: 'agy', id: 'claude-sonnet-4-6', name: 'Sonnet', window: 200_000, efforts: ['low'] },
    { provider: 'kimi', id: 'kimi-code/k3', name: 'K3', window: 1_000_000, efforts: [] },
  ])
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    if (cmd.includes('kimi')) {
      yield { stream: 'stderr' as const, text: 'error: failed to run prompt: provider.auth_error: 403 Your current subscription does not have access to Kimi Code right now.\n' }
      return { value: { code: 1, signal: null } } as never
    }
    const ok = cmd.includes('gemini')
    const line = ok ? { event: 'result', result: { status: 'SUCCESS', response: 'Read it.' } } : { event: 'error', error: { message: 'Your AI credits balance is too low to continue.' } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` }
    return { value: { code: ok ? 0 : 1, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'claude-sonnet-4-6', label: 'agy-sonnet', task: 'Read' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', model: 'kimi-code/k3', label: 'k', task: 'Read' } as never)
  await new Promise(resolve => setTimeout(resolve, 80))

  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await expandAll(ui)
  expect(await ui.find({ type: 'Text', text: /claude-sonnet-4-6 refused by the account, retrying on gemini-4-hydrogen-high/ })).toBeDefined()
  await ui.unmount()
  expect(board).toContain('agy-sonnet → orchestrator: Report:')
  expect(board).toContain('Read it.')
  const sonnet = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'claude-sonnet-4-6', task: 'x' } as never)
  expect(String(sonnet.result)).toContain('credits balance is too low')
  const kimi = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'kimi', task: 'x' } as never)
  expect(String(kimi.result)).toContain('kimi is refusing this account right now')
  // Routing never recommends Flash: out of every tier, and named as ruled out.
  const routing = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(x => x.id === 'orchestra:routing')?.text ?? ''
  const tiers = routing.slice(routing.indexOf('Tiers (provider:model):'), routing.indexOf('Cost:'))
  expect(tiers).not.toContain('flash')
  expect(tiers).toContain('agy:gemini-4-hydrogen-high')
  expect(routing).toContain('The person ruled out, never pick: gemini-3.8-flash-high')
})

test('Codex offers only the newest model of each line, read live from the CLI', async ($, on) => {
  memoryFs(on)
  mock.clock(on, { now: 0 })
  mock.store(on)
  const models = ['gpt-5.6-sol', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-5.6-terra', 'gpt-6.1-terra', 'gpt-5.6-luna', 'gpt-6-luna']
  const debug = `warning: noise\n${JSON.stringify({ models: [...models.map(slug => ({ slug, visibility: 'list', context_window: 272000 })), { slug: 'codex-auto-review', visibility: 'hide' }] })}`
  const asked: string[] = []
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    asked.push(cmd)
    const isCodex = cmd.includes('codex debug models')
    return { value: { exitCode: isCodex ? 0 : 1, stdout: isCodex ? debug : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const old = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-5.6-sol', task: 'x' } as never)
  expect(String(old.result)).toContain('Available: gpt-6.1-sol, gpt-6-astra, gpt-6.1-terra, gpt-6-luna.')
})

test('a provider turned off in the hub is never read, offered, probed, delegated to or asked to review', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on, {
    catalog: [
      { provider: 'codex', id: 'gpt-6.2-sol', name: 'Sol', window: 500_000, efforts: ['high'] },
      { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen', window: 1_000_000, efforts: [] },
    ],
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('fs.exists', (_$, e) => ({ value: /PROTOCOL\.md$|providers-off\.json$/.test(e.path) }) as never)
  on('fs.read', (_$, e) => (e.path.endsWith('providers-off.json') ? { value: '["codex"]' } : { deny: 'missing' }) as never)
  on('fs.write', () => ({ value: { isSet: true, version: 1 } }) as never)
  on('fs.list', () => ({ value: [] }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: 'r1' }))
  const ran: string[] = []
  on('process.run', (_$, e) => {
    ran.push(e.argv.join(' '))
    return { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  const spawned: { argv: string; env?: Record<string, string> }[] = []
  on('process.spawn', async function* (_$, e) {
    const raw = e as never as { argv: string[]; env?: Record<string, string>; init?: { env?: Record<string, string> } }
    spawned.push({ argv: raw.argv.join(' '), env: raw.env ?? raw.init?.env })
    yield { stream: 'stdout' as const, text: `${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'Done.' } })}\n` }
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)

  const start = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', task: 'x' } as never)
  expect(String(start.result)).toContain('turned codex off')
  const probe = await $.tool.call({ tool: 'mcp__orchestra__delegate', action: 'probe', provider: 'codex' } as never)
  expect(String(probe.result)).toContain('no models to probe')
  const routing = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(x => x.id === 'orchestra:routing')?.text ?? ''
  expect(routing).not.toMatch(/^- codex/m)
  expect(routing).not.toContain('codex:gpt')
  expect(routing).not.toMatch(/review to codex/)
  expect(routing).toContain('never use for anything, reviews included: codex.')

  // Codex asked as the reviewer: Claude reviews instead. The agent's child carries its claim owner.
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', label: 'g', task: 'Read', review: 'codex' } as never)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(spawned.length).toBe(1)
  expect(spawned[0]?.env?.ORCHESTRA_CLAIM_OWNER ?? '').toMatch(/^claude:[0-9a-f]+:agy-1/)
  expect([...ran, ...spawned.map(s => s.argv)].filter(c => /codex/i.test(c))).toEqual([])
})

test('a long note between agents reaches the board condensed by Haiku, unless Haiku drops a path', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `h${++n}` }))
  const answers = ['nav: use fetchMenu from src/api.ts; footer link goes last.', 'nav: use fetchMenu.']
  on('model.complete', () => ({ value: { isAnswered: true, text: answers.shift() ?? '', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) as never)
  await $.agent.spawn({ prompt: 'nav', description: 'nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'api', description: 'api', subagentType: 'orchestra:builder' } as never)
  const long = `Hello nav, hope it goes well. ${'I finished the API work and wanted to tell you in detail. '.repeat(5)}Please use fetchMenu from src/api.ts and put the footer link last.`

  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'NAV', text: long, agentId: 'h2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: long, agentId: 'h2' } as never)
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 'h1' } as never)).result)
  // "NAV" reached the agent named nav, condensed; the second answer lost src/api.ts, so the original went through.
  expect(board).toContain('api → nav: nav: use fetchMenu from src/api.ts; footer link goes last.')
  expect(board).toContain('api → nav: Hello nav')
})

const TEAM = {
  component: 'Pane',
  requestId: 'orchestra-team',
  props: { title: 'Orchestra · Team', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 } },
} as const

test('the team pane shows who works with whom and sends the person\'s message to an agent', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `t${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Build the footer', description: 'UI: footer', subagentType: 'orchestra:builder' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 't1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 't2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'nav', text: 'add the footer link', agentId: 't2' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'footer', text: 'done, go ahead', agentId: 't1' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    expect(await ui.find({ type: 'Text', text: /footer \(Claude\) ⇄ nav \(Claude\) · 2 msj/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /⏸ footer espera a nav: wants src\/nav\.tsx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✎ nav \(Claude\) edita/ })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await ui.select({ key: 'team-agent', value: 't1' } as never)
  expect(await ui.find({ type: 'Text', text: /✎ edita src\/nav\.tsx/ })).toBeDefined()
  await ui.select({ key: 'team-to', value: 'UI' } as never)
  await ui.input({ key: 'team-message', text: 'ship it by noon' } as never)
  await ui.press({ key: 'team-relay' } as never)
  expect(await ui.find({ type: 'Text', text: /^INACTIVO · 0 resumidos/ })).toBeDefined()
  await ui.unmount()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read', agentId: 't2' } as never)).result)
  expect(board).toContain('you → UI: ship it by noon')
})

test('a note reaches the running Claude agents it names, and Haiku writes an agent status without asking it', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  const sent: { to: unknown; text: string }[] = []
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `d${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  on('ui.status', () => ({ value: undefined }) as never)
  on('session.send', (_$, e) => {
    sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  on('model.complete', () => ({ value: { isAnswered: true, text: 'nav editing src/nav.tsx, not blocked', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }) as never)
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Build the footer', description: 'UI: footer', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Write docs', description: 'Docs: readme', subagentType: 'orchestra:builder' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', agentId: 'd1' } as never)

  // To one agent, and to a group: every running member but the sender, nobody outside it.
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'footer', text: 'link ready', agentId: 'd1' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'UI', text: 'tests pass', agentId: 'd1' } as never)
  expect(sent.map(m => m.text)).toEqual(['[orchestra board] nav → footer: link ready', '[orchestra board] nav → UI: tests pass'])

  // "ui" alone does not slip to another name that merely contains it.
  await $.tool.call({ tool: 'mcp__orchestra__board', action: 'post', to: 'oot', text: 'x', agentId: 'd1' } as never)
  expect(sent.at(-1)?.text).toContain('nav → footer: x')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  await ui.select({ key: 'team-agent', value: 'd1' } as never)
  await ui.press({ key: 'team-status' } as never)
  await ui.select({ key: 'team-to', value: 'footer' } as never)
  await ui.input({ key: 'team-message', text: 'hi' } as never)
  expect(await ui.find({ type: 'Text', text: /footer: hi · entregado a 1/ })).toBeDefined()
  await ui.unmount()
  const board = String((await $.tool.call({ tool: 'mcp__orchestra__board', action: 'read' } as never)).result)
  expect(board).toContain('nav → you: status: nav editing src/nav.tsx, not blocked')
})

test('the routing prompt keeps its text while usage moves inside a step of 10', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  const compose = async () =>
    ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(s => s.id === 'orchestra:routing')?.text ?? ''
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'five_hour', percentUsed: 41 }] } as never)
  const first = await compose()
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'five_hour', percentUsed: 48 }] } as never)
  expect(await compose()).toBe(first)
  expect(first).toContain('- claude: 5h 40%+ used')
})

test('a file two agents work on shows who edits which function and who audits it', async ($, on) => {
  mock.clock(on, { now: 0 })
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-5', agentId: `f${++n}` }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.agent.spawn({ prompt: 'Build the nav', description: 'UI: nav', subagentType: 'orchestra:builder' } as never)
  await $.agent.spawn({ prompt: 'Review the nav', description: 'UI: review nav', subagentType: 'orchestra:reviewer' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', old_string: 'export function NavBar() {\n  return null', new_string: 'x', agentId: 'f1' } as never)
  await $.tool.call({ tool: 'Edit', file_path: '/p/src/nav.tsx', old_string: '  const fetchMenu = async () => {', new_string: 'y', agentId: 'f1' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/src/nav.tsx', agentId: 'f2' } as never)
  await $.tool.call({ tool: 'Read', file_path: '/p/docs/spec.md', agentId: 'f1' } as never)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'orchestra', surface, ...PANE } as never)
    await expandAll(ui)
    expect(await ui.find({ type: 'Text', text: /src\/nav\.tsx · 2 agentes/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /✎ nav \(Claude\) edita · NavBar\(\), fetchMenu\(\)/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /◉ review nav \(Claude\) audita/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /◎ lee docs\/spec\.md/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ctx .* 0k\/200k 0%/ })).toBeDefined()
    await ui.unmount()
  }
})

test('lean mode is on by default for the chat and every agent, and /orchestra lean off turns it off', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on, { catalog: [{ provider: 'codex', id: 'gpt-6-luna', name: 'Fast', window: 272_000, efforts: ['low'] }] })
  memoryFs(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  const roles: string[] = []
  on('agent.register', (_$, e) => {
    roles.push(String((e as never as { prompt: string }).prompt))
    return { value: undefined } as never
  })
  let argv = ''
  on('process.spawn', async function* (_$, e) {
    argv = e.argv.join(' ')
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  expect(roles.every(p => p.includes('Lean rules') && p.includes('Never cut:'))).toBe(true)

  const ids = async () => ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string }[] }).sections.map(x => x.id)
  expect(await ids()).toContain('orchestra:lean')
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', label: 'x', task: 'Fix it' } as never)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(argv).toContain('Lean rules')
  expect(argv).toContain('Never cut:')

  const off = await $.command.run({ command: 'orchestra', args: 'lean off' } as never)
  expect(String((off as { text?: string }).text)).toContain('lean mode off')
  expect(await ids()).not.toContain('orchestra:lean')
})

test('the pane opens with the first prompt at any width, and stays shut once the person closes it', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  const opened: string[] = []
  let placed = false
  on('ui.panes', () => ({ value: placed ? [{ id: 'orchestra', title: 'Orchestra', isShown: true, isFocused: false, isPlaced: true }] : [] }) as never)
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    placed = true
    return { value: { isPlaced: true } } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  await $.prompt.submit({ text: 'hola' } as never)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(opened).toEqual(['orchestra'])
  await $.prompt.submit({ text: 'otra' } as never)
  expect(opened.length).toBe(1)
})

test('a pane the person closed by hand is not reopened by a prompt', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on, { paneClosed: true })
  const opened: string[] = []
  on('ui.panes', () => ({ value: [] }) as never)
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  await $.prompt.submit({ text: 'hola' } as never)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(opened).toEqual([])
})

test('a resumed session shows the chat context at once, before its next reply', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { tokens: 300_000, window: 1_000_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'resume', cwd: '/p' } as never)
  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'terminal', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /Chat .*300k\/1000k \(30%\)/ })).toBeDefined()
  await ui.unmount()
})

test('the Quotas card shows each CLI\'s usage or last refusal, and a used-up model is skipped until the reset it named', async ($, on) => {
  memoryFs(on)
  // 02:00 local time, so "try again at 4:06 AM" is today.
  const start = new Date(2099, 2, 4, 2, 0).getTime()
  const clock = mock.clock(on, { now: start })
  mock.store(on, {
    catalog: [
      { provider: 'codex', id: 'gpt-6.2-sol', name: 'Sol', window: 272_000, efforts: ['high'] },
      { provider: 'agy', id: 'gemini-4-argon-low', name: 'Argon', window: 1_000_000, efforts: [] },
    ],
  })
  const resets = Math.round((start + 2 * 3_600_000) / 1000)
  const rollout = JSON.stringify({
    timestamp: new Date(start - 60_000).toISOString(),
    type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { limit_id: 'codex', primary: { used_percent: 86, window_minutes: 300, resets_at: resets }, secondary: { used_percent: 72, window_minutes: 10080, resets_at: resets + 86_400 }, credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'plus' } },
  })
  const copilot = JSON.stringify({ copilot_plan: 'individual', quota_reset_date_utc: '2099-04-01T00:00:00.000Z', quota_snapshots: { premium_interactions: { percent_remaining: 55.4, remaining: 110, entitlement: 200, unlimited: false } } })
  on('process.run', (_$, e) => {
    const cmd = e.argv.join(' ')
    const stdout = cmd.includes('rollout-') ? rollout : cmd.includes('copilot_internal') ? copilot : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  on('session.cwd', () => ({ value: '/p' }) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('process.spawn', async function* (_$, e) {
    const cmd = e.argv.join(' ')
    const line = cmd.includes('codex')
      ? { type: 'turn.failed', error: { message: 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 4:06 AM.' } }
      : { event: 'error', error: { message: 'Your AI credits balance is too low to continue.' } }
    yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` }
    return { value: { code: 1, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 20))

  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', label: 'sol', task: 'Fix' } as never)
  await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-argon-low', label: 'argon', task: 'Read' } as never)
  await new Promise(resolve => setTimeout(resolve, 80))

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /5h .*86% usado/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Sem .*72% usado/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /desde ~\/\.codex\/sessions/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /110\/200 premium requests left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /CLI completa: limitado · hasta 04:06 \(en 2h 6m\)/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gemini-4-argon-low: sin créditos/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /sin lectura aún: agy \/usage corre en una terminal oculta/ })).toBeDefined()
  await ui.unmount()

  const prompt = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string; text: string }[] }).sections.find(s => s.id === 'orchestra:routing')?.text ?? ''
  expect(prompt).toContain('- codex: 5h 80%+ used (resets 04:00)')
  expect(prompt).toContain('- copilot: about 50% of 200 premium requests left')
  expect(prompt).toContain('until 04:06')

  const blocked = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', task: 'x' } as never)
  expect(String(blocked.result)).toContain('codex is refusing this account right now')
  // Past the reset, the model is offered again.
  await clock.advance(2 * 3_600_000 + 7 * 60_000)
  const again = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', model: 'gpt-6.2-sol', label: 'sol2', task: 'x' } as never)
  expect(String(again.result)).toContain('Started Codex agent "sol2"')
  await new Promise(resolve => setTimeout(resolve, 80))
})

// Screens captured from the real CLIs (python pty, ANSI stripped), shortened.
const CODEX_STATUS = 'Model provider: openai Account: someone@example.com (Plus) Session: 01a1 5h limit: [░░░░░░░░░░░░░░░░░░░░] 0% left (resets 4:06 AM) Weekly limit: [███████████░░░░] 26% left (resets 2:53 AM on 25 Nov) Ask Codex to do anything'
const AGY_USAGE = '└ Models & Quota Account: someone@example.com GEMINI MODELS Models within this group: Gemini 4 Hydrogen, Gemini 3.8 Flash Weekly Limit Remaining [ ████████░░ ] 82.81% Refreshes in 163h 8m Five Hour Limit Remaining [ ████░░░░ ] 39.85% Refreshes in 8m CLAUDE AND GPT MODELS Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B Weekly Limit Remaining [ █████░░░░ ] 49.64% Refreshes in 162h 55m Five Hour Limit Remaining [ ██████████ ] 100.00% Quota available GEMINI 4 ARGON For paid Pro plans, Argon quota is separate. Gemini 4 Argon Weekly Limit [ ░░░░░░░░░░ ] 0.00% Refreshes in 163h 37m │ Within each group, models share a weekly limit (1–37 of 38 lines) esc Close auto · Gemini 4 Hydrogen · xhigh · AI: Out of credits 0% 79%'
const KIMI_USAGE = '╭ Usage ──╮ │ Session usage │ │ No token usage recorded yet. │ │ Plan usage │ │ No usage data available. │ ╰──────╯'

test('codex /status, agy /usage and kimi /usage are read in a hidden terminal and fill the Quotas card', async ($, on) => {
  memoryFs(on)
  const start = new Date(2099, 10, 18, 2, 0).getTime()
  mock.clock(on, { now: start })
  mock.store(on, {
    catalog: [
      { provider: 'codex', id: 'gpt-6.2-sol', name: 'Sol', window: 272_000, efforts: ['high'] },
      { provider: 'agy', id: 'gemini-4-argon-low', name: 'Argon', window: 1_000_000, efforts: [] },
      { provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen', window: 1_000_000, efforts: [] },
      { provider: 'agy', id: 'claude-opus-5-5-high', name: 'Opus', window: 200_000, efforts: [] },
      { provider: 'kimi', id: 'kimi-code/k3', name: 'K3', window: 1_000_000, efforts: [] },
    ],
    // An earlier failed run left Hydrogen marked out of credits; its group has room now, so the reading lifts it.
    blocked: { 'agy:gemini-4-hydrogen-high': { reason: 'Your AI credits balance is too low to continue.', until: start + 72 * 3_600_000, kind: 'credits', at: start - 3_600_000 } },
  })
  const runs: { argv: string; stdin?: string }[] = []
  on('process.run', (_$, e) => {
    const argv = e.argv.join(' ')
    runs.push({ argv, stdin: e.init?.stdin })
    const pty = argv.includes('python3 -I -')
    const stdout = pty && argv.includes('/status') ? CODEX_STATUS : pty && argv.includes(' agy /usage') || (pty && argv.endsWith('agy')) ? AGY_USAGE : pty && argv.endsWith('kimi') ? KIMI_USAGE : ''
    return { value: { exitCode: stdout ? 0 : 1, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.start', () => ({ cwd: '/p' }) as never)
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  await new Promise(resolve => setTimeout(resolve, 30))

  // The usage commands run in a pseudo-terminal from the home folder, Codex without its update check.
  const codexRun = runs.find(r => r.argv.includes('/status'))
  expect(codexRun?.argv).toContain('cd ~')
  expect(codexRun?.argv).toContain('codex -c check_for_update_on_startup=false')
  expect(codexRun?.stdin).toContain('pty.fork()')

  const ui = await $.ui.mount({ plugin: 'orchestra', surface: 'desktop', ...PANE } as never)
  expect(await ui.find({ type: 'Text', text: /5h .*100% usado/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Sem .*74% usado.*se reinicia Mié 02:53/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /desde codex \/status$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Gemini 4 Argon$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Claude and GPT models · Claude Opus 5\.5, Claude Sonnet 5\.5, GPT-OSS 120B/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /AI credits: out of credits/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /gemini-4-argon-low: limitado · hasta Mar 21:37/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /No usage data available/ })).toBeDefined()
  await ui.unmount()

  // Codex at 100% of its 5-hour window: the whole CLI waits for 04:06. Argon waits for its weekly refresh; Hydrogen is free again.
  const codex = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'codex', task: 'x' } as never)
  expect(String(codex.result)).toContain('5h limit used up')
  const argon = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', model: 'gemini-4-argon-low', task: 'x' } as never)
  expect(String(argon.result)).toContain('Gemini 4 Argon: Week limit used up')
  expect(String(argon.result)).toContain('Available: gemini-4-hydrogen-high, claude-opus-5-5-high')
})

test('saver mode joins the prompt from 75% of the weekly Claude limit, and /orchestra saver overrides it', async ($, on) => {
  mock.clock(on, { now: 0 })
  mock.store(on)
  on('prompt.compose', () => ({ sections: [] }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const ids = async () => ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string }[] }).sections.map(x => x.id)
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'five_hour', percentUsed: 90 }, { kind: 'seven_day', percentUsed: 74 }] } as never)
  expect(await ids()).not.toContain('orchestra:saver')
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'seven_day', percentUsed: 76, resetsAt: '2099-01-05T12:00:00Z' }] } as never)
  expect(await ids()).toContain('orchestra:saver')
  const off = await $.command.run({ command: 'orchestra', args: 'saver off' } as never)
  expect(String((off as { text?: string }).text)).toContain('saver mode off (weekly Claude 76% used')
  expect(await ids()).not.toContain('orchestra:saver')
  await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind: 'seven_day', percentUsed: 10 }] } as never)
  await $.command.run({ command: 'orchestra', args: 'saver on' } as never)
  expect(await ids()).toContain('orchestra:saver')
})

test('a quota alert shows once at 75% and once at 90% of each window, and rearms when the window resets', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2099-01-01T08:00:00Z') })
  mock.store(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  const toasts: string[] = []
  const lines: string[] = []
  on('ui.toast', (_$, e) => { toasts.push(e.text); return { value: undefined } as never })
  on('ui.log', (_$, e) => { lines.push((e as never as { text: string }).text); return { value: undefined } as never })
  const at = async (percentUsed: number, resetsAt = '2099-01-01T12:00:00Z', kind = 'five_hour') => {
    const before = toasts.length
    await $.session.measure({ changed: ['rateLimits'], rateLimits: [{ kind, percentUsed, resetsAt }] } as never)
    return toasts.slice(before).join('\n')
  }
  expect(await at(74)).toBe('')
  expect(await at(77)).toMatch(/Claude: cuota 5h al 77% \(pasó 75%\), se reinicia/)
  expect(await at(80)).toBe('')
  expect(await at(91)).toMatch(/al 91% \(pasó 90%\)/)
  expect(await at(99)).toBe('')
  // Each window counts on its own.
  expect(await at(76, '2099-01-05T12:00:00Z', 'seven_day')).toMatch(/cuota Sem al 76%/)
  await clock.advance(5 * 3_600_000)
  expect(await at(78, '2099-01-01T17:00:00Z')).toMatch(/al 78% \(pasó 75%\)/)
  expect(lines).toEqual(toasts)
})

test('a session another Orchestra started (hop 1) refuses to delegate to an external CLI or to hand off', async ($, on) => {
  memoryFs(on)
  await bootWith($, on, [{ provider: 'agy', id: 'gemini-4-hydrogen-high', name: 'Hydrogen', window: 1_000_000, efforts: [] }])
  on('env.get', (_$, e) => ({ value: (e as never as { name: string }).name === 'ORCHESTRA_HOP' ? '1' : undefined }) as never)
  on('prompt.compose', () => ({ sections: [] }) as never)
  let spawned = false
  on('process.spawn', async function* () {
    spawned = true
    return { value: { code: 0, signal: null } } as never
  })
  await $.session.start({ source: 'startup', cwd: '/p' } as never)
  const out = await $.tool.call({ tool: 'mcp__orchestra__delegate', provider: 'agy', label: 'x', task: 'Fix it' } as never)
  expect(String(out.result)).toContain('hop 1')
  expect(spawned).toBe(false)
  const ids = ((await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [], sections: [] } as never)) as { sections: { id: string }[] }).sections.map(x => x.id)
  expect(ids).toContain('orchestra:hop')
})

test('a new session starts the web panel and shows it once in the app browser, waiting for the server', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2099-03-04T05:06:00Z') })
  mock.store(on, { catalog: [] })
  for (const name of ['agent.register', 'tool.register', 'command.register'] as const) on(name, () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('session.usage', () => ({ value: { rateLimits: [], context: { window: 200_000 } } }) as never)
  on('session.cwd', () => ({ value: 'D:\\p' }) as never)
  on('session.start', () => ({ cwd: 'D:\\p' }) as never)
  on('env.get', () => ({ value: undefined }) as never)
  on('fs.exists', (_$, e) => ({ value: String((e as never as { path: string }).path).endsWith('PROTOCOL.md') }) as never)
  const started: string[] = []
  on('process.run', (_$, e) => {
    const line = (e as never as { argv: string[] }).argv.join(' ')
    if (line.includes('servidor.mjs')) started.push(line)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } as never
  })
  let isUp = false
  on('http.fetch', () => ({ value: { status: isUp ? 200 : 500, ok: isUp, headers: {}, text: '' } }) as never)
  const calls: string[] = []
  let tab = ''
  on('tool.call', (_$, e) => {
    const tool = String(e.tool)
    if (!tool.startsWith('mcp__Claude_Browser__') && !tool.startsWith('mcp__ccd_view__')) return { result: '', text: '' } as never
    calls.push(tool.split('__').at(-1)!)
    if (tool.endsWith('preview_start')) tab = String((e as never as { url: string }).url)
    const text = tool.endsWith('tabs_context') ? `{"tabs":["${tab}"]}` : '{"navOk": true}'
    return { result: text, text } as never
  })
  await $.session.start({ cwd: 'D:\\p', surface: null, isInteractive: false } as never)
  await clock.advance(4_000)
  expect(started.length).toBe(1)
  expect(started[0]).toMatch(/"--raiz=D:\\Plugin"/)
  expect(started[0]).not.toMatch(/--abrir/)
  expect(calls).toEqual([])
  isUp = true
  await clock.advance(6_000)
  expect(calls).toEqual(['tabs_context', 'preview_start', 'show_pane'])
  // A resumed session that still has the tab leaves the person's view alone.
  await $.session.start({ cwd: 'D:\\p', surface: null, isInteractive: false } as never)
  await clock.advance(6_000)
  expect(calls.slice(3)).toEqual(['tabs_context'])
})
