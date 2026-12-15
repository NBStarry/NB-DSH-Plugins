import assert from 'node:assert/strict'
import test from 'node:test'
import { BALANCED_PROMPT, COORDINATOR_PROMPT, MEMBER_PROMPT, SHARED_POLICY, LEAD_NAMING_POLICY, DENIAL, BLOCKED } from '../core.js'

test('default management guidance directs handoffs to the board and aligns with DSH 0.3.0 native subagents', () => {
  for (const prompt of [BALANCED_PROMPT, COORDINATOR_PROMPT, MEMBER_PROMPT, SHARED_POLICY, LEAD_NAMING_POLICY, DENIAL]) {
    assert.doesNotMatch(prompt, /send_message/)
    assert.doesNotMatch(prompt, /spawn_teammate|spawn_level2/)
  }
  for (const prompt of [BALANCED_PROMPT, COORDINATOR_PROMPT, DENIAL]) {
    assert.match(prompt, /看板|board/i)
  }
  assert.deepEqual([...BLOCKED], ['wait_agent'])
})
