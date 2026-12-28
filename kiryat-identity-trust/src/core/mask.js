// Máscara de carteiras do emissor nas respostas PÚBLICAS (decisão do responsável, 2026-12-28).
// O público vê no máximo 6 caracteres do MEIO do endereço; o começo e o fim ficam ocultos. O endereço completo continua
// no armazenamento, no painel administrativo e nas rotas de serviço autenticadas, que precisam dele para conferir assinaturas.

/** "ERAo8v…epfncs" → "***8W8UVz***". Endereço curto demais para sobrar algo oculto vira só "***". */
export function maskAddress(address) {
  if (typeof address !== 'string' || address.length < 14) return '***';
  const mid = Math.floor(address.length / 2);
  return '***' + address.slice(mid - 3, mid + 3) + '***';
}

// Documentos assinados não são alterados na saída: mudar um caractere invalidaria a assinatura que o público confere.
const SIGNED_KEYS = new Set(['manifest', 'manifests']);

/**
 * Cópia de `value` com toda ocorrência de um endereço de `addresses` trocada pela máscara. Não altera o original
 * (as rotas devolvem objetos do armazenamento).
 */
export function maskWallets(value, addresses) {
  const list = [...addresses].filter((a) => typeof a === 'string' && a.length >= 14);
  if (!list.length) return value;
  const text = (s) => { let out = s; for (const a of list) if (out.includes(a)) out = out.split(a).join(maskAddress(a)); return out; };
  const walk = (v) => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = SIGNED_KEYS.has(k) ? x : walk(x); return o; }
    return v;
  };
  return walk(value);
}
