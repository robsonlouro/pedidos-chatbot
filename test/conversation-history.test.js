import test from 'node:test';
import assert from 'node:assert/strict';
import { appendTurn, sanitizeHistory, HISTORY_LIMIT } from '../src/conversation-history.js';

test('keeps only natural-language dialogue from a legacy history', () => {
  const legacy = [
    { role: 'tool', tool_call_id: 'orphan', content: '{"ok":true}' },
    { role: 'system', content: 'prompt antigo' },
    { role: 'user', content: 'corte amanhã' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'consultar_horarios', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: '{"slots":[]}' },
    { role: 'assistant', content: 'Tenho 10h e 11h.' },
  ];

  assert.deepEqual(sanitizeHistory(legacy), [
    { role: 'user', content: 'corte amanhã' },
    { role: 'assistant', content: 'Tenho 10h e 11h.' },
  ]);
});

test('starts the history with a customer message after trimming', () => {
  const history = [
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
  ];

  assert.deepEqual(sanitizeHistory(history, 3), [
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a2' },
  ]);
});

test('treats missing or malformed history as empty', () => {
  assert.deepEqual(sanitizeHistory(undefined), []);
  assert.deepEqual(sanitizeHistory('texto'), []);
  assert.deepEqual(sanitizeHistory([null, { role: 'user', content: '   ' }]), []);
});

test('appends one turn and respects the history limit', () => {
  let history = [];
  for (let turn = 1; turn <= 20; turn += 1) {
    history = appendTurn(history, { user: `u${turn}`, assistant: `a${turn}` });
  }

  assert.equal(history.length, HISTORY_LIMIT);
  assert.deepEqual(history.at(0), { role: 'user', content: 'u15' });
  assert.deepEqual(history.at(-1), { role: 'assistant', content: 'a20' });
});
