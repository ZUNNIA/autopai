import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { classifySwitchError, inspectWorktree, logCommits, normalizeHeadCommitMessage, statusTrackedPorcelain, switchTicketBranch } from '../src/lib/git.js'

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

test('statusTrackedPorcelain ignores untracked files and reports tracked changes', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-git-'))
  git(repo, ['init', '--quiet'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'one\n', 'utf8')
  git(repo, ['add', 'tracked.txt'])
  git(repo, ['-c', 'user.email=test@example.com', '-c', 'user.name=AutopAI Test', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'chore: seed the test repository'])

  assert.equal(await statusTrackedPorcelain(repo), '')

  await fs.writeFile(path.join(repo, 'untracked.txt'), 'junk\n', 'utf8')
  assert.equal(await statusTrackedPorcelain(repo), '')

  await fs.writeFile(path.join(repo, 'tracked.txt'), 'two\n', 'utf8')
  assert.equal((await statusTrackedPorcelain(repo)).trim(), 'M tracked.txt')
})

test('reads only branch commits from a two-dot range when the base moved ahead', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-commit-range-'))
  git(repo, ['init', '-b', 'main', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  await fs.writeFile(path.join(repo, 'seed.txt'), 'seed\n', 'utf8')
  git(repo, ['add', 'seed.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: seed'])
  git(repo, ['switch', '-c', 'refactor/topic'])
  await fs.writeFile(path.join(repo, 'topic.txt'), 'topic\n', 'utf8')
  git(repo, ['add', 'topic.txt'])
  git(repo, ['commit', '--quiet', '-m', 'refactor: topic change', '-m', 'A detailed body that belongs only to the topic branch.'])
  git(repo, ['switch', 'main'])
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8')
  git(repo, ['add', 'base.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: advance the base branch'])

  const commits = await logCommits(repo, 'main..refactor/topic')
  const symmetric = await logCommits(repo, 'main...refactor/topic')
  assert.equal(commits.length, 1)
  assert.equal(commits[0].subject, 'refactor: topic change')
  assert.equal(commits[0].isMerge, false)
  assert.ok(symmetric.length > commits.length)
})

test('marks merge commits and exposes their parents', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-merge-commit-'))
  git(repo, ['init', '-b', 'main', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n', 'utf8')
  git(repo, ['add', 'base.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: seed'])
  git(repo, ['switch', '-c', 'topic'])
  await fs.writeFile(path.join(repo, 'topic.txt'), 'topic\n', 'utf8')
  git(repo, ['add', 'topic.txt'])
  git(repo, ['commit', '--quiet', '-m', 'feat: add topic', '-m', 'Adds the topic file. Keeps the base unchanged.'])
  git(repo, ['switch', 'main'])
  await fs.writeFile(path.join(repo, 'other.txt'), 'other\n', 'utf8')
  git(repo, ['add', 'other.txt'])
  git(repo, ['commit', '--quiet', '-m', 'docs: add other', '-m', 'Documents the other file. Keeps the base unchanged.'])
  git(repo, ['merge', '--no-ff', 'topic', '-m', 'feat: merge topic', '-m', 'One. Two. Three. Four. Five.'])

  const commits = await logCommits(repo, 'HEAD~2..HEAD')
  const merge = commits.find(commit => commit.subject === 'feat: merge topic')
  assert.equal(merge.isMerge, true)
  assert.equal(merge.parents.length, 2)
})

test('classifies common branch switch failures', () => {
  assert.equal(classifySwitchError('Your local changes would be overwritten by checkout').kind, 'dirty')
  assert.equal(classifySwitchError('branch is already used by worktree at C:/repo').kind, 'worktree')
  assert.equal(classifySwitchError('Unable to create .git/index.lock: File exists').kind, 'locked')
  assert.equal(classifySwitchError('pathspec did not match any file(s) known to git').kind, 'missing')
  assert.equal(classifySwitchError('something unexpected').kind, 'unknown')
})

test('refuses a branch switch when the tracked working tree is dirty', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-switch-'))
  git(repo, ['init', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'one\n', 'utf8')
  git(repo, ['add', 'tracked.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: seed'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'two\n', 'utf8')

  const result = await switchTicketBranch(repo, 'refactor/other')
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'dirty')
  assert.match(result.action, /Commit, stash, or discard/)
})

test('reports the exact git error for a missing branch', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-switch-missing-'))
  git(repo, ['init', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'one\n', 'utf8')
  git(repo, ['add', 'tracked.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: seed'])

  const result = await switchTicketBranch(repo, 'refactor/missing')
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'missing')
  assert.match(result.error, /refactor\/missing/)
})

test('normalizes a duplicate commit body on the latest commit', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-git-message-'))
  git(repo, ['init', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  git(repo, ['config', 'commit.gpgsign', 'false'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'one\n', 'utf8')
  git(repo, ['add', 'tracked.txt'])
  git(repo, ['commit', '--quiet', '-m', 'refactor: gen panel context section', '-m', 'Gen panel context section.'])

  const result = await normalizeHeadCommitMessage({ repoPath: repo })
  assert.equal(result.changed, true)
  assert.equal(git(repo, ['log', '-1', '--format=%B']).trim(), 'refactor: gen panel context section')
})

test('inspects tracked and untracked worktree state without changing it', async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), 'autopai-worktree-'))
  git(repo, ['init', '-b', 'main', '--quiet'])
  git(repo, ['config', 'user.email', 'test@example.com'])
  git(repo, ['config', 'user.name', 'AutopAI Test'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'one\n', 'utf8')
  git(repo, ['add', 'tracked.txt'])
  git(repo, ['commit', '--quiet', '-m', 'chore: seed'])
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'two\n', 'utf8')
  await fs.writeFile(path.join(repo, 'untracked.txt'), 'new\n', 'utf8')

  const status = await inspectWorktree(repo)
  assert.equal(status.available, true)
  assert.equal(status.branch, 'main')
  assert.equal(status.dirty, true)
  assert.deepEqual(status.trackedChanges, ['tracked.txt'])
  assert.deepEqual(status.untracked, ['untracked.txt'])
})