# Ready for Refactor Ticket Repair

The orchestrator invoked you with this JSON payload:

{{PAYLOAD}}

The payload provides `feature`, `chunk`, `outputDir`, `errors` (the queue verification messages), `unresolved` (each with `file`, `id`, and `dependency`), and `tickets` (every ticket in the ready-for-refactor queue and the done directory, with `file`, `id`, and `dependsOn`). Promotion left an invalid queue: a dependency does not match any ticket id or slug, or two tickets share an id or slug.

Rules:

- Edit only Markdown files inside the payload `outputDir`. Never create, delete, or rename files, and never touch source, tests, UX, CI, ADRs, configuration, identified findings, or done tickets.
- For each entry in `unresolved`, replace that `depends_on` entry with the exact `id` of the existing ticket that represents the intended target, copying it verbatim from `tickets`. Never abbreviate, paraphrase, or invent an id. Remove the dependency only when no ticket in `tickets` corresponds to the intended work.
- If `errors` reports a duplicate id or slug, give the affected ticket a unique `id` that matches its file name and update every `depends_on` reference in the queue that points to the old id.
- Change only the YAML front matter required to satisfy the queue contract. Preserve every ticket body and every other front-matter field.
- After editing, every `depends_on` entry must match an `id` or slug present in the ready-for-refactor queue or the done directory, and every `id` and slug must be unique.
- End with a short summary of the files changed.
