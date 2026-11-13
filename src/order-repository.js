// Pedidos confirmados. O Supabase é a fonte da verdade; a versão em memória
// serve para testes e para rodar localmente sem banco.

export const ORDER_STATUSES = ['recebido', 'em_preparo', 'saiu_para_entrega', 'pronto_para_retirada', 'entregue', 'cancelado'];
export const OPEN_STATUSES = ['recebido', 'em_preparo', 'saiu_para_entrega', 'pronto_para_retirada'];

const TABLE = 'orders';

function fromRow(row) {
  return {
    orderNumber: Number(row.order_number),
    businessId: row.business_id,
    channel: row.channel,
    externalId: row.channel_user_id,
    customerName: row.customer_name,
    items: row.items,
    subtotalCents: row.subtotal_cents,
    deliveryFeeCents: row.delivery_fee_cents,
    totalCents: row.total_cents,
    fulfillment: row.fulfillment,
    payment: row.payment,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

function toRow(order) {
  return {
    business_id: order.businessId,
    channel: order.channel,
    channel_user_id: order.externalId,
    customer_name: order.customerName,
    items: order.items,
    subtotal_cents: order.subtotalCents,
    delivery_fee_cents: order.deliveryFeeCents,
    total_cents: order.totalCents,
    fulfillment: order.fulfillment,
    payment: order.payment,
    status: 'recebido',
    idempotency_key: order.idempotencyKey,
  };
}

export function createSupabaseOrderRepository(client) {
  if (typeof client?.from !== 'function') throw new Error('Cliente Supabase inválido.');
  const fail = (action, error) => { throw new Error(`Supabase orders (${action}): ${error.message}`); };

  async function findByKey(businessId, idempotencyKey) {
    const { data, error } = await client.from(TABLE).select('*')
      .eq('business_id', businessId).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (error) fail('buscar', error);
    return data ? fromRow(data) : null;
  }

  return Object.freeze({
    // Repetir a mesma chave devolve o pedido já gravado em vez de criar outro.
    async create(order) {
      const existing = await findByKey(order.businessId, order.idempotencyKey);
      if (existing) return { order: existing, created: false };
      const { data, error } = await client.from(TABLE).insert(toRow(order)).select('*').single();
      if (error) {
        if (error.code === '23505') {
          const raced = await findByKey(order.businessId, order.idempotencyKey);
          if (raced) return { order: raced, created: false };
        }
        fail('criar', error);
      }
      return { order: fromRow(data), created: true };
    },
    async get(businessId, orderNumber) {
      const { data, error } = await client.from(TABLE).select('*')
        .eq('business_id', businessId).eq('order_number', orderNumber).maybeSingle();
      if (error) fail('consultar', error);
      return data ? fromRow(data) : null;
    },
    async listByCustomer({ businessId, channel, externalId }, limit = 5) {
      const { data, error } = await client.from(TABLE).select('*')
        .eq('business_id', businessId).eq('channel', channel).eq('channel_user_id', externalId)
        .order('order_number', { ascending: false }).limit(limit);
      if (error) fail('listar do cliente', error);
      return (data || []).map(fromRow);
    },
    async listOpen(businessId, limit = 30) {
      const { data, error } = await client.from(TABLE).select('*')
        .eq('business_id', businessId).in('status', OPEN_STATUSES)
        .order('order_number', { ascending: true }).limit(limit);
      if (error) fail('listar abertos', error);
      return (data || []).map(fromRow);
    },
    async updateStatus(businessId, orderNumber, status) {
      if (!ORDER_STATUSES.includes(status)) throw new Error(`Status inválido: ${status}.`);
      const { data, error } = await client.from(TABLE)
        .update({ status, updated_at: new Date().toISOString() })
        .eq('business_id', businessId).eq('order_number', orderNumber)
        .select('*').maybeSingle();
      if (error) fail('atualizar status', error);
      return data ? fromRow(data) : null;
    },
  });
}

export function createMemoryOrderRepository() {
  const orders = [];
  let sequence = 0;
  const copy = (order) => structuredClone(order);
  return Object.freeze({
    orders,
    async create(order) {
      const existing = orders.find((item) => item.businessId === order.businessId && item.idempotencyKey === order.idempotencyKey);
      if (existing) return { order: copy(existing), created: false };
      sequence += 1;
      const saved = { ...copy(order), orderNumber: sequence, status: 'recebido', createdAt: new Date().toISOString() };
      orders.push(saved);
      return { order: copy(saved), created: true };
    },
    async get(businessId, orderNumber) {
      const found = orders.find((item) => item.businessId === businessId && item.orderNumber === orderNumber);
      return found ? copy(found) : null;
    },
    async listByCustomer({ businessId, channel, externalId }, limit = 5) {
      return orders.filter((item) => item.businessId === businessId && item.channel === channel && item.externalId === externalId)
        .sort((a, b) => b.orderNumber - a.orderNumber).slice(0, limit).map(copy);
    },
    async listOpen(businessId, limit = 30) {
      return orders.filter((item) => item.businessId === businessId && OPEN_STATUSES.includes(item.status)).slice(0, limit).map(copy);
    },
    async updateStatus(businessId, orderNumber, status) {
      if (!ORDER_STATUSES.includes(status)) throw new Error(`Status inválido: ${status}.`);
      const found = orders.find((item) => item.businessId === businessId && item.orderNumber === orderNumber);
      if (!found) return null;
      found.status = status;
      return copy(found);
    },
  });
}
