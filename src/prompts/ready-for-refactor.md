# Ready for Refactor Ticket Generation

The orchestrator invoked you with this JSON payload:

{{PAYLOAD}}

The payload provides `feature`, `findings` (the Identified documents of this audit chunk), `outputDir`, and `chunk` (the chunk name).

Read the Identified documents and the scope patch or file list they reference, and write tickets under the payload `outputDir`. Stay inside the provided scope. Tickets are local artifacts; never edit source, tests, UX, CI, ADRs, or configuration.

Constraints:

- Every ticket must preserve the user-visible behavior: treat the UX as frozen unless the Identified document describes a UX defect.
- One ticket per debt. Split a finding into several tickets only when it names independent work items with their own acceptance criteria.

## PHASE 1: Context and Code Analysis (MANDATORY)
Before writing the plan, understand the original problem and the current code.
1. Read the Identified documents in scope.
2. Analyze the current source code files involved.
3. Identify what tests currently exist for that code, if any.
4. Do not write refactoring code yet. Your only job in this phase is to create the plan.

## PHASE 2: Plan Generation and Saving
For each main task, or complex subtask, in the Identified documents, generate an independent technical ticket.
**OUTPUT INSTRUCTION:** Create one Markdown file per ticket in English under `outputDir`, or by default in `tickets/ready-for-refactor/[number-of-ticket]-[ticket-name].md`. When the payload provides `chunk`, prefix every file name with `<chunk>-` so tickets from different chunks never collide.

## Front Matter (MANDATORY)
Every ticket starts with this front matter so the orchestrator can order tickets without ticket identifiers in Git. The Core validates every required field, the refactor type, the classification, the priority, the required sections, and billing; invalid output fails the phase.

```yaml
---
id: [unique-short-id]
feature: [feature-slug]
type: refactor
classification: [code-smell|unnecessary-complexity|lack-of-coverage|outdated-library|architecture|missing-documentation]
priority: [urgent|important|minor]
billing: [none|increase|unknown]
depends_on: [id-or-empty-list]
---
```

Copy the checked classification and priority from the Identified document. If
the finding has no checked classification, use `unspecified`; never invent one.

`depends_on` is a list of exact ticket `id` values. Reference only tickets that already exist in the `ready-for-refactor` queue, tickets already in `done`, or tickets written in the same chunk. Write a same-chunk dependency target before any ticket that references it, and copy its `id` verbatim. Never abbreviate, paraphrase, or invent an id, and never reference an identified finding or a ticket from another chunk that does not exist yet. The Core rejects a promoted queue whose dependencies do not resolve.

Never put ticket identifiers or ADR numbers in code snippets, branch names, commit examples, or pull request examples.

## Document Structure

## 0. Classification
Select and briefly justify the type of debt:
* [ ] 🧩 **Code Smell:** duplication, giant methods, confusing names, god classes.
* [ ] 🧱 **Unnecessary Complexity:** over-engineered logic, deep nesting, coupling.
* [ ] 🧪 **Lack of Coverage:** critical modules without tests or insufficient coverage.
* [ ] 📦 **Outdated Library:** outdated, deprecated, or vulnerable dependencies.
* [ ] 🏗️ **Architecture:** design principle violations, poorly distributed responsibility.
* [ ] 📝 **Missing Documentation:** critical code without comments or outdated docs.

Select and briefly justify the priority level:
* [ ] 🔴 Urgent: Technical debt is causing recurring bugs, blocking features, or compromising security or performance.
* [ ] 🟡 Important: Hinders development, increases implementation time, or causes confusion.
* [ ] 🔵 Minor: Improves long-term maintainability but does not impact the current workflow pace.

## 1. Objective
Clearly describe what technical debt will be resolved, how it will be refactored, and what measures will be taken to ensure that current functionality does not break.

## 2. Files
### Files to modify
* [Exact path] - [Brief description of what will be cleaned or restructured]
### Files to delete
* [Exact path] - [Reason why it becomes obsolete]
### New files
* [Exact path] - [Responsibility this new file will assume]

## 3. Refactoring Strategy
Technical description of the chosen approach.
* **Pattern or technique to apply:** for example Extract Class, Strategy Pattern, Strangler Fig.
* **Execution steps:** ordered list of logical and atomic steps from the current state to the desired state.
* **API/Contract changes:** if function signatures, interfaces, or endpoints change, detail how.

## 4. Risk Mitigation Plan (CRITICAL)
Since the goal is not to break current functionality, detail how stability will be ensured:
* **Tests to add before touching code (Characterization Tests):** current behaviors that must be covered as a safety net.
* **Tests to modify after the refactor:** existing tests that must change their assertion or mock due to the new structure.
* **Rollback or Feature Flags Strategy:** how the change will be hidden or reverted if something fails in production, when applicable.

## 5. Acceptance Criteria (Definition of Done)
* [ ] The original problem from the Identified document has been completely eliminated.
* [ ] All existing tests pass without modifying their original assertion, unless the test was poorly written.
* [ ] Test coverage remains the same or increases, never decreases.
* [ ] No new unnecessary dependencies have been introduced.
* [ ] The code passes the linter and static quality rules without new warnings.

## 6. Technical Notes and Design Decisions
* **Discarded alternatives:** brief explanation of why this strategy was chosen over others.
* **Accepted trade-offs:** temporary complexity assumed to solve the problem in the long term.
* **Performance/Memory impact:** whether the new structure consumes more or fewer resources.

## 7. Billing impact
Set front-matter `billing` to `none`, `increase`, or `unknown`. Estimate product runtime and CI/testing costs in the payload `billingCurrency`. Add the numbered `## 7. Billing impact` section shown above only when billing is `increase` or `unknown`; it must include an `Estimate` line, one-time and recurring costs, drivers, assumptions and confidence. If billing does not increase, use `none` and omit this section. When billing is `increase` or `unknown`, include one line with the estimate and confidence in your final message.
