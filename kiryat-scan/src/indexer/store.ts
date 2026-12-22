import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { ChainIntelError } from '../model/errors.ts';
import type { Batch, IndexStore, ScanOptions } from './types.ts';

/** Núcleo em memória (coleções ordenadas por chave). `apply` é síncrono e sem falha: a atomicidade vem de aplicar só depois da gravação durável. */
class Core {
  readonly cols = new Map<string, Map<string, unknown>>();
  private readonly sorted = new Map<string, string[] | null>();
  apply(b: Batch): void {
    for (const d of b.dels) {
      const m = this.cols.get(d.c);
      if (m?.delete(d.k)) this.sorted.set(d.c, null);
    }
    for (const p of b.puts) {
      let m = this.cols.get(p.c);
      if (!m) this.cols.set(p.c, (m = new Map()));
      if (!m.has(p.k)) this.sorted.set(p.c, null);
      m.set(p.k, structuredClone(p.v));
    }
  }
  keys(c: string): string[] {
    let s = this.sorted.get(c);
    if (!s) {
      s = [...(this.cols.get(c)?.keys() ?? [])].sort();
      this.sorted.set(c, s);
    }
    return s;
  }
  get<T>(c: string, k: string): T | undefined {
    const v = this.cols.get(c)?.get(k);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  scan<T>(c: string, o: ScanOptions = {}): [string, T][] {
    const ks = this.keys(c);
    const lo = o.prefix !== undefined ? o.prefix : o.from;
    const lb = (t: string): number => {
      let a = 0, b = ks.length;
      while (a < b) { const m = (a + b) >> 1; if (ks[m]! < t) a = m + 1; else b = m; }
      return a;
    };
    const start = lo !== undefined ? lb(lo) : 0;
    let end = ks.length;
    if (o.prefix !== undefined) end = lb(o.prefix + '￿');
    else if (o.to !== undefined) end = lb(o.to);
    const out: [string, T][] = [];
    const m = this.cols.get(c);
    if (!m) return out;
    const lim = o.limit ?? Infinity;
    if (o.reverse) for (let i = end - 1; i >= start && out.length < lim; i--) out.push([ks[i]!, structuredClone(m.get(ks[i]!)) as T]);
    else for (let i = start; i < end && out.length < lim; i++) out.push([ks[i]!, structuredClone(m.get(ks[i]!)) as T]);
    return out;
  }
  count(c: string): number {
    return this.cols.get(c)?.size ?? 0;
  }
  dump(): Record<string, [string, unknown][]> {
    return Object.fromEntries([...this.cols].map(([c, m]) => [c, [...m]]));
  }
  load(d: Record<string, [string, unknown][]>): void {
    for (const [c, rows] of Object.entries(d)) this.cols.set(c, new Map(rows));
    this.sorted.clear();
  }
}

export class MemoryIndexStore implements IndexStore {
  private readonly core = new Core();
  /** Gancho de teste: se definido, a próxima gravação falha antes de aplicar nada. */
  failNext: Error | null = null;
  async commit(b: Batch): Promise<void> {
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
    this.core.apply(b);
  }
  get<T>(c: string, k: string): T | undefined { return this.core.get<T>(c, k); }
  scan<T>(c: string, o?: ScanOptions): [string, T][] { return this.core.scan<T>(c, o); }
  count(c: string): number { return this.core.count(c); }
  async close(): Promise<void> {}
}

const crc = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 12);
export interface FileStoreInfo { seq: number; journalBytes: number; recoveredTornTailBytes: number; snapshotSeq: number }

/**
 * Armazenamento durável de nó único: journal append-only (uma linha = um lote atômico, com checksum) + snapshot.
 * Linha incompleta/corrompida no FIM do journal (queda no meio da gravação) é descartada e o arquivo é truncado ao último lote válido;
 * corrupção NO MEIO do journal é tratada como erro (não se "pula" dado em silêncio).
 * Para volumes de produção, implemente `IndexStore` sobre PostgreSQL: o motor não muda.
 */
