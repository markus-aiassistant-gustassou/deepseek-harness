/** Chat-owned conversion from durable Session events to Chat view data. */

import type { ContentBlock } from '@deepseek-ai/dsh-llm/types'
import type {
  AssistantBlock, ContextProducerView, KnownContextForm,
} from '@deepseek-ai/dsh-client-ui-conversation/client'

/* jscpd:ignore-start -- Chat and Trajectory own independent event-to-view projections. */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function collect(source: Record<string, unknown>, member: string, field: string): string[] {
  const list = source[member]
  if (!Array.isArray(list)) return []
  const seen: string[] = []
  for (const entry of list) {
    const record = asRecord(entry)
    const value = record === null ? null : readString(record, field)
    if (value !== null && !seen.includes(value)) seen.push(value)
  }
  return seen
}

function joined(names: string[]): string | null {
  return names.length > 0 ? names.join(', ') : null
}

/** Forms Chat presents structurally; unknown merge-extensible values remain opaque. */
const KNOWN_FORMS: readonly KnownContextForm[] = [
  'instructions', 'catalog', 'snapshot', 'notice', 'relay', 'recall',
]

/**
 * Read the target-supported presentation form from a durable message source.
 * @param source - Logged `user/message` source.
 * @returns Supported form, or null for the opaque presentation.
 */
export function contextForm(source: unknown): KnownContextForm | null {
  const record = asRecord(source)
  const form = record === null ? null : readString(record, 'form')
  return form !== null && (KNOWN_FORMS as readonly string[]).includes(form)
    ? form as KnownContextForm
    : null
}

/**
 * Project a durable message source to the Chat row's role and producer label.
 * @param source - Logged `user/message` source.
 * @returns Role and label rendered by Chat.
 */
export function contextProducer(source: unknown): ContextProducerView {
  const record = asRecord(source)
  const kind = record === null ? null : readString(record, 'kind')
  if (record === null || kind === null) return { role: 'inject', label: null }
  switch (kind) {
    case 'session-reference':
      return { role: 'recall', label: joined(collect(record, 'references', 'label')) ?? kind }
    case 'agent-instructions':
      return { role: 'inject', label: joined(collect(record, 'changes', 'path')) ?? kind }
    case 'skill-invocation':
      return { role: 'inject', label: readString(record, 'name') ?? kind }
    default:
      // MessageSourceMap is merge-extensible; keep an unknown producer
      // visible by its durable kind.
      return { role: 'inject', label: kind }
  }
}

/**
 * Read distinct labels cited by a durable cross-session recall source.
 * @param source - Logged `user/message` source.
 * @returns Labels in first-seen order.
 */
export function sessionRecallLabels(source: unknown): string[] {
  const record = asRecord(source)
  if (record === null || readString(record, 'kind') !== 'session-reference') return []
  return collect(record, 'references', 'label')
}

/**
 * Read the skill name a durable skill-invocation injection loaded.
 * @param source - Logged `user/message` source.
 * @returns The skill name, or null for every other source.
 */
export function skillInvocationName(source: unknown): string | null {
  const record = asRecord(source)
  if (record === null || readString(record, 'kind') !== 'skill-invocation') return null
  return readString(record, 'name')
}

/**
 * Whether one replay text signature declares the Responses commentary phase.
 * @param signature - Adapter-private text signature from a replay block.
 * @returns true only for a well-formed v1 signature with phase commentary.
 */
function isCommentaryTextSignature(signature: unknown): boolean {
  if (typeof signature !== 'string') return false
  let parsed: unknown
  try {
    parsed = JSON.parse(signature)
  } catch {
    return false
  }
  const record = asRecord(parsed)
  if (record === null) return false
  return record['v'] === 1 && typeof record['id'] === 'string' && record['phase'] === 'commentary'
}

/**
 * Read the per-block pi-ai replay entries aligned with finalized content.
 * @param source - Durable message source carrying adapter-private replay state.
 * @param blockCount - Finalized content block count the entries must match.
 * @returns Aligned replay entries, or undefined for any other replay origin.
 */
