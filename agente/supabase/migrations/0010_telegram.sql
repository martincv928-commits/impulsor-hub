-- Telegram: un bot por empresa (creado por la empresa con @BotFather). Sólo chats vinculados por código pueden consultar (modo Gerente).
alter table conversations drop constraint conversations_channel_check;
alter table conversations add constraint conversations_channel_check check (channel in ('app','web','whatsapp','telegram'));
alter table usage_events drop constraint usage_events_channel_check;
alter table usage_events add constraint usage_events_channel_check check (channel in ('app','web','whatsapp','telegram'));

create table telegram_bots (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  token_enc text not null,
  bot_username text not null check (bot_username ~ '^[A-Za-z0-9_]{3,64}$'),
  webhook_secret text not null unique check (webhook_secret ~ '^[A-Za-z0-9_-]{32,128}$'),
  created_at timestamptz not null default now()
);
create table telegram_links (
  tenant_id uuid not null references tenants(id) on delete cascade,
  chat_id bigint not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (tenant_id, chat_id)
);
create table telegram_codes (
  code text primary key check (code ~ '^[A-Z0-9]{8}$'),
  tenant_id uuid not null references tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null
);
create table telegram_processed (
  tenant_id uuid not null references tenants(id) on delete cascade,
  update_id bigint not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, update_id)
);
alter table telegram_bots enable row level security;
alter table telegram_links enable row level security;
alter table telegram_codes enable row level security;
alter table telegram_processed enable row level security;
revoke all on telegram_bots, telegram_links, telegram_codes, telegram_processed from anon, authenticated;
grant all on telegram_bots, telegram_links, telegram_codes, telegram_processed to service_role;
