import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const agentFile = 'platforms/opencode/agents/autopai.md'
const executorFile = 'platforms/opencode/agents/executor.md'
const initCommand = 'platforms/opencode/commands/autopai-init.md'

test('operator edit rules allow the root config and ADR paths without globstar', async () => {
  const text = await fs.readFile(agentFile, 'utf8')
  assert.ok(text.includes('"autopai.json": "allow"'))
  assert.ok(text.includes('"*/autopai.json": "allow"'))
  assert.ok(text.includes('".gitignore": "allow"'))
  assert.ok(text.includes('"tickets/adr/*": "allow"'))
  assert.ok(text.includes('"docs/adr/*": "allow"'))
  assert.ok(!text.includes('"**/autopai.json": "allow"'))
  assert.ok(!text.includes('"**/tickets/adr/**": "allow"'))
})

test('operator shell rules are read-only for git and gh', async () => {
  const text = await fs.readFile(agentFile, 'utf8')
  assert.ok(text.includes('"git status*": "allow"'))
  assert.ok(text.includes('"git diff*": "allow"'))
  assert.ok(text.includes('"git log*": "allow"'))
  assert.ok(text.includes('"gh pr checks*": "allow"'))
  assert.ok(!text.includes('"git *": "allow"'))
  assert.ok(!text.includes('"gh *": "allow"'))
  assert.ok(!text.includes('"git commit'))
  assert.ok(!text.includes('"git push'))
})

test('operator prompt forbids permission bypass with the shell', async () => {
  const agent = await fs.readFile(agentFile, 'utf8')
  const command = await fs.readFile(initCommand, 'utf8')
  assert.match(agent, /Never bypass a denial with shell redirection/)
  assert.match(agent, /Do not write the configuration through the shell/)
  assert.match(command, /Use `autopai config reconcile --apply` for schema defaults/)
  assert.match(command, /Never use shell redirection/)
})

test('operator cannot read or write outside the repository', async () => {
  const text = await fs.readFile(agentFile, 'utf8')
  assert.match(text, /external_directory: deny/)
  assert.doesNotMatch(text, /external_directory: allow/)
})

function rule(action, resource, effect) {
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`- action: ${escape(action)}\\r?\\n\\s+resource: "${escape(resource)}"\\r?\\n\\s+effect: ${effect}`)
}

test('executor cannot run orchestration commands or change branches', async () => {
  const text = await fs.readFile(executorFile, 'utf8')
  for (const pattern of [
    'autopai*',
    'opencode*',
    'git push*',
    'git fetch*',
    'git pull*',
    'git checkout*',
    'git switch*',
    'git clean*',
    'git reset*',
    'git branch -D*',
    'git commit --amend*',
    'git add .'
  ]) {
    assert.match(text, rule('shell', pattern, 'deny'), pattern)
  }
})

test('executor cannot write or delete through the shell', async () => {
  const text = await fs.readFile(executorFile, 'utf8')
  for (const pattern of [
    'Set-Content*',
    'Out-File*',
    'Add-Content*',
    'Clear-Content*',
    'New-Item*',
    'Remove-Item*',
    'del *',
    'rmdir*',
    'powershell -Command*',
    'pwsh -Command*'
  ]) {
    assert.match(text, rule('shell', pattern, 'deny'), pattern)
  }
  assert.match(text, /Never write or delete files through the shell/)
  assert.match(text, /Never run `autopai` or `opencode`/)
})

test('headless AutopAI agents use OpenCode 2 permissions and deny MCP tool actions', async () => {
  for (const file of ['planner.md', 'executor.md', 'auditor.md']) {
    const text = await fs.readFile(`platforms/opencode/agents/${file}`, 'utf8')
    assert.doesNotMatch(text, /^permission:/m, file)
    assert.match(text, /permissions:\r?\n\s+- action: edit\r?\n\s+resource: "\*"\r?\n\s+effect: (allow|deny)/, file)
    assert.match(text, rule('external_directory', '*', 'deny'), file)
    assert.match(text, /- action: "\*_\*"\r?\n\s+resource: "\*"\r?\n\s+effect: deny/, file)
  }
})
