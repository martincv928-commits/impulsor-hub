#!/usr/bin/env node
// Agente local de Mirador (Impulsor Hub). SÓLO LECTURA: se conecta a TU SQL Server, lee tablas con SELECT y envía copias a Mirador por internet (https).
// Mirador nunca se conecta a tu computadora. Usa un usuario de SQL con permiso de sólo lectura (db_datareader). Requiere Node 18+ y `npm install mssql`.
// Uso:  node mirador-agente.mjs [config.json]
import { readFileSync } from 'node:fs';
import { columnasUtiles, fila, lotes, nombreColeccion, selectDe, validarConfig } from './lib.mjs';

const cfgPath = process.argv[2] ?? new URL('./config.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let cfg; try { cfg = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch (e) { console.error('No pude leer', cfgPath, '-', e.message); process.exit(1); }
const errores = validarConfig(cfg); if (errores.length) { console.error('Revisa config.json:\n - ' + errores.join('\n - ')); process.exit(1); }
const MAX = Math.min(Number(cfg.max_filas) || 20000, 20000), LOTE = 500;
const excluir = new Set((cfg.excluir ?? []).map((x) => String(x).toLowerCase())); const incluir = cfg.incluir?.length ? new Set(cfg.incluir.map((x) => String(x).toLowerCase())) : null;

async function enviar(cuerpo) {
  for (let i = 1; i <= 3; i++) {
    try {
      const r = await fetch(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'ingest_put', token: cfg.token, ...cuerpo }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      if (r.status >= 400 && r.status < 500) throw new Error(j.error ?? `Mirador respondió ${r.status}`); // no se reintenta: el problema es de datos o de llave
    } catch (e) { if (i === 3 || /llave|token|Mirador respondió/.test(e.message)) throw e; }
    await new Promise((ok) => setTimeout(ok, 1500 * i));
  }
}

const sql = (await import('mssql')).default;
const pool = await sql.connect({ server: cfg.sql.server, port: cfg.sql.port, database: cfg.sql.database, user: cfg.sql.user, password: cfg.sql.password, options: { encrypt: cfg.sql.encrypt ?? false, trustServerCertificate: true, readOnlyIntent: true }, requestTimeout: 120000 });
const tablas = (await pool.request().query("SELECT TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_SCHEMA, TABLE_NAME")).recordset;
let enviadas = 0, vacias = 0, fallidas = 0, filasTotal = 0;
for (const t of tablas) {
  const col = nombreColeccion(t.TABLE_SCHEMA, t.TABLE_NAME); const clave = col.toLowerCase();
  if (excluir.has(clave) || (incluir && !incluir.has(clave))) continue;
  try {
    const cols = (await pool.request().input('e', t.TABLE_SCHEMA).input('t', t.TABLE_NAME).query('SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @e AND TABLE_NAME = @t ORDER BY ORDINAL_POSITION')).recordset;
    const usar = columnasUtiles(cols); if (!usar.length) continue;
    const reg = (await pool.request().query(selectDe(t.TABLE_SCHEMA, t.TABLE_NAME, usar, MAX + 1))).recordset;
    if (!reg.length) { vacias++; continue; }
    const truncado = reg.length > MAX; const filas = reg.slice(0, MAX).map((r) => fila(r, usar));
    const partes = lotes(filas, LOTE);
    for (let p = 0; p < partes.length; p++) await enviar({ coleccion: col, parte: p, ultima: p === partes.length - 1, truncado, filas: partes[p] });
    enviadas++; filasTotal += filas.length; console.log(`✔ ${col}: ${filas.length} filas${truncado ? ' (parcial)' : ''}`);
  } catch (e) { fallidas++; console.error(`✖ ${col}: ${e.message}`); if (/llave|token/i.test(e.message)) break; }
}
await pool.close();
console.log(`\nListo: ${enviadas} tablas enviadas (${filasTotal} filas), ${vacias} vacías, ${fallidas} con error.`);
process.exit(fallidas && !enviadas ? 1 : 0);
