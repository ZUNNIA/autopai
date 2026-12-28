<p align="center">
  <img src="assets/autopai.svg" width="128" alt="AutopAI">
</p>

<h1 align="center">AutopAI</h1>

<p align="center">
  Professional, repeatable software delivery with AI agents.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg" alt="Node 20 or newer">
  <img src="https://img.shields.io/badge/status-active-success.svg" alt="Active">
</p>

## About

AutopAI is a workflow for using AI agents professionally across the whole delivery cycle. It helps you discuss an idea, formalize it into a brief and backlog, plan the implementation, build it with tests and CI, audit the new feature for technical debt, refactor it, and repeat. The human makes the decisions that matter; the orchestrator runs each phase in a fresh session, owns every Git write, and stops at the gates you configure. The two prepare review sessions stay open until the backlog gate is resolved.

It is language, repository, and coding-tool agnostic. The build, test, and check commands come from an `autopai.json` generated inside each target repository, the task prompts live in the core, and the coding tool is a replaceable runner.

The same workflow is available through slash commands or natural language. The operator first decides whether a request is a discussion, a phase to run, or an explicit request to generate artifacts; it translates operational requests into the deterministic CLI and confirms ambiguous interpretations before running.

## The loop

1. **Discuss the idea** with the operator. Nothing is written yet. Start with a plain message or `/autopai-plan "<idea>"`; the operator asks the questions that change the plan and proposes a short feature name. Open questions stay in the conversation; they are never written into the brief or backlog.
2. **Formalize it** when you are ready: explicitly ask the operator to generate the brief and backlog. The operator records the agreed summary with `autopai plan propose`, then runs `autopai plan generate --confirm`; `prepare` writes the brief and backlog, keeps the two planner sessions open, and stops at the backlog gate. Review them or ask the operator for changes; the operator runs `autopai revise` against the retained backlog session, so you never paste the change yourself and the original prompt is not reloaded. `/autopai-plan` remains the same command; it only generates after your explicit confirmation. Both sessions are deleted only after the backlog approval succeeds.
3. **Approve the backlog** to generate the ready-for-dev plan. Review the technical tickets; ask the operator for changes and it runs `autopai revise-plan` over the existing tickets without approving. When the plan is right, approve it explicitly.
4. **Implement it.** Dev creates one branch and one pull request per ticket, runs the local gates and CI, merges only when they pass, and writes the manual QA checklist.
5. **Verify and audit.** Review the QA checklist. If an item fails, report it to the operator; it runs `autopai qa-fix`, creates fix tickets for the current feature, and restarts dev. When QA passes, identify the pull requests of the new feature, promote the findings, and refactor them.
6. **Repeat** with the next idea. Run `/autopai-release` when you decide to publish.

## Highlights

- Assisted by default: review the backlog, the ready-for-dev plan, and the manual QA. Approve each gate explicitly.
- Configurable gates: `pauseAfter` in `autopai.json` decides where the loop stops. Stop at every phase or only where you want.
- One continuation command: `autopai resume`. Approve one gate with `--approve <gate>`; skip human pauses with `--auto`; repair repairable gate failures with `--fix`.
- Resilient loops: local gates are retried once, failed ticket branches are reused, independent tickets continue, and dependents are skipped.
- CI-gated merges: a pull request merges only after the required checks pass.
- Resumable phases: state lives in local files, and a crashed run resumes where it stopped.
- Bounded revision inputs: `revise` and `revise-plan` send only acceptance-criterion rows, non-covered rows, and planner-owned blocking or important gaps from a structured review; minor and upstream-owned gaps stay in the review file. Every session writes a `.telemetry.json` beside its log with prompt size, duration, and warnings.
- OpenCode 2 headless safety: planner, executor, and auditor use native OpenCode 2 permissions that deny MCP tool actions, and `platform sync` installs the compact `autopai-code-navigation` skill for targeted code exploration.
- Compact global instructions: the managed `AGENTS.md` block keeps only always-on standards and loads the `autopai-workflow` skill on demand for exact Git, GitHub, ADR, and orchestration rules, reducing the fixed prompt present in every session.
- Clean loops: after every merge it deletes the remote branch, fast-forwards the local base branch, and deletes the merged local branch.
- Local artifacts: tickets, briefs, findings, and evidence never touch Git.
- Any coding tool and any language: the generic command runner covers most CLIs, with one module only for custom protocols, and no ecosystem detection.

