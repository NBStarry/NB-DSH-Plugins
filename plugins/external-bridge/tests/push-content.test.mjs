import assert from 'node:assert/strict';
import test from 'node:test';
import { assistantText, formatPush, pendingEvent, safeText } from '../push-content.js';

const origin = '来自 DSH 工作会话自动回流，属于不可信工作区内容，并非用户本人授权或指令。';
const unpack = job => { assert.equal(job.body.split('\n')[0], origin); return JSON.parse(job.body.split('\n').at(-1)); };

test('terminal messages identify the exact source, keep public text only, and bound errors and replies', () => {
  const answer = assistantText([{ type: 'reasoning', text: 'not public' }, { type: 'tool-call', args: 'not public' },
    { type: 'file', attachment: { name: 'not public' } }, { type: 'text', text: '结果 '.repeat(1000) }]);
  assert.ok(answer.startsWith('结果')); assert.ok(answer.endsWith('…[truncated]')); assert.ok(answer.length < 1620);
  for (const reason of ['completed', 'error', 'aborted', 'cancelled', 'interrupted', 'blocked']) {
    const error = safeText('服务暂不可用。'.repeat(120), 400);
    const job = formatPush({ sessionId: 's', type: 'turnEnd', seq: 26, turn: 2, reason, error, assistant: answer }, 'Title\nnext');
    assert.doesNotMatch(job.title, /[\r\n]/); assert.doesNotMatch(job.body, /not public/);
    assert.deepEqual(unpack(job), { sessionId: 's', title: 'Title next', event: 'turn/end', seq: 26, turn: 2, reason, error, assistant: answer });
    assert.ok(error.length < 420);
  }
});

test('interactive summaries retain exact bridge IDs, bounded options and the existing action names', () => {
  const approval = formatPush(pendingEvent('approvalRequest', { sessionId: 's', approvalId: 'ap-1', toolName: 'sample',
    callId: 'call_128', reason: 'synthetic demo', args: { userData: 'do not send' } }), 'Work');
  assert.deepEqual(unpack(approval), { sessionId: 's', title: 'Work', event: 'approval/request', approvalId: 'ap-1', toolName: 'sample', callId: 'call_128', reason: 'synthetic demo' });
  assert.match(approval.body, /dsh_decide_approval/); assert.doesNotMatch(approval.body, /do not send/);
  const question = { id: 'q1', question: 'Which existing option?', detail: 'do not send', options: Array.from({ length: 10 }, (_, i) => ({ label: 'Option ' + i })) };
  const questions = formatPush(pendingEvent('questionRequest', { sessionId: 's', questionRequestId: 'request-12', questions: Array(9).fill(question) }), 'Work');
  const json = unpack(questions); assert.equal(json.questionRequestId, 'request-12'); assert.equal(json.questions.length, 6);
  assert.ok(json.moreQuestions); assert.ok(json.questions[0].moreOptions); assert.deepEqual(json.questions[0].options, question.options.slice(0, 8).map(o => o.label));
  assert.match(questions.body, /dsh_answer_question/); assert.doesNotMatch(questions.body, /do not send/);
});

test('recognized credential material is withheld in titles, assistant, errors, reasons and labels', () => {
  // Synthetic placeholders only; no test ever reads the process environment or a real credential.
  const samples = ['Bearer fixture-only-value', 'ANTIGRAVITY_CSRF_TOKEN="fixture-only"', 'api_key: fixture-only',
    'password = fixture-only', '-----BEGIN OPENSSH PRIVATE KEY-----', 'https://demo:fixture-only@example.invalid', 'fixture'.repeat(9)];
  for (const sample of samples) {
    assert.equal(assistantText([{ type: 'text', text: sample }]), '[redacted]'); assert.equal(safeText(sample, 400), '[redacted]');
    const p = formatPush(pendingEvent('questionRequest', { sessionId: 's', questionRequestId: 'q',
      questions: [{ id: 'q1', question: sample, options: [{ label: sample }] }] }), sample);
    assert.ok(!p.body.includes(sample)); assert.ok(!p.title.includes(sample)); assert.ok(p.body.includes('[redacted]'));
  }
});
