import { safeError } from './log-safety.js';

// Bairros e taxas na tabela delivery_zones. A pessoa responsável edita no painel do
// Supabase; o servidor relê a cada poucos minutos, sem precisar de deploy.

export function zonesFromRows(rows) {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    region: row.region ?? null,
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    feeCents: row.fee_cents,
  }));
}

export async function loadDeliveryZones(supabase, businessId) {
  const { data, error } = await supabase
    .from('delivery_zones')
    .select('id, name, region, aliases, fee_cents')
    .eq('business_id', businessId)
    .eq('active', true)
    .order('fee_cents')
    .order('name');
  if (error) throw error;
  return zonesFromRows(data || []);
}

// Troca a lista do runtime pela do banco. Banco vazio, fora do ar ou com linha inválida:
// mantém a lista atual (a do arquivo, ou a última boa) e registra o motivo.
export async function refreshDeliveryZones({ supabase, runtime, log = console }) {
  try {
    const zones = await loadDeliveryZones(supabase, runtime.businessId);
    if (!zones.length) {
      log.warn(`delivery_zones sem bairros ativos para ${runtime.businessId}; mantendo a lista atual (${runtime.zones.size}).`);
      return { status: 'empty', count: runtime.zones.size };
    }
    runtime.zones.replace(zones);
    return { status: 'loaded', count: zones.length };
  } catch (error) {
    log.error('Falha ao carregar bairros do banco; mantendo a lista atual:', safeError(error));
    return { status: 'error', count: runtime.zones.size };
  }
}
