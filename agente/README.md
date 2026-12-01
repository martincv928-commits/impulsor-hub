# Mirador · *Tu negocio, a la vista.*

Asistente de IA multiempresa que se conecta a **un ERP por empresa (sólo lectura)** y funciona en dos modos:

| | **Gerente** (interno) | **Cliente** (sitio web) |
|---|---|---|
| Quién | Dueño y gerentes con cuenta | Visitantes anónimos |
| Dónde | App (APK/PWA) y WhatsApp | Widget de chat en el sitio |
| Datos | ERP (ventas, cobranza, inventario, clientes) + reportes PDF/Excel | Sólo conocimiento público y, si se activa, catálogo publicado |

Especificación: [`docs/SPEC.md`](docs/SPEC.md) · Reglas de trabajo: [`CLAUDE.md`](CLAUDE.md).

## Garantías (cubiertas por pruebas)
- **Sólo lectura:** el conector Odoo tiene lista blanca de métodos; no existe forma de escribir.
- **Aislamiento:** RLS por empresa; el modo Cliente nunca recibe herramientas privadas (se decide en código, no en el prompt).
- **Cifras trazables:** salen de herramientas del ERP (Decimal, sin mezclar monedas); cada consulta queda en `tool_calls`.
- **Credenciales:** la API key del ERP y el token de WhatsApp se guardan cifrados (AES-GCM) y ningún cliente puede leerlos.

## Estructura
```
src/                       App React (login, chat, configuración)
supabase/migrations/       Esquema (0001 base, 0002/0004 WhatsApp, 0003 búsqueda de conocimiento, 0005 uso y topes, 0006 fuentes de datos)
supabase/functions/api/    Edge Function única (chat, ERP, conocimiento, WhatsApp, widget.js)
supabase/functions/_shared/ Núcleo testeable (agente, Odoo, reportes, WhatsApp…)
brand/  scripts/  resources/  Logo (SVG), generador de íconos, íconos Android
tests/                     vitest (+ PGlite para las migraciones reales)
signing/                   Llave de PRUEBAS pública (APK instalable sobre el anterior)
```

## Comandos
```bash
npm ci
npm test            # 145+ pruebas: BD/RLS, conector, modos, reportes, WhatsApp
npm run build       # tipos + build web
npm run icons       # regenera íconos PNG desde brand/*.svg (requiere playwright)
```

## Backend (Supabase `agente`, ref `lsbayfiblnylafyuxbeh`)
1. Migraciones en orden (`supabase/migrations/`).
2. Desplegar la función `api` (`supabase/functions/api` + `_shared` + `deno.json`), con `verify_jwt` desactivado: autentica por dentro.
3. Secretos de la función: `ANTHROPIC_API_KEY` (obligatorio). Opcionales: `ANTHROPIC_MODEL` (por defecto `claude-haiku-5-5`), `ERP_ENC_KEY` (32 bytes base64; si falta se deriva de la service key), y para WhatsApp `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION`.
4. En el frontend sólo van la URL y la *publishable key* (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). Nunca `service_role`.

## Entrega (APK)
Al fusionar a `master` con cambios en `agente/`, el workflow **MIRADOR APK** corre pruebas, compila y publica
`https://github.com/martincv928-commits/impulsor-hub/releases/download/agente-apk-latest/mirador.apk`
(el ID técnico `mx.impulsor.atalaya` se conserva por continuidad —los teléfonos se actualizan sin desinstalar—; la app se llama Mirador; firma de pruebas fija: cada APK se instala sobre el anterior). Los PR corren **MIRADOR CI** (pruebas + build).
Para Google Play hay que crear una llave de subida aparte (fuera del repo).

## Fuentes de datos (cada empresa elige una)
Configuración → **Datos**. Todas son de **sólo lectura** y comparten la misma lógica de sumas por moneda, antigüedad y reportes.
- **Odoo:** consulta en vivo (JSON-RPC con lista blanca de métodos de lectura).
- **API de mi sistema (REST genérica):** la empresa indica dirección base, autenticación (token, llave en encabezado o parámetro, usuario/contraseña), y por cada consulta (ventas, cuentas por cobrar/pagar, inventario, clientes, catálogo) la ruta, la paginación (página, offset, cursor o enlace siguiente) y qué campo es cada dato. Sólo `GET`, sin redirecciones, mismo servidor, límites de tamaño/páginas (5,000 registros), y un botón **Probar** que muestra cómo se leerían los primeros registros antes de guardar.
- **Archivos Excel/CSV:** se sube un `.xlsx` o `.csv` por conjunto de datos; se sugieren las columnas, se elige separador decimal y formato de fecha, y se valida **fila por fila: si una sola fila es inválida no se carga nada** y se muestra la fila y el motivo. Los datos quedan versionados (una versión activa) y toda respuesta indica que **no son en vivo** y la fecha de carga.
- Reglas comunes: importes con `Decimal`, moneda obligatoria (columna o valor fijo), nunca se adivinan valores ni se descartan filas en silencio, y el ranking de clientes se calcula por moneda.
- Código: `_shared/mapping.ts` (normalización estricta), `generic.ts`, `files.ts`, `source.ts` (fábrica por tipo). Migración `0006_sources.sql` (tabla `erp_sources`; la anterior `erp_connections` se conserva sin uso).
- Para agregar un ERP nativo: una clase que implemente `ErpConnector` y un caso en `source.ts` + el tipo en `erp_sources.type`.

**Archivos de ejemplo** (datos ficticios, validados por las pruebas) en `ejemplos/`: ventas, cuentas por cobrar e inventario. Úsalos en Configuración → Datos → Archivos para probar sin conectar un ERP.

