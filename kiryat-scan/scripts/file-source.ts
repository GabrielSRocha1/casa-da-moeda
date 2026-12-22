/**
 * Busca de arquivos externos para a sincronização de identidade (JSON de metadados e logo dos tokens).
 * Fica em scripts/ (borda de configuração): a biblioteca em src/ não conhece hosts nem faz requisições por conta própria.
 *
 * O servidor só busca arquivos em hosts que o OPERADOR listou (KIRYAT_LOGO_HOSTS). Fora da lista, nada é buscado — o
 * endereço vem de metadados que qualquer pessoa pode gravar na rede, e buscar "o que estiver lá" seria deixar terceiros
 * escolherem para onde o servidor faz requisições. Só HTTPS, porta padrão, sem redirecionamento, com limite de tamanho e tempo.
 */
import type { AssetFileSource, RemoteFile } from '../src/index.ts';

export function parseHosts(raw: string | undefined): string[] {
  const hosts = (raw ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  for (const h of hosts) if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h)) throw new Error(`KIRYAT_LOGO_HOSTS: "${h}" não é um nome de host válido (use só nomes, sem esquema, porta, caminho ou IP)`);
  return hosts;
}

export function allowlistedFiles(hosts: string[], o: { fetchFn?: typeof fetch; timeoutMs?: number } = {}): AssetFileSource {
  const allowed = new Set(hosts);
  const fetchFn = o.fetchFn ?? fetch;
  return {
    async fetch(uri: string, { maxBytes }: { maxBytes: number }): Promise<RemoteFile | null> {
      let u: URL;
      try { u = new URL(uri); } catch { return null; }
      if (u.protocol !== 'https:' || u.username || u.password || u.port || !allowed.has(u.hostname.toLowerCase())) return null;
      const res = await fetchFn(u, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(o.timeoutMs ?? 8000), headers: { accept: 'image/*, application/json' } });
      if (!res.ok || !res.body) return null;
      const declared = Number(res.headers.get('content-length') ?? '0');
      if (declared > maxBytes) { await res.body.cancel().catch(() => undefined); return null; }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel().catch(() => undefined); return null; }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let off = 0;
      for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
      return { bytes };
    },
  };
}
