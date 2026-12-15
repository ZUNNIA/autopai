import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * Reads a structured plan-review result used as the authoritative change
 * request for revise and revise-plan. The file must contain coverage and gaps
 * arrays so the planner can trace every criterion and reported gap.
 */
export async function readReviewFile(file) {
  const target = path.resolve(String(file))
  let parsed
  try {
    parsed = JSON.parse(await fs.readFile(target, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read the plan review file ${target}: ${error.message}`)
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.coverage) || !Array.isArray(parsed.gaps)) {
    throw new Error(`The plan review file ${target} must contain coverage and gaps arrays.`)
  }
  return parsed
}

/**
 * Builds the message sent to the retained backlog session. When a structured
 * review is present it is embedded as the authoritative gap list, followed by
 * the revision protocol and the mandatory self-audit the planner must run.
 */
export function buildBacklogRevisionMessage(message, review) {
  const parts = [String(message ?? '').trim()]
  if (review) {
    parts.push(
      '',
      '## Structured review',
      '',
      'Treat the structured review JSON below as the authoritative change request. Apply every planner-owned gap by id inside the current feature brief.md and backlog.md. Keep existing requirement identifiers attached to the same requirements and do not add, remove, or redefine scope.',
      '',
      '```json',
      JSON.stringify(review, null, 2),
      '```'
    )
  }
  parts.push(
    '',
    '## Revision protocol',
    '',
    '- Edit only the current feature brief.md and backlog.md in place. Never rewrite the whole plan from scratch and never edit source, tests, UX, CI, ADRs, or configuration.',
    '- Address every gap in the change request, including minor gaps. Resolve contradictions across both documents so every requirement id keeps the same meaning.',
    '- After editing, re-read both files and perform a self-audit for requirement identifier preservation, every gap resolved, no Open Questions section, and no internal contradiction.',
    '- In your final message list every gap id and whether it is resolved or why it remains open, then list the changed files.'
  )
  return parts.join('\n')
}

/**
 * Captures SHA-256 hashes for the backlog summary files before a revision so
 * the caller can report the changed documents and detect a no-op revision.
 */
export async function snapshotSummaryFiles(files) {
  const snapshot = new Map()
  for (const file of files) {
    snapshot.set(file, await fileHash(file))
  }
  return snapshot
}

export async function changedSummaryFiles(snapshot, repoPath) {
  const changed = []
  for (const [file, before] of snapshot) {
    if (await fileHash(file) === before) continue
    changed.push(path.relative(repoPath, file).replaceAll('\\', '/'))
  }
  return changed.sort()
}

async function fileHash(file) {
  try {
    return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}
