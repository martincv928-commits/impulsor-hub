import { BRAND } from './brand';

/** Símbolo de Mirador: arco de balcón (el mirador), horizonte y sol. Misma geometría que brand/logo.svg. */
export function Mark({ size = 40, arch = '#FFFFFF', sun = '#14B8A6' }: { size?: number; arch?: string; sun?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <path d="M30 104V56a30 30 0 0 1 60 0v48" fill="none" stroke={arch} strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10 82H110" stroke={sun} strokeWidth="5" strokeLinecap="round" />
      <path d="M44 82a16 16 0 0 1 32 0z" fill={sun} />
      <path d="M47 93H73M53 102H67" stroke={sun} strokeWidth="4" strokeLinecap="round" opacity=".5" />
    </svg>
  );
}

/** Icono con fondo (tile) o símbolo solo. `tone="dark"` dibuja el arco oscuro, para fondos claros. */
export default function Logo({ size = 40, tile = true, tone = 'light' }: { size?: number; tile?: boolean; tone?: 'light' | 'dark' }) {
  const arch = tone === 'dark' ? '#0B1F33' : '#FFFFFF';
  if (!tile) return <span role="img" aria-label={BRAND.name} style={{ display: 'inline-flex' }}><Mark size={size} arch={arch} /></span>;
  return (
    <span role="img" aria-label={BRAND.name} className="tile" style={{ width: size, height: size, borderRadius: size * 0.24 }}>
      <Mark size={size * 0.78} arch={arch} />
    </span>
  );
}

/** Logotipo de texto: la "i" lleva el sol como punto. */
export function Wordmark() {
  return <span className="wordmark" aria-label={BRAND.name}><span aria-hidden="true">M<span className="i">ı</span>rador</span></span>;
}