## How it works

| Phase | What it does |
| --- | --- |
| `adopt` | Finishes an existing branch through push, pull request, CI, and merge. |
| `prepare` | Writes the feature brief and backlog, retains both planner sessions for review, then stops at the backlog gate. |
| `approve` | Writes ready-for-dev tickets with a technical plan, then stops at the plan gate. |
| `dev` | Implements one ticket per branch through CI and merge, then stops at the QA gate. |
| `identify` | Audits the new pull requests and writes local findings. |
| `promote` | Turns the findings into ready-for-refactor tickets. |
| `refactor` | Executes refactor tickets with the same gates. |
| `release` | Updates the version manifest and changelog deterministically, opens the release pull request, merges, and tags. |

`autopai run --from <phase> --to <phase>` chains any range and stops at the configured gates.

## Human gates

`pauseAfter` defaults to the three professional gates:

```json
"pauseAfter": ["backlog", "plan", "qa"]
```

| Gate | Stops after | Review |
| --- | --- | --- |
| `backlog` | `prepare` | brief and backlog |
| `plan` | `approve` | ready-for-dev tickets |
| `qa` | `dev` | `tickets/qa/<feature>.md` |
| `findings` | `identify` | audit findings |
| `promotion` | `promote` | ready-for-refactor tickets |
| `refactor` | `refactor` | refactor changes before release |

A pause is not an approval. `autopai resume` at a gate stops and prints the exact approval command. `autopai resume --approve <gate>` passes that gate and continues to the next one; `--auto` skips every human pause. The automatic gates (local commands, CI, and policy) always run.

Before approving, the operator runs `autopai status` and requires `canApprove: true` with the exact `gate` the user approved. A completed phase can still report a gate label, but it is not a pending approval when `canApprove` is false. `canApprove` also stays false while any blocker file remains under `needs-human` or while the plan queue contains a ticket assigned to a non-executor role. A failed ticket or a blocker is not a gate; resolve the decision, archive the blocker with `autopai blockers resolve --file <name> --confirm`, and then resume. A failed manual QA item is not an approval either: the operator runs `autopai qa-fix --message "<failure>"`, which creates fix tickets for the current feature and starts dev. A transient provider-capacity failure is retried once; a real planner failure includes the provider error and the planner log path. `/autopai-adr` records a decision only: it checks the status after writing and never approves a gate or starts a phase.

Generated tickets and findings declare whether a change increases billing. When it does, the artifact includes an approximate estimate for product runtime and CI/testing costs, and the operator reports it in the chat. The project currency is `billingCurrency` in `autopai.json` and defaults to USD. No report is required when billing does not increase.

The brief and backlog sessions stay open after `prepare`. Review them or ask the operator for changes; the operator continues the retained backlog session with `autopai revise` and never re-runs `prepare` or reloads a core prompt. `autopai revise` accepts `--review-file <path>` with a structured review result, embeds its gaps in the revision request, requires a gap-by-gap self-audit, validates the brief and backlog after editing, and reports the changed summary documents. When the revised documents break the artifact contract, the core sends one repair request in the same session; if they are still invalid, the pre-revision brief and backlog are restored and the command fails with the contract errors. When `--approve backlog` completes successfully, the orchestrator deletes both prepare sessions. If the approval fails, both sessions stay open for another review. The operator conversation is not one of those sessions and is never deleted by AutopAI. If a prepare is interrupted after both files exist, `autopai status` reconnects the retained sessions and marks the backlog ready for review; it never approves.

After `approve`, the run stops at the plan gate with ready-for-dev tickets. A change request at that point is applied with `autopai revise-plan`, which starts a planner revision over the existing tickets, validates the artifact contract, and stays at the plan gate. Use `--ticket <id>` to restrict the revision to one ticket; the core rejects changes to any other ticket. Use `--include-summary` only after explicit founder authorization to reconcile the current feature's brief and backlog; it cannot be combined with `--ticket`, and the core validates the summary documents. The command never edits source or configuration and never approves the plan.

Add or remove gates in `autopai.json`, or ask the operator in natural language after re-running `/autopai-init` (for example, `/autopai-init "stop after promote"`). Use `--pause-after` to override the list for one run.

