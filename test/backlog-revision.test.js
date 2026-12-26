import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { compactReviewForRevision } from '../src/lib/backlog-revision.js'

const cli = path.resolve('src/cli.js')

const BRIEF = `# Brief

## Problem

The surface leaks.

## Scope

Fix the surface.

## Non-goals

No redesign.

## Constraints

Keep the API.

## Acceptance Criteria

The surface is empty.

## External References

N/A - Internal logic only.
`

const BACKLOG = `# Backlog

Billing impact: none

## 0. Classification

* [x] Urgent.

## 1. Objective

Fix the surface.

## 2. Work Organization

### 1: Surface

#### Subtasks:

* Clear the surface.

## 3. Golden Rules for a Backlog
`

async function createReviseRepo(t, plannerScript) {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-revise-backlog-'))
  t.after(() => fs.rm(repo, { recursive: true, force: true }))
  execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' })
  const feature = 'history-review'
  const backlogDir = path.join(repo, 'tickets', 'backlog', feature)
  await fs.mkdir(backlogDir, { recursive: true })
  const brief = path.join(backlogDir, 'brief.md')
  const backlog = path.join(backlogDir, 'backlog.md')
  await fs.writeFile(brief, BRIEF, 'utf8')
  await fs.writeFile(backlog, BACKLOG, 'utf8')
  const stateDir = path.join(repo, 'tickets', '.autopai')
  await fs.mkdir(stateDir, { recursive: true })
  await fs.writeFile(path.join(stateDir, 'state.json'), JSON.stringify({
    runId: 'run-1',
    mode: 'prepare',
    phase: 'awaiting_approval',
    feature,
    completedPhases: ['prepare', 'backlog'],
    filters: { classifications: [], priorities: [] },
    blockers: [],
    sessions: [{
      kind: 'backlog',
      feature,
      id: 'ses-backlog-1',
      title: `AutopAI backlog ${feature} [test0001]`,
      createdAt: '2026-12-15T00:00:00.000Z'
    }]
  }), 'utf8')
  const script = path.join(repo, 'fake-planner.js')
  await fs.writeFile(script, plannerScript, 'utf8')
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({
    runner: 'command',
    runnerOptions: {
      run: [process.execPath, script],
      continue: [process.execPath, script],
      prompt: 'stdin'
    },
    baseBranch: 'develop',
    releaseBranch: 'master',
    stateDir: 'tickets/.autopai'
  }), 'utf8')
  const reviewFile = path.join(repo, 'review.json')
  await fs.writeFile(reviewFile, JSON.stringify({
    verdict: 'revise',
    coverage: [{ id: 'AC-1', requirement: 'The surface is empty.', status: 'missing', evidence: [], tickets: [] }],
    gaps: [{
      id: 'GAP-1',
      severity: 'blocking',
      owner: 'planner',
      scope: 'summary',
      coverageId: 'AC-1',
      requirement: 'The backlog must name the structured gap test.',
      evidence: ['backlog.md'],
      requiredChange: 'Add the structured gap test detail to the backlog.'
    }]
  }), 'utf8')
  return { repo, brief, backlog, reviewFile }
}

function parseResult(stdout) {
  const start = stdout.indexOf('{')
  assert.notEqual(start, -1, `Expected JSON output, got: ${stdout}`)
  return JSON.parse(stdout.slice(start))
}

