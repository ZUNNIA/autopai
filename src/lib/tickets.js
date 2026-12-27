import fs from 'node:fs/promises'
import path from 'node:path'
import * as git from './git.js'
import { toRepoRelative } from './portable-paths.js'
import { ensureDir, shortenBranchSlug, slugify, walkFiles } from './util.js'
import { hasFilters, matchesFilters, normalizeClassification, normalizePriority, parseClassification, parsePriority } from './filters.js'

const PRIORITY_ORDER = { urgent: 0, important: 1, minor: 2 }

export async function listTickets(dir) {
  const files = await walkFiles(dir, file => file.endsWith('.md'))
  const tickets = []
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8')
    tickets.push(parseTicket(text, file))
  }
  return tickets.sort((left, right) => left.file.localeCompare(right.file))
}

export function parseTicket(text, file) {
  const match = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)
  const meta = match ? parseFrontMatter(match[1]) : {}
  const base = path.basename(file, '.md')
  const slug = slugify(base.replace(/^\d+[-_]?/, ''))
  const branchSlug = sourceFreeSlug(base) || slug
  const id = String(meta.id ?? base)
  const type = String(meta.type ?? 'feat')
  const priority = normalizePriority(meta.priority) ?? parsePriority(text) ?? 'important'
  const classification = normalizeClassification(meta.classification) ?? parseClassification(text)
  const title = String(meta.title ?? firstHeading(text) ?? base)
  return {
    id,
    file,
    slug,
    branchSlug,
    type,
    priority: PRIORITY_ORDER[priority] == null ? 'important' : priority,
    classification,
    title,
    feature: meta.feature ? String(meta.feature) : null,
    dependsOn: normalizeList(meta.depends_on ?? meta.dependsOn),
    nonExecutorOwner: detectNonExecutorOwner(text)
  }
}

const NON_EXECUTOR_ROLE = /\b(bootstrap\/secretariat|secretariat|operator|founder)\b/

/**
 * Detects tickets whose explicit ownership statements assign them to an
 * operator, founder, or secretariat role. The development loop only dispatches
 * the executor, so such a ticket would stop at the first session instead of
 * producing a change. The check relies on explicit ownership statements only.
 */
export function detectNonExecutorOwner(text) {
  const source = String(text ?? '')
  const frontMatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  const meta = frontMatter ? parseFrontMatter(frontMatter[1]) : {}
  if (typeof meta.owner === 'string') {
    const owner = nonExecutorKeyword(meta.owner)
    if (owner) return owner
    if (/\bexecutor\b/i.test(meta.owner)) return null
  }
  const body = frontMatter ? source.slice(frontMatter[0].length) : source
  const ownerLine = body
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => /^(?:[-*]\s*)?(?:\*\*)?Owner(?:\*\*)?\s*:/i.test(line))
  if (ownerLine) {
    const value = ownerLine.replace(/^(?:[-*]\s*)?(?:\*\*)?Owner(?:\*\*)?\s*:\s*/i, '')
    const owner = nonExecutorKeyword(value)
    if (owner) return owner
    if (/\bexecutor\b/i.test(value)) return null
  }
  if (/not executed by the (?:planner or (?:the )?)?executor/i.test(body)) {
    return 'operator, founder, or secretariat'
  }
  const singleWriter = body.match(/\b(operator|founder|secretariat)(?: actor)?\s+(?:is|be)\s+the\s+(?:single\s+)?(?:writer|owner)\b/i)
  if (singleWriter) return singleWriter[1]?.toLowerCase() ?? 'operator'
  if (/\b(?:operator|founder|secretariat) actor owns?\b/i.test(body)) return 'operator, founder, or secretariat'
  if (/\bexecutor\s+(?:only\s+)?(?:reads?\s+and\s+verifies?|does\s+not\s+(?:create|edit|copy|write))\b/i.test(body)) {
    return 'operator, founder, or secretariat'
  }
  return null
}

function nonExecutorKeyword(value) {
  const primary = String(value ?? '').split(/[.;]/)[0]?.toLowerCase() ?? ''
  const match = primary.match(NON_EXECUTOR_ROLE)
  if (!match) return null
  const executorIndex = primary.search(/\bexecutor\b/)
  if (executorIndex >= 0 && executorIndex < match.index) return null
  return match[1] === 'bootstrap/secretariat' ? 'secretariat' : match[1]
}

export function nonExecutorTicketMessage(file, owner) {
  return `${file} is assigned to ${owner}, not to the executor.`
}