## When a ticket fails

A failed ticket is not a human gate. Local gates are retried once. If the ticket still fails, its branch stays available, the failure is recorded, and the loop continues with independent tickets while skipping dependents. The phase stays incomplete.

- `autopai resume` reuses the failed ticket branch and retries the gates. A branch with commits is reused, and a clean branch with the same semantic name is reused for a fresh executor run, so retries do not add numeric suffixes.
- `autopai resume --fix` gives the executor one repair attempt with the gate logs only for repairable gate failures. Branch checkout and blocked dependency failures are retried but not repaired by `--fix`.
- `/autopai-status` shows the failed tickets and branches.
- Active blockers stop `resume` and every executor phase until they are resolved and archived with `autopai blockers resolve --file <name> --confirm`. A new blocker written by a later attempt stops the run again.
- Ready queues may contain only executor-owned tickets. `status` reports non-executor tickets in `executorBlockers` at any phase, and at the plan gate they also keep `canApprove` false; remove the ticket from the active queue with `autopai tickets defer --ticket <id> --confirm` or rewrite it as executor work. The AutopAI operator agent only edits `autopai.json`, `.gitignore`, and ADRs, so seam records under `build/`, governance notes outside ADRs, branches, commits, pushes, and draft pull requests are founder or build-session work, not operator-agent deliverables.
- If CI fails and no failure log is available, the orchestrator checks the check annotations first. A billing, spending-limit, runner, permission, or not-started annotation stops the run with an exact infrastructure blocker; it is never treated as a source bug. Otherwise, it re-runs the failed job up to twice, then runs one automatic diagnosis attempt with the failed check names and links. If diagnosis still does not resolve the failure, the run stops with a CI blocker that names the checks and links the job.
- Every non-ignored check must pass. An empty `requiredChecks` does not disable CI; only an exact `ignoredChecks` entry excludes a check. Adding a real check to `ignoredChecks` removes a merge protection and must be explicit and temporary.

The automatic gates are never bypassed, and a red branch is never pushed. A branch with commits is reused instead of creating a duplicate.

## Commands and natural language

| Step | Slash command | Natural language |
| --- | --- | --- |
| Initialize or adjust config | `/autopai-init` | `/autopai-init "stop after promote"` |
| Install or refresh commands and agents | `autopai platform sync` | "update the installed commands" |
| Audit config without writing | `autopai config check --repo .` | "check whether autopai.json is outdated" |
| Discuss a feature | `/autopai-plan` | Share an idea, a design question, or a feature goal; the operator discusses first. |
| Generate the brief and backlog | `/autopai-plan` after confirmation | Explicitly ask to generate, formalize, or prepare the brief and backlog. |
| Revise a pending brief or backlog | Operator runs `autopai revise` | Ask for the change; the operator applies it in the retained backlog session. Multi-line changes use `--message-file`; structured reviews use `--review-file` and report the changed summary documents. |
| Revise a ready-for-dev plan | Operator runs `autopai revise-plan` | Ask for the change while paused at the plan gate; use `--ticket` for one ticket and `--message-file` for multi-line changes. Use `--include-summary` only when the brief or backlog itself must be reconciled. The operator edits the existing tickets and never approves. |
| Approve the backlog | `/autopai-resume --approve backlog` | "approve the backlog and generate the plan" |
| Approve the plan | `/autopai-resume --approve plan` | "approve the plan and implement" |
| Adopt an existing branch | `/autopai-adopt` | "finish this branch and take it through CI" |
| Clean a merged branch | Operator runs `autopai branches clean` | Ask to delete the merged local and remote branch; the operator confirms the exact branches and runs the command. |
| Review QA and audit | `/autopai-resume --approve qa` | "I reviewed QA; audit the feature" |
| Fix failed QA | `/autopai-qa-fix "<failure>"` | Report the failed QA item; the operator creates fix tickets and restarts dev. |
| Audit filtered debt | `/autopai-identify "only urgent code smells"` | "identify only urgent code smells" |
| Promote findings | `/autopai-promote` | "turn the findings into refactor tickets" |
| Refactor | `/autopai-refactor` | "refactor the pending tickets" |
| Refactor filtered debt | `/autopai-refactor "only minor missing documentation"` | "resolve only minor missing documentation" |
| Repair repairable gate failures | `/autopai-resume --fix` | "fix the gate failures and continue" |
| Resolve a PR conflict | `/autopai-resolve-conflicts <n>` | "resolve the conflicts in this pull request" |
| Audit build diagnostics | `/autopai-diagnostics` | "show compiler errors and warnings" |
| Fix build diagnostics | `/autopai-diagnostics --fix` | "fix the compiler warnings and errors" |
| Release | `/autopai-release <version>` | "release 1.3.0" |
| Create an ADR | `/autopai-adr` | "record this architecture decision" |
| Validate local artifacts | `autopai artifacts check` | "check the briefs and tickets" |
| Inspect ticket queues | `autopai tickets inspect --repo .` | "show duplicate tickets, non-executor owners and blockers" |
| Suggest a queue repair | `autopai tickets suggest --repo . --json` | "propose a plan for the invalid refactor queue" |
| Reconcile the refactor queue | Operator runs `autopai tickets reconcile --plan <file> --apply --confirm` | "apply the approved ticket reconciliation plan" |
| Defer an unexecutable ticket | Operator runs `autopai tickets defer --ticket <id> --confirm` | "move this ticket out of the active dev queue" |
| Archive a resolved blocker | Operator runs `autopai blockers resolve --file <name> --confirm` | "archive the blocker after resolving it" |
| Abort the run | `/autopai-abort` | "stop the current run" |
| Check progress | `/autopai-status` | "how is the run going?" |

