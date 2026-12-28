import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as git from '../lib/git.js'
import { readCliMessage } from '../lib/cli-message.js'
import { runSession, deleteSession } from '../lib/session.js'
import { scanBranch, formatViolations } from '../lib/policy.js'
import { runGates, gateFailureText } from '../lib/gates.js'
import { generatePrBody, ticketTitle } from '../lib/title.js'
import { pushOpenWaitMerge } from '../lib/pr.js'
import { Artifacts } from '../lib/artifacts.js'
import { assertNoActiveBlockers, assertValidBlockers, listBlockers, blockerMessage } from '../lib/blockers.js'
import { toRepoRelative } from '../lib/portable-paths.js'
import { assertExecutorTickets, blockedDependents, collectManualVerification, filterFindingFiles, filterTicketsByFeature, listTickets, moveTicket, orderTickets, resolveTicketBranch, selectTickets, ticketDoneDir } from '../lib/tickets.js'
import { describeFilters, filterTickets, hasFilters, normalizeFilters } from '../lib/filters.js'
import { featureFromDescription, resolveFeature } from '../lib/defaults.js'
import { selectPromotionGroups, stateFindingGroups } from '../lib/promotion.js'
import { currentGate } from '../lib/pauses.js'
import { validateBillingFiles } from '../lib/billing.js'
import { validateArtifactFiles } from '../lib/artifact-contracts.js'
import { verifyQueue } from '../lib/ticket-reconcile.js'
import { prepareRelease, releaseBranchName } from '../lib/release.js'
import { mergePrepareSession, prepareSessionRecord, prepareSessionsToDelete, recoverPrepareReview } from '../lib/prepare-review.js'
import { sessionRetryDelayMs, shouldRetrySession } from '../lib/session-retry.js'
import { ensureDir, sleep, slugify, truncate, walkFiles } from '../lib/util.js'
import { recordMergeState } from '../lib/state.js'
import { compactReviewForRevision, readReviewFile } from '../lib/backlog-revision.js'

export async function runPrepare({ config, stateStore, options, log }) {
  const feature = resolvePrepareFeature(options)
  const backlogDir = path.join(config.repoPath, config.ticketDirs.backlog, feature)
  const briefPath = path.join(backlogDir, 'brief.md')
  await ensureDir(backlogDir)

  const recovered = await recoverPrepareReview({ config, stateStore, log, feature })
  if (recovered) {
    const backlogFiles = await listMarkdown(backlogDir)
    let billingReports
    try {
      await validateArtifactFiles([briefPath], 'brief')
      await validateArtifactFiles([path.join(backlogDir, 'backlog.md')], 'backlog')
      billingReports = await validateBillingFiles([path.join(backlogDir, 'backlog.md')])
    } catch (error) {
      recovered.phase = 'backlog'
      recovered.completedPhases = (recovered.completedPhases ?? []).filter(phase => !['prepare', 'backlog'].includes(phase))
      await stateStore.save(recovered)
      throw error
    }
    await log?.(`Backlog ready for review at ${backlogDir}.`)
    return {
      feature,
      backlogDir,
      backlogFiles,
      phase: 'awaiting_approval',
      sessions: recovered.sessions ?? [],
      plannerMessages: [],
      billingReports,
      recovered: true
    }
  }

  const plannerMessages = []
  const previous = await stateStore.load()
  const state = previous?.mode === 'prepare' && previous.feature === feature
    ? previous
    : await stateStore.create('prepare', { feature, phase: 'backlog' })
  state.phase = 'backlog'
  await stateStore.save(state)
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()

  if (!await exists(briefPath)) {
    if (!options.description) {
      throw new Error(`Missing ${briefPath}. Provide --description or run /feature-brief before prepare.`)
    }
    const briefRun = await runSession({
      config,
      prompt: 'feature-brief',
      agent: config.agents.planner,
      payload: { feature, description: String(options.description), briefPath, billingCurrency: config.billingCurrency },
      title: `AutopAI brief ${feature}`,
      logFile: artifacts.path('planner-brief.log'),
      role: 'planner',
      retainSession: true
    })
    state.sessions = mergePrepareSession(state.sessions, prepareSessionRecord({
      kind: 'brief',
      feature,
      session: briefRun.session,
      title: `AutopAI brief ${feature}`
    }))
    if (briefRun.stdout?.trim()) plannerMessages.push({ kind: 'brief', text: briefRun.stdout.trim() })
    await stateStore.save(state)
    if (briefRun.code !== 0) throw new Error('The planner could not write the feature brief.')
    await validateArtifactFiles([briefPath], 'brief')
  }

  const backlogRun = await runSession({
    config,
    prompt: 'backlog',
    agent: config.agents.planner,
    payload: { feature, briefPath, outputDir: backlogDir, billingCurrency: config.billingCurrency },
    title: `AutopAI backlog ${feature}`,
    logFile: artifacts.path('planner-backlog.log'),
    role: 'planner',
    retainSession: true
  })
  state.sessions = mergePrepareSession(state.sessions, prepareSessionRecord({
    kind: 'backlog',
    feature,
    session: backlogRun.session,
    title: `AutopAI backlog ${feature}`
  }))
  if (backlogRun.stdout?.trim()) plannerMessages.push({ kind: 'backlog', text: backlogRun.stdout.trim() })
  if (backlogRun.code !== 0) {
    await stateStore.save(state)
    throw new Error('The planner could not generate the backlog.')
  }

  state.phase = 'backlog'
  await stateStore.save(state)

  const backlogFiles = await listMarkdown(backlogDir)
  await validateArtifactFiles([briefPath], 'brief')
  await validateArtifactFiles([path.join(backlogDir, 'backlog.md')], 'backlog')
  const billingReports = await validateBillingFiles([path.join(backlogDir, 'backlog.md')])

  state.phase = 'awaiting_approval'
  state.completedPhases = [...new Set([...state.completedPhases, 'prepare', 'backlog'])]
  await stateStore.save(state)
  await log?.(`Backlog ready for review at ${backlogDir}.`)
  return {
    feature,
    backlogDir,
    backlogFiles,
    phase: 'awaiting_approval',
    sessions: state.sessions ?? [],
    plannerMessages,
    billingReports
  }
}

