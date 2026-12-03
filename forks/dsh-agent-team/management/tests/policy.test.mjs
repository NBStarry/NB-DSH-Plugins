import assert from 'node:assert/strict'
import test from 'node:test'
import { BALANCED_PROMPT, COORDINATOR_PROMPT, DENIAL } from '../core.js'

test('default management guidance directs handoffs to the board rather than the legacy sender', () => {
  for (const prompt of [BALANCED_PROMPT, COORDINATOR_PROMPT, DENIAL]) {
    assert.doesNotMatch(prompt, /send_message/)
    assert.match(prompt, /看板|board/i)
  }
})
