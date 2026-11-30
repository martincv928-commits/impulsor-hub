// Recetas incluidas. Ventrolia (antes Ventor): sus datos viven en la tabla vt_datos (documentos por empresa y colección).
// La URL y la llave son PÚBLICAS: son las que ya lleva la propia app de Ventrolia en el navegador (llave publicable, no secreta).
import type { Receta } from './profile.ts';

export const VENTROLIA: Receta = {
  id: 'ventrolia', nombre: 'Ventrolia',
  base_url: 'https://rhdsbymoxllfegderalu.supabase.co',
  encabezados: { apikey: 'sb_publishable_p0-ZWH8XPPyC_KSTOzG9vw_OENVq8o-' },
  credenciales: [
    { clave: 'codigo', etiqueta: 'Código de empresa' },
    { clave: 'usuario', etiqueta: 'Usuario (recomendado: uno solo para Mirador, con el rol más bajo y sin verificación en dos pasos)' },
    { clave: 'password', etiqueta: 'Contraseña', secreto: true },
  ],
  login: { ruta: '/auth/v1/token', query: { grant_type: 'password' }, cuerpo: { email: '{{usuario|trim|lower|raw}}__{{codigo|trim|lower|raw}}@ventor.app', password: '{{password|raw}}' }, token_ruta: 'access_token' },
  contexto: [{ ruta: '/rest/v1/vt_empresas?select=id&codigo=eq.{{codigo|trim|lower}}', guardar: { empresa_id: '[0].id' } }],
  colecciones: ['actas_relevo', 'activos', 'almacenes', 'apartados', 'automatizaciones', 'banco_movs', 'bitacora', 'campanas', 'cartas_porte', 'categorias', 'cfdis_sat', 'checadas', 'citas', 'clientes', 'comandas', 'comisiones_pagos', 'compras', 'consignaciones', 'conta_cuentas', 'conta_polizas', 'conteos', 'cortes_hist', 'cotizaciones', 'crm', 'cuentas_abiertas', 'empleados', 'encuestas_resp', 'facturas_prov', 'gastos', 'inspecciones', 'lealtad', 'listas_precio', 'mfg_calidad', 'mfg_centros', 'mfg_mant', 'mfg_plm', 'mfg_subc', 'movimientos', 'nominas', 'operaciones', 'paquetes', 'pedidos', 'picking', 'presupuestos', 'produccion', 'productos', 'promos', 'proveedores', 'proyectos', 'publicaciones', 'puntos_venta', 'recetas', 'recurrentes', 'reembolsos', 'rentas', 'requisiciones', 'reservas', 'rh', 'rutas', 'servicios', 'tarjetas', 'tickets', 'ubicaciones', 'unidades', 'ventas_hist', 'ventas_mayoreo'],
  etiquetas: { ventas_hist: 'ventas (historial)', ventas_mayoreo: 'ventas de mayoreo', cfdis_sat: 'facturas CFDI (SAT)', facturas_prov: 'facturas de proveedores', conta_cuentas: 'cuentas contables', conta_polizas: 'pólizas contables', banco_movs: 'movimientos de banco', mfg_calidad: 'producción: calidad', mfg_centros: 'producción: centros de trabajo', mfg_mant: 'producción: mantenimiento', mfg_plm: 'producción: versiones', mfg_subc: 'producción: subcontratación', cortes_hist: 'cortes de caja', puntos_venta: 'puntos de venta' },
  leer: { ruta: '/rest/v1/vt_datos?select=id,datos&empresa_id=eq.{{empresa_id}}&coleccion=eq.{{coleccion}}&eliminado=eq.false&order=id.asc&limit={{limite}}&offset={{desplazamiento}}', doc_ruta: 'datos', id_ruta: 'id', tamano_pagina: 500, max_filas: 10000, muestra: 25 },
};
export const RECETAS: Record<string, Receta> = { ventrolia: VENTROLIA };
