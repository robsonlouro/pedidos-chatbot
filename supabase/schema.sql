-- Esquema do agente de pedidos. Cole este conteúdo no SQL Editor do Supabase e execute.
-- O bot acessa as tabelas só pelo servidor, com a chave service_role (que ignora RLS).

create table if not exists public.conversation_sessions (
  business_id text not null,
  channel text not null,
  channel_user_id text not null,
  telegram_chat_id text,
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint conversation_sessions_pkey primary key (business_id, channel, channel_user_id)
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number bigint generated always as identity unique,
  business_id text not null,
  channel text not null,
  channel_user_id text not null,
  customer_name text not null,
  items jsonb not null,
  subtotal_cents integer not null check (subtotal_cents >= 0),
  delivery_fee_cents integer not null default 0 check (delivery_fee_cents >= 0),
  total_cents integer not null check (total_cents = subtotal_cents + delivery_fee_cents),
  fulfillment jsonb not null,
  payment jsonb not null,
  status text not null default 'recebido'
    check (status in ('recebido', 'em_preparo', 'saiu_para_entrega', 'pronto_para_retirada', 'entregue', 'cancelado')),
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint orders_business_idempotency_unique unique (business_id, idempotency_key)
);

create index if not exists orders_customer_idx on public.orders (business_id, channel, channel_user_id, order_number desc);
create index if not exists orders_open_idx on public.orders (business_id, status) where status not in ('entregue', 'cancelado');

alter table public.conversation_sessions enable row level security;
alter table public.orders enable row level security;

-- Projetos novos do Supabase não liberam as tabelas automaticamente para a API;
-- sem isto o bot recebe "permission denied" (14/11/2026). Só o servidor (service_role) acessa.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.conversation_sessions, public.orders to service_role;
