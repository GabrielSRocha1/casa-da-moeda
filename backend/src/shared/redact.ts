/**
 * Remove credenciais de uma URL de RPC antes de expô-la em endpoint público.
 * Provedores (Helius, QuickNode…) carregam a chave na query string ou no caminho;
 * devolvemos só protocolo + host, que basta para identificar a rede/provedor.
 */
export function redactRpcUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '[rpc]';
  }
}
