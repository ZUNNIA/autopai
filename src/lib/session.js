import { loadPrompt } from './prompts.js'
import { resolveRunner } from '../runners/index.js'
import { atomicWriteJson } from './util.js'

const PROMPT_WARNING_BYTES = 128 * 1024

/**
 * Runs one non-interactive coding-tool session with a core-owned prompt and
 * records size and duration telemetry beside its log. The runner maps the call
 * to the configured CLI, so the core stays independent from any specific
 * client. Telemetry never changes the session outcome; it only surfaces cost
 * drivers such as an oversized prompt.
 */
export async function runSession({ config, prompt, agent, payload, title, logFile, role, retainSession = false }) {
  const promptText = await loadPrompt(prompt, payload)
  const runner = await resolveRunner(config)
  const startedAt = Date.now()
  const result = await runner.runSession({ config, agent, promptText, title, logFile, role, retainSession })
  const telemetry = {
    kind: 'session',
    prompt,
    agent,
    role: role ?? null,
    title,
    promptBytes: Buffer.byteLength(promptText, 'utf8'),
    payloadBytes: Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8'),
    durationMs: Date.now() - startedAt,
    code: result.code ?? null,
    timedOut: result.timedOut === true,
    stdoutBytes: Buffer.byteLength(String(result.stdout ?? ''), 'utf8'),
    stderrBytes: Buffer.byteLength(String(result.stderr ?? ''), 'utf8'),
    warnings: []
  }
  if (telemetry.promptBytes > PROMPT_WARNING_BYTES) {
    telemetry.warnings.push(`Prompt is ${telemetry.promptBytes} bytes, above the ${PROMPT_WARNING_BYTES}-byte warning threshold.`)
  }
  const telemetryFile = telemetryPath(logFile)
  if (telemetryFile) await atomicWriteJson(telemetryFile, telemetry).catch(() => undefined)
  return { ...result, telemetry }
}

/**
 * Lists retained sessions through the configured runner. Recovery must never
 * start a new session or reload a core prompt; it only reconnects state with
 * conversations that already exist.
 */
export async function listSessions(config) {
  const runner = await resolveRunner(config)
  if (typeof runner.listSessions !== 'function') return []
  return runner.listSessions({ config })
}

/**
 * Deletes one retained session through the configured runner. A runner without
 * session management leaves the conversation in place; deletion is best effort.
 */
export async function deleteSession({ config, session }) {
  const runner = await resolveRunner(config)
  if (typeof runner.deleteSession !== 'function') {
    return { deleted: false, reason: 'runner does not support session deletion' }
  }
  return runner.deleteSession({ config, session })
}

/**
 * Sends a review message to an existing session. Unlike runSession, this path
 * never calls loadPrompt and never creates a new conversation. The message
 * size and duration are recorded beside the log for revision telemetry.
 */
export async function continueSession({ config, session, message, agent, logFile }) {
  const runner = await resolveRunner(config)
  if (typeof runner.continueSession !== 'function') {
    throw new Error('The configured runner cannot continue an existing session.')
  }
  const startedAt = Date.now()
  const result = await runner.continueSession({ config, session, message, agent, logFile })
  const promptBytes = Buffer.byteLength(String(message ?? ''), 'utf8')
  const telemetry = {
    kind: 'continue',
    agent,
    session: session?.id ?? null,
    promptBytes,
    payloadBytes: 0,
    durationMs: Date.now() - startedAt,
    code: result.code ?? null,
    timedOut: result.timedOut === true,
    stdoutBytes: Buffer.byteLength(String(result.stdout ?? ''), 'utf8'),
    stderrBytes: Buffer.byteLength(String(result.stderr ?? ''), 'utf8'),
    warnings: promptBytes > PROMPT_WARNING_BYTES
      ? [`Revision message is ${promptBytes} bytes, above the ${PROMPT_WARNING_BYTES}-byte warning threshold.`]
      : []
  }
  const telemetryFile = telemetryPath(logFile)
  if (telemetryFile) await atomicWriteJson(telemetryFile, telemetry).catch(() => undefined)
  return { ...result, telemetry }
}

function telemetryPath(logFile) {
  if (!logFile) return null
  return String(logFile).replace(/\.log$/i, '') + '.telemetry.json'
}