export async function runApprove({ config, stateStore, options, log }) {
  const recovered = await recoverPrepareReview({ config, stateStore, log })
  const previous = recovered ?? await stateStore.load()
  const feature = await resolveFeature({ config, options, state: previous, dirs: [config.ticketDirs.backlog] })
  const readyDir = path.join(config.repoPath, config.ticketDirs.readyForDev, feature)
  const readyMode = String(previous?.mode ?? '')
  const approvedPlan = (previous?.completedPhases ?? []).includes('approve')
  if (approvedPlan && ['dev', 'refactor'].includes(readyMode) && (await listMarkdown(readyDir)).length > 0) {
    throw new Error(`The ready-for-dev plan for ${feature} was already approved and still has tickets. Use autopai resume to continue the interrupted ${readyMode} run, or autopai revise-plan at the plan gate; do not regenerate the plan with approve.`)
  }
  const backlogDir = path.join(config.repoPath, config.ticketDirs.backlog, feature)
  if (!await exists(backlogDir)) throw new Error(`No backlog found for feature ${feature}. Run prepare first.`)
  await validateArtifactFiles([path.join(backlogDir, 'brief.md')], 'brief')
  await validateArtifactFiles([path.join(backlogDir, 'backlog.md')], 'backlog')
  await validateBillingFiles([path.join(backlogDir, 'backlog.md')])

  await ensureDir(readyDir)
  const artifacts = new Artifacts(config, `approve-${Date.now()}`)
  await artifacts.init()

  const generated = await runSession({
    config,
    prompt: 'ready-for-dev',
    agent: config.agents.planner,
    payload: { feature, backlogDir, outputDir: readyDir, billingCurrency: config.billingCurrency },
    title: `AutopAI ready-for-dev ${feature}`,
    logFile: artifacts.path('planner-ready-for-dev.log'),
    role: 'planner'
  })
  if (generated.code !== 0) throw new Error('The planner could not generate ready-for-dev tickets.')
  const readyFiles = await listMarkdown(readyDir)
  await validateArtifactFiles(readyFiles, 'ready-for-dev')
  const billingReports = await validateBillingFiles(readyFiles)

  const state = previous ?? await stateStore.create('approve', { feature })
  state.mode = 'approve'
  state.phase = 'approved'
  state.feature = feature
  state.completedPhases = [...new Set([...state.completedPhases, 'approve'])]
  await stateStore.save(state)

  const cleanup = await cleanupPrepareSessions({ config, state, log })
  if (cleanup.deleted.length > 0) {
    state.sessions = (state.sessions ?? []).filter(session => !cleanup.deleted.some(deleted => sameSession(deleted, session)))
    await stateStore.save(state)
  }

  await log?.(`Tickets generated at ${readyDir}.`)
  return {
    feature,
    readyDir,
    sessionsDeleted: cleanup.deleted.map(session => session.title),
    sessionsRetained: cleanup.retained,
    billingReports
  }
}

export async function cleanupPrepareSessions({ config, state, log, removeSession = deleteSession }) {
  const sessions = prepareSessionsToDelete(state)
  const deleted = []
  for (const session of sessions) {
    try {
      const result = await removeSession({ config, session })
      if (result.deleted) {
        deleted.push(session)
        await log?.(`Deleted retained session ${session.title}.`)
      } else {
        await log?.(`Retained session ${session.title}: ${result.reason}.`)
      }
    } catch (error) {
      await log?.(`Could not delete retained session ${session.title}: ${error.message}`)
    }
  }
  return { deleted, retained: sessions.length - deleted.length }
}

function sameSession(left, right) {
  if (left.id && right.id) return left.id === right.id
  return Boolean(left.title && right.title && left.title === right.title)
}

/**
 * Revises the ready-for-dev plan of a run paused at the plan gate. The planner
 * edits only the current feature's ticket directory; the core validates the
 * resulting contract and never approves the gate, starts dev, or changes the
 * run phase.
 */
