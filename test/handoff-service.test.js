import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandoffService, isHandoffActive } from '../src/handoff-service.js';

function setup({ notified = 1, sendError = null } = {}) {
  const sessions = new Map();
  const notifications = [];
  const sentMessages = [];
  const saves = [];
  const identity = { channel: 'telegram', externalId: '123' };
  const service = createHandoffService({
    getSession: async (key) => sessions.get(key.externalId) || { step: 'date', serviceId: 'corte' },
    saveSession: async (key, session) => {
      sessions.set(key.externalId, session);
      saves.push(session);
    },
    notifyAdmins: async (message) => {
      notifications.push(message);
      return notified;
    },
    sendMessage: async (chatId, message) => {
      if (sendError) throw sendError;
      sentMessages.push({ chatId, message });
    },
    now: () => new Date('2026-10-24T12:00:00.000Z'),
  });
  return { service, sessions, notifications, sentMessages, saves, identity };
}

test('starts a handoff and preserves existing conversation state', async () => {
  const h = setup();
  const result = await h.service.request({ identity: h.identity, notification: 'new handoff' });

  assert.equal(result.status, 'active');
  assert.equal(isHandoffActive(h.sessions.get('123')), true);
  assert.equal(h.sessions.get('123').step, 'date');
  assert.equal(h.sessions.get('123').handoff.startedAt, '2026-10-24T12:00:00.000Z');
  assert.deepEqual(h.notifications, ['new handoff']);
});

test('does not send duplicate notifications for an active handoff', async () => {
  const h = setup();
  await h.service.request({ identity: h.identity, notification: 'first' });
  const result = await h.service.request({ identity: h.identity, notification: 'second' });

  assert.equal(result.status, 'already_active');
  assert.deepEqual(h.notifications, ['first']);
});

test('rolls back handoff state when no admin receives the notification', async () => {
  const h = setup({ notified: 0 });
  const result = await h.service.request({ identity: h.identity, notification: 'handoff' });

  assert.equal(result.status, 'notification_failed');
  assert.equal(isHandoffActive(h.sessions.get('123')), false);
  assert.equal(h.sessions.get('123').step, 'date');
  assert.equal(h.sessions.get('123').handoff.notificationFailedAt, '2026-10-24T12:00:00.000Z');
});

test('forwards an admin reply only during active handoff and records success', async () => {
  const h = setup();
  const inactive = await h.service.reply({ identity: h.identity, chatId: '123', message: 'hello' });
  assert.equal(inactive.status, 'inactive');
  assert.equal(h.sentMessages.length, 0);

  await h.service.request({ identity: h.identity, notification: 'handoff' });
  const sent = await h.service.reply({ identity: h.identity, chatId: '123', message: 'hello' });

  assert.equal(sent.status, 'sent');
  assert.deepEqual(h.sentMessages, [{ chatId: '123', message: 'hello' }]);
  assert.equal(h.sessions.get('123').handoff.lastAdminReplyAt, '2026-10-24T12:00:00.000Z');
});

test('resumes automation before notifying the customer and reports delivery failure', async () => {
  const h = setup();
  await h.service.request({ identity: h.identity, notification: 'handoff' });
  const result = await h.service.resume({ identity: h.identity, chatId: '123', notification: 'resumed' });

  assert.equal(result.status, 'resumed');
  assert.equal(isHandoffActive(h.sessions.get('123')), false);
  assert.equal(h.sessions.get('123').step, 'date');
  assert.deepEqual(h.sentMessages, [{ chatId: '123', message: 'resumed' }]);

  const failed = setup({ sendError: new Error('delivery failed') });
  await failed.service.request({ identity: failed.identity, notification: 'handoff' });
  const failedResult = await failed.service.resume({ identity: failed.identity, chatId: '123', notification: 'resumed' });
  assert.equal(failedResult.status, 'resumed_not_notified');
  assert.equal(isHandoffActive(failed.sessions.get('123')), false);
});
