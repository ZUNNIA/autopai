# Ready for Dev Ticket Generation

The orchestrator invoked you with this JSON payload:

{{PAYLOAD}}

Read the backlog under `backlogDir` and write tickets under `outputDir` using the `feature` slug. Tickets are local artifacts; never edit source, tests, UX, CI, ADRs, or configuration.

## PHASE 1: Analysis and Context (MANDATORY)
Before writing any tickets, understand the current project context.
1. Read the backlog.
2. Explore the project structure. Identify the existing architecture, code patterns, and conventions.
3. Do not assume file or class names; verify them in the codebase.

## PHASE 2: Ticket Generation
For each main task, or complex subtask, in the backlog, generate an independent technical ticket.

Every ready-for-dev ticket must be executable by the executor. Never create a ticket owned by the operator, founder, or secretariat: operator prerequisites, founder decisions, secretariat workflows, and protected-path changes such as `autopai.json`, `.github/**`, ADRs, or rulebook files cannot be performed by the executor. Do not make the operator actor the single writer of seam records, baselines, governance notes, branches, or draft pull requests that the executor only verifies; the AutopAI operator agent only edits `autopai.json`, `.gitignore`, and ADRs, so records outside that write scope such as seam records under `build/` are founder or build-session prerequisites, and those pre-start records must exist before the plan is approved or be produced by the executor inside its own allowed scope. Keep non-executor items as backlog prerequisites, Work Order constraints, or Decision Record entries and report the required owner action instead of creating a ticket that the development loop will dispatch to the executor and immediately block.

**OUTPUT INSTRUCTION:** Create one Markdown file per ticket in English under `outputDir`, or by default in `tickets/ready-for-dev/[feature]/[number-of-ticket]-[ticket-name].md`.

## Front Matter (MANDATORY)
Every ticket starts with this front matter so the orchestrator can order tickets without ticket identifiers in Git. The Core validates every required field, the ticket type, the priority, the required sections, the Manual Verification section, and billing; invalid output fails the phase.

```yaml
---
id: [unique-short-id]
feature: [feature-slug]
type: [feat|fix|refactor|perf|test|docs|chore]
priority: [urgent|important|minor]
billing: [none|increase|unknown]
depends_on: [id-or-empty-list]
covers:
  - [acceptance-criterion-id]
---
```

`covers` lists every acceptance-criterion id from the brief or backlog that the ticket implements. Use only ids that already exist in the source artifacts (for example `AC-1`). Never invent, renumber, or normalize an id. Every acceptance-criterion id in the brief must appear in at least one ticket's `covers` list. Use an empty list only when the source has no acceptance-criterion ids.

Never put ticket identifiers or ADR numbers in code snippets, branch names, commit examples, or pull request examples.

## Structure of each Ticket

## 0. Classification
Select and briefly justify the priority level:
* [ ] 🔴 Urgent: Core functionality.
* [ ] 🟡 Important: Extra functionality.
* [ ] 🔵 Minor: Visual or UX improvements.

## 1. Objective
What is to be built or solved, in one or two clear sentences.

## 2. Files
### New files
* List of new files to be created with their full paths.
### Modified files
* List of existing files to be touched with their full paths. Verify that they exist in the project.

## 3. Implementation (Technical Specification)
Detailed technical description of how it should work. It must be clear enough for a junior developer or an AI to code it without asking questions.
* **Interfaces / Types:** Define the necessary data structures, interfaces, or types.
* **Classes / Functions:** Suggested names, signatures, and responsibilities.
* **Main Flow:** Step-by-step execution logic for the happy path.
* **Validations and Thresholds:** Which data is validated and what the limits are.
* **Edge cases:** How it behaves in extreme situations or error scenarios.

## 4. Acceptance Criteria (Definition of Done)
Technical and functional conditions that must be met to close the ticket.
* The code compiles without errors or critical warnings.
* Unit tests have been written for the new logic.
* The UI, if applicable, respects the design across all breakpoints and states.
* There are no console.log statements, print statements, or commented-out code.

## 5. Technical Notes
Important details for implementation:
* **Dependencies/Libraries:** Which external packages are required, with versions when applicable.
* **Design decisions:** Why this approach was chosen over another.
* **Error handling:** How and where errors should be caught and thrown.
* **Architecture Impact:** If this implementation introduces a new framework, database, or core pattern, stop and ask for an architecture decision record before proceeding.

## 6. Manual Verification
Exact manual steps a human must run for behavior that automated tests and the smoke command cannot cover. Include preconditions, steps, and expected results. Write "None" when the ticket is fully covered by automated tests.

## 7. Billing impact
Set front-matter `billing` to `none`, `increase`, or `unknown`. Estimate product runtime and CI/testing costs in the payload `billingCurrency`. Add the numbered `## 7. Billing impact` section shown above only when billing is `increase` or `unknown`; it must include an `Estimate` line, one-time and recurring costs, drivers, assumptions and confidence. If billing does not increase, use `none` and omit this section. When billing is `increase` or `unknown`, include one line with the estimate and confidence in your final message.
