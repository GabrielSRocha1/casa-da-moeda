import { badRequest } from '../../shared/errors.js';

/**
 * Qualificação de formato do documento (RG/CNH) no processo manual: garante que o arquivo
 * é REALMENTE uma imagem aceita (pela assinatura/magic bytes, não só pelo mime declarado) e
 * que tem dimensões/tamanho plausíveis de um documento legível — barra imagens falsas/minúsculas.
 *
 * A verificação do CONTEÚDO (é mesmo um RG/CNH? confere com o titular?) depende de OCR/ provedor
 * automático; aqui qualifica-se a FORMATAÇÃO/estrutura do arquivo, que é o garantível off-line.
 */
export type ImageFormat = 'jpeg' | 'png';

export interface DocQualification {
  format: ImageFormat;
  width: number;
  height: number;
  bytes: number;
}

// Documento precisa ser legível: mínimos conservadores para uma foto de RG/CNH.
const MIN_DIMENSION = 300; // px (menor lado)
const MIN_BYTES = 8_000; // ~8 KB

function detectFormat(b: Buffer): ImageFormat | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  return null;
}

function pngSize(b: Buffer): { width: number; height: number } | null {
  // IHDR começa no offset 8 (tamanho 4 + 'IHDR' 4), largura/altura em 16/20.
  if (b.length < 24) return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function jpegSize(b: Buffer): { width: number; height: number } | null {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) { o++; continue; }
    const marker = b[o + 1]!;
    // SOF0–SOF15 (dimensões), exceto DHT(0xC4), JPG(0xC8), DAC(0xCC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { o += 2; continue; } // sem payload
    const len = b.readUInt16BE(o + 2);
    if (len < 2) return null;
    o += 2 + len;
  }
  return null;
}

/**
 * Valida o documento. `declaredMime` é o mime vindo do data URL. Lança badRequest se reprovado.
 */
export function qualifyDocument(declaredMime: string, buffer: Buffer): DocQualification {
  const format = detectFormat(buffer);
  if (!format) {
    throw badRequest('KYC_DOC_FORMAT', 'Formato não aceito. Envie uma foto do documento em JPG ou PNG.', [{ field: 'document', message: 'Use JPG ou PNG.' }]);
  }
  // O mime declarado precisa bater com o conteúdo real (anti-falsificação de extensão).
  const mimeFmt = /jpe?g$/i.test(declaredMime) ? 'jpeg' : /png$/i.test(declaredMime) ? 'png' : null;
  if (mimeFmt !== format) {
    throw badRequest('KYC_DOC_FORMAT', 'O arquivo não corresponde a uma imagem JPG/PNG válida.', [{ field: 'document', message: 'Arquivo inválido.' }]);
  }
  if (buffer.length < MIN_BYTES) {
    throw badRequest('KYC_DOC_TOO_SMALL', 'A foto do documento está pequena/ilegível demais. Envie uma imagem nítida do RG ou CNH.', [{ field: 'document', message: 'Imagem muito pequena.' }]);
  }
  const size = format === 'png' ? pngSize(buffer) : jpegSize(buffer);
  if (!size || size.width < MIN_DIMENSION || size.height < MIN_DIMENSION) {
    throw badRequest('KYC_DOC_LOW_RES', `A imagem precisa ter pelo menos ${MIN_DIMENSION}px de cada lado. Aproxime e capture o documento inteiro.`, [{ field: 'document', message: 'Resolução muito baixa.' }]);
  }
  return { format, width: size.width, height: size.height, bytes: buffer.length };
}
