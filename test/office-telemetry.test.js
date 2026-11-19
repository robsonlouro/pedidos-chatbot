import test from 'node:test';
import assert from 'node:assert/strict';
import { reportOffice } from '../src/office-telemetry.js';

const env = { OFFICE_URL: 'https://escritorio.example/', OFFICE_EVENTS_SECRET: 's', OFFICE_AGENT_ID: 'vitrine' };

test('sem configuração, não envia nada', async () => {
  let called = false;
  const ok = await reportOffice({ kind: 'status', status: 'idle' }, { env: {}, fetchImpl: () => { called = true; } });
  assert.equal(ok, false);
  assert.equal(called, false);
});

test('envia o evento com o segredo e o id do agente', async () => {
  let req;
  const ok = await reportOffice({ kind: 'status', status: 'working' }, {
    env, fetchImpl: async (url, init) => { req = { url, init }; return { ok: true }; },
  });
  assert.equal(ok, true);
  assert.equal(req.url, 'https://escritorio.example/api/external/events');
  assert.equal(req.init.headers['x-office-secret'], 's');
  assert.deepEqual(JSON.parse(req.init.body), { agent: 'vitrine', kind: 'status', status: 'working' });
});

test('falha de rede não quebra o atendimento', async () => {
  const ok = await reportOffice({ kind: 'error' }, { env, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(ok, false);
});