/**
 * Refuses a phase queue that contains tickets owned by another role. Failing
 * before any branch or session leaves the run untouched and gives the founder
 * the exact remediation command instead of a blocker written after dispatch.
 */
export function assertExecutorTickets(tickets) {
  const blocked = (tickets ?? []).filter(ticket => ticket.nonExecutorOwner)
  if (blocked.length === 0) return
  const lines = blocked.map(ticket => nonExecutorTicketMessage(ticket.file, ticket.nonExecutorOwner))
  throw new Error([
    'Ready queue contains work the executor cannot perform:',
    ...lines,
    'Rewrite the ticket as executor-owned work or move it out of the active queue with autopai tickets defer --ticket <id> --confirm before running this phase.'
  ].join('\n'))
}

/**
 * Moves one ready-for-dev ticket out of the executor queue into the local
 * superseded area. The operation is local and idempotent so a repeated call
 * reports the already archived record instead of creating another copy.
 */
export async function deferReadyForDevTicket({ config, selector, feature = null }) {
  const readyRoot = path.join(config.repoPath, config.ticketDirs.readyForDev)
  const needle = String(selector ?? '').trim().toLowerCase()
  if (!needle) throw new Error('Specify --ticket <id>.')
  const requestedFeature = String(feature ?? '').trim()
  const featureNames = requestedFeature
    ? [requestedFeature]
    : await listSubdirectories(readyRoot)
  const matches = []
  for (const name of featureNames) {
    const dir = path.join(readyRoot, name)
    for (const ticket of await listTickets(dir)) {
      const base = path.basename(ticket.file, '.md').toLowerCase()
      if (ticket.id.toLowerCase() === needle
        || ticket.slug.toLowerCase() === needle
        || ticket.branchSlug.toLowerCase() === needle
        || base === needle
        || base.startsWith(`${needle}-`)) {
        matches.push({ feature: name, ticket })
      }
    }
  }
  if (matches.length > 1) {
    throw new Error(`Ticket "${selector}" matches more than one feature: ${matches.map(item => item.feature).join(', ')}. Specify --feature <slug>.`)
  }
  if (matches.length === 1) {
    const { feature: matchedFeature, ticket } = matches[0]
    const targetDir = path.join(config.stateDir, 'superseded', 'ready-for-dev', matchedFeature)
    const target = path.join(targetDir, path.basename(ticket.file))
    await ensureDir(targetDir)
    if (await pathExists(target)) {
      throw new Error(`Cannot defer ${ticket.file}: the archive already contains ${toRepoRelative(config.repoPath, target)}.`)
    }
    await fs.rename(ticket.file, target)
    return {
      ticket: ticket.id,
      feature: matchedFeature,
      from: toRepoRelative(config.repoPath, ticket.file),
      to: toRepoRelative(config.repoPath, target),
      alreadyDeferred: false
    }
  }
  if (requestedFeature) {
    const archivedDir = path.join(config.stateDir, 'superseded', 'ready-for-dev', requestedFeature)
    for (const file of await walkFiles(archivedDir, candidate => candidate.endsWith('.md'))) {
      const ticket = parseTicket(await fs.readFile(file, 'utf8'), file)
      const base = path.basename(file, '.md').toLowerCase()
      if (ticket.id.toLowerCase() === needle
        || ticket.slug.toLowerCase() === needle
        || ticket.branchSlug.toLowerCase() === needle
        || base === needle
        || base.startsWith(`${needle}-`)) {
        return {
          ticket: ticket.id,
          feature: requestedFeature,
          from: null,
          to: toRepoRelative(config.repoPath, file),
          alreadyDeferred: true
        }
      }
    }
  }
  throw new Error(`No ready-for-dev ticket matches "${selector}"${requestedFeature ? ` in feature ${requestedFeature}` : ''}.`)
}

