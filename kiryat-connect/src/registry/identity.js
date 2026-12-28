// O que o Kiryat Ident diz sobre um token. Só consulta a API PÚBLICA do Ident (GET); não tem credencial de escrita.
// Três resultados possíveis, nunca confundidos: registrado (com o status que o Ident deu), não registrado, ou
// Ident indisponível. Indisponível NÃO vira "não verificado": mantém o último dado conhecido, marcado como antigo.

/** @param {{ baseUrl: string, network?: string, timeoutMs?: number, fetch?: typeof fetch, clock?: () => Date }} o */
export function createIdentClient(o) {
  const base = new URL(o.baseUrl);
  const local = base.hostname === '127.0.0.1' || base.hostname === 'localhost';
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) throw new Error('KIRYAT_CONNECT_IDENT_URL deve usar https (http só para 127.0.0.1/localhost)');
  if (base.username || base.password) throw new Error('KIRYAT_CONNECT_IDENT_URL não pode conter credenciais');
  const root = base.origin, network = o.network ?? 'solana', doFetch = o.fetch ?? fetch;
  const now = () => (o.clock ? o.clock() : new Date()).toISOString();

  return {
    publicUrl: (mint) => `${root}/api/v1/tokens/${network}/${mint}`,
    /** @returns {Promise<{state:'registered'|'not_registered'|'unavailable', checkedAt:string, [k:string]:unknown}>} */
    async lookup(mint) {
      const checkedAt = now();
      try {
        const res = await doFetch(`${root}/api/v1/tokens/${network}/${mint}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(o.timeoutMs ?? 8_000) });
        if (res.status === 404) return { state: 'not_registered', checkedAt };
        if (!res.ok) return { state: 'unavailable', checkedAt, reason: 'IDENT_HTTP_' + res.status };
        const t = await res.json();
        if (!t || t.address !== mint) return { state: 'unavailable', checkedAt, reason: 'IDENT_UNEXPECTED_RESPONSE' };
        const str = (v) => (typeof v === 'string' && v.length <= 2048 ? v : null);
        return {
          state: 'registered', checkedAt, status: str(t.status), tokenId: str(t.tokenId), issuerId: str(t.issuerId),
          name: str(t.name), symbol: str(t.symbol), logo: /^https:\/\//.test(t.logo ?? '') ? str(t.logo) : null, website: /^https:\/\//.test(t.website ?? '') ? str(t.website) : null,
        };
      } catch { return { state: 'unavailable', checkedAt, reason: 'IDENT_UNREACHABLE' }; }
    },
  };
}

/** Junta a resposta nova com a anterior: se o Ident está fora, fica o último dado conhecido, marcado como antigo. */
export function mergeIdentity(previous, current) {
  if (current.state !== 'unavailable') return { ...current, stale: false };
  if (previous && previous.state !== 'unavailable') return { ...previous, stale: true, lastAttemptAt: current.checkedAt, lastAttemptReason: current.reason };
  return { ...current, stale: false };
}

/** Status público de verificação de um token do registro. */
export function verificationOf(token) {
  const i = token.identity;
  if (!i || i.state === 'unavailable') return 'unavailable';
  return i.state === 'registered' && i.status === 'verified' ? 'verified' : 'unverified';
}
