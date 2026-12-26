---
name: AutopAI Workflow
description: Operational protocol for Git and GitHub writes, architecture decisions, CI monitoring, and AutopAI orchestration
---

Load this skill before any commit, branch, push, pull request, merge, release, ADR change, or AutopAI command. It expands the compact global rules without changing them.

## Git Operations

- NEVER execute `git push`, `git merge`, or `git rebase` without explicit user permission.
- NEVER create branches without explicit user permission. Interactive work branches off the repository integration branch; when the repository uses AutopAI, the base branch is declared in `autopai.json`.
- You MAY run `git status`, `git branch --show-current`, `git diff`, and `git log` for analysis.
- Recommend creating a new branch and commit before taking any write action.
- When changes for a commit are ready, STOP and ask: "Changes ready. Run `git add . && git commit -m 'message'`?"
- Wait for explicit confirmation before executing any write Git command.
- **Scoped exception:** an active AutopAI run is pre-authorized as described under AutopAI Orchestration. Interactive sessions keep every rule above.

## Architecture Decisions

1. ALWAYS review the necessary ADRs before starting any task, regardless of its size: locate the ADR directory (`tickets/adr/`, `docs/adr/`, or the repository convention) and read every ADR relevant to the files or feature.
2. Follow the recorded decisions. If the task contradicts an ADR, STOP and tell the user before proceeding.
3. If an ADR becomes outdated or needs editing, STOP and tell the user which ADR and why. Update it in place only when context, consequences, or status annotations change; when the decision changes, create a new ADR and mark the old one as Superseded. Never delete an ADR.
4. When a task introduces new architecture, libraries, or patterns, STOP and say: "This change requires an Architecture Decision Record. Please run `/autopai-adr` so I can document this decision before proceeding."
5. Do NOT implement until the new or edited ADR is created or updated and approved.
6. Reference existing ADRs when making similar decisions.
7. Never cite ADR numbers or names from code, comments, doc blocks, strings, or identifiers; keep the rationale in the ADR only.

## CI/CD & GitHub Operations

- **Autonomous monitoring:** if GitHub MCP or API tools are available, you MAY check CI/CD status and read failure logs automatically. Otherwise STOP and wait for the user to provide logs.
- **Human-in-the-loop:** ask for explicit permission before any write or state-changing Git or GitHub action, using these exact prompts:
  - Commit/push: "Fix applied. Commit and push?"
  - Create pull request: "Create Pull Request?"
  - Merge pull request: "All checks passed. Merge the PR?"
- **Merge commit message:** NEVER keep the GitHub default (`Merge pull request #N from ...`). Use the PR title as the merge subject and a descriptive English body summarizing the change from the PR summary or commit subjects, with no branch-into-base boilerplate and no CI status, coverage, ticket, ADR, or issue references. Use `gh pr merge <N> --merge --subject "<PR title>" --body "<descriptive change summary>"`.
- **Branch and PR naming:** branches are `<type>/<kebab-case-description>` capped at 32 characters. Commit subjects and PR titles are `<type>: <description>`. Use a short semantic slug; never include a source PR number, finding ordinal, another local ticket number, scope parentheses, ticket identifiers, ADR references, or issue references such as `#123` in branches, commits, pull requests, or merge commits.
- **Message format:** commit bodies are two to four prose sentences that add information beyond the subject and never repeat it. Pull request and merge bodies may add useful detail. Never use bullet points, numbered lists, or list markers in any of them.
- **Hard constraints:** never merge a PR with failing checks, never create branches without explicit permission outside the AutopAI flow, and never commit, push, or reference tickets, ADRs, briefs, Identified findings, or audit evidence from Git artifacts.

## AutopAI Orchestration

AutopAI is the `autopai` command, a Node orchestrator installed from the `ZUNNIA/autopai` repository. It starts fresh sessions through the configured coding tool and keeps state under the repository's local `tickets/.autopai` directory.

- While an AutopAI run is active, the orchestrator may push branches, open pull requests, and merge them only after the configured required checks pass. The `executor` agent may commit but never push, fetch, pull, merge, rebase, force-push, change branches, run `gh`, or run `autopai`/`opencode`. It never writes or deletes files through the shell. Interactive sessions are not covered by this exception.
- Tickets, ADRs, briefs, Identified findings, and audit evidence are local. Never commit, push, or reference them from Git artifacts. Do not create diagnostic reports.
- A run may start at any phase (adopt, prepare, approve, dev, identify, promote, refactor, release) and may stop at any phase. Starting mid-pipeline is normal.
- When the user asks to continue the current run, run `autopai resume --repo .`. A generic continue is not approval: at a human gate it stops and shows the exact `--approve <gate>` command. Pass `--approve <gate>` only when the user explicitly approves that gate by name; `--auto` skips every human pause; `--fix` runs one repair attempt only for repairable gate failures. Branch checkout and blocked dependency failures are never repaired by `--fix`. Default gates are `backlog`, `plan`, and `qa`.
- Agent scopes: `planner` writes only `tickets/backlog/**`, `tickets/ready-for-dev/**`, and `tickets/ready-for-refactor/**`; `auditor` writes only `tickets/identified/**` and `tickets/ux/**` and is read-only over source and UX; `executor` writes source and tests only; `operator` (agent `autopai`) maintains only `autopai.json`, `.gitignore`, and the architecture decision records.
- Commit style: `<type>: <subject>` with no scope parentheses, no ticket or ADR references, and no issue references.
- AutopAI may modify, add, or remove tests; the CI build, test suite, and coverage threshold are the quality gates.
- Release changes go through a `chore/release-<version>` branch with dots replaced by dashes (for example `chore/release-1-4-0`) and a pull request into the release branch; tags are created after the merge.
