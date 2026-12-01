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
  // Igual que la app de Ventrolia: la empresa del usuario se obtiene con vt_mi_contexto (función de lectura), no buscando por código.
  contexto: [{ ruta: '/rest/v1/rpc/vt_mi_contexto', metodo: 'POST', guardar: { empresa_id: 'empresa.id' } }],
  colecciones: ['actas_relevo', 'activos', 'almacenes', 'apartados', 'automatizaciones', 'banco_movs', 'bitacora', 'campanas', 'cartas_porte', 'categorias', 'cfdis_sat', 'checadas', 'citas', 'clientes', 'comandas', 'comisiones_pagos', 'compras', 'consignaciones', 'conta_cuentas', 'conta_polizas', 'conteos', 'cortes_hist', 'cotizaciones', 'crm', 'cuentas_abiertas', 'empleados', 'encuestas_resp', 'facturas_prov', 'gastos', 'inspecciones', 'lealtad', 'listas_precio', 'mfg_calidad', 'mfg_centros', 'mfg_mant', 'mfg_plm', 'mfg_subc', 'movimientos', 'nominas', 'operaciones', 'paquetes', 'pedidos', 'picking', 'presupuestos', 'produccion', 'productos', 'promos', 'proveedores', 'proyectos', 'publicaciones', 'puntos_venta', 'recetas', 'recurrentes', 'reembolsos', 'rentas', 'requisiciones', 'reservas', 'rh', 'rutas', 'servicios', 'tarjetas', 'tickets', 'ubicaciones', 'unidades', 'ventas_hist', 'ventas_mayoreo'],
  etiquetas: { ventas_hist: 'ventas (historial)', ventas_mayoreo: 'ventas de mayoreo', cfdis_sat: 'facturas CFDI (SAT)', facturas_prov: 'facturas de proveedores', conta_cuentas: 'cuentas contables', conta_polizas: 'pólizas contables', banco_movs: 'movimientos de banco', mfg_calidad: 'producción: calidad', mfg_centros: 'producción: centros de trabajo', mfg_mant: 'producción: mantenimiento', mfg_plm: 'producción: versiones', mfg_subc: 'producción: subcontratación', cortes_hist: 'cortes de caja', puntos_venta: 'puntos de venta' },
  leer: { ruta: '/rest/v1/vt_datos?select=id,datos&empresa_id=eq.{{empresa_id}}&coleccion=eq.{{coleccion}}&eliminado=eq.false&order=id.asc&limit={{limite}}&offset={{desplazamiento}}', doc_ruta: 'datos', id_ruta: 'id', tamano_pagina: 500, max_filas: 10000, muestra: 25 },
};

// SAP Business One vía Service Layer (API oficial de SAP, OData). Cada cliente tiene su propio servidor (https://servidor:50000 por omisión).
// Se inicia sesión con CompanyDB/usuario/contraseña y la sesión viaja como cookie B1SESSION. Los nombres de entidad son los del Service Layer;
// los que una instalación no tenga se omiten solos al revisar.
export const SAP_B1: Receta = {
  id: 'sap_b1', nombre: 'SAP Business One',
  servidor_de: 'servidor',
  credenciales: [
    { clave: 'servidor', etiqueta: 'Dirección del Service Layer', ayuda: 'Ejemplo: https://sap.miempresa.com:50000 (debe ser accesible desde internet y con certificado válido).' },
    { clave: 'base', etiqueta: 'Base de datos de la empresa (CompanyDB)' },
    { clave: 'usuario', etiqueta: 'Usuario', ayuda: 'Recomendado: un usuario sólo para Mirador con permisos de lectura.' },
    { clave: 'password', etiqueta: 'Contraseña', secreto: true },
  ],
  login: { ruta: '/b1s/v1/Login', cuerpo: { CompanyDB: '{{base|trim|raw}}', UserName: '{{usuario|trim|raw}}', Password: '{{password|raw}}' }, token_ruta: 'SessionId', cookie: 'B1SESSION' },
  colecciones: ['Orders', 'Invoices', 'CreditNotes', 'DeliveryNotes', 'Quotations', 'Returns', 'DownPayments', 'PurchaseOrders', 'PurchaseInvoices', 'PurchaseCreditNotes', 'PurchaseDeliveryNotes', 'PurchaseQuotations', 'BusinessPartners', 'Items', 'ItemGroups', 'Warehouses', 'PriceLists', 'ChartOfAccounts', 'JournalEntries', 'IncomingPayments', 'VendorPayments', 'Deposits', 'StockTransfers', 'InventoryGenEntries', 'InventoryGenExits', 'ProductionOrders', 'SalesPersons', 'Employees', 'Currencies', 'PaymentTermsTypes', 'Projects'],
  etiquetas: { Orders: 'pedidos de venta', Invoices: 'facturas de venta', CreditNotes: 'notas de crédito de venta', DeliveryNotes: 'entregas', Quotations: 'cotizaciones', Returns: 'devoluciones', DownPayments: 'anticipos de clientes', PurchaseOrders: 'pedidos de compra', PurchaseInvoices: 'facturas de compra', PurchaseCreditNotes: 'notas de crédito de compra', PurchaseDeliveryNotes: 'entradas de mercancía', PurchaseQuotations: 'cotizaciones de compra', BusinessPartners: 'clientes y proveedores', Items: 'artículos', ItemGroups: 'grupos de artículos', Warehouses: 'almacenes', PriceLists: 'listas de precios', ChartOfAccounts: 'cuentas contables', JournalEntries: 'pólizas contables', IncomingPayments: 'cobros', VendorPayments: 'pagos a proveedores', Deposits: 'depósitos', StockTransfers: 'traspasos', InventoryGenEntries: 'entradas de inventario', InventoryGenExits: 'salidas de inventario', ProductionOrders: 'órdenes de producción', SalesPersons: 'vendedores', Employees: 'empleados', Currencies: 'monedas', PaymentTermsTypes: 'condiciones de pago', Projects: 'proyectos' },
  leer: { ruta: '/b1s/v1/{{coleccion}}?$top={{limite}}&$skip={{desplazamiento}}', filas_ruta: 'value', encabezados: { Prefer: 'odata.maxpagesize=500' }, hasta_vacio: true, tamano_pagina: 500, max_filas: 10000, muestra: 25 },
};

