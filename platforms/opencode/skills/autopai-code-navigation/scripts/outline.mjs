import fs from 'node:fs/promises'

const [file, mode = 'all'] = process.argv.slice(2)
if (!file) {
  process.stderr.write('Usage: node outline.mjs <file> [heading|symbol|all]\n')
  process.exit(1)
}

/**
 * Prints a bounded outline of a text file. Markdown mode lists headings and
 * source mode lists common top-level declarations, each with its line number,
 * so an agent can read only the ranges it needs instead of the whole file.
 */
const text = await fs.readFile(file, 'utf8')
const lines = text.split(/\r?\n/)
const heading = /^#{1,4}\s+/
const symbol = /^(export\s+)?(async\s+)?(class|interface|type|enum|function|def|struct|record)\b/
const selected = lines
  .map((line, index) => ({ line: line.trimEnd(), number: index + 1 }))
  .filter(entry => {
    if (mode === 'heading') return heading.test(entry.line)
    if (mode === 'symbol') return symbol.test(entry.line)
    return heading.test(entry.line) || symbol.test(entry.line)
  })
  .slice(0, 120)
for (const entry of selected) {
  process.stdout.write(`${entry.number}: ${entry.line.slice(0, 160)}\n`)
}
process.stdout.write(`(${selected.length} of ${lines.length} lines selected)\n`)