test('revise embeds the structured review, requires self-audit, validates artifacts, and reports changed summaries', async t => {
  const stdinLog = path.join(os.tmpdir(), `autopai-revise-stdin-${Date.now()}.txt`)
  t.after(() => fs.rm(stdinLog, { force: true }))
  const promptFilePlaceholder = '__STDIN_LOG__'
  const fixture = await createReviseRepo(t, `
    import fs from 'node:fs/promises'
    let input = ''
    process.stdin.on('data', chunk => { input += chunk })
    process.stdin.on('end', async () => {
      if (!input.includes('structured gap test')) process.exit(3)
      if (!input.includes('Revision protocol') || !input.includes('self-audit')) process.exit(4)
      await fs.writeFile(${JSON.stringify(promptFilePlaceholder)}, input)
      await fs.appendFile(${JSON.stringify('__BRIEF__')}, '\\n<!-- revised -->\\n')
      await fs.appendFile(${JSON.stringify('__BACKLOG__')}, '\\n<!-- revised -->\\n')
      process.stdout.write(JSON.stringify({ resolved: ['GAP-1'] }) + '\\n')
    })
  `)
  for (const file of [path.join(fixture.repo, 'fake-planner.js')]) {
    const text = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, text
      .replace('__STDIN_LOG__', stdinLog.replaceAll('\\', '\\\\'))
      .replace('__BRIEF__', fixture.brief.replaceAll('\\', '\\\\'))
      .replace('__BACKLOG__', fixture.backlog.replaceAll('\\', '\\\\')), 'utf8')
  }

  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'Apply the structured review.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const payload = parseResult(result.stdout)
  assert.equal(payload.session.id, 'ses-backlog-1')
  assert.deepEqual(payload.summaryDocs, [
    'tickets/backlog/history-review/backlog.md',
    'tickets/backlog/history-review/brief.md'
  ])
  assert.equal(payload.reviewFile, fixture.reviewFile)
  assert.match(await fs.readFile(fixture.brief, 'utf8'), /revised/)
  assert.match(await fs.readFile(fixture.backlog, 'utf8'), /revised/)
  const sent = await fs.readFile(stdinLog, 'utf8')
  assert.match(sent, /structured gap test/)
  assert.match(sent, /Artifact contract/)
  assert.match(sent, /#### Subtasks:/)
  assert.match(sent, /Never replace `#### Subtasks:` with a bold label or bullet/)
  assert.match(sent, /Revision protocol/)
  assert.match(sent, /self-audit/)
  assert.match(sent, /Resolve contradictions at their source/)
  assert.match(sent, /Never resolve a gap by adding a note that records a known divergence/)
})

test('revise reports an empty summaryDocs list when the planner changes nothing', async t => {
  const fixture = await createReviseRepo(t, `
    process.stdin.resume()
    process.stdin.on('end', () => {
      process.stdout.write(JSON.stringify({ resolved: [], changed: [] }) + '\\n')
    })
  `)
  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'No changes this round.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const payload = parseResult(result.stdout)
  assert.deepEqual(payload.summaryDocs, [])
  assert.equal(await fs.readFile(fixture.brief, 'utf8'), BRIEF)
  assert.equal(await fs.readFile(fixture.backlog, 'utf8'), BACKLOG)
})

