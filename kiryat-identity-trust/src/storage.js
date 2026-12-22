// Armazenamento de metadados com redundância. Cada adapter implementa put(bytes, opts) -> {uri} e get(uri) -> Buffer.
// Políticas: conteúdo endereçado por hash; publicação só é aceita com N destinos independentes (minSuccess).
import fs from 'node:fs';
import path from 'node:path';
import { err } from './core/errors.js';
import { sha256Hex } from './core/crypto.js';

export class MemoryStorage {
  constructor(name = 'memory', baseUrl = 'https://cdn.invalid') { this.name = name; this.baseUrl = baseUrl; this.blobs = new Map(); }
  async put(bytes, { ext = 'bin' } = {}) {
    const h = sha256Hex(bytes);
    const uri = `${this.baseUrl}/${this.name}/${h}.${ext}`;
    this.blobs.set(uri, Buffer.from(bytes));
    return { uri, kind: 'memory' };
  }
  async get(uri) { const b = this.blobs.get(uri); if (!b) throw err('STORAGE_NOT_FOUND', 'Objeto ausente.', 404); return b; }
  owns(uri) { return uri.startsWith(`${this.baseUrl}/${this.name}/`); }
}

/** Origem de CDN: grava arquivos imutáveis nomeados pelo SHA-256 em um diretório servido por CDN/web server. */
export class FileCdnStorage {
  constructor({ dir, baseUrl, name = 'cdn' }) { this.dir = dir; this.baseUrl = baseUrl.replace(/\/$/, ''); this.name = name; }
  async put(bytes, { ext = 'bin' } = {}) {
    const h = sha256Hex(bytes);
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, `${h}.${ext}`), bytes);
    return { uri: `${this.baseUrl}/${h}.${ext}`, kind: 'cdn' };
  }
  async get(uri) {
    const f = path.join(this.dir, path.basename(uri));
    if (!fs.existsSync(f)) throw err('STORAGE_NOT_FOUND', 'Objeto ausente.', 404);
    return fs.readFileSync(f);
  }
  owns(uri) { return uri.startsWith(this.baseUrl + '/'); }
}

/** IPFS via nó Kubo (API HTTP /api/v0/add com pin). Requer nó próprio ou serviço compatível. */
export class KuboIpfsStorage {
  constructor({ apiUrl, gatewayUrl = 'https://ipfs.io/ipfs', headers = {}, fetchFn = globalThis.fetch, name = 'ipfs' }) {
    Object.assign(this, { apiUrl: apiUrl.replace(/\/$/, ''), gatewayUrl: gatewayUrl.replace(/\/$/, ''), headers, fetchFn, name });
  }
  async put(bytes, { ext = 'bin' } = {}) {
    const form = new FormData();
    form.append('file', new Blob([bytes]), `file.${ext}`);
    const res = await this.fetchFn(`${this.apiUrl}/api/v0/add?pin=true&cid-version=1`, { method: 'POST', body: form, headers: this.headers });
    if (!res.ok) throw err('STORAGE_FAILED', `IPFS HTTP ${res.status}`, 502);
    const j = await res.json();
    if (!j.Hash) throw err('STORAGE_FAILED', 'Resposta IPFS sem CID.', 502);
    return { uri: `ipfs://${j.Hash}`, cid: j.Hash, kind: 'ipfs' };
  }
  async get(uri) {
    const cid = uri.replace('ipfs://', '');
    const res = await this.fetchFn(`${this.gatewayUrl}/${cid}`);
    if (!res.ok) throw err('STORAGE_NOT_FOUND', `Gateway HTTP ${res.status}`, 502);
    return Buffer.from(await res.arrayBuffer());
  }
  owns(uri) { return uri.startsWith('ipfs://'); }
}

/** CDN/objeto remoto com PUT autenticado (S3-compatível via URL pré-assinada ou proxy interno). */
export class HttpPutStorage {
  constructor({ putBaseUrl, publicBaseUrl, headers = {}, fetchFn = globalThis.fetch, name = 'http' }) {
    Object.assign(this, { putBaseUrl: putBaseUrl.replace(/\/$/, ''), publicBaseUrl: publicBaseUrl.replace(/\/$/, ''), headers, fetchFn, name });
  }
  async put(bytes, { ext = 'bin', contentType = 'application/octet-stream' } = {}) {
    const f = `${sha256Hex(bytes)}.${ext}`;
    const res = await this.fetchFn(`${this.putBaseUrl}/${f}`, { method: 'PUT', body: bytes, headers: { 'content-type': contentType, ...this.headers } });
    if (!res.ok) throw err('STORAGE_FAILED', `PUT HTTP ${res.status}`, 502);
    return { uri: `${this.publicBaseUrl}/${f}`, kind: 'http' };
  }
  async get(uri) {
    const res = await this.fetchFn(uri);
    if (!res.ok) throw err('STORAGE_NOT_FOUND', `GET HTTP ${res.status}`, 502);
    return Buffer.from(await res.arrayBuffer());
  }
  owns(uri) { return uri.startsWith(this.publicBaseUrl + '/'); }
}

/** Publica em vários destinos; exige minSuccess sucessos. Nunca devolve URI fictícia. */
export async function publishRedundant(storages, bytes, opts = {}, minSuccess = 2) {
  if (!storages.length) throw err('STORAGE_NOT_CONFIGURED', 'Nenhum armazenamento configurado.', 503);
  const results = await Promise.allSettled(storages.map((s) => s.put(bytes, opts)));
  const ok = []; const failed = [];
  results.forEach((r, i) => (r.status === 'fulfilled' ? ok.push({ storage: storages[i].name, ...r.value }) : failed.push({ storage: storages[i].name, error: r.reason?.message ?? String(r.reason) })));
  const needed = Math.min(minSuccess, storages.length);
  if (ok.length < needed) throw err('INSUFFICIENT_REDUNDANCY', `Publicação em ${ok.length}/${needed} destinos exigidos.`, 502, { ok, failed });
  return { sha256: sha256Hex(bytes), uris: ok.map((o) => o.uri), destinations: ok, failed, redundancy: ok.length };
}

/** Relê cada URI e compara o SHA-256 com o esperado. */
export async function verifyRedundant(storages, uris, expectedSha256) {
  const out = [];
  for (const uri of uris) {
    const s = storages.find((x) => x.owns(uri));
    if (!s) { out.push({ uri, status: 'no_adapter' }); continue; }
    try {
      const b = await s.get(uri);
      out.push({ uri, status: sha256Hex(b) === expectedSha256 ? 'ok' : 'hash_mismatch' });
    } catch (e) { out.push({ uri, status: 'unreachable', error: e.message }); }
  }
  return out;
}
