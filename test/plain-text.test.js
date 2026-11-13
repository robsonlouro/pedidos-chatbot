import test from 'node:test';
import assert from 'node:assert/strict';
import { plainText } from '../src/plain-text.js';

test('removes Markdown the Telegram would show raw', () => {
  // Resposta real de 10/11/2026.
  const reply = 'Agendamento preparado:\n\n**Serviço:** Sobrancelha\n**Data:** sexta-feira, 20/11/2026\n**Horário:** 11:00 às 11:15';
  assert.equal(plainText(reply), 'Agendamento preparado:\n\nServiço: Sobrancelha\nData: sexta-feira, 20/11/2026\nHorário: 11:00 às 11:15');
  assert.equal(plainText('## Resumo\n__Barba__ às `10:30`'), 'Resumo\nBarba às 10:30');
  assert.equal(plainText('sobra **solta'), 'sobra solta');
});

test('keeps ordinary text, single asterisks and empty values', () => {
  assert.equal(plainText('Corte às 10:30 - R$ 45 * promoção'), 'Corte às 10:30 - R$ 45 * promoção');
  assert.equal(plainText(''), '');
  assert.equal(plainText(null), null);
});
