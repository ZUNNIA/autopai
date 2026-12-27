import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { loadPrompt, renderPrompt } from '../src/lib/prompts.js'

test('renders the payload into a core prompt', async () => {
  const prompt = await loadPrompt('autopai-finish', { mode: 'finish', branch: 'feat/example' })
  assert.match(prompt, /"mode": "finish"/)
  assert.ok(!prompt.includes('{{PAYLOAD}}'))
})

test('rejects invalid prompt names', async () => {
  await assert.rejects(() => loadPrompt('../etc/passwd', {}), /Invalid prompt name/)
})

test('renderPrompt removes the placeholder when there is no payload', () => {
  assert.equal(renderPrompt('A {{PAYLOAD}} B', undefined), 'A  B')
})

test('renders the repair prompt with the invalid files payload', async () => {
  const prompt = await loadPrompt('identified-repair', {
    scope: 'ui-tests',
    outputDir: 'tickets/identified/ui-tests',
    invalidFiles: [{ file: '05.md', error: 'the finding must check exactly one priority.' }]
  })
  assert.match(prompt, /Technical Debt Ticket Repair/)
  assert.match(prompt, /"invalidFiles"/)
  assert.ok(!prompt.includes('{{PAYLOAD}}'))
})

test('ready-for-refactor prompts require exact dependency ids and a bounded repair', async () => {
  const generation = await fs.readFile('src/prompts/ready-for-refactor.md', 'utf8')
  const repair = await loadPrompt('ready-for-refactor-repair', {
    feature: 'demo',
    chunk: 'pr-9',
    outputDir: 'tickets/ready-for-refactor',
    errors: ['Ticket a depends on unknown ticket b.'],
    unresolved: [{ file: 'tickets/ready-for-refactor/a.md', id: 'a', dependency: 'b' }],
    tickets: []
  })
  assert.match(generation, /`depends_on` is a list of exact ticket `id` values/)
  assert.match(generation, /copy its `id` verbatim/)
  assert.match(generation, /The Core rejects a promoted queue whose dependencies do not resolve/)
  assert.match(repair, /Ready for Refactor Ticket Repair/)
  assert.match(repair, /"unresolved"/)
  assert.ok(!repair.includes('{{PAYLOAD}}'))
})

test('open questions stay in the chat, not in artifacts', async () => {
  const brief = await fs.readFile('src/prompts/feature-brief.md', 'utf8')
  const backlog = await fs.readFile('src/prompts/backlog.md', 'utf8')
  const ux = await fs.readFile('platforms/opencode/commands/ux-review.md', 'utf8')
  const planner = await fs.readFile('platforms/opencode/agents/planner.md', 'utf8')

  assert.doesNotMatch(brief, /## Open Questions/)
  assert.doesNotMatch(backlog, /## Open Questions|Open questions that a human/)
  assert.doesNotMatch(ux, /## Open Questions/)
  assert.match(brief, /state the question in your final message/)
  assert.match(backlog, /state the question in your final message/)
  assert.match(planner, /state the question in your final message/)
  assert.match(ux, /final chat message/)
})

test('ready-for-dev prompts keep non-executor work out of the executor queue', async () => {
  const generation = await fs.readFile('src/prompts/ready-for-dev.md', 'utf8')
  const revision = await fs.readFile('src/prompts/ready-for-dev-revision.md', 'utf8')
  assert.match(generation, /Every ready-for-dev ticket must be executable by the executor/)
  assert.match(generation, /Never create a ticket owned by the operator, founder, or secretariat/)
  assert.match(generation, /Do not make the operator actor the single writer/)
  assert.match(generation, /AutopAI operator agent only edits `autopai\.json`, `\.gitignore`, and ADRs/)
  assert.match(generation, /seam records under `build\/` are founder or build-session prerequisites/)
  assert.match(revision, /Every ready-for-dev ticket must be executable by the executor/)
  assert.match(revision, /never make the operator actor the single writer/)
  assert.match(revision, /If an existing ticket is owned by another role, do not claim the gap resolved/)
  assert.match(revision, /seam records under `build\/` or governance notes outside that scope remain founder or build-session prerequisites/)
})

test('executor blocker prompts name the real owner route', async () => {
  const dev = await fs.readFile('src/prompts/autopai-dev.md', 'utf8')
  const finish = await fs.readFile('src/prompts/autopai-finish.md', 'utf8')
  const operator = await fs.readFile('platforms/opencode/agents/autopai.md', 'utf8')
  assert.match(dev, /AutopAI operator agent only maintains `autopai\.json`, `\.gitignore`, and ADRs/)
  assert.match(dev, /belong to the founder or a build session/)
  assert.match(finish, /belong to the founder or a build session/)
  assert.match(operator, /You cannot create seam records or baselines under `build\/`/)
  assert.match(operator, /founder, a build session, or the orchestrator must perform it/)
})
