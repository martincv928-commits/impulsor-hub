-- Agente local (CONTPAQi y otros sistemas que viven en la computadora del cliente): un programa pequeño de sólo lectura envía los datos a Mirador.
alter table erp_sources drop constraint erp_sources_type_check;
alter table erp_sources add constraint erp_sources_type_check check (type in ('odoo','generic_rest','files','universal','agente_local'));

-- Llave de envío del agente (sólo se guarda su huella; la llave se muestra una vez). Acceso únicamente desde la función del servidor.
create table ingest_tokens (
  tenant_id uuid primary key references tenants(id) on delete cascade,
  token_hash text not null unique,
  hint text not null,
  created_at timestamptz not null default now()
);
create table ingest_meta (
  tenant_id uuid not null references tenants(id) on delete cascade,
  collection text not null check (collection ~ '^[A-Za-z0-9_]{1,64}$'),
  row_count int not null default 0,
  truncated boolean not null default false,
  pushed_at timestamptz not null default now(),
  complete boolean not null default false,
  primary key (tenant_id, collection)
);
create table ingest_rows (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  collection text not null,
  data jsonb not null check (pg_column_size(data) < 65536)
);
create index ingest_rows_col on ingest_rows (tenant_id, collection, id);
alter table ingest_tokens enable row level security;
alter table ingest_meta enable row level security;
alter table ingest_rows enable row level security;
revoke all on ingest_tokens, ingest_meta, ingest_rows from anon, authenticated;
grant all on ingest_tokens, ingest_meta, ingest_rows to service_role;
grant usage, select on sequence ingest_rows_id_seq to service_role;