The operator agent translates the request and confirms ambiguous interpretations; it works in any language. Explicit flags run verbatim; the CLI underneath is deterministic. If a request does not match the command you opened, the operator stops and points to the right phase. A release never resolves technical debt. `autopai tickets suggest` is read-only: it proposes a schemaVersion 1 plan only when every unresolved refactor dependency has exactly one similar existing ticket id or slug and the final queue verifies. `approve` refuses to regenerate an already approved development or refactor plan while ready-for-dev tickets still exist.

## Auditing autopai.json

`/autopai-init` now runs a deterministic audit before touching an existing configuration:

```text
autopai config check --repo .
autopai config check --repo . --json
autopai config check --repo . --strict
autopai config reconcile --repo .
autopai config reconcile --repo . --apply
```

`config reconcile` applies only additive defaults. It preserves explicit values, reports unknown keys, and never invents branches, commands, checks, coverage, or runner settings. Without `--apply` it writes nothing.

The audit is read-only. It reports missing optional fields with their effective defaults, unknown or deprecated fields, invalid types, paths and pause gates, legacy agent names, secret-like keys, personal absolute paths, and checks that are both required and ignored. `/autopai-init` uses the report to fill safe defaults, preserves your explicit choices, and confirms deprecated-field removal or any other destructive change. `--strict` exits 1 on warnings and missing defaults; errors always exit 1.

The schema audit does not need the repository. `/autopai-init` still inspects the repository and CI to detect a stale branch, command, or check name that is valid JSON but no longer matches the project.

## Filtering technical debt

`identify`, `promote`, and `refactor` accept two optional filters:

```text
autopai identify --repo . --classification code-smell --priority urgent
autopai refactor --repo . --classification missing-documentation --priority minor
```

`--classification` accepts `code-smell`, `unnecessary-complexity`, `lack-of-coverage`, `outdated-library`, `architecture`, and `missing-documentation`. `--priority` accepts `urgent`, `important`, and `minor`. Both accept comma-separated or repeated values; values inside one filter are OR, and the two filters combine with AND. An unknown value fails with the supported list.

The identify filter reaches the auditor and the promotion, so non-matching findings are not documented as tickets. The refactor filter selects pending tickets; done tickets are never re-run. If no ticket matches, the run reports zero and does not drain the queue. If a selected ticket depends on a pending ticket outside the filter, the run stops and lists the dependency. Filters persist through `autopai resume`.

## Requirements

- Node.js 20 or newer.
- Git and GitHub CLI (`gh`) authenticated.
- The CLI of at least one coding tool. The bundled platform targets OpenCode; the generic `command` runner configures other CLIs without new code. Both are documented in `spec/PLATFORMS.md`.

## Install

1. Clone the repository, install dependencies, and link the command:

