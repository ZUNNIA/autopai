import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runPromote, runRefactor } from '../src/phases/pipeline.js'
import { StateStore } from '../src/lib/state.js'
import { parseTicket } from '../src/lib/tickets.js'

const fakeSessionScript = String.raw`import fs from 'node:fs'
import path from 'node:path'

const mode = process.argv[2] ?? 'repair'
const prompt = fs.readFileSync(0, 'utf8')
const outputDir = path.join(process.cwd(), 'tickets', 'ready-for-refactor')
fs.mkdirSync(outputDir, { recursive: true })

function ticket(id, dependsOn) {
  return [
    '---',
    'id: ' + id,
    'feature: initial-brief-backlog',
    'type: refactor',
    'classification: code-smell',
    'priority: minor',
    'billing: none',
    'depends_on: [' + dependsOn.join(', ') + ']',
    '---',
    '',
    '## 0. Classification',
    '* [x] **Code Smell:** duplication.',
    '* [x] **Minor:** cleanup.',
    '',
    '## 1. Objective',
    'O.',
    '',
    '## 2. Files',
    'F.',
    '',
    '## 3. Refactoring Strategy',
    'S.',
    '',
    '## 4. Risk Mitigation Plan',
    'R.',
    '',
    '## 5. Acceptance Criteria',
    'A.',
    '',
    '## 6. Technical Notes and Design Decisions',
    'T.'
  ].join('\n')
}

const brokenFile = path.join(outputDir, 'pr-9-08-remove-empty-state-recipe.md')
const targetFile = path.join(outputDir, 'pr-9-11-corpus-shared-tool-command-constants.md')
if (!fs.existsSync(targetFile)) {
  fs.writeFileSync(brokenFile, ticket('pr-9-08-remove-empty-state-recipe', ['pr-9-11-corpus-shared-tool-constants']), 'utf8')
  fs.writeFileSync(targetFile, ticket('pr-9-11-corpus-shared-tool-command-constants', []), 'utf8')
}
if (prompt.includes('Ready for Refactor Ticket Repair') && mode === 'repair') {
  fs.writeFileSync(brokenFile, ticket('pr-9-08-remove-empty-state-recipe', ['pr-9-11-corpus-shared-tool-command-constants']), 'utf8')
}
`

const dirs = {
  backlog: 'tickets/backlog',
  readyForDev: 'tickets/ready-for-dev',
  identified: 'tickets/identified',
  readyForRefactor: 'tickets/ready-for-refactor',
  ux: 'tickets/ux',
  qa: 'tickets/qa',
  done: 'tickets/done'
}

async function repository(t, mode) {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-promote-queue-'))
  t.after(() => fs.rm(repo, { recursive: true, force: true }))
  const findings = path.join(repo, 'tickets', 'identified', 'pr-9')
  await fs.mkdir(findings, { recursive: true })
  await fs.writeFile(path.join(findings, '01-empty-state-recipe.md'), '# Finding\n', 'utf8')
  const script = path.join(repo, 'fake-session.mjs')
  await fs.writeFile(script, fakeSessionScript, 'utf8')
  const config = {
    repoPath: repo,
    stateDir: path.join(repo, 'tickets', '.autopai'),
    ticketDirs: dirs,
    billingCurrency: 'USD',
    baseBranch: 'main',
    releaseBranch: 'main',
    agents: { planner: 'planner', executor: 'executor', auditor: 'auditor', operator: 'autopai' },
    models: {},
    runner: 'command',
    runnerOptions: { run: [process.execPath, script, mode] },
    sessionTimeoutMinutes: 1,
    pauseAfter: ['backlog', 'plan', 'qa']
  }
  return { repo, config, stateStore: new StateStore(config) }
}

function refactorTicket(id, dependsOn) {
  return [
    '---',
    `id: ${id}`,
    'feature: initial-brief-backlog',
    'type: refactor',
    'classification: code-smell',
    'priority: minor',
    'billing: none',
    `depends_on: [${dependsOn.join(', ')}]`,
    '---',
    '',
    '## 0. Classification',
    '* [x] **Code Smell:** duplication.',
    '* [x] **Minor:** cleanup.',
    '',
    '## 1. Objective',
    'O.',
    '',
    '## 2. Files',
    'F.',
    '',
    '## 3. Refactoring Strategy',
    'S.',
    '',
    '## 4. Risk Mitigation Plan',
    'R.',
    '',
    '## 5. Acceptance Criteria',
    'A.',
    '',
    '## 6. Technical Notes and Design Decisions',
    'T.'
  ].join('\n')
}

test('promotion repairs a dangling dependency once and records the chunk complete', async t => {
  const { config, stateStore } = await repository(t, 'repair')
  const logs = []
  const result = await runPromote({ config, stateStore, options: {}, log: message => logs.push(message) })
  assert.equal(result.tickets, 2)
  assert.equal(result.chunks.length, 1)
  const state = await stateStore.load()
  assert.equal(state.phase, 'promoted')
  assert.ok(state.completedPhases.includes('promote:pr-9'))
  const fixed = parseTicket(
    await fs.readFile(path.join(config.repoPath, dirs.readyForRefactor, 'pr-9-08-remove-empty-state-recipe.md'), 'utf8'),
    'pr-9-08-remove-empty-state-recipe.md'
  )
  assert.deepEqual(fixed.dependsOn, ['pr-9-11-corpus-shared-tool-command-constants'])
  assert.ok(logs.some(line => /attempting one repair/.test(line)))
  assert.ok(logs.some(line => /repaired 1 queue issue/.test(line)))
})

test('promotion fails before marking the phase promoted when repair leaves a dangling dependency', async t => {
  const { config, stateStore } = await repository(t, 'skip-repair')
  await assert.rejects(
    () => runPromote({ config, stateStore, options: {}, log: () => {} }),
    /invalid ready-for-refactor queue after repair:\nTicket pr-9-08-remove-empty-state-recipe depends on unknown ticket pr-9-11-corpus-shared-tool-constants\./
  )
  const state = await stateStore.load()
  assert.equal(state.phase, 'promoting')
  assert.equal(state.completedPhases.includes('promote:pr-9'), true)
})

test('refactor records an invalid queue as a failure instead of leaving the promotion gate silent', async t => {
  const { repo, config, stateStore } = await repository(t, 'repair')
  const queue = path.join(repo, dirs.readyForRefactor)
  await fs.mkdir(queue, { recursive: true })
  await fs.writeFile(
    path.join(queue, 'pr-9-08-remove-empty-state-recipe.md'),
    refactorTicket('pr-9-08-remove-empty-state-recipe', ['pr-9-11-corpus-shared-tool-constants']),
    'utf8'
  )
  await fs.writeFile(
    path.join(queue, 'pr-9-11-corpus-shared-tool-command-constants.md'),
    refactorTicket('pr-9-11-corpus-shared-tool-command-constants', []),
    'utf8'
  )
  await stateStore.create('promote', { phase: 'promoted', feature: 'initial-brief-backlog' })
  await assert.rejects(
    () => runRefactor({ config, stateStore, options: {}, log: () => {} }),
    /depends on unknown ticket pr-9-11-corpus-shared-tool-constants/
  )
  const state = await stateStore.load()
  assert.equal(state.mode, 'refactor')
  assert.equal(state.phase, 'refactor')
  assert.equal(state.failures.length, 1)
  assert.equal(state.failures[0].stage, 'queue')
  assert.match(state.failures[0].error, /depends on unknown ticket/)
})
