// Identidad de la app en un solo lugar. Para renombrar: cambiar aquí, en index.html, manifest, capacitor.config.json y brand/*.svg
export const BRAND = { name: 'Mirador', tagline: 'Tu negocio, a la vista.', by: 'Impulsor Hub' } as const;

/** Funciones listas en el código pero apagadas hasta activarlas en el servidor (WhatsApp requiere cuenta de Meta y migraciones 0002/0004). */
export const FEATURES = { whatsapp: true } as const; // requiere cuenta de WhatsApp Business (Meta); sin ella la pestaña sólo explica qué falta
