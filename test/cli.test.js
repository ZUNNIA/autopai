import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { parseCliArgs } from '../src/lib/util.js'

const cli = path.resolve('src/cli.js')

test('collects repeated classification and priority flags', () => {
  const { command, options } = parseCliArgs([
    'identify',
    '--classification', 'code-smell',
    '--classification=architecture',
    '--priority', 'urgent,important'
  ])
  assert.equal(command, 'identify')
  assert.deepEqual(options.classification, ['code-smell', 'architecture'])
  assert.deepEqual(options.priority, ['urgent,important'])
})

test('keeps unknown options for the phase instead of dropping them', () => {
  const { options } = parseCliArgs(['refactor', '--future-option', 'value'])
  assert.equal(options.futureOption, 'value')
})

test('prints help including the config audit and revise command', () => {
  const output = execFileSync(process.execPath, [cli, 'help'], { encoding: 'utf8' })
  assert.match(output, /autopai config check/)
  assert.match(output, /audits autopai\.json/)
  assert.match(output, /autopai revise --repo <path> \[--message/)
  assert.match(output, /autopai qa-fix --repo <path> --message <failure>/)
  assert.match(output, /autopai resolve-conflicts --repo <path>/)
  assert.match(output, /autopai diagnostics --repo <path>/)
  assert.match(output, /autopai branches clean --repo <path>/)
  assert.match(output, /autopai platform sync/)
  assert.match(output, /requires a clean worktree/)
})

test('supports --help and --version aliases', () => {
  const help = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' })
  assert.match(help, /autopai adopt --repo/)
  const shortHelp = execFileSync(process.execPath, [cli, '-h'], { encoding: 'utf8' })
  assert.match(shortHelp, /autopai status --repo/)
  const version = execFileSync(process.execPath, [cli, '--version'], { encoding: 'utf8' }).trim()
  assert.match(version, /^\d+\.\d+\.\d+$/)
})

test('runs config check through the CLI without loading a runtime config', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-config-cli-'))
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  const output = execFileSync(process.execPath, [cli, 'config', 'check', '--repo', repo, '--json'], { encoding: 'utf8' })
  const report = JSON.parse(output)
  assert.equal(report.status, 'outdated')
  assert.ok(report.missing.some(item => item.field === 'pauseAfter'))
})

test('status exposes retained review sessions', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-status-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'prepare',
    phase: 'awaiting_approval',
    feature: 'settings',
    completedPhases: ['prepare', 'backlog'],
    filters: { classifications: [], priorities: [] },
    blockers: [],
    sessions: [
      { kind: 'brief', id: 'brief-1', title: 'AutopAI brief settings [a1b2c3d4]' },
      { kind: 'backlog', id: 'backlog-1', title: 'AutopAI backlog settings [a1b2c3d4]' }
    ]
  }), 'utf8')

  const output = execFileSync(process.execPath, [cli, 'status', '--repo', repo], { encoding: 'utf8' })
  const status = JSON.parse(output)
  assert.equal(status.gate, 'backlog')
  assert.deepEqual(status.sessions.map(session => session.id), ['brief-1', 'backlog-1'])
})

test('status reports merge state warnings without writing', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-status-warnings-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  const stateFile = path.join(stateDir, 'state.json')
  await fs.writeFile(stateFile, JSON.stringify({
    mode: 'refactor',
    phase: 'refactor-complete',
    feature: 'settings',
    prNumber: 469,
    mergeCommit: null,
    scopes: [{ prNumber: 469, mergeCommit: 'ad6aa8a' }],
    completedPhases: ['refactor'],
    blockers: []
  }), 'utf8')

  const output = execFileSync(process.execPath, [cli, 'status', '--repo', repo], { encoding: 'utf8' })
  const status = JSON.parse(output)
  assert.equal(status.stateWarnings.length, 1)
  assert.match(status.stateWarnings[0], /mergeCommit is missing/)
  assert.equal(JSON.parse(await fs.readFile(stateFile, 'utf8')).mergeCommit, null)
})

test('status exposes whether the current gate can be approved', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-status-approve-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'refactor',
    phase: 'refactor-complete',
    feature: 'settings',
    completedPhases: ['refactor'],
    blockers: []
  }), 'utf8')

  const output = execFileSync(process.execPath, [cli, 'status', '--repo', repo], { encoding: 'utf8' })
  const status = JSON.parse(output)
  assert.equal(status.gate, 'refactor')
  assert.equal(status.paused, false)
  assert.equal(status.canApprove, false)
})

test('rejects approval when the gate is not paused', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-approve-reject-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'refactor',
    phase: 'refactor-complete',
    feature: 'settings',
    completedPhases: ['refactor'],
    blockers: []
  }), 'utf8')

  const result = spawnSync(process.execPath, [cli, 'resume', '--repo', repo, '--approve', 'refactor'], { encoding: 'utf8' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /not paused at the refactor gate/)
})