async function listSubdirectories(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

async function pathExists(target) {
  try {
    await fs.access(target)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function parseFrontMatter(source) {
  const meta = {}
  let currentListKey = null
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (!line.trim() || line.trim().startsWith('#')) continue
    const listItem = line.match(/^\s*-\s+(.+)$/)
    if (listItem && currentListKey) {
      meta[currentListKey] = meta[currentListKey] ?? []
      meta[currentListKey].push(listItem[1].trim())
      continue
    }
    const pair = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!pair) continue
    const [, key, value] = pair
    if (value === '') {
      currentListKey = key
      meta[key] = []
    } else {
      currentListKey = null
      meta[key] = value.trim()
    }
  }
  return meta
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean)
  if (!value) return []
  return String(value)
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map(item => item.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

function firstHeading(text) {
  const match = String(text).match(/^#\s+(.+)$/m)
  return match ? match[1].trim() : null
}

/**
 * Removes the audit source and finding ordinal from a ticket file name. Branch
 * and commit names must describe the change, never the PR or local ticket that
 * produced it.
 */
function sourceFreeSlug(value) {
  return slugify(value)
    .replace(/^pr[-_]?\d+(?:[-_]\d+)?[-_]/, '')
    .replace(/^\d+[-_]/, '')
}

/**
 * Orders tickets by dependencies and then by business priority. Dependencies
 * that already completed in the done directory are satisfied and do not need to
 * appear in the pending queue. Throws on a cycle or an unknown pending
 * dependency.
 */
export function orderTickets(tickets, options = {}) {
  const completed = new Set()
  for (const ticket of options.completed ?? []) {
    if (ticket.id) completed.add(ticket.id)
    if (ticket.slug) completed.add(ticket.slug)
  }

  const byId = new Map()
  const bySlug = new Map()
  for (const ticket of tickets) {
    byId.set(ticket.id, ticket)
    bySlug.set(ticket.slug, ticket)
  }

  const resolved = new Map()
  for (const ticket of tickets) {
    const dependencies = []
    for (const dependency of ticket.dependsOn) {
      if (completed.has(dependency)) continue
      const target = byId.get(dependency) ?? bySlug.get(dependency)
      if (!target) throw new Error(`Ticket ${ticket.id} depends on unknown ticket ${dependency}.`)
      dependencies.push(target.id)
    }
    resolved.set(ticket.id, dependencies)
  }

  const ordered = []
  const visiting = new Set()
  const visited = new Set()
  const visit = ticket => {
    if (visited.has(ticket.id)) return
    if (visiting.has(ticket.id)) throw new Error(`Dependency cycle at ticket ${ticket.id}.`)
    visiting.add(ticket.id)
    for (const dependency of resolved.get(ticket.id) ?? []) visit(byId.get(dependency))
    visiting.delete(ticket.id)
    visited.add(ticket.id)
    ordered.push(ticket)
  }

  for (const ticket of [...tickets].sort(compareTickets)) visit(ticket)
  return ordered
}

function compareTickets(left, right) {
  const priority = PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority]
  if (priority !== 0) return priority
  return left.file.localeCompare(right.file)
}

/**
 * Orders the selected tickets and rejects a selection whose pending
 * dependencies were filtered out. A dependency already present in done is
 * satisfied by orderTickets itself.
 */
export function selectTickets({ allTickets, tickets, completed = [] }) {
  const completedIds = new Set()
  for (const ticket of completed) {
    if (ticket.id) completedIds.add(ticket.id)
    if (ticket.slug) completedIds.add(ticket.slug)
  }

  const allByKey = new Map()
  for (const ticket of allTickets ?? []) {
    allByKey.set(ticket.id, ticket)
    allByKey.set(ticket.slug, ticket)
  }

  const selected = new Set()
  for (const ticket of tickets ?? []) {
    selected.add(ticket.id)
    selected.add(ticket.slug)
  }

  const excluded = []
  for (const ticket of tickets ?? []) {
    for (const dependency of ticket.dependsOn ?? []) {
      if (completedIds.has(dependency)) continue
      const dependencyTicket = allByKey.get(dependency)
      if (!dependencyTicket) continue
      if (!selected.has(dependencyTicket.id) && !selected.has(dependencyTicket.slug)) {
        excluded.push({ ticket: ticket.id, dependency: dependencyTicket.id })
      }
    }
  }

  if (excluded.length > 0) {
    const details = excluded.map(item => `${item.ticket} depends on ${item.dependency}`).join('; ')
    throw new Error(`The filter excludes pending dependencies required by the selected tickets: ${details}. Include them in the filter or run without filters.`)
  }

  return orderTickets(tickets ?? [], { completed })
}

export async function moveTicket(ticket, targetDir) {
  await ensureDir(targetDir)
  const target = path.join(targetDir, path.basename(ticket.file))
  await fs.rename(ticket.file, target)
  return target
}

/**
 * Selects the tickets of one feature from the refactor queue. An empty feature
 * returns the whole queue, which is the default drain behavior.
 */
export function filterTicketsByFeature(tickets, feature) {
  const target = String(feature ?? '').trim()
  if (!target) return tickets ?? []
  return (tickets ?? []).filter(ticket => String(ticket.feature ?? '') === target)
}

/**
 * Filters Identified finding files by their front matter or their checked
 * body classification and priority. An unknown classification never matches an
 * explicit classification filter.
 */
export async function filterFindingFiles(files, filters) {
  const list = [...(files ?? [])]
  if (!hasFilters(filters)) return list

  const selected = []
  for (const file of list) {
    try {
      const text = await fs.readFile(file, 'utf8')
      if (matchesFilters(parseTicket(text, file), filters)) selected.push(file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return selected
}

/**
 * Resolves the done directory for a ticket from its own front matter, falling
 * back to the run feature and then to the tech-debt queue label.
 */
export function ticketDoneDir(config, ticket, fallbackFeature) {
  const feature = String(ticket?.feature ?? fallbackFeature ?? '').trim() || 'tech-debt'
  return path.join(config.repoPath, config.ticketDirs.done, feature)
}

export function branchNameFor(ticket) {
  return `${ticket.type}/${shortenBranchSlug(ticket.type, ticket.branchSlug ?? ticket.slug)}`
}

/**
 * Chooses the branch for a ticket. A deterministic branch that already has
 * commits over the base is a previous attempt at the same ticket; reuse it
 * instead of creating a duplicate branch. A clean branch is reused and the
 * executor runs again, so branch collisions never add numeric suffixes.
 */
export async function resolveTicketBranch({ config, ticket, type, previousBranch = null }) {
  const branches = await git.listLocalBranches(config.repoPath)
  const preferred = `${type}/${shortenBranchSlug(type, ticket.branchSlug ?? ticket.slug)}`
  const candidates = [...new Set([previousBranch, preferred].filter(Boolean))]
  const existing = []
  for (const candidate of candidates) {
    if (!branches.includes(candidate)) continue
    const ahead = await git.countCommitsOver(config.repoPath, config.baseBranch, candidate)
    if (ahead > 0) return { branch: candidate, reuse: true, commits: ahead, branches }
    existing.push(candidate)
  }
  if (existing.length > 0) return { branch: existing[0], reuse: true, commits: 0, branches }
  return { branch: branchNameFor({ ...ticket, type }), reuse: false, commits: 0, branches }
}

/**
 * Returns the tickets that cannot run because a ticket they depend on failed or
 * was already blocked. Used when a loop continues after an independent failure.
 */
export function blockedDependents(tickets, failedIds) {
  const failed = new Set(failedIds)
  const blocked = new Set()
  for (const ticket of tickets) {
    if (ticket.dependsOn.some(dependency => failed.has(dependency) || blocked.has(dependency))) {
      blocked.add(ticket.id)
    }
  }
  return blocked
}

/**
 * Collects the Manual Verification sections of the done tickets into a single
 * checklist so the human runs only the checks that automated gates cannot
 * cover. Returns the written path, or null when no ticket needs manual work.
 */
export async function collectManualVerification({ doneDir, outputFile }) {
  const files = await walkFiles(doneDir, file => file.endsWith('.md'))
  const sections = []
  for (const file of files) {
    const text = await fs.readFile(file, 'utf8')
    const section = extractManualVerification(text)
    if (!section) continue
    sections.push({ file, section })
  }
  if (sections.length === 0) return null

  const parts = [
    `# Manual verification: ${path.basename(outputFile, '.md')}`,
    '',
    'Pending manual checks collected from the done tickets. Review every item before auditing this feature.',
    ''
  ]
  for (const { file, section } of sections) {
    parts.push(`## ${path.basename(file)}`, '', section, '')
  }
  await ensureDir(path.dirname(outputFile))
  await fs.writeFile(outputFile, `${parts.join('\n').trimEnd()}\n`, 'utf8')
  return outputFile
}

function extractManualVerification(text) {
  const match = String(text).match(/^#{1,6}\s*(?:\d+\.\s*)?Manual Verification\b[^\n]*$/im)
  if (!match) return null
  const rest = text.slice(match.index + match[0].length)
  const next = rest.match(/^#{1,6}\s+\S/m)
  const body = (next ? rest.slice(0, next.index) : rest).trim()
  if (!body) return null
  const plain = body.replace(/^[-*]\s*/gm, '').trim()
  if (/^(none|n\/a)\.?$/i.test(plain)) return null
  return body
}
