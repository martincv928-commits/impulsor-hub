# Agente local de Mirador (CONTPAQi y otros sistemas con SQL Server)

Mirador no puede entrar a la computadora de tu oficina. Este programa pequeño corre **en tu computadora o servidor**, lee tu base de SQL Server **sólo con SELECT** y manda una copia a Mirador por internet. No escribe nada en tu base.

Los datos en Mirador **no son en vivo**: reflejan la última vez que corrió el agente (se programa, p. ej., cada noche o cada hora).

## Antes de empezar (lo hace quien administre tu SQL Server)
1. Crea un usuario de SQL **de sólo lectura** (rol `db_datareader`) sobre la base de tu sistema (en CONTPAQi Comercial, la base de la empresa). No uses `sa`.
2. Instala Node.js 18 o más nuevo (nodejs.org).
3. En una carpeta: copia `mirador-agente.mjs`, `lib.mjs` y `config.ejemplo.json` (renómbralo a `config.json`), y corre `npm install mssql`.
4. Llena `config.json` con la dirección y la **llave** que te dio Mirador (Configuración → Datos) y los datos de SQL.
5. Prueba: `node mirador-agente.mjs`. Debe listar las tablas enviadas.
6. Prográmalo con el Programador de tareas de Windows (por ejemplo cada noche).

## Qué envía y qué no
- Envía todas las tablas con datos (hasta 20,000 filas cada una; las más grandes llegan parciales y Mirador lo avisa).
- **Nunca** envía columnas cuyo nombre sugiera contraseñas, llaves, tokens, FIEL/CSD, PIN, hash, etc., ni columnas binarias.
- Los nombres de tablas y columnas son los de tu sistema; Mirador no los conoce de antemano. Puedes decirle en el chat qué es cada tabla ("admDocumentos son los documentos de venta") y el administrador puede ocultar las que no quiera.
- Para limitar lo que se envía usa `incluir` o `excluir` en `config.json` (nombres de tabla).