export async function runRevisePlan({ config, stateStore, options, log }) {
  const message = await readCliMessage(options, 'Usage: autopai revise-plan --repo <path> [--include-summary] [--review-file <path>] [--message <change>|--message-file <path>]')
  const includeSummary = options.includeSummary === true
  const review = options.reviewFile !== undefined ? await readReviewFile(options.reviewFile) : null

  const state = await stateStore.load()
  if (!state || state.mode !== 'approve' || state.phase !== 'approved' || currentGate(state) !== 'plan') {
    throw new Error('There is no ready-for-dev plan awaiting review. Approve the backlog first.')
  }

  const feature = String(options.feature ?? state.feature ?? '').trim()
  if (!feature) throw new Error('Specify --feature <slug> or run approve first.')

  const readyDir = path.join(config.repoPath, config.ticketDirs.readyForDev, feature)
  const tickets = await listTickets(readyDir)
  if (tickets.length === 0) throw new Error(`No ready-for-dev tickets found in ${readyDir}.`)
  await validateArtifactFiles(tickets.map(ticket => ticket.file), 'ready-for-dev')
  assertUniqueTicketIds(tickets)
  const requestedTicket = String(options.ticket ?? '').trim()
  const targetTicket = requestedTicket ? findTicket(tickets, requestedTicket) : null
  if (requestedTicket && !targetTicket) {
    throw new Error(`No ready-for-dev ticket matches "${requestedTicket}" in ${readyDir}.`)
  }
  if (includeSummary && targetTicket) {
    throw new Error('--include-summary cannot be combined with --ticket.')
  }

  const briefPath = path.join(config.repoPath, config.ticketDirs.backlog, feature, 'brief.md')
  const backlogPath = path.join(config.repoPath, config.ticketDirs.backlog, feature, 'backlog.md')
  const trackedBefore = trackedStatusWithoutTickets(await git.statusTrackedPorcelain(config.repoPath), config)
  const summaryFiles = [
    { file: briefPath, kind: 'brief' },
    { file: backlogPath, kind: 'backlog' }
  ]
  const summaryBefore = new Map()
  const summaryContent = new Map()
  for (const summaryFile of summaryFiles) {
    const content = await fs.readFile(summaryFile.file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    summaryContent.set(summaryFile.file, content)
    summaryBefore.set(summaryFile.file, content === null
      ? null
      : crypto.createHash('sha256').update(content).digest('hex'))
  }
  const before = await ticketSnapshot(readyDir)
  const ticketTreeBefore = await snapshotTicketTree(config)

  const artifacts = new Artifacts(config, `revise-plan-${Date.now()}`)
  await artifacts.init()
  const logFile = artifacts.path('planner-ready-for-dev-revision.log')
  const execution = await runSession({
    config,
    prompt: 'ready-for-dev-revision',
    agent: config.agents.planner,
    payload: {
      feature,
      briefPath,
      backlogPath,
      readyDir,
      message,
      includeSummary,
      review: review ? compactReviewForRevision(review) : null,
      targetTicket: targetTicket ? {
        id: targetTicket.id,
        title: targetTicket.title,
        file: targetTicket.file
      } : null,
      tickets: tickets.map(ticket => ({
        id: ticket.id,
        title: ticket.title,
        file: ticket.file
      })),
      billingCurrency: config.billingCurrency
    },
    title: `AutopAI plan revision ${feature}`,
    logFile,
    role: 'planner'
  })

  const plannerOutput = String(execution.stdout ?? '').trim()
  const failureOutput = [String(execution.stderr ?? '').trim(), plannerOutput].filter(Boolean).join('\n')
  if (execution.code !== 0) {
    throw new Error(`The planner could not revise the plan.${failureOutput ? `\n${truncate(failureOutput, 6000)}` : ''}\nSee ${logFile}`)
  }

  const trackedAfter = trackedStatusWithoutTickets(await git.statusTrackedPorcelain(config.repoPath), config)
  if (trackedAfter !== trackedBefore) {
    throw new Error(`The planner modified tracked repository files during plan revision. See ${logFile}`)
  }
  const ticketTreeAfter = await snapshotTicketTree(config)
  await enforcePlanRevisionScope({
    config,
    readyDir,
    summaryFiles,
    before: ticketTreeBefore,
    after: ticketTreeAfter,
    logFile
  })
  const changedSummary = []
  for (const summaryFile of summaryFiles) {
    if (await fileHash(summaryFile.file) === summaryBefore.get(summaryFile.file)) continue
    changedSummary.push(path.relative(config.repoPath, summaryFile.file).replaceAll('\\', '/'))
  }
  if (changedSummary.length > 0) {
    const restoreSummary = async () => {
      for (const summaryFile of summaryFiles) {
        const relative = path.relative(config.repoPath, summaryFile.file).replaceAll('\\', '/')
        if (!changedSummary.includes(relative)) continue
        const content = summaryContent.get(summaryFile.file)
        if (content === null) await fs.rm(summaryFile.file, { force: true })
        else await fs.writeFile(summaryFile.file, content, 'utf8')
      }
    }
    if (!includeSummary) {
      await restoreSummary()
      throw new Error(`The planner modified the brief or backlog during plan revision. See ${logFile}`)
    }
    try {
      for (const summaryFile of summaryFiles) {
        const relative = path.relative(config.repoPath, summaryFile.file).replaceAll('\\', '/')
        if (!changedSummary.includes(relative)) continue
        await validateArtifactFiles([summaryFile.file], summaryFile.kind)
        if (summaryFile.kind === 'backlog') await validateBillingFiles([summaryFile.file])
      }
    } catch (error) {
      await restoreSummary()
      throw error
    }
  }

  const revisedTickets = await listTickets(readyDir)
  if (revisedTickets.length === 0) throw new Error(`Plan revision removed every ticket in ${readyDir}.`)
  await validateArtifactFiles(revisedTickets.map(ticket => ticket.file), 'ready-for-dev')
  assertUniqueTicketIds(revisedTickets)
  const completed = await listTickets(path.join(config.repoPath, config.ticketDirs.done))
  orderTickets(revisedTickets, { completed })
  const billingReports = await validateBillingFiles(revisedTickets.map(ticket => ticket.file))

  const after = await ticketSnapshot(readyDir)
  const changed = changedTicketFiles(before, after)
  if (targetTicket) {
    const targetKey = path.relative(readyDir, targetTicket.file).replaceAll('\\', '/')
    const outside = changed.filter(file => file !== targetKey)
    if (outside.length > 0) {
      throw new Error(`Targeted plan revision changed files outside ${targetKey}: ${outside.join(', ')}. See ${logFile}`)
    }
    if (!revisedTickets.some(ticket => ticket.id === targetTicket.id)) {
      throw new Error(`Targeted plan revision removed ticket ${targetTicket.id}. See ${logFile}`)
    }
  }
  await log?.(`Revised ${changed.length} plan ticket file(s) for ${feature}.`)
  if (changedSummary.length > 0) await log?.(`Revised ${changedSummary.length} summary document(s) for ${feature}.`)
  return {
    feature,
    readyDir,
    message,
    includeSummary,
    targetTicket: targetTicket?.id ?? null,
    changed,
    summaryDocs: changedSummary,
    tickets: revisedTickets.map(ticket => ({
      id: ticket.id,
      title: ticket.title,
      file: path.relative(config.repoPath, ticket.file).replaceAll('\\', '/')
    })),
    plannerOutput,
    logFile,
    billingReports
  }
}

function findTicket(tickets, value) {
  const needle = String(value).trim().toLowerCase()
  return tickets.find(ticket => {
    const base = path.basename(ticket.file, '.md').toLowerCase()
    return ticket.id.toLowerCase() === needle
      || ticket.slug.toLowerCase() === needle
      || ticket.branchSlug.toLowerCase() === needle
      || base === needle
      || base.startsWith(`${needle}-`)
  }) ?? null
}

function assertUniqueTicketIds(tickets) {
  const ids = new Map()
  for (const ticket of tickets) {
    const existing = ids.get(ticket.id)
    if (existing) {
      throw new Error(`Duplicate ticket id "${ticket.id}" in ${existing} and ${ticket.file}.`)
    }
    ids.set(ticket.id, ticket.file)
  }
}

async function fileHash(file) {
  try {
    return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * Captures every file under the configured ticket directories so a plan
 * revision can prove that it touched only the current feature's ready-for-dev
 * directory and the explicitly authorized summary documents.
 */
async function snapshotTicketTree(config) {
  const roots = new Set(
    Object.values(config.ticketDirs ?? {})
      .filter(Boolean)
      .map(dir => path.resolve(config.repoPath, dir))
  )
  const files = new Map()
  for (const root of roots) {
    for (const file of await walkFiles(root, () => true)) {
      files.set(path.resolve(file), await fs.readFile(file))
    }
  }
  return files
}

async function restoreTicketTree(before, after) {
  for (const file of after.keys()) {
    if (!before.has(file)) await fs.rm(file, { force: true })
  }
  for (const [file, content] of before) {
    await ensureDir(path.dirname(file))
    await fs.writeFile(file, content)
  }
}

/**
 * Rejects and rolls back plan-revision writes outside readyDir and the summary
 * documents, including deleted, renamed, or moved ticket files. Queue changes
 * are not plan-revision operations.
 */
async function enforcePlanRevisionScope(input) {
  const repo = path.resolve(input.config.repoPath)
  const allowedPrefix = `${path.resolve(input.readyDir)}${path.sep}`
  const summaryFiles = new Set(input.summaryFiles.map(item => path.resolve(item.file)))
  const removed = []
  const forbidden = []
  for (const file of new Set([...input.before.keys(), ...input.after.keys()])) {
    const before = input.before.get(file)
    const after = input.after.get(file)
    if (before !== undefined && after !== undefined && before.equals(after)) continue
    const resolved = path.resolve(file)
    if (resolved.startsWith(allowedPrefix)) {
      if (after === undefined) removed.push(file)
      continue
    }
    if (summaryFiles.has(resolved)) continue
    forbidden.push(file)
  }
  if (removed.length === 0 && forbidden.length === 0) return
  await restoreTicketTree(input.before, input.after)
  const relative = file => path.relative(repo, file).replaceAll('\\', '/')
  if (removed.length > 0) {
    throw new Error(`The planner deleted, renamed, or moved ready-for-dev ticket file(s): ${removed.map(relative).sort().join(', ')}. revise-plan cannot delete, rename, or move tickets between queues. See ${input.logFile}`)
  }
  throw new Error(`The planner changed files outside the allowed plan-revision scope: ${forbidden.map(relative).sort().join(', ')}. revise-plan edits only ready-for-dev tickets under ${path.relative(repo, input.readyDir).replaceAll('\\', '/')} and, with --include-summary, the current feature brief and backlog. See ${input.logFile}`)
}

async function ticketSnapshot(dir) {
  const files = await listMarkdown(dir)
  const snapshot = new Map()
  for (const file of files) {
    const key = path.relative(dir, file).replaceAll('\\', '/')
    snapshot.set(key, crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'))
  }
  return snapshot
}

function changedTicketFiles(before, after) {
  const keys = new Set([...before.keys(), ...after.keys()])
  return [...keys].filter(key => before.get(key) !== after.get(key)).sort()
}

/**
 * Ticket files are local artifacts, so a tracked ticket edit is allowed while
 * a tracked source or configuration edit is not. The filter only removes the
 * configured backlog and ready-for-dev paths from the status comparison.
 */
function trackedStatusWithoutTickets(status, config) {
  const prefixes = [
    config.ticketDirs.backlog,
    config.ticketDirs.readyForDev
  ].map(value => String(value).replaceAll('\\', '/').replace(/\/+$/, '') + '/')
  return String(status ?? '')
    .split(/\r?\n/)
    .filter(Boolean)
    .filter(line => {
      const file = line.slice(3).trim().replace(/^"|"$/g, '').replaceAll('\\', '/')
      return !prefixes.some(prefix => file.startsWith(prefix))
    })
    .join('\n')
}

export async function runDev({ config, stateStore, options, log }) {
  await assertNoActiveBlockers(config)
  const loaded = await stateStore.load()
  const previousFailures = loaded?.failures ?? []
  const feature = await resolveFeature({ config, options, state: loaded, dirs: [config.ticketDirs.readyForDev] })
  const readyDir = path.join(config.repoPath, config.ticketDirs.readyForDev, feature)
  const doneDir = path.join(config.repoPath, config.ticketDirs.done, feature)
  const doneRoot = path.join(config.repoPath, config.ticketDirs.done)
  const tickets = orderTickets(await listTickets(readyDir), { completed: await listTickets(doneRoot) })
  if (tickets.length === 0) throw new Error(`No ready-for-dev tickets found in ${readyDir}.`)
  await validateArtifactFiles(tickets.map(ticket => ticket.file), 'ready-for-dev')
  assertExecutorTickets(tickets)

  const state = loaded ?? await stateStore.create('dev', { feature })
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()
  state.mode = 'dev'
  state.feature = feature
  state.phase = 'dev'
  state.failures = []
  state.blockers = []
  await stateStore.save(state)

  const result = await runTicketQueue({
    config,
    stateStore,
    options,
    log,
    state,
    artifacts,
    feature,
    tickets,
    previousFailures,
    mode: 'dev',
    branchType: ticket => ticket.type,
    doneDirFor: () => doneDir,
    instructions: 'Implement only this ticket. Do not push or merge. Commit with type: subject, no scope, no ticket or ADR references.'
  })

  let qaFile = null
  if (result.failures.length === 0) {
    qaFile = await collectManualVerification({
      doneDir,
      outputFile: path.join(config.repoPath, config.ticketDirs.qa, `${feature}.md`)
    })
    if (qaFile) await log?.(`Manual verification checklist at ${qaFile}.`)
  }
  return { feature, tickets: result.tickets, failures: result.failures, manualVerification: qaFile }
}

/**
 * Turns a failed manual QA review into local fix tickets for the current
 * feature, then starts the normal dev loop. It never approves the QA gate and
 * never creates a new brief or backlog.
 */
export async function runQaFix({ config, stateStore, options, log }) {
  const failure = String(options.message ?? '').trim()
  if (!failure || failure === 'true') throw new Error('Usage: autopai qa-fix --repo <path> --message <failure>')

  const state = await stateStore.load()
  if (!state) throw new Error('No AutopAI state found for this repository.')
  if (currentGate(state) !== 'qa') throw new Error('There is no QA gate to fix. Run status first.')
  const feature = state.feature ?? await resolveFeature({ config, options, state, dirs: [config.ticketDirs.readyForDev] })
  const readyDir = path.join(config.repoPath, config.ticketDirs.readyForDev, feature)
  const qaFile = path.join(config.repoPath, config.ticketDirs.qa, `${feature}.md`)
  await ensureDir(readyDir)

  const before = new Set((await listTickets(readyDir)).map(ticket => ticket.file))
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()
  const logFile = artifacts.path('planner-qa-fix.log')
  const runPlanner = () => runSession({
    config,
    prompt: 'qa-fix',
    agent: config.agents.planner,
    payload: { feature, qaFile, outputDir: readyDir, failure, billingCurrency: config.billingCurrency },
    title: `AutopAI qa-fix ${feature}`,
    logFile,
    role: 'planner'
  })

  let execution = await runPlanner()
  if (shouldRetrySession(execution)) {
    const delayMs = sessionRetryDelayMs(execution)
    await log?.(`The planner hit transient provider capacity; retrying once in ${Math.ceil(delayMs / 1000)}s.`)
    await sleep(delayMs)
    execution = await runPlanner()
  }

  const plannerOutput = String(execution.stdout ?? '').trim()
  const failureOutput = [String(execution.stderr ?? '').trim(), plannerOutput]
    .filter(Boolean)
    .join('\n')
  if (execution.code !== 0) {
    throw new Error(`The planner could not create a QA fix ticket.${failureOutput ? `\n${truncate(failureOutput, 6000)}` : ''}\nSee ${logFile}`)
  }

  const created = (await listTickets(readyDir)).filter(ticket => !before.has(ticket.file))
  if (created.length === 0) {
    throw new Error(`No QA fix ticket was created.${plannerOutput ? `\n${truncate(plannerOutput, 6000)}` : ''}\nSee ${logFile}`)
  }

  await log?.(`Created ${created.length} QA fix ticket(s) for ${feature}.`)
  await validateArtifactFiles(created.map(ticket => ticket.file), 'qa-fix')
  const billingReports = await validateBillingFiles(created.map(ticket => ticket.file))
  const result = await runDev({ config, stateStore, options: { ...options, feature }, log })
  return {
    feature,
    fixTickets: created.map(ticket => ({ id: ticket.id, title: ticket.title, file: ticket.file })),
    plannerOutput,
    billingReports,
    dev: result
  }
}

export async function runRefactor({ config, stateStore, options, log }) {
  await assertNoActiveBlockers(config)
  const loaded = await stateStore.load()
  const previousFailures = loaded?.failures ?? []
  const requested = String(options.feature ?? '').trim() || null
  const queueDir = path.join(config.repoPath, config.ticketDirs.readyForRefactor)
  const doneRoot = path.join(config.repoPath, config.ticketDirs.done)
  const explicit = options.classification !== undefined || options.priority !== undefined
  const filters = explicit
    ? normalizeFilters(options)
    : (options.resume === true ? normalizeFilters(loaded?.filters ?? {}) : { classifications: [], priorities: [] })
  const queue = await listTickets(queueDir)
  const done = await listTickets(doneRoot)
  const candidates = filterTickets(filterTicketsByFeature(queue, requested), filters)

  if (candidates.length === 0) {
    if (!hasFilters(filters)) {
      const suffix = requested ? ` for feature ${requested}` : ''
      throw new Error(`No ready-for-refactor tickets found in ${queueDir}${suffix}.`)
    }
    const state = loaded ?? await stateStore.create('refactor', { feature: requested, filters })
    state.mode = 'refactor'
    state.feature = requested ?? state.feature ?? null
    state.phase = 'refactor-complete'
    state.filters = filters
    state.failures = []
    state.blockers = []
    await stateStore.save(state)
    const suffix = requested ? ` for feature ${requested}` : ''
    const message = `No ready-for-refactor tickets match ${describeFilters(filters)}${suffix}.`
    await log?.(message)
    return { feature: state.feature, tickets: [], failures: [], filters, message }
  }

  let tickets
  let state = loaded
  try {
    tickets = selectTickets({ allTickets: queue, tickets: candidates, completed: done })
    await validateArtifactFiles(tickets.map(ticket => ticket.file), 'ready-for-refactor')
  } catch (error) {
    state = state ?? await stateStore.create('refactor', { feature: requested, filters })
    state.mode = 'refactor'
    state.feature = requested ?? state.feature ?? null
    state.phase = 'refactor'
    state.filters = filters
    state.failures = [{
      ticket: null,
      slug: null,
      branch: null,
      stage: 'queue',
      repairable: false,
      error: error.message
    }]
    state.blockers = []
    await stateStore.save(state)
    throw error
  }
  assertExecutorTickets(tickets)
  state = state ?? await stateStore.create('refactor', { feature: requested, filters })
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()
  state.mode = 'refactor'
  state.feature = requested ?? state.feature ?? null
  state.filters = filters
  state.phase = 'refactor'
  state.failures = []
  state.blockers = []
  await stateStore.save(state)

  const result = await runTicketQueue({
    config,
    stateStore,
    options,
    log,
    state,
    artifacts,
    feature: state.feature,
    tickets,
    previousFailures,
    mode: 'refactor',
    branchType: () => 'refactor',
    doneDirFor: ticket => ticketDoneDir(config, ticket, state.feature),
    instructions: 'Refactor only the files in the ticket scope. Preserve the user-visible behavior. Keep tests green. Do not push or merge.'
  })
  return { feature: state.feature, tickets: result.tickets, failures: result.failures, filters }
}

async function runTicketQueue({ config, stateStore, options, log, state, artifacts, feature, tickets, previousFailures = [], mode, branchType, doneDirFor, instructions }) {
  const results = []
  const failures = []
  const failedIds = new Set()
  const blockedIds = new Set()

  for (const ticket of tickets) {
    const blocked = blockedDependents(tickets, [...failedIds, ...blockedIds])
    if (blocked.has(ticket.id)) {
      const blockedBy = ticket.dependsOn.filter(dependency => failedIds.has(dependency) || blockedIds.has(dependency))
      const failure = {
        ticket: ticket.id,
        slug: ticket.slug,
        branch: null,
        stage: 'blocked',
        repairable: false,
        blockedBy,
        error: `A dependency failed: ${blockedBy.join(', ')}.`
      }
      blockedIds.add(ticket.id)
      failures.push(failure)
      state.failures = failures
      await stateStore.save(state)
      await log?.(`Skipped ${ticket.id}: a dependency failed.`)
      continue
    }

    let branch = null
    let stage = 'branch'
    try {
      await git.fetch(config.repoPath)
      const previousBranch = previousFailures.find(failure => failure.ticket === ticket.id)?.branch ?? null
      const resolved = await resolveTicketBranch({ config, ticket, type: branchType(ticket), previousBranch })
      branch = resolved.branch
      if (resolved.reuse) {
        const switched = await git.switchTicketBranch(config.repoPath, branch)
        if (!switched.ok) {
          const error = new Error(`Could not switch to the existing ticket branch ${branch}: ${switched.error}`)
          error.failure = {
            kind: switched.kind ?? 'switch',
            action: switched.action ?? 'Inspect the checkout manually.',
            switchError: switched.error
          }
          throw error
        }
        await log?.(`Reusing ${resolved.commits > 0 ? 'branch' : 'clean branch'} ${branch} for ${ticket.id}.`)
        await git.normalizeHeadCommitMessage({ repoPath: config.repoPath, log })
      } else {
        await git.createBranchFrom(config.repoPath, branch, config.baseBranch)
        await log?.(`Ticket ${ticket.id}: branch ${branch}.`)
      }

      const payload = {
        mode,
        ticketId: ticket.id,
        ticketFile: ticket.file,
        title: ticket.title,
        commitSubject: ticketTitle(ticket),
        type: ticket.type,
        priority: ticket.priority,
        branch,
        baseBranch: config.baseBranch,
        restoreCommand: config.restoreCommand,
        buildCommand: config.buildCommand,
        testCommand: config.testCommand,
        smokeCommand: config.smokeCommand,
        stateDir: config.stateDir,
        instructions
      }

      if (!resolved.reuse || resolved.commits === 0) {
        stage = 'executor'
        const execution = await runSession({
          config,
          prompt: 'autopai-dev',
          agent: config.agents.executor,
          payload,
          title: `AutopAI ${mode} ${ticket.id}`,
          logFile: artifacts.path(`${mode === 'refactor' ? 'refactor' : 'executor'}-${ticket.slug}.log`),
          role: 'executor'
        })
        const blockers = await listBlockers(config)
        if (blockers.length > 0) {
          assertValidBlockers(blockers)
          state.blockers = blockers.map(blocker => toRepoRelative(config.repoPath, blocker.file) ?? blocker.file)
          await stateStore.save(state)
          throw new Error(blockerMessage(blockers))
        }
        if (execution.code !== 0) throw new Error(`Executor failed for ${mode} ticket ${ticket.id}.`)
        await git.normalizeHeadCommitMessage({ repoPath: config.repoPath, log })
      }

      stage = 'commits'
      const commitRange = `origin/${config.baseBranch}..${branch}`
      const range = `origin/${config.baseBranch}...${branch}`
      let commits = await git.logCommits(config.repoPath, commitRange)
      if (commits.length === 0) throw new Error(`Ticket ${ticket.id} produced no commits on ${branch}.`)

      stage = 'gates'
      let gates = await runGates({ config, artifacts, prefix: `${mode}-${ticket.slug}`, retries: config.localGateRetries })
      if (!gates.ok && options.fix === true) {
        await log?.(`Local gates failed for ${ticket.id}; running the fix attempt.`)
        gates = await fixLocalGates({ config, stateStore, state, artifacts, ticket, branch, payload, gates, mode, log })
      }
      if (!gates.ok) throw new Error(`Ticket ${ticket.id} failed local gates: ${gateFailureText(gates)}`)

      stage = 'policy'
      commits = await git.logCommits(config.repoPath, commitRange)
      if (commits.length === 0) throw new Error(`Ticket ${ticket.id} produced no commits on ${branch}.`)
      const violations = scanBranch({ branch, commits, diff: await git.diff(config.repoPath, range) })
      if (violations.length > 0) throw new Error(`Ticket ${ticket.id} violates policy:\n${formatViolations(violations)}`)

      stage = 'merge'
      const changedFiles = await git.diffNames(config.repoPath, range)
      const title = ticketTitle(ticket)
      const merge = await pushOpenWaitMerge({
        config,
        artifacts,
        branch,
        baseBranch: config.baseBranch,
        title,
        prBody: generatePrBody({ commits, coverage: gates.coverage }),
        state,
        stateStore,
        executorPrompt: 'autopai-dev',
        executorPayload: payload,
        coverage: gates.coverage,
        log
      })

      await moveTicket(ticket, doneDirFor(ticket))
      recordMergeState(state, {
        prNumber: merge.prNumber,
        mergeCommit: merge.mergeCommit,
        scope: { name: ticket.slug, branch, ticket: ticket.id, changedFiles, prNumber: merge.prNumber, mergeCommit: merge.mergeCommit }
      })
      state.completedPhases = [...new Set([...state.completedPhases, `${mode}:${ticket.id}`])]
      await stateStore.save(state)
      results.push({ ticket: ticket.id, branch, prNumber: merge.prNumber, title })
    } catch (error) {
      const failedStage = (state.blockers ?? []).length > 0 ? 'blocker' : stage
      const failure = {
        ticket: ticket.id,
        slug: ticket.slug,
        branch,
        stage: failedStage,
        repairable: failedStage === 'gates',
        error: error.message
      }
      if (error.failure) Object.assign(failure, error.failure)
      failures.push(failure)
      failedIds.add(ticket.id)
      state.failures = failures
      await stateStore.save(state)
      await log?.(`Ticket ${ticket.id} failed at ${failedStage}: ${error.message}`)
      if (failedStage === 'blocker' || config.continueOnFailure !== true) throw error
    }
  }

  state.phase = failures.length === 0 ? `${mode}-complete` : mode
  state.failures = failures
  await stateStore.save(state)
  return { feature, tickets: results, failures }
}

async function fixLocalGates({ config, stateStore, state, artifacts, ticket, branch, payload, gates, mode, log }) {
  const range = `origin/${config.baseBranch}...${branch}`
  const patchPath = await artifacts.write(`ticket-${slugify(ticket.slug)}.patch`, await git.diff(config.repoPath, range))
  const changedFiles = await git.diffNames(config.repoPath, range)
  const execution = await runSession({
    config,
    prompt: 'autopai-finish',
    agent: config.agents.executor,
    payload: {
      ...payload,
      mode: 'finish',
      patchPath,
      changedFiles,
      gateFailure: gateFailureText(gates),
      instructions: 'Fix only the local gate failure on this ticket branch. Keep the ticket scope. Do not push or merge.'
    },
    title: `AutopAI fix ${ticket.id} local gates`,
    logFile: artifacts.path(`executor-gate-fix-${ticket.slug}.log`),
    role: 'executor'
  })
  const blockers = await listBlockers(config)
  if (blockers.length > 0) {
    assertValidBlockers(blockers)
    state.blockers = blockers.map(blocker => toRepoRelative(config.repoPath, blocker.file) ?? blocker.file)
    await stateStore.save(state)
    throw new Error(blockerMessage(blockers))
  }
  if (execution.code !== 0) throw new Error(`Executor failed while fixing local gates for ticket ${ticket.id}.`)
  await git.normalizeHeadCommitMessage({ repoPath: config.repoPath, log })
  return runGates({ config, artifacts, prefix: `fix-${mode}-${ticket.slug}`, retries: 0 })
}

/**
 * Turns the Identified findings of the last audit into ready-for-refactor
 * tickets. The planner owns the promotion; the auditor stays read-only.
 */
export async function runPromote({ config, stateStore, options, log }) {
  const state = (await stateStore.load()) ?? await stateStore.create('promote', {})
  const feature = String(options.feature ?? state.feature ?? 'tech-debt').trim() || 'tech-debt'
  const explicit = options.classification !== undefined || options.priority !== undefined
  const audited = state.mode === 'identify' || state.mode === 'promote'
  const filters = explicit
    ? normalizeFilters(options)
    : normalizeFilters(audited ? state.filters ?? {} : {})
  state.filters = filters
  const groups = await resolveFindingGroups({ config, state })
  const filteredGroups = []
  for (const group of groups) {
    const findings = await filterFindingFiles(group.findings, filters)
    if (findings.length > 0) filteredGroups.push({ ...group, findings })
  }
  if (groups.length === 0 || filteredGroups.length === 0) {
    if (!hasFilters(filters)) throw new Error('No Identified tickets were found. Run identify first.')
    state.mode = 'promote'
    state.phase = 'promoted'
    state.feature = feature
    state.completedPhases = [...new Set([...state.completedPhases, 'promote'])]
    await stateStore.save(state)
    const message = `No Identified findings match ${describeFilters(filters)}.`
    await log?.(message)
    const outputDir = path.join(config.repoPath, config.ticketDirs.readyForRefactor)
    return { feature, outputDir, chunks: [], tickets: 0, filters, billingReports: [], message }
  }

  const pending = selectPromotionGroups(filteredGroups, { chunk: options.chunk, completedPhases: state.completedPhases })
  const outputDir = path.join(config.repoPath, config.ticketDirs.readyForRefactor)
  await ensureDir(outputDir)
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()

  state.mode = 'promote'
  state.phase = 'promoting'
  state.feature = feature
  await stateStore.save(state)

  const sessions = []
  const billingReports = []
  const before = new Set(await listMarkdown(outputDir))
  const doneRoot = path.join(config.repoPath, config.ticketDirs.done)
  for (const group of pending) {
    const execution = await runSession({
      config,
      prompt: 'ready-for-refactor',
      agent: config.agents.planner,
      payload: { feature, findings: group.findings, outputDir, chunk: group.name, billingCurrency: config.billingCurrency },
      title: `AutopAI promote ${feature} ${group.name}`,
      logFile: artifacts.path(`planner-ready-for-refactor-${slugify(group.name)}.log`),
      role: 'planner'
    })
    if (execution.code !== 0) throw new Error(`The planner could not generate ready-for-refactor tickets for ${group.name}.`)
    const written = (await listMarkdown(outputDir)).filter(file => !before.has(file))
    for (const file of written) before.add(file)
    await validateArtifactFiles(written, 'ready-for-refactor')
    billingReports.push(...await validateBillingFiles(written))
    state.completedPhases = [...new Set([...state.completedPhases, `promote:${group.name}`])]
    await stateStore.save(state)
    await ensurePromotableQueue({ config, artifacts, feature, chunk: group.name, outputDir, doneRoot, log })
    sessions.push({ chunk: group.name, findings: group.findings.length })
    await log?.(`Promoted ${group.findings.length} findings from ${group.name}.`)
  }

  const finalReady = await listTickets(outputDir)
  const finalVerification = verifyQueue({ ready: finalReady, done: await listTickets(doneRoot) })
  if (!finalVerification.ok) {
    throw new Error(`The ready-for-refactor queue is invalid:\n${finalVerification.errors.join('\n')}`)
  }
  const tickets = await listMarkdown(outputDir)
  state.phase = 'promoted'
  state.completedPhases = [...new Set([...state.completedPhases, 'promote'])]
  await stateStore.save(state)
  if (pending.length === 0) await log?.('Every promotion chunk was already completed.')
  await log?.(`Ready-for-refactor tickets at ${outputDir}.`)
  return { feature, outputDir, chunks: sessions, tickets: tickets.length, filters, billingReports }
}

/**
 * Verifies the promoted queue keeps unique ids and slugs and that every
 * dependency resolves against ready or done. A broken queue gets one bounded
 * planner repair session; a second failure aborts promotion before the chunk
 * is recorded as complete, so resume can retry after the queue is fixed.
 */
async function ensurePromotableQueue({ config, artifacts, feature, chunk, outputDir, doneRoot, log }) {
  const ready = await listTickets(outputDir)
  const done = await listTickets(doneRoot)
  const verification = verifyQueue({ ready, done })
  if (verification.ok) return
  const known = new Set([...ready, ...done].flatMap(ticket => [ticket.id, ticket.slug]))
  const unresolved = []
  for (const ticket of ready) {
    for (const dependency of ticket.dependsOn) {
      if (known.has(dependency)) continue
      unresolved.push({
        file: toRepoRelative(config.repoPath, ticket.file) ?? ticket.file,
        id: ticket.id,
        dependency
      })
    }
  }
  await log?.(`Promotion chunk ${chunk}: ${verification.errors.length} queue issue(s); attempting one repair.`)
  const repair = await runSession({
    config,
    prompt: 'ready-for-refactor-repair',
    agent: config.agents.planner,
    payload: {
      feature,
      chunk,
      outputDir,
      errors: verification.errors,
      unresolved,
      tickets: [...ready, ...done].map(ticket => ({
        file: toRepoRelative(config.repoPath, ticket.file) ?? ticket.file,
        id: ticket.id,
        dependsOn: ticket.dependsOn
      }))
    },
    title: `AutopAI promote ${feature} ${chunk} repair`,
    logFile: artifacts.path(`planner-ready-for-refactor-${slugify(chunk)}-repair.log`),
    role: 'planner'
  })
  if (repair.code !== 0) {
    throw new Error(`The planner could not repair ready-for-refactor tickets for ${chunk} with exit code ${repair.code}.`)
  }
  await validateArtifactFiles(await listMarkdown(outputDir), 'ready-for-refactor')
  const repaired = verifyQueue({ ready: await listTickets(outputDir), done })
  if (!repaired.ok) {
    throw new Error(`Promotion chunk ${chunk} left an invalid ready-for-refactor queue after repair:\n${repaired.errors.join('\n')}`)
  }
  await log?.(`Promotion chunk ${chunk}: repaired ${verification.errors.length} queue issue(s).`)
}

export async function runRelease({ config, stateStore, options, log }) {
  const version = String(options.version ?? '').trim()
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('A semantic --version in MAJOR.MINOR.PATCH format is required.')

  const branch = releaseBranchName(version)
  await git.fetch(config.repoPath)
  await git.createBranchFrom(config.repoPath, branch, config.baseBranch)

  const state = (await stateStore.load()) ?? await stateStore.create('release', { branch })
  const artifacts = new Artifacts(config, state.runId)
  await artifacts.init()

  const prepared = await prepareRelease({ config, version, log })
  await log?.(`Release manifest updated from ${prepared.previousVersion ?? 'unknown'} to ${version}.`)

  const range = `origin/${config.baseBranch}..${branch}`
  const commits = await git.logCommits(config.repoPath, range)
  const gates = await runGates({ config, artifacts, prefix: `release-v${version}`, retries: config.localGateRetries })
  if (!gates.ok) throw new Error(`Release gates failed: ${gateFailureText(gates)}`)
  const title = `chore: release v${version}`

  const merge = await pushOpenWaitMerge({
    config,
    artifacts,
    branch,
    baseBranch: config.releaseBranch,
    policyBaseBranch: config.baseBranch,
    title,
    prBody: generatePrBody({ commits, coverage: gates.coverage }),
    state,
    stateStore,
    executorPrompt: 'ci-fix',
    executorPayload: {
      mode: 'release',
      version,
      branch,
      baseBranch: config.baseBranch,
      releaseBranch: config.releaseBranch,
      stateDir: config.stateDir
    },
    coverage: gates.coverage,
    log
  })

  const tag = `v${version}`
  await git.tag(config.repoPath, tag, merge.mergeCommit)
  await git.pushTag(config.repoPath, tag)

  state.phase = 'released'
  state.prNumber = merge.prNumber
  state.mergeCommit = merge.mergeCommit
  state.completedPhases = [...new Set([...state.completedPhases, 'release'])]
  await stateStore.save(state)
  return { version, tag, prNumber: merge.prNumber, mergeCommit: merge.mergeCommit }
}

function resolvePrepareFeature(options) {
  const explicit = String(options.feature ?? '').trim()
  if (explicit) return explicit
  const derived = featureFromDescription(options.description)
  if (derived) return derived
  throw new Error('The --feature option is required when no --description is provided.')
}

async function resolveFindingGroups({ config, state }) {
  const recorded = stateFindingGroups(state, config.repoPath)
  if (recorded !== null) return recorded.filter(group => group.findings.length > 0)

  const files = await listMarkdown(path.join(config.repoPath, config.ticketDirs.identified))
  const byScope = new Map()
  for (const file of files) {
    const name = path.basename(path.dirname(file)) || 'identified'
    if (!byScope.has(name)) byScope.set(name, [])
    byScope.get(name).push(file)
  }
  return [...byScope.entries()].map(([name, findings]) => ({ name, findings }))
}

async function listMarkdown(dir) {
  const { walkFiles } = await import('../lib/util.js')
  return walkFiles(dir, file => file.endsWith('.md'))
}

async function exists(target) {
  try {
    await fs.access(target)
    return true
  } catch {
    return false
  }
}
