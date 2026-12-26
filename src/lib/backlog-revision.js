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
 * the artifact contract, the revision protocol, and the mandatory self-audit
 * the planner must run.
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
    '## Artifact contract',
    '',
    'Keep both summary documents valid against the artifact contract while editing:',
    '- `backlog.md` keeps its billing indicator, the exact sections `## 0. Classification`, `## 1. Objective`, `## 2. Work Organization`, and `## 3. Golden Rules for a Backlog`, at least one `### <n>: <task>` block, and the exact level-four heading `#### Subtasks:` for the subtasks of every task. Never replace `#### Subtasks:` with a bold label or bullet such as `* **Subtasks:**`.',
    '- `brief.md` keeps the exact sections `## Problem`, `## Scope`, `## Non-goals`, `## Constraints`, `## Acceptance Criteria`, and `## External References`.',
    '- Never add an Open Questions section.',
    '',
    '## Revision protocol',
    '',
    '- Edit only the current feature brief.md and backlog.md in place. Never rewrite the whole plan from scratch and never edit source, tests, UX, CI, ADRs, or configuration.',
    '- Apply every planner-owned gap in the change request. Resolve contradictions at their source across both documents so every requirement id keeps the same meaning: edit the canonical statement once and remove, update, or replace duplicated restatements instead of copying a rule into more places. Never resolve a gap by adding a note that records a known divergence from the Work Order or Decision Record; align the document or report the exact upstream amendment needed.',
    '- Normalize any existing heading or section that violates the artifact contract in the same edit while preserving the document content and requirement ids.',
    '- After editing, re-read both files and perform a self-audit for the artifact contract structure, requirement identifier preservation, every gap resolved, no Open Questions section, no internal contradiction, and no duplicated contradictory restatement or recorded known divergence.',
    '- If the orchestrator sends contract errors after your edit, repair only those structural violations in place and preserve every gap resolution.',
    '- In your final message list every gap id and whether it is resolved or why it remains open, then list the changed files.'
  )
  return parts.join('\n')
}

/**
 * Builds one bounded contract-repair request after a revision left the brief
 * or backlog structurally invalid. Only the reported violations are in scope;
 * gap resolutions and requirement identifiers from the revision must stay.
 */
export function buildBacklogRevisionRepairMessage(errors) {
  const list = (Array.isArray(errors) ? errors : [errors])
    .map(error => String(error ?? '').trim())
    .filter(Boolean)
  return [
    'The brief or backlog breaks the artifact contract after the revision:',
    ...list.map(error => `- ${error}`),
    '',
    'Repair only these structural contract violations in place in the current feature brief.md and backlog.md, preserving every gap resolution, requirement identifier, and scope. Do not rewrite the documents. The backlog must contain the exact heading `#### Subtasks:` for the subtasks of every task; never use a bullet or bold label instead. Re-read both files and confirm every contract check passes before reporting.'
  ].join('\n')
}

/**
 * Captures the content and SHA-256 hash of the backlog summary files before a
 * revision so the caller can report changed documents, detect a no-op, and
 * restore the pre-revision documents when a revision fails validation.
 */
export async function snapshotSummaryFiles(files) {
  const snapshot = new Map()
  for (const file of files) {
    const content = await readFileOrNull(file)
    snapshot.set(file, {
      content,
      hash: content === null ? null : sha256(content)
    })
  }
  return snapshot
}

export async function restoreSummaryFiles(snapshot) {
  const restored = []
  for (const [file, entry] of snapshot) {
    if (entry.content === null) {
      await fs.rm(file, { force: true })
    } else {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, entry.content, 'utf8')
    }
    restored.push(file)
  }
  return restored
}

export async function changedSummaryFiles(snapshot, repoPath) {
  const changed = []
  for (const [file, entry] of snapshot) {
    const current = await readFileOrNull(file)
    const currentHash = current === null ? null : sha256(current)
    if (currentHash === entry.hash) continue
    changed.push(path.relative(repoPath, file).replaceAll('\\', '/'))
  }
  return changed.sort()
}

async function readFileOrNull(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex')
}