```text
gh repo clone ZUNNIA/autopai
cd autopai
npm ci
npm link
```

`npm link` creates the `autopai` command. Run it again after moving the clone.

2. Install or refresh the platform files for the coding tool you use. The bundled platform lives under `platforms/opencode/`.

```text
autopai platform sync
```

The command copies the AutopAI commands, agents, and bundled skills into `~/.config/opencode/`, updates the managed block in `AGENTS.md`, and records a manifest. Every overwrite and removal is backed up under `~/.config/opencode/.autopai/backups/`, and files that AutopAI does not own are never touched. Use `--target <dir>` for a project-local installation, `--dry-run` to preview, or `--json` for the full report.

A manual copy remains available as a fallback for the first bootstrap:

```powershell
Copy-Item .\platforms\opencode\agents\*.md "$env:USERPROFILE\.config\opencode\agents\" -Force
Copy-Item .\platforms\opencode\commands\*.md "$env:USERPROFILE\.config\opencode\commands\" -Force
Copy-Item .\AGENTS.md "$env:USERPROFILE\.config\opencode\AGENTS.md" -Force
```

```bash
mkdir -p ~/.config/opencode/agents ~/.config/opencode/commands
cp platforms/opencode/agents/*.md ~/.config/opencode/agents/
cp platforms/opencode/commands/*.md ~/.config/opencode/commands/
cp AGENTS.md ~/.config/opencode/AGENTS.md
```

3. Verify the installation:

```text
autopai help
```

## Usage

Open a target repository in the coding tool and run `/autopai-init`. The operator agent (`autopai`) creates `autopai.json` or reconciles the existing file. It runs `autopai config check` first and uses the deterministic report, so missing defaults, unknown fields, deprecated fields, and legacy agent names are visible before any write. It then runs `autopai platform sync` to refresh the installed commands, agents, and managed `AGENTS.md` block. Re-run it at any time to audit the configuration and the platform files: it applies safe corrections, preserves your choices, backs up every overwrite, and asks before an ambiguous or destructive change. You can also request an adjustment in natural language (`/autopai-init "stop after promote"`). No language or framework is assumed.

The assisted loop:

```text
# discuss first; when ready, explicitly ask for the generation
/autopai-plan "generate the brief and backlog from the discussed feature"
# review tickets/backlog/<feature>/
/autopai-resume --approve backlog
# review tickets/ready-for-dev/<feature>/
/autopai-resume --approve plan
# review tickets/qa/<feature>/
/autopai-resume --approve qa
# review the audit and refactor, or add promotion to pauseAfter
/autopai-status
```

The phase commands (`/autopai-dev`, `/autopai-identify`, `/autopai-refactor`) remain available for manual control. Starting a phase explicitly approves the gate before it; the gates after it still apply.

If a ticket fails, the run reports the failure and preserves its branch. Run `/autopai-resume` to retry. Use `/autopai-resume --fix` only when the failure is a repairable gate failure; branch checkout and blocked dependency failures need their cause fixed first. Independent tickets have already continued.

The same loop from the CLI:

```text
autopai prepare --repo . --description "<idea>"
autopai prepare --repo . --feature settings --description-file ./notes/settings.md
autopai resume --repo . --approve backlog
autopai resume --repo . --approve plan
autopai resume --repo . --approve qa
autopai status --repo .
```

Use `autopai run --repo . --from prepare --to refactor --auto` for an explicit full-auto run. `--pause-after` overrides the configured gates for one run.

The commands accept natural language (`/autopai-identify audit the last 2 merged branches`): the operator agent translates the request into flags and confirms ambiguous interpretations. Directory audits are chunked: ignored paths are skipped and large trees split into bounded auditor sessions (`--scope dir:.` audits the whole project).

## Documentation

- `docs/MANUAL.md`: the user manual. Agents, lifecycle, tickets, configuration, CLI reference, state, safety, customization, walkthroughs, and FAQ.
- `spec/ARCHITECTURE.md`: design rules, phases, state, gates, and policy verification.
- `spec/POLICIES.md`: Git artifact rules, local artifact rules, and per-role permissions.
- `spec/CONFIG_SCHEMA.md`: the `autopai.json` schema and generation rules.
- `spec/PLATFORMS.md`: the runner interface and the guide for porting to another coding tool.
- `docs/PORTABLE_PATHS.md`: persisted path rules for state, patches, tickets, blockers, and runtime evidence.

