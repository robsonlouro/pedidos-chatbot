import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReplyCommand, parseResumeCommand } from '../src/handoff.js';

test('parses a reply command for a private chat', () => {
  assert.deepEqual(parseReplyCommand('123456 hello'), { chatId: '123456', message: 'hello' });
});

test('parses a reply command for a group chat with a negative chat ID', () => {
  assert.deepEqual(parseReplyCommand('-1001234567890 hello there'), {
    chatId: '-1001234567890',
    message: 'hello there',
  });
});

test('rejects reply commands without both a chat ID and message', () => {
  assert.equal(parseReplyCommand('123456'), null);
  assert.equal(parseReplyCommand('not-a-chat hello'), null);
});

test('parses private and group chat IDs when resuming automation', () => {
  assert.equal(parseResumeCommand('123456'), '123456');
  assert.equal(parseResumeCommand('-1001234567890'), '-1001234567890');
  assert.equal(parseResumeCommand('123456 extra'), null);
});
