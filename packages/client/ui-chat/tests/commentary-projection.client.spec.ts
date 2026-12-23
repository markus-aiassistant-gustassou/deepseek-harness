/**
 * Commentary phase projection: an intermediate Responses text block whose
 * replay signature declares phase "commentary" is process narration, not a
 * final reply, so Chat renders it as reasoning.
 */

import { describe, expect, it } from 'vitest'
import { toAssistantBlocks } from '../src/client/conversation-nodes/event-projection.ts'

function piSource(blocks: unknown): unknown {
  return {
    kind: 'model',
    provider: 'muse-ember',
    model: 'muse-ember-1.1',
    replayState: {
      response: {
        kind: 'pi-ai',
        version: 2,
        api: 'openai-responses',
        provider: 'muse-ember',
        model: 'muse-ember-1.1',
        stopReason: 'toolUse',
      },
      blocks,
    },
  }
}

function textSignature(phase?: string): string {
  return JSON.stringify(phase === undefined ? { v: 1, id: 'msg_1' } : { v: 1, id: 'msg_1', phase })
}

describe('toAssistantBlocks commentary phase', () => {
  it('renders an intermediate commentary text block as reasoning when a tool call follows', () => {
    const blocks = toAssistantBlocks([
      { type: 'reasoning', text: '' },
      { type: 'text', text: 'Vou conferir o log antes de repetir.' },
      { type: 'tool-call', id: 'call_1' as never, name: 'read', arguments: '{}' },
    ], piSource([
      { type: 'reasoning', thinkingSignature: '{}' },
      { type: 'text', textSignature: textSignature('commentary') },
      { type: 'tool-call' },
    ]))
    expect(blocks.map(block => block.kind)).toEqual(['reasoning', 'reasoning', 'tool-call'])
    expect(blocks[1]).toEqual({ kind: 'reasoning', text: 'Vou conferir o log antes de repetir.' })
  })

  it('renders a commentary block as reasoning when a final text block is present', () => {
    const blocks = toAssistantBlocks([
      { type: 'text', text: 'Vou conferir.' },
      { type: 'text', text: 'Pronto.' },
    ], piSource([
      { type: 'text', textSignature: textSignature('commentary') },
      { type: 'text', textSignature: textSignature('final_answer') },
    ]))
    expect(blocks).toEqual([
      { kind: 'reasoning', text: 'Vou conferir.' },
      { kind: 'text', text: 'Pronto.' },
    ])
  })

  it('keeps final-answer and phase-less text blocks as text', () => {
    for (const signature of [textSignature('final_answer'), textSignature()]) {
      const blocks = toAssistantBlocks(
        [{ type: 'text', text: 'Pronto.' }],
        piSource([{ type: 'text', textSignature: signature }]),
      )
      expect(blocks).toEqual([{ kind: 'text', text: 'Pronto.' }])
    }
  })

  it('keeps a commentary-only message as text when nothing else remains visible', () => {
    const blocks = toAssistantBlocks(
      [{ type: 'text', text: 'Só isto.' }],
      piSource([{ type: 'text', textSignature: textSignature('commentary') }]),
    )
    expect(blocks).toEqual([{ kind: 'text', text: 'Só isto.' }])
  })

  it('degrades to text for malformed, misaligned, or foreign replay state', () => {
    const content = [
      { type: 'text' as const, text: 'Vou conferir.' },
      { type: 'tool-call' as const, id: 'call_1' as never, name: 'read', arguments: '{}' },
    ]
    const candidates: unknown[] = [
      piSource([{ type: 'text', textSignature: 'not json' }, { type: 'tool-call' }]),
      piSource([{ type: 'text', textSignature: textSignature('commentary') }]),
      piSource([{ type: 'reasoning' }, { type: 'tool-call' }]),
      { kind: 'model', provider: 'x', model: 'y' },
      undefined,
      null,
    ]
    for (const source of candidates) {
      const blocks = toAssistantBlocks(content, source)
      expect(blocks[0]).toEqual({ kind: 'text', text: 'Vou conferir.' })
    }
  })
})