## Fuente universal (cualquier sistema por receta)
Un solo motor (`supabase/functions/_shared/universal/`) lee **colecciones** de cualquier sistema, siempre en solo lectura: filtra, une, agrupa y suma con Decimal (las cifras las calcula el código, no el modelo) y genera reportes PDF/Excel de lo que se pida. Cada sistema se conecta con una **receta** declarativa (`recetas.ts`; validada por `validarReceta`: https, sin localhost, sin cabecera Authorization, rutas relativas, variables definidas). Incluida: **Ventrolia** (tabla `vt_datos`; la empresa da código, usuario y contraseña de un usuario de solo lectura). Mirador escanea las colecciones y campos solo (no hay que cargar tablas), oculta campos sensibles (contraseñas, tokens, llaves) y el administrador puede ocultar colecciones o corregir descripciones (también por chat). Herramientas del agente: `datos_disponibles`, `consultar_datos`, `reporte_personalizado`, `anotar_coleccion` (nunca en modo Cliente). Probado contra un Ventrolia SIMULADO; sin probar con datos reales.

## Modelo de IA y topes de uso por empresa
- Modelo por defecto: `claude-haiku-5-5` (`DEFAULT_MODEL` en `_shared/llm.ts`); se cambia sin código con el secreto `ANTHROPIC_MODEL`.
- Cada llamada al modelo se registra en `usage_events` (tokens de entrada/salida, modo, canal, modelo). Se mide en **tokens, no en dinero**: el precio lo define el proveedor.
- Topes mensuales (UTC) **por empresa y por modo**: por defecto 3 000 000 tokens para la app gerencial y 1 000 000 para el chat del sitio (así un abuso del sitio no deja sin servicio al gerente). Al llegar al tope no se llama al modelo y se avisa.
- Sólo la plataforma fija topes (tabla `tenant_limits`, accesible con `service_role`); las empresas ven su consumo en Configuración → Uso. Ejemplo para ampliar el tope de una empresa:
  `insert into tenant_limits(tenant_id, gerente_monthly_tokens) values ('<id>', 10000000) on conflict (tenant_id) do update set gerente_monthly_tokens = excluded.gerente_monthly_tokens;`
- Migración: `0005_usage.sql`. Los valores por defecto viven en la función SQL `usage_check` (única fuente).

## Chat en un sitio web
En la app: Configuración → Sitio web → autorizar dominio → copiar el `<script>` (apunta a `…/functions/v1/api/widget.js`).

## WhatsApp (apagado por defecto)
El código y las pruebas existen, pero la pestaña está oculta (`VITE_FEATURE_WHATSAPP=1` la enciende) hasta activarlo:
1. Aplicar `0002_whatsapp.sql` y `0004_whatsapp_channels.sql` (esta última borra/recrea dos restricciones: Supabase pide confirmación).
2. Crear la app de WhatsApp Cloud API en Meta; registrar el webhook `…/functions/v1/api/whatsapp`.
3. Secretos de la función: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (y confirmar `WHATSAPP_GRAPH_VERSION`).
4. Reconstruir la app con `VITE_FEATURE_WHATSAPP=1` y probar con un número real.

## Límites conocidos
- El conector Odoo sólo se ha probado con datos simulados; falta una instancia real. La API genérica se probó en vivo contra una API pública (clientes) y los archivos con CSV/XLSX reales; importes y fechas de la API genérica se validan con pruebas unitarias.
- Las direcciones que la empresa configura (API genérica, páginas del conocimiento) se validan por nombre (https, sin localhost ni IP privada); no se resuelve el DNS, así que un dominio público que apunte a una IP interna no se detecta (DNS rebinding).
- Archivos: sólo `.csv` y `.xlsx` (no `.xls`), máx. 5 MB y 20,000 filas por conjunto. Los datos de archivo no son en vivo.
- La pantalla de la API genérica no edita parámetros fijos ni encabezados extra (el servidor sí los admite); al guardar desde la pantalla se omiten.
- WhatsApp no se ha probado con Meta real. Audios no soportados.
- El dominio autorizado del widget se valida por `Origin` (un cliente que no sea navegador puede falsificarlo); por eso el modo Cliente no toca datos privados y tiene límites de uso.
- El nombre **Mirador** (de Impulsor Hub) no tiene verificación de disponibilidad comercial. Identidad y guía visual en `brand/` y `src/brand.ts`.

## Conectores fijos y agente local
- **Fijos** (receta incluida, ver `supabase/functions/_shared/universal/recetas.ts`): Odoo, Ventrolia, **SAP Business One** (Service Layer, cookie B1SESSION), **Dynamics 365 Business Central** (API v2.0, OAuth client-credentials), y **CONTPAQi** por **agente local**. Más la conexión general (API REST, archivos, SQL Server por agente).
- SAP B1 y Business Central están probados sólo contra servidores SIMULADOS. Requisitos reales: SAP necesita el Service Layer accesible por internet con certificado válido; Business Central necesita una aplicación de Microsoft Entra dada de alta en Business Central.
- **Agente local** (`agente-local/`): programa Node de sólo lectura que lee SQL Server con SELECT y envía copias a Mirador (`ingest_put`, llave `mir_…` guardada como huella). Los datos NO son en vivo. No se asume ningún esquema de CONTPAQi: las tablas llegan con sus nombres reales y el administrador/chat las describe.
- Recetas propias: `servidor_de` (servidor por cliente), `login.formulario`/`base_url`/`cookie`, `leer.filas_ruta`/`encabezados`/`hasta_vacio`.