function commentaryReplayBlocks(source: unknown, blockCount: number): readonly unknown[] | undefined {
  const sourceRecord = asRecord(source)
  if (sourceRecord === null) return undefined
  const replayState = asRecord(sourceRecord['replayState'])
  if (replayState === null) return undefined
  const response = asRecord(replayState['response'])
  if (response?.['kind'] !== 'pi-ai' || response['version'] !== 2) return undefined
  const blocks = replayState['blocks']
  if (!Array.isArray(blocks)) return undefined
  const entries: readonly unknown[] = blocks
  if (entries.length !== blockCount) return undefined
  return entries
}

/**
 * Classify finalized Assistant content for Chat rendering.
 * @param content - Core content blocks.
 * @param source - Durable message source; a pi-ai replay entry whose text
 *   signature declares the commentary phase marks intermediate narration
 *   (process content), not a reply.
 * @returns Chat blocks in source order.
 */
export function toAssistantBlocks(content: readonly ContentBlock[], source?: unknown): AssistantBlock[] {
  const replayBlocks = commentaryReplayBlocks(source, content.length)
  const commentary = content.map((block, index) => {
    if (block.type !== 'text' || replayBlocks === undefined) return false
    const replay = asRecord(replayBlocks[index])
    if (replay?.['type'] !== 'text') return false
    return isCommentaryTextSignature(replay['textSignature'])
  })
  const hasToolCall = content.some(block => block.type === 'tool-call')
  const hasFinalText = content.some((block, index) => block.type === 'text' && commentary[index] !== true)
  const reclassify = hasToolCall || hasFinalText
  return content.map((block, index) => {
    if (reclassify && commentary[index] === true && block.type === 'text') {
      return { kind: 'reasoning', text: block.text }
    }
    return toAssistantBlock(block)
  })
}

/**
 * Classify one finalized Assistant block for Chat rendering.
 * @param block - Core content block.
 * @returns Chat block.
 */
export function toAssistantBlock(block: ContentBlock): AssistantBlock {
  switch (block.type) {
    case 'text': return { kind: 'text', text: block.text }
    case 'reasoning': return { kind: 'reasoning', text: block.text }
    case 'image': return { kind: 'image', attachment: block.attachment }
    case 'tool-call': return { kind: 'tool-call', callId: String(block.id), name: block.name, argsRaw: block.arguments }
    default: return { kind: 'other', block }
  }
}

/**
 * Create the initial Chat block for one streamed Assistant block kind.
 * @param blockType - Wire block kind.
 * @returns Empty block ready to receive deltas.
 */
export function emptyAssistantBlock(blockType: string): AssistantBlock {
  switch (blockType) {
    case 'text': return { kind: 'text', text: '' }
    case 'reasoning': return { kind: 'reasoning', text: '' }
    case 'tool-call': return { kind: 'tool-call', callId: '', name: '', argsRaw: '' }
    default: return { kind: 'other', block: null }
  }
}

/** Display-safe failure fields retained by Chat projections. */
export interface DisplayFailure {
  readonly code?: string
  readonly message: string
}

/**
 * Convert a durable failure to locale-independent fields safe for Chat.
 * @param failure - Failure preserved by a Session event.
 * @returns Sanitized message and optional stable provider code.
 */
export function displayFailure(failure: unknown): DisplayFailure {
  if (failure === null || typeof failure !== 'object') return { message: String(failure) }
  const record = failure as { code?: unknown; message?: unknown }
  const code = typeof record.code === 'string' ? record.code : undefined
  // Provider AUTH messages may echo a masked or partially preserved credential.
  // Keep the raw diagnostic in the Session log, but never retain it in UI state.
  if (code === 'AUTH') return { code, message: '' }
  return {
    ...(code === undefined ? {} : { code }),
    message: typeof record.message === 'string' ? record.message : JSON.stringify(failure),
  }
}

/* jscpd:ignore-end */
