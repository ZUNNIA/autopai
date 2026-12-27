import fs from 'node:fs/promises'
import path from 'node:path'
import { fromRepoRelative, toRepoRelative } from './portable-paths.js'
import { ensureDir, walkFiles } from './util.js'

/**
 * Reads the executor blockers written under the state directory. The executor
 * writes one JSON file per blocked work item when it needs a human decision;
 * malformed files are still listed so the raw path is never lost.
 */
export async function listBlockers(config) {
  const files = await walkFiles(path.join(config.stateDir, 'needs-human'), file => file.endsWith('.json'))
  const blockers = []
  for (const file of files) {
    let payload = {}
    try {
      payload = JSON.parse(await fs.readFile(file, 'utf8'))
    } catch {
      // Keep the path so the human can inspect the raw file.
    }
    const errors = validateBlockerPayload(payload)
    blockers.push({ ...payload, file, valid: errors.length === 0, errors })
  }
  return blockers
}

/**
 * The executor contract requires four fields so the orchestrator can always
 * report a human-readable stop reason. Invalid blockers stop the run even when
 * the raw file is preserved for inspection.
 */
export function validateBlockerPayload(payload) {
  const errors = []
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ['the blocker must be a JSON object.']
  }
  if (typeof payload.reason !== 'string' || !payload.reason.trim()) errors.push('"reason" must be a non-empty string.')
  if (!Array.isArray(payload.files) || payload.files.some(file => typeof file !== 'string')) {
    errors.push('"files" must be an array of strings.')
  }
  if (typeof payload.decision !== 'string' || !payload.decision.trim()) errors.push('"decision" must be a non-empty string.')
  if (typeof payload.suggestedAction !== 'string' || !payload.suggestedAction.trim()) errors.push('"suggestedAction" must be a non-empty string.')
  return errors
}

export function assertValidBlockers(blockers) {
  const invalid = (blockers ?? []).filter(blocker => blocker.valid === false)
  if (invalid.length === 0) return
  const details = invalid.map(blocker => `${blocker.file}: ${blocker.errors.join(' ')}`).join('\n')
  throw new Error(`The executor wrote an invalid blocker:\n${details}`)
}

/**
 * Moves the blockers recorded by a previous failed attempt out of the active
 * input directory before an explicit dev or refactor retry. A new blocker from
 * the retry remains active and still stops the run.
 */
export async function archiveBlockers({ blockers, artifactsDir, repoPath = null }) {
  const archived = []
  if (!Array.isArray(blockers) || blockers.length === 0) return archived

  const targetDir = path.join(artifactsDir, 'resolved-blockers')
  await ensureDir(targetDir)
  for (const [index, blocker] of blockers.entries()) {
    const file = typeof blocker === 'string' ? blocker : blocker?.file
    if (!file) continue
    const resolved = repoPath ? fromRepoRelative(repoPath, file) : file
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
    const target = path.join(targetDir, `${stamp}-${index}-${path.basename(resolved)}`)
    try {
      await fs.rename(resolved, target)
      archived.push({ from: file, to: target })
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error(`Could not archive blocker ${file}: ${error.message}`)
    }
  }
  return archived
}

export function blockerMessage(blockers) {
  const lines = blockers.map(blocker => {
    const reason = String(blocker.reason ?? blocker.decision ?? '').trim()
    const action = String(blocker.suggestedAction ?? '').trim()
    const invalid = blocker.errors?.length > 0 ? ` [invalid: ${blocker.errors.join(' ')}]` : ''
    return `${blocker.file}${reason ? `: ${reason}` : ''}${action ? ` (${action})` : ''}${invalid}`
  })
  return `The executor is blocked:\n${lines.join('\n')}\nResolve the blocker, archive it with autopai blockers resolve --file <name> --confirm, and run autopai resume.`
}

/**
 * Stops a phase or resume while any human-decision blocker remains active.
 * Blockers are only archived by the explicit resolution command so a stale
 * file from an earlier attempt can never contaminate a later session result.
 */
export async function assertNoActiveBlockers(config) {
  const blockers = await listBlockers(config)
  if (blockers.length > 0) throw new Error(blockerMessage(blockers))
  return blockers
}

/**
 * Archives selected active blockers into the state directory and reports the
 * remaining active files. Selection accepts a basename or a repo-relative path.
 */
export async function resolveBlockers({ config, files = [], all = false }) {
  const active = await listBlockers(config)
  const selectors = (Array.isArray(files) ? files : [files])
    .map(value => String(value ?? '').replaceAll('\\', '/').trim())
    .filter(Boolean)
  if (!all && selectors.length === 0) throw new Error('Specify --file <name> or --all.')
  const describe = blocker => toRepoRelative(config.repoPath, blocker.file) ?? blocker.file
  const matches = blocker => selectors.includes(path.basename(blocker.file)) || selectors.includes(describe(blocker))
  const selected = all ? active : active.filter(matches)
  if (!all) {
    const missing = selectors.filter(selector => !selected.some(blocker =>
      path.basename(blocker.file) === selector || describe(blocker) === selector
    ))
    if (missing.length > 0) throw new Error(`No active blocker matches: ${missing.join(', ')}.`)
  }
  const targetDir = path.join(config.stateDir, 'resolved-blockers')
  await ensureDir(targetDir)
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 17)
  const resolved = []
  for (const [index, blocker] of selected.entries()) {
    const target = path.join(targetDir, `${stamp}-${index}-${path.basename(blocker.file)}`)
    await fs.rename(blocker.file, target)
    resolved.push({
      from: describe(blocker),
      to: toRepoRelative(config.repoPath, target) ?? target,
      reason: blocker.reason ?? null
    })
  }
  const selectedFiles = new Set(selected.map(blocker => blocker.file))
  return {
    resolved,
    remaining: active.filter(blocker => !selectedFiles.has(blocker.file)).map(describe)
  }
}
