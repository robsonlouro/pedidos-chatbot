// Gera o SQL com os bairros do arquivo do negócio para a tabela delivery_zones.
// Uso: node scripts/delivery-zones-seed.js businesses/pizzaria-bella.v1.json > supabase/seed-delivery-zones-pizzaria-bella.sql
// Rodar o SQL de novo atualiza nome, região, apelidos e taxa dos bairros que já existem.
import fs from 'node:fs';
import { validateZones, zonesFromConfig } from '../src/delivery-zones.js';

export function seedSql(business) {
  const zones = zonesFromConfig(business.fulfillment?.delivery?.zones || []);
  const issues = validateZones(zones);
  if (issues.length) throw new Error('Lista de bairros inválida:\n- ' + issues.join('\n- '));
  const text = (value) => (value === null || value === undefined ? 'null' : `'${String(value).replace(/'/g, "''")}'`);
  const array = (values) => (values.length ? `array[${values.map(text).join(', ')}]` : `'{}'::text[]`);
  const rows = zones.map((zone) => `  (${text(business.id)}, ${text(zone.id)}, ${text(zone.name)}, ${text(zone.region)}, ${array(zone.aliases)}, ${zone.feeCents})`);
  return [
    `-- Bairros de entrega de ${business.displayName} (${zones.length}). Gerado por scripts/delivery-zones-seed.js.`,
    'insert into public.delivery_zones (business_id, id, name, region, aliases, fee_cents) values',
    rows.join(',\n'),
    'on conflict (business_id, id) do update set',
    '  name = excluded.name, region = excluded.region, aliases = excluded.aliases,',
    '  fee_cents = excluded.fee_cents, active = true, updated_at = now();',
    '',
  ].join('\n');
}

if (process.argv[1] && process.argv[1].endsWith('delivery-zones-seed.js')) {
  const file = process.argv[2];
  if (!file) {
    console.error('Uso: node scripts/delivery-zones-seed.js businesses/<negocio>.json');
    process.exit(1);
  }
  process.stdout.write(seedSql(JSON.parse(fs.readFileSync(file, 'utf8'))));
}
