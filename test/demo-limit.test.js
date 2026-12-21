import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoLimit } from '../src/demo-limit.js';

test('10 mensagens por pessoa por dia; depois, o contato', () => {
  let t = 0;
  const limit = createDemoLimit({ limit: 10, now: () => t });
  for (let i = 0; i < 10; i += 1) assert.equal(limit.allow('telegram:1'), true);
  assert.equal(limit.allow('telegram:1'), false);
  assert.equal(limit.allow('telegram:2'), true); // outra pessoa tem a cota dela
  assert.match(limit.message, /contato@robsonlouro\.com\.br/);
  t += 24 * 60 * 60 * 1000; // no dia seguinte, a cota volta
  assert.equal(limit.allow('telegram:1'), true);
});

test('equipe e limite zero não são limitados', () => {
  const limit = createDemoLimit({ limit: 1, exempt: ['42'] });
  assert.equal(limit.allow('telegram:42', 42), true);
  assert.equal(limit.allow('telegram:42', 42), true);
  const off = createDemoLimit({ limit: 0 });
  for (let i = 0; i < 50; i += 1) assert.equal(off.allow('x'), true);
});