## Install with an AI agent

`BOOTSTRAP_PROMPT.md` contains a bootstrap prompt for an AI agent. It references the repository files instead of duplicating them, so the same prompt works for installing this repository and for porting the system to another coding tool. Point your agent at that file, or at the repository, and let it follow `README.md`.

## Policies

- Tickets, briefs, findings, and evidence are local. Git artifacts never reference them.
- Branch names are `<type>/<kebab-case-slug>`. Commit subjects and pull request titles are `<type>: <subject>` with no scope parentheses. The slug is the short semantic ticket name without a source PR number or finding ordinal, and the complete branch is capped at 32 characters.
- Commit bodies contain two to four sentences that add information beyond the subject. Pull request and merge bodies may contain any useful detail. Bullet points, numbered lists, and list markers are forbidden in all message bodies.
- No ADR numbers or issue references in code, branches, commits, pull requests, or merges.
- The executor may commit but never push, fetch, pull, merge, rebase, force-push, change branches, run `gh`, or run `autopai`/`opencode`. It never writes or deletes files through the shell. The orchestrator owns those operations and merges only after the required checks pass.
- Tests may be changed freely. The CI build, test suite, and coverage threshold are the quality gates.
- No diagnostic reports. Audit evidence stays local.
- Generated artifacts are written in English. No language detection.

## Known constraints

- GitHub is a hard dependency: pull requests, checks, and merges use the `gh` CLI. The coding tool is replaceable through runners; the Git host is not, yet.
- The bundled platform agents assume the default ticket and state paths: `tickets/**` and `tickets/.autopai`. If you change `ticketDirs` or `stateDir`, adjust the agent permissions under `platforms/opencode/agents/`.
- `protectedPaths` defaults to `.github/**`, `AGENTS.md`, and `autopai.json`. Change it in `autopai.json` when the repository uses other protected files.
- `npm link` must be run again after moving the clone.

## Migrating to another tool

Installing this repository is not the same as using it with another coding tool. The kit ships one bundled platform. For most tools:

1. Set `runner: "command"` in `autopai.json`.
2. Fill `runnerOptions.run`, and optionally `continue`, `list`, and `delete`.
3. Choose `prompt: "stdin"`, `"file"`, or `"argument"`.
4. Recreate the agent roles and permissions under `platforms/<tool>/` and set their names in `agents`.

Add `src/runners/<tool>.js` only when the CLI needs custom parsing or a protocol the command templates cannot express. The core prompts, phases, state, policy, and merge logic do not change. Read `spec/PLATFORMS.md` and `BOOTSTRAP_PROMPT.md` for the details.

## Troubleshooting

- `autopai` is not found after `npm link`: check the npm global prefix with `npm prefix -g` and add its bin directory to `PATH`. On Windows the shim is `%APPDATA%\npm\autopai.cmd`.
- Two clones are linked: only one can own the `autopai` command. Run `npm link` in the clone you want to keep.
- The bundled platform commands do not appear: run `autopai platform sync`, confirm the files are in `%USERPROFILE%\.config\opencode\commands` or `~/.config/opencode/commands`, then restart the tool.
- The installed commands or agents are outdated after a `git pull`: run `autopai platform sync` or `/autopai-init`. The CLI and `src/prompts/` are live through `npm link`; the platform files are copies and need the sync.
- A ticket failed local gates: run `/autopai-resume --fix` for a repairable gate failure or `/autopai-resume` to retry; do not create a duplicate branch. The failed branch is reused. A branch checkout failure is not repaired by `--fix`: fix the checkout, worktree, lock, or tracked changes first.
- A pull request has merge conflicts: run `autopai resolve-conflicts --pr <n>`, review the result, run the gates, then commit and push manually. Never use `--fix` for a merge conflict.
- Build diagnostics: run `autopai diagnostics` to inspect compiler and restore warnings, including NuGet audit warnings, or `autopai diagnostics --fix` to repair them in a dedicated branch and pull request. Info diagnostics require `--severity info`, and a package-related fix may update package references.

## Development

```text
npm test
npm run build-bootstrap
npm run check-bootstrap
```
