-- Fuente universal: cualquier sistema conectado por "receta" (Ventrolia, Odoo completo, SAP, etc.) con catálogo de colecciones.
alter table erp_sources drop constraint erp_sources_type_check;
alter table erp_sources add constraint erp_sources_type_check check (type in ('odoo','generic_rest','files','universal'));

-- Catálogo escaneado de la fuente: qué colecciones hay, cómo se llaman y qué campos tienen (la muestra no guarda datos del negocio, sólo nombres de campos y un ejemplo corto).
create table source_catalog (
  tenant_id uuid not null references tenants(id) on delete cascade,
  collection text not null check (collection ~ '^[A-Za-z0-9_]{1,64}$'),
  label text not null,
  description text not null default '' check (length(description) <= 300),
  enabled boolean not null default true,
  field_info jsonb not null default '[]' check (pg_column_size(field_info) < 32768),
  row_count int not null default 0,
  scanned_at timestamptz not null default now(),
  primary key (tenant_id, collection)
);
alter table source_catalog enable row level security;
create policy source_catalog_sel on source_catalog for select to authenticated using (has_role(tenant_id, array['admin']));
create policy source_catalog_upd on source_catalog for update to authenticated using (has_role(tenant_id, array['admin'])) with check (has_role(tenant_id, array['admin']));
revoke all on source_catalog from anon, authenticated;
grant select, update (label, description, enabled) on source_catalog to authenticated;
grant all on source_catalog to service_role;
