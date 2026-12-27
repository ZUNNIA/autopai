import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { archiveBlockers, assertNoActiveBlockers, assertValidBlockers, blockerMessage, listBlockers, resolveBlockers, validateBlockerPayload } from '../src/lib/blockers.js'

test('archives recorded blockers before a retry', async () => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-blockers-'))
  const needsHuman = path.join(stateDir, 'needs-human')
  const artifactsDir = path.join(stateDir, 'artifacts', 'run-1')
  await fs.mkdir(needsHuman, { recursive: true })
  const first = path.join(needsHuman, 'ticket-one.json')
  const second = path.join(needsHuman, 'ticket-two.json')
  await fs.writeFile(first, JSON.stringify({ reason: 'first' }), 'utf8')
  await fs.writeFile(second, JSON.stringify({ reason: 'second' }), 'utf8')

  const blockers = await listBlockers({ stateDir })
  const archived = await archiveBlockers({ blockers, artifactsDir })
  assert.equal(archived.length, 2)
  assert.equal((await listBlockers({ stateDir })).length, 0)
  assert.equal(await fs.readFile(archived[0].to, 'utf8'), JSON.stringify({ reason: 'first' }))
  await assert.rejects(() => fs.access(first))
  await assert.rejects(() => fs.access(second))
})

test('does not add ADR guidance to a CI blocker', () => {
  const message = blockerMessage([{
    file: 'ci-log-unavailable.json',
    reason: 'CI logs are unavailable.',
    suggestedAction: 'Inspect the failing GitHub Actions job and restore access.'
  }])
  assert.match(message, /CI logs are unavailable/)
  assert.match(message, /Inspect the failing GitHub Actions job/)
  assert.doesNotMatch(message, /autopai-adr/)
})

test('keeps the ADR suggestion supplied by an architecture blocker', () => {
  const message = blockerMessage([{
    file: 'generation-contract.json',
    reason: 'The ticket needs an approved architecture decision.',
    suggestedAction: 'run /autopai-adr'
  }])
  assert.match(message, /run \/autopai-adr/)
})

test('validates the blocker contract', () => {
  const valid = {
    reason: 'Needs a human decision.',
    files: ['src/Program.cs'],
    decision: 'Choose option A or B.',
    suggestedAction: 'Run /autopai-adr.'
  }
  assert.deepEqual(validateBlockerPayload(valid), [])
  assert.match(validateBlockerPayload({ reason: 'Only reason.' }).join(' '), /files/)
  assert.throws(() => assertValidBlockers([{ file: 'blocked.json', valid: false, errors: ['missing decision'] }]), /invalid blocker/)
})

test('ignores missing blockers and an empty list', async () => {
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-blockers-empty-'))
  const artifactsDir = path.join(stateDir, 'artifacts', 'run-1')
  assert.deepEqual(await archiveBlockers({ blockers: [], artifactsDir }), [])
  const archived = await archiveBlockers({
    blockers: [path.join(stateDir, 'needs-human', 'missing.json')],
    artifactsDir
  })
  assert.deepEqual(archived, [])
})

test('resolves active blockers into the state directory and leaves the rest active', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-blockers-resolve-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  const needsHuman = path.join(stateDir, 'needs-human')
  await fs.mkdir(needsHuman, { recursive: true })
  const first = path.join(needsHuman, 'one.json')
  const second = path.join(needsHuman, 'two.json')
  const payload = JSON.stringify({ reason: 'Needs a decision.', files: ['a'], decision: 'Pick one.', suggestedAction: 'Decide.' })
  await fs.writeFile(first, payload, 'utf8')
  await fs.writeFile(second, payload, 'utf8')
  const config = { repoPath: repo, stateDir }

  const partial = await resolveBlockers({ config, files: ['one.json'] })
  assert.equal(partial.resolved.length, 1)
  assert.equal(partial.resolved[0].from, 'tickets/.autopai/needs-human/one.json')
  assert.match(partial.resolved[0].to, /tickets\/\.autopai\/resolved-blockers\/.+-one\.json$/)
  assert.deepEqual(partial.remaining, ['tickets/.autopai/needs-human/two.json'])
  await assert.rejects(() => fs.access(first))
  await assert.rejects(() => resolveBlockers({ config, files: ['missing.json'] }), /No active blocker matches/)

  const rest = await resolveBlockers({ config, all: true })
  assert.equal(rest.resolved.length, 1)
  assert.deepEqual(rest.remaining, [])
  assert.equal(await assertNoActiveBlockers(config).then(() => 'ok'), 'ok')
})

test('refuses to continue while an active blocker remains', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-blockers-assert-'))
  const stateDir = path.join(repo, 'tickets', '.autopai')
  const needsHuman = path.join(stateDir, 'needs-human')
  await fs.mkdir(needsHuman, { recursive: true })
  await fs.writeFile(path.join(needsHuman, 'blocked.json'), JSON.stringify({
    reason: 'Needs a decision.',
    files: ['a'],
    decision: 'Pick one.',
    suggestedAction: 'Decide.'
  }), 'utf8')
  await assert.rejects(
    () => assertNoActiveBlockers({ repoPath: repo, stateDir }),
    /Needs a decision.*autopai blockers resolve/s
  )
})