test('revise repairs a brief and backlog that break the artifact contract', async t => {
  const fixture = await createReviseRepo(t, `
    import fs from 'node:fs/promises'
    let input = ''
    process.stdin.on('data', chunk => { input += chunk })
    process.stdin.on('end', async () => {
      const backlog = ${JSON.stringify('__BACKLOG__')}
      const brief = ${JSON.stringify('__BRIEF__')}
      const calls = ${JSON.stringify('__CALLS__')}
      const count = Number(await fs.readFile(calls, 'utf8').catch(() => '0')) + 1
      await fs.writeFile(calls, String(count), 'utf8')
      await fs.writeFile(${JSON.stringify('__PROMPT__')} + '-' + count + '.md', input)
      if (count === 1) {
        await fs.appendFile(brief, '\\n<!-- revised -->\\n')
        const text = (await fs.readFile(backlog, 'utf8')).replace('#### Subtasks:', '* **Subtasks:**')
        await fs.writeFile(backlog, text + '\\n<!-- revised -->\\n')
      } else {
        const text = (await fs.readFile(backlog, 'utf8')).replace('* **Subtasks:**', '#### Subtasks:')
        await fs.writeFile(backlog, text + '\\n<!-- repaired -->\\n')
      }
      process.stdout.write(JSON.stringify({ resolved: ['GAP-1'] }) + '\\n')
    })
  `)
  const calls = path.join(fixture.repo, 'calls.txt')
  const prompts = path.join(fixture.repo, 'prompt')
  const script = path.join(fixture.repo, 'fake-planner.js')
  const text = await fs.readFile(script, 'utf8')
  await fs.writeFile(script, text
    .replaceAll('__BACKLOG__', fixture.backlog.replaceAll('\\', '\\\\'))
    .replaceAll('__BRIEF__', fixture.brief.replaceAll('\\', '\\\\'))
    .replaceAll('__CALLS__', calls.replaceAll('\\', '\\\\'))
    .replaceAll('__PROMPT__', prompts.replaceAll('\\', '\\\\')), 'utf8')

  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'Apply the structured review.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr + result.stdout)
  const payload = parseResult(result.stdout)
  assert.deepEqual(payload.summaryDocs, [
    'tickets/backlog/history-review/backlog.md',
    'tickets/backlog/history-review/brief.md'
  ])
  assert.equal(await fs.readFile(calls, 'utf8'), '2')
  const repairPrompt = await fs.readFile(`${prompts}-2.md`, 'utf8')
  assert.match(repairPrompt, /breaks the artifact contract/)
  assert.match(repairPrompt, /Subtasks/)
  const backlog = await fs.readFile(fixture.backlog, 'utf8')
  assert.match(backlog, /^#### Subtasks:$/m)
  assert.match(backlog, /repaired/)
  assert.match(await fs.readFile(fixture.brief, 'utf8'), /revised/)
})

test('revise rejects a planner that breaks the backlog artifact contract and restores both summaries', async t => {
  const fixture = await createReviseRepo(t, `
    import fs from 'node:fs/promises'
    process.stdin.resume()
    process.stdin.on('end', async () => {
      const calls = ${JSON.stringify('__CALLS__')}
      const count = Number(await fs.readFile(calls, 'utf8').catch(() => '0')) + 1
      await fs.writeFile(calls, String(count), 'utf8')
      await fs.writeFile(${JSON.stringify('__BRIEF__')}, '# Broken brief\\n')
      await fs.writeFile(${JSON.stringify('__BACKLOG__')}, '# Broken backlog without required sections\\n')
      process.stdout.write(JSON.stringify({ resolved: [] }) + '\\n')
    })
  `)
  const calls = path.join(fixture.repo, 'calls.txt')
  const script = path.join(fixture.repo, 'fake-planner.js')
  const text = await fs.readFile(script, 'utf8')
  await fs.writeFile(script, text
    .replaceAll('__BACKLOG__', fixture.backlog.replaceAll('\\', '\\\\'))
    .replaceAll('__BRIEF__', fixture.brief.replaceAll('\\', '\\\\'))
    .replaceAll('__CALLS__', calls.replaceAll('\\', '\\\\')), 'utf8')
  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'Apply the structured review.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.equal(await fs.readFile(calls, 'utf8'), '2')
  assert.match(result.stderr, /Restored the pre-revision brief and backlog/)
  assert.match(result.stderr, /missing required section|Subtasks/)
  assert.equal(await fs.readFile(fixture.brief, 'utf8'), BRIEF)
  assert.equal(await fs.readFile(fixture.backlog, 'utf8'), BACKLOG)
})

test('revise restores both summaries when the repair session fails', async t => {
  const fixture = await createReviseRepo(t, `
    import fs from 'node:fs/promises'
    let input = ''
    process.stdin.on('data', chunk => { input += chunk })
    process.stdin.on('end', async () => {
      if (input.includes('breaks the artifact contract')) {
        process.stderr.write('repair session failed\\n')
        process.exit(5)
      }
      const backlog = await fs.readFile(${JSON.stringify('__BACKLOG__')}, 'utf8')
      await fs.writeFile(${JSON.stringify('__BACKLOG__')}, backlog.replace('#### Subtasks:', '* **Subtasks:**'))
      await fs.appendFile(${JSON.stringify('__BRIEF__')}, '\\n<!-- touched -->\\n')
      process.stdout.write(JSON.stringify({ resolved: [] }) + '\\n')
    })
  `)
  const script = path.join(fixture.repo, 'fake-planner.js')
  const text = await fs.readFile(script, 'utf8')
  await fs.writeFile(script, text
    .replaceAll('__BACKLOG__', fixture.backlog.replaceAll('\\', '\\\\'))
    .replaceAll('__BRIEF__', fixture.brief.replaceAll('\\', '\\\\')), 'utf8')
  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'Apply the structured review.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /could not repair/)
  assert.match(result.stderr, /repair session failed/)
  assert.equal(await fs.readFile(fixture.brief, 'utf8'), BRIEF)
  assert.equal(await fs.readFile(fixture.backlog, 'utf8'), BACKLOG)
})

test('compactReviewForRevision keeps acceptance rows and non-covered rows while dropping minor and non-planner gaps', () => {
  const compact = compactReviewForRevision({
    verdict: 'revise',
    summary: 'This summary text is not sent to the planner.',
    coverage: [
      { id: 'AC-1', requirement: 'Covered criterion text is omitted.', status: 'covered', evidence: ['brief.md'], tickets: ['01.md'], note: 'covered note' },
      { id: 'AC-2', requirement: 'Missing criterion text is kept.', status: 'missing', evidence: ['brief.md'], tickets: [], note: 'missing note' },
      { id: 'SC-1', requirement: 'Covered scope text is omitted.', status: 'covered', evidence: ['brief.md'], tickets: ['01.md'] },
      { id: 'SC-2', requirement: 'Partial scope text is kept.', status: 'partial', evidence: ['brief.md'], tickets: ['02.md'] }
    ],
    gaps: [
      { id: 'GAP-1', severity: 'blocking', owner: 'planner', scope: 'tickets', coverageId: 'AC-2', requirement: 'Requirement text is omitted when coverageId exists.', evidence: ['01.md'], requiredChange: 'Apply the blocking change.' },
      { id: 'GAP-MINOR', severity: 'minor', owner: 'planner', coverageId: 'AC-1', requirement: 'Minor.', evidence: [], requiredChange: 'Align wording.' },
      { id: 'GAP-OP', severity: 'important', owner: 'operator', scope: 'upstream', coverageId: 'AC-2', requirement: 'Operator.', evidence: ['work-order.md'], requiredChange: 'Amend upstream.', upstreamAmendment: 'Exact text.' },
      { id: 'GAP-FOUNDER', severity: 'blocking', owner: 'founder', scope: 'upstream', coverageId: 'AC-2', requirement: 'Founder.', evidence: [], requiredChange: 'Decide.' }
    ]
  })
  assert.deepEqual(compact.coverageSummary, { total: 4, covered: 2, partial: 1, missing: 1 })
  assert.deepEqual(compact.coverage.map(entry => entry.id), ['AC-1', 'AC-2', 'SC-2'])
  assert.equal('requirement' in compact.coverage[0], false)
  assert.equal('note' in compact.coverage[0], false)
  assert.equal(compact.coverage[1].requirement, 'Missing criterion text is kept.')
  assert.deepEqual(compact.gaps.map(gap => gap.id), ['GAP-1'])
  assert.equal('requirement' in compact.gaps[0], false)
  assert.equal(JSON.stringify(compact).includes('This summary text'), false)
})

test('revise embeds the compact structured review without minor or non-planner gaps', async t => {
  const fixture = await createReviseRepo(t, `
    import fs from 'node:fs/promises'
    let input = ''
    process.stdin.on('data', chunk => { input += chunk })
    process.stdin.on('end', async () => {
      if (!input.includes('Add the structured gap test detail to the backlog.')) process.exit(3)
      if (input.includes('Minor gap text.')) process.exit(4)
      if (input.includes('Operator gap text.')) process.exit(5)
      if (input.includes('covered requirement text')) process.exit(6)
      await fs.appendFile(${JSON.stringify('__BRIEF__')}, '\\n<!-- revised -->\\n')
      await fs.appendFile(${JSON.stringify('__BACKLOG__')}, '\\n<!-- revised -->\\n')
      process.stdout.write(JSON.stringify({ resolved: ['GAP-1'] }) + '\\n')
    })
  `)
  for (const file of [path.join(fixture.repo, 'fake-planner.js')]) {
    const text = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, text
      .replaceAll('__BRIEF__', fixture.brief.replaceAll('\\', '\\\\'))
      .replaceAll('__BACKLOG__', fixture.backlog.replaceAll('\\', '\\\\')), 'utf8')
  }
  await fs.writeFile(fixture.reviewFile, JSON.stringify({
    verdict: 'revise',
    coverage: [
      { id: 'AC-1', requirement: 'The surface is empty.', status: 'missing', evidence: ['brief.md'], tickets: [] },
      { id: 'AC-2', requirement: 'covered requirement text', status: 'covered', evidence: ['brief.md'], tickets: ['01.md'] }
    ],
    gaps: [
      { id: 'GAP-1', severity: 'blocking', owner: 'planner', scope: 'summary', coverageId: 'AC-1', requirement: 'The backlog must name the structured gap test.', evidence: ['backlog.md'], requiredChange: 'Add the structured gap test detail to the backlog.' },
      { id: 'GAP-2', severity: 'minor', owner: 'planner', scope: 'summary', coverageId: 'AC-1', requirement: 'Minor gap text.', evidence: ['backlog.md'], requiredChange: 'Minor gap text.' },
      { id: 'GAP-3', severity: 'blocking', owner: 'operator', scope: 'upstream', coverageId: 'AC-1', requirement: 'Operator gap text.', evidence: ['work-order.md'], requiredChange: 'Operator gap text.' }
    ]
  }), 'utf8')
  const result = spawnSync(process.execPath, [
    cli,
    'revise',
    '--repo',
    fixture.repo,
    '--message',
    'Apply the structured review.',
    '--review-file',
    fixture.reviewFile
  ], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr + result.stdout)
})
