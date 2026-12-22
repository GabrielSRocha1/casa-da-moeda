// Receptor de webhook mínimo, sem dependências. KIRYAT_WEBHOOK_SECRET=whsec_… node receptor-webhook.mjs
import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const secret = process.env.KIRYAT_WEBHOOK_SECRET;
if (!secret) throw new Error('defina KIRYAT_WEBHOOK_SECRET');
const vistos = new Set();   // em produção: tabela com índice único no id do evento

http.createServer((req, res) => {
  let corpo = '';
  req.on('data', (c) => (corpo += c));
  req.on('end', () => {
    const ts = String(req.headers['x-kiryat-timestamp'] ?? ''), assinatura = String(req.headers['x-kiryat-signature'] ?? '');
    const esperado = 'v1=' + createHmac('sha256', secret).update(`${ts}.${corpo}`).digest('hex');
    const valido = Math.abs(Date.now() / 1000 - Number(ts)) <= 300 && esperado.length === assinatura.length && timingSafeEqual(Buffer.from(esperado), Buffer.from(assinatura));
    if (!valido) { res.statusCode = 400; return res.end(); }
    const id = String(req.headers['x-kiryat-event-id']);
    if (!vistos.has(id)) { vistos.add(id); const e = JSON.parse(corpo); console.log(e.type, e.data.mint, e.data.current); }
    res.statusCode = 204; res.end();   // responda rápido; trabalho pesado vai para uma fila sua
  });
}).listen(8090, () => console.log('ouvindo em :8090'));
