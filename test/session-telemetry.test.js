import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/lib/config.js'
import { runSession, continueSession } from '../src/lib/session.js'

async function createTelemetryRepo(t, script) {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-telemetry-'))
  t.after(() => fs.rm(repo, { recursive: true, force: true }))
  const file = path.join(repo, 'fake-session.js')
  await fs.writeFile(file, script, 'utf8')
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({
    runner: 'command',
    runnerOptions: {
      run: [process.execPath, file],
      continue: [process.execPath, file],
      prompt: 'stdin'
    },
    baseBranch: 'main',
    releaseBranch: 'main'
  }), 'utf8')
  const config = await loadConfig(repo)
  return { repo, config }
}

test('runSession writes size and duration telemetry beside the session log', async t => {
  const { repo, config } = await createTelemetryRepo(t, `
    process.stdin.resume()
    process.stdin.on('end', () => { process.stdout.write('ok\\n') })
  `)
  const logFile = path.join(repo, 'artifacts', 'planner-brief.log')
  await fs.mkdir(path.dirname(logFile), { recursive: true })
  const result = await runSession({
    config,
    prompt: 'feature-brief',
    agent: 'planner',
    payload: { feature: 'demo', description: 'A short description.' },
    title: 'AutopAI test',
    logFile,
    role: 'planner'
  })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.telemetry.prompt, 'feature-brief')
  assert.equal(result.telemetry.role, 'planner')
  assert.equal(result.telemetry.promptBytes > 0, true)
  assert.equal(result.telemetry.payloadBytes > 0, true)
  assert.deepEqual(result.telemetry.warnings, [])
  const telemetry = JSON.parse(await fs.readFile(path.join(repo, 'artifacts', 'planner-brief.telemetry.json'), 'utf8'))
  assert.deepEqual(telemetry, result.telemetry)
})

test('continueSession records revision message telemetry without loading a template', async t => {
  const { repo, config } = await createTelemetryRepo(t, `
    process.stdin.resume()
    process.stdin.on('end', () => { process.stdout.write('revised\\n') })
  `)
  const logFile = path.join(repo, 'artifacts', 'planner-revision.log')
  await fs.mkdir(path.dirname(logFile), { recursive: true })
  const result = await continueSession({
    config,
    session: { id: 'ses-1' },
    message: 'Apply the compact review.',
    agent: 'planner',
    logFile
  })
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.telemetry.kind, 'continue')
  assert.equal(result.telemetry.session, 'ses-1')
  assert.equal(result.telemetry.promptBytes, Buffer.byteLength('Apply the compact review.'))
  const telemetry = JSON.parse(await fs.readFile(path.join(repo, 'artifacts', 'planner-revision.telemetry.json'), 'utf8'))
  assert.equal(telemetry.promptBytes, result.telemetry.promptBytes)
})