test('status reports active blockers and non-executor tickets at the plan gate', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-status-plan-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  const featureDir = path.join(repo, 'tickets', 'ready-for-dev', 'demo')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(featureDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'approve',
    phase: 'approved',
    feature: 'demo',
    completedPhases: ['prepare', 'backlog', 'approve'],
    failures: [],
    blockers: []
  }), 'utf8')
  await fs.writeFile(path.join(featureDir, '01-operator-record.md'), [
    '---',
    'id: operator-record',
    'feature: demo',
    'type: chore',
    'priority: urgent',
    'billing: none',
    'depends_on: []',
    '---',
    '',
    'The operator actor is the single writer and owner of the local seam record.',
    'The executor only reads and verifies those records.'
  ].join('\n'), 'utf8')
  await fs.mkdir(path.join(stateDir, 'needs-human'), { recursive: true })
  await fs.writeFile(path.join(stateDir, 'needs-human', 'blocked.json'), JSON.stringify({
    reason: 'Needs a decision.',
    files: ['a'],
    decision: 'Pick one.',
    suggestedAction: 'Decide.'
  }), 'utf8')

  const output = execFileSync(process.execPath, [cli, 'status', '--repo', repo], { encoding: 'utf8' })
  const status = JSON.parse(output)
  assert.equal(status.gate, 'plan')
  assert.equal(status.paused, true)
  assert.equal(status.canApprove, false)
  assert.deepEqual(status.blockers, ['tickets/.autopai/needs-human/blocked.json'])
  assert.equal(status.approvalBlockers.length, 1)
  assert.match(status.approvalBlockers[0], /01-operator-record\.md is assigned to operator/)
  assert.equal(status.executorBlockers.length, 1)
  assert.match(status.executorBlockers[0].file, /01-operator-record\.md$/)
  assert.equal(status.executorBlockers[0].id, 'operator-record')
  assert.equal(status.executorBlockers[0].owner, 'operator')
  assert.match(status.executorBlockers[0].message, /is assigned to operator, not to the executor/)
})

test('status reports non-executor ready-for-dev tickets during dev before resume', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-status-dev-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  const featureDir = path.join(repo, 'tickets', 'ready-for-dev', 'demo')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(featureDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'dev',
    phase: 'dev',
    feature: 'demo',
    completedPhases: ['prepare', 'backlog', 'approve'],
    failures: [],
    blockers: []
  }), 'utf8')
  await fs.writeFile(path.join(featureDir, '01-pre-start.md'), [
    '---',
    'id: pre-start',
    'feature: demo',
    'type: chore',
    'priority: urgent',
    'billing: none',
    'depends_on: []',
    '---',
    '',
    'The operator actor is the single writer and owner of the local seam record.',
    'The executor only reads and verifies those records.'
  ].join('\n'), 'utf8')

  const output = execFileSync(process.execPath, [cli, 'status', '--repo', repo], { encoding: 'utf8' })
  const status = JSON.parse(output)
  assert.equal(status.gate, null)
  assert.deepEqual(status.approvalBlockers, [])
  assert.equal(status.executorBlockers.length, 1)
  assert.equal(status.executorBlockers[0].id, 'pre-start')
  assert.equal(status.executorBlockers[0].owner, 'operator')
  assert.match(status.executorBlockers[0].message, /01-pre-start\.md is assigned to operator/)
})

test('refuses resume while a blocker is active and archives it with blockers resolve', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-blockers-cli-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(path.join(stateDir, 'needs-human'), { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'dev',
    phase: 'dev',
    feature: 'demo',
    completedPhases: ['prepare', 'backlog', 'approve'],
    blockers: ['tickets/.autopai/needs-human/blocked.json']
  }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'needs-human', 'blocked.json'), JSON.stringify({
    reason: 'Needs a decision.',
    files: ['a'],
    decision: 'Pick one.',
    suggestedAction: 'Decide.'
  }), 'utf8')

  const refused = spawnSync(process.execPath, [cli, 'resume', '--repo', repo], { encoding: 'utf8' })
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /Needs a decision/)

  const resolved = execFileSync(process.execPath, [cli, 'blockers', 'resolve', '--repo', repo, '--all', '--confirm', '--json'], { encoding: 'utf8' })
  const report = JSON.parse(resolved)
  assert.equal(report.resolved.length, 1)
  assert.deepEqual(report.remaining, [])
  const state = JSON.parse(await fs.readFile(path.join(stateDir, 'state.json'), 'utf8'))
  assert.deepEqual(state.blockers, [])
})

test('defers a ready-for-dev ticket through the CLI with confirmation', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-defer-cli-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  const featureDir = path.join(repo, 'tickets', 'ready-for-dev', 'demo')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.mkdir(featureDir, { recursive: true })
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    mode: 'approve',
    phase: 'approved',
    feature: 'demo',
    blockers: []
  }), 'utf8')
  await fs.writeFile(path.join(featureDir, '01-operator-record.md'), '---\nid: operator-record\nfeature: demo\n---\n\n# Record\n', 'utf8')

  const refused = spawnSync(process.execPath, [cli, 'tickets', 'defer', '--repo', repo, '--ticket', 'operator-record'], { encoding: 'utf8' })
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /requires --confirm/)

  const deferred = execFileSync(process.execPath, [cli, 'tickets', 'defer', '--repo', repo, '--ticket', 'operator-record', '--confirm', '--json'], { encoding: 'utf8' })
  const report = JSON.parse(deferred)
  assert.equal(report.ticket, 'operator-record')
  assert.equal(report.alreadyDeferred, false)
  assert.equal(report.to, 'tickets/.autopai/superseded/ready-for-dev/demo/01-operator-record.md')
})