// Microsoft Dynamics 365 Business Central (API v2.0 oficial). Acceso por aplicación registrada en Microsoft Entra (client credentials).
// Documentos con renglones (DocumentLines) no se aplanan: se consultan los encabezados.
export const BUSINESS_CENTRAL: Receta = {
  id: 'business_central', nombre: 'Dynamics 365 Business Central',
  base_url: 'https://api.businesscentral.dynamics.com',
  credenciales: [
    { clave: 'tenant', etiqueta: 'Id del tenant de Microsoft (directorio)', ayuda: 'Lo ves en Microsoft Entra → Información general.' },
    { clave: 'cliente', etiqueta: 'Id de la aplicación (cliente)', ayuda: 'La aplicación debe estar registrada en Entra y dada de alta en Business Central (Aplicaciones de Microsoft Entra) con permisos de sólo lectura.' },
    { clave: 'secreto', etiqueta: 'Secreto de la aplicación', secreto: true },
    { clave: 'entorno', etiqueta: 'Nombre del entorno', ayuda: 'Normalmente Production.' },
    { clave: 'empresa', etiqueta: 'Nombre de la empresa en Business Central' },
  ],
  login: { base_url: 'https://login.microsoftonline.com', ruta: '/{{tenant}}/oauth2/v2.0/token', formulario: true, cuerpo: { grant_type: 'client_credentials', client_id: '{{cliente|trim|raw}}', client_secret: '{{secreto|raw}}', scope: 'https://api.businesscentral.dynamics.com/.default' }, token_ruta: 'access_token' },
  contexto: [{ ruta: '/v2.0/{{tenant}}/{{entorno}}/api/v2.0/companies?$filter=name%20eq%20%27{{empresa}}%27', guardar: { empresa_id: 'value[0].id' } }],
  colecciones: ['customers', 'vendors', 'items', 'itemCategories', 'salesInvoices', 'salesOrders', 'salesQuotes', 'salesCreditMemos', 'purchaseInvoices', 'purchaseOrders', 'purchaseCreditMemos', 'accounts', 'generalLedgerEntries', 'agedAccountsReceivable', 'agedAccountsPayable', 'customerPaymentJournals', 'bankAccounts', 'currencies', 'paymentTerms', 'employees', 'locations', 'dimensions', 'companyInformation'],
  etiquetas: { customers: 'clientes', vendors: 'proveedores', items: 'artículos', itemCategories: 'categorías de artículos', salesInvoices: 'facturas de venta', salesOrders: 'pedidos de venta', salesQuotes: 'cotizaciones', salesCreditMemos: 'notas de crédito de venta', purchaseInvoices: 'facturas de compra', purchaseOrders: 'pedidos de compra', purchaseCreditMemos: 'notas de crédito de compra', accounts: 'cuentas contables', generalLedgerEntries: 'movimientos contables', agedAccountsReceivable: 'antigüedad de cuentas por cobrar', agedAccountsPayable: 'antigüedad de cuentas por pagar', customerPaymentJournals: 'diarios de cobros', bankAccounts: 'cuentas bancarias', currencies: 'monedas', paymentTerms: 'condiciones de pago', employees: 'empleados', locations: 'ubicaciones', dimensions: 'dimensiones', companyInformation: 'datos de la empresa' },
  leer: { ruta: '/v2.0/{{tenant}}/{{entorno}}/api/v2.0/companies({{empresa_id}})/{{coleccion}}?$top={{limite}}&$skip={{desplazamiento}}', filas_ruta: 'value', hasta_vacio: true, tamano_pagina: 500, max_filas: 10000, muestra: 25 },
};
export const RECETAS: Record<string, Receta> = { ventrolia: VENTROLIA, sap_b1: SAP_B1, business_central: BUSINESS_CENTRAL };