export class FileIndexStore implements IndexStore {
  private readonly core = new Core();
  private readonly dir: string;
  private fd: number;
  private seq = 0;
  private snapshotSeq = 0;
  private bytes = 0;
  recoveredTornTailBytes = 0;
  /** Gancho de teste: grava só os primeiros N bytes da próxima linha e lança (simula queda de energia). */
  tearNextWriteAt: number | null = null;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const snap = join(dir, 'snapshot.json');
    if (existsSync(snap)) {
      const j = JSON.parse(readFileSync(snap, 'utf8')) as { seq: number; crc: string; data: Record<string, [string, unknown][]> };
      if (crc(JSON.stringify(j.data)) !== j.crc) throw new ChainIntelError('data_inconsistent', 'index snapshot is corrupted (checksum mismatch); restore from backup or rebuild from the chain');
      this.core.load(j.data);
      this.seq = this.snapshotSeq = j.seq;
    }
    const jp = join(dir, 'journal.jsonl');
    if (existsSync(jp)) {
      const raw = readFileSync(jp);
      let off = 0;
      const text = raw.toString('utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line === '') continue;
        let rec: { seq: number; crc: string; b: string } | null = null;
        try { rec = JSON.parse(line); } catch { rec = null; }
        const ok = rec !== null && typeof rec.b === 'string' && crc(rec.b) === rec.crc && typeof rec.seq === 'number';
        if (!ok) {
          const isTail = lines.slice(i + 1).every((x) => x === '');
          if (!isTail) throw new ChainIntelError('data_inconsistent', `index journal is corrupted in the middle (line ${i + 1}); refusing to skip data`);
          this.recoveredTornTailBytes = Buffer.byteLength(lines.slice(i).join('\n'));
          truncateSync(jp, off);
          break;
        }
        if (rec!.seq > this.seq) {
          if (rec!.seq !== this.seq + 1) throw new ChainIntelError('data_inconsistent', `index journal has a gap (expected seq ${this.seq + 1}, found ${rec!.seq})`);
          this.core.apply(JSON.parse(rec!.b) as Batch);
          this.seq = rec!.seq;
        }
        off += Buffer.byteLength(line) + 1;
      }
    }
    this.fd = openSync(jp, 'a', 0o600);
    this.bytes = statSync(jp).size;
  }
  info(): FileStoreInfo {
    return { seq: this.seq, journalBytes: this.bytes, recoveredTornTailBytes: this.recoveredTornTailBytes, snapshotSeq: this.snapshotSeq };
  }
  async commit(b: Batch): Promise<void> {
    if (b.puts.length === 0 && b.dels.length === 0) return;
    const body = JSON.stringify(b);
    const line = JSON.stringify({ seq: this.seq + 1, crc: crc(body), b: body }) + '\n';
    const buf = Buffer.from(line);
    if (this.tearNextWriteAt !== null) {
      const n = this.tearNextWriteAt;
      this.tearNextWriteAt = null;
      writeSync(this.fd, buf.subarray(0, n));
      fsyncSync(this.fd);
      throw new ChainIntelError('upstream_error', 'simulated crash while writing the journal');
    }
    writeSync(this.fd, buf);
    fsyncSync(this.fd); // durável antes de aplicar em memória
    this.seq++;
    this.bytes += buf.length;
    this.core.apply(b);
  }
  /** Compacta: grava o snapshot (atômico) e zera o journal. Seguro contra queda em qualquer ponto. */
  compact(): void {
    const data = this.core.dump();
    const body = JSON.stringify({ seq: this.seq, crc: crc(JSON.stringify(data)), data });
    const tmp = join(this.dir, 'snapshot.json.tmp');
    writeFileSync(tmp, body, { mode: 0o600 });
    const fd = openSync(tmp, 'r+'); // 'r+': no Windows, fsync em descritor somente-leitura falha com EPERM
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, join(this.dir, 'snapshot.json'));
    this.snapshotSeq = this.seq;
    closeSync(this.fd);
    const jp = join(this.dir, 'journal.jsonl');
    writeFileSync(jp, '', { mode: 0o600 });
    this.fd = openSync(jp, 'a', 0o600);
    this.bytes = 0;
  }
  get<T>(c: string, k: string): T | undefined { return this.core.get<T>(c, k); }
  scan<T>(c: string, o?: ScanOptions): [string, T][] { return this.core.scan<T>(c, o); }
  count(c: string): number { return this.core.count(c); }
  async close(): Promise<void> {
    try { closeSync(this.fd); } catch { /* já fechado */ }
  }
}
