export function isHandoffActive(session) {
  return Boolean(session?.handoff?.active);
}

export function createHandoffService({ getSession, saveSession, notifyAdmins, sendMessage, now = () => new Date() }) {
  for (const [name, dependency] of Object.entries({ getSession, saveSession, notifyAdmins, sendMessage })) {
    if (typeof dependency !== 'function') throw new Error('Dependência de handoff inválida: ' + name);
  }

  async function request({ identity, notification }) {
    const session = await getSession(identity);
    if (isHandoffActive(session)) return { status: 'already_active' };

    await saveSession(identity, {
      ...session,
      handoff: { active: true, startedAt: now().toISOString() },
    });

    let notified = 0;
    try {
      notified = await notifyAdmins(notification);
    } catch {
      notified = 0;
    }

    if (!notified) {
      await saveSession(identity, {
        ...session,
        handoff: { active: false, notificationFailedAt: now().toISOString() },
      });
      return { status: 'notification_failed' };
    }

    return { status: 'active' };
  }

  async function reply({ identity, chatId, message }) {
    const session = await getSession(identity);
    if (!isHandoffActive(session)) return { status: 'inactive' };

    await sendMessage(chatId, message);
    await saveSession(identity, {
      ...session,
      handoff: { ...session.handoff, lastAdminReplyAt: now().toISOString() },
    });
    return { status: 'sent' };
  }

  async function resume({ identity, chatId, notification }) {
    const session = await getSession(identity);
    if (!isHandoffActive(session)) return { status: 'inactive' };

    const { handoff, ...rest } = session;
    await saveSession(identity, {
      ...rest,
      handoff: { active: false, endedAt: now().toISOString() },
    });

    try {
      await sendMessage(chatId, notification);
      return { status: 'resumed' };
    } catch (error) {
      return { status: 'resumed_not_notified', error };
    }
  }

  return Object.freeze({ request, reply, resume });
}
