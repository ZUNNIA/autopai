# Policies

## Git artifacts

- Branch names: `<type>/<kebab-case-slug>`, capped at 32 characters. No ticket identifiers.
- The slug is the short semantic ticket name with source PR and finding ordinals removed, truncated at whole words.
- Commit subjects and pull request titles: `<type>: <subject>`. No scope parentheses.
- Allowed types: `feat`, `fix`, `refactor`, `perf`, `test`, `docs`, `chore`.
- No source PR numbers, ticket paths, ADR numbers, or issue references in branches, commits, pull requests, or merge commits.
- A commit body must contain two to four sentences that add information beyond the subject. It never repeats, restates, or paraphrases the subject. Merge commit bodies summarize the pull request and are exempt from the sentence count; their subject, list, and reference rules still apply.
- Pull request and merge bodies may contain any useful detail. Bullet points, numbered lists, and list markers are forbidden in all message bodies.
- Merge commit subject is the pull request title. The body summarizes the actual change from the pull request summary or commit subjects. It never contains branch-into-base boilerplate, CI status, coverage, or ticket/ADR/issue references.
- The default GitHub merge message is forbidden.
- Every changed text file is scanned for ticket and ADR references regardless of language or extension. Binary files and files larger than 5 MiB are skipped.

## Billing reports

- Every generated backlog, Identified finding, ready-for-dev ticket, ready-for-refactor ticket, and QA fix ticket declares `billing: none|increase|unknown` or `Billing impact: none|increase|unknown`.
- A detailed `## Billing impact` section with an `Estimate` is required only for `increase` or `unknown`; `none` means no report.
- Estimates cover product runtime and CI/testing costs in the project `billingCurrency`.
- Estimates are approximate and include drivers, assumptions, and confidence. `Unknown` is valid; guessing is not.
- The chat reports billing impact only for `increase` or `unknown`.

## CI failures

- GitHub Actions billing, spending-limit, runner, permission, or not-started annotations are infrastructure failures. They are never fixed with source changes.
- The orchestrator writes an infrastructure blocker with the exact failed check and annotation before any re-run or executor diagnosis.
- Every non-ignored check must pass. An empty `requiredChecks` does not disable CI; only an exact `ignoredChecks` entry excludes a check.
- Ignoring a real check removes a merge protection. Use the exact job name reported by `gh pr checks`, confirm the waiver explicitly, and remove it after the temporary period.

## Local artifacts

- Tickets, briefs, findings, UX proposals, and audit evidence stay local. Never commit, push, or reference them from Git.
- No diagnostic reports. Audit evidence is an input to the auditor, not a deliverable.
- Generated artifacts are written in English. No language detection.
- Briefs, backlogs, findings, tickets, and UX proposals have structural contracts. The Core validates required sections, front matter, classifications, priorities, manual verification, and billing before the phase advances.
- Blockers are JSON objects with `reason`, `files`, `decision`, and `suggestedAction`. Invalid blockers stop the run. Active blocker files keep `canApprove` false and stop `resume` and executor phases until archived with `autopai blockers resolve`.
- Ready-for-dev and ready-for-refactor queues accept only executor-owned tickets. A ticket that declares the operator, founder, or secretariat as owner or single writer stops the phase before dispatch and appears in `status.executorBlockers` at any phase and in `tickets inspect`; defer it with `autopai tickets defer` or rewrite it as executor work.
- Release version, changelog, and manifest updates are deterministic and never delegated to a model.

## Permissions

- **executor**: may edit source and tests, commit, run build and tests. It may not push, fetch, pull, merge, rebase, force-push, change branches, run `gh`, or run `autopai`/`opencode`. It never writes or deletes files through the shell; file changes use the edit tool.
- **planner**: may write only under the configured backlog, ready-for-dev, and ready-for-refactor directories. Read-only over source. During a ready-for-dev plan revision it edits only the current feature's ready-for-dev directory and, with `--include-summary`, the current feature's brief and backlog; it never deletes, renames, or moves ticket files between queues, and the core rejects and rolls back out-of-scope writes.
- **auditor**: may write only under the configured identified and UX directories. Read-only over source and UX.
- **operator** (agent `autopai`): may edit only `autopai.json`, `.gitignore`, and the architecture decision records (`tickets/adr/**` or `docs/adr/**`). It does not create seam records under `build/`, governance notes outside ADRs, branches, commits, pushes, or draft pull requests; those belong to the founder, a build session, or the orchestrator.
- The orchestrator pushes, opens pull requests, and merges after the required checks pass.
- Promotion is a planner duty: the `promote` phase turns Identified findings into ready-for-refactor tickets. The auditor never promotes its own findings.

## Quality

- Tests may be changed, added, or removed. The CI build, test suite, and coverage threshold are the only quality gates.
- Refactors preserve the user-visible behavior unless the finding documents a UX defect.
- After the dev loop, the orchestrator collects the Manual Verification sections of the done tickets into `tickets/qa/<feature>.md` so the human runs only what automation cannot cover.
- Protected paths cannot be edited by the executor: tickets, ADRs, CI workflows, `autopai.json`, repository `AGENTS.md`, and coding tool configuration.
- New compiler warnings fail the build when the repository treats warnings as errors.

## Security

- `autopai.json` never contains secrets, tokens, or personal absolute paths.
- Runtime logs stay local. The audit uses them as evidence without publishing them.
- The executor never runs `gh`.
