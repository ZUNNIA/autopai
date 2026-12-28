import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/lib/config.js'
import { StateStore } from '../src/lib/state.js'
import { runApprove } from '../src/phases/pipeline.js'

test('approve refuses to regenerate an already approved plan that still has ready tickets', async t => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-approve-guard-'))
  t.after(() => fs.rm(repo, { recursive: true, force: true }))
  await fs.writeFile(path.join(repo, 'autopai.json'), JSON.stringify({ runner: 'opencode' }), 'utf8')
  const readyDir = path.join(repo, 'tickets', 'ready-for-dev', 'training-lot-selector')
  await fs.mkdir(readyDir, { recursive: true })
  await fs.writeFile(path.join(readyDir, '01-ticket.md'), '# Existing ticket\n', 'utf8')
  const config = await loadConfig(repo)
  const stateStore = new StateStore(config)
  const state = await stateStore.create('dev', { feature: 'training-lot-selector' })
  state.phase = 'aborted'
  state.completedPhases = ['prepare', 'backlog', 'approve']
  await stateStore.save(state)

  await assert.rejects(
    runApprove({ config, stateStore, options: { feature: 'training-lot-selector' }, log: () => {} }),
    /already approved and still has tickets.*autopai resume.*revise-plan/
  )
})
