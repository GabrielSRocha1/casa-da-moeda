// Erros tipados da plataforma. Toda falha previsível usa KiryatError com código estável.
export class KiryatError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'KiryatError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const err = (code, message, status = 400, details) => new KiryatError(code, message, status, details);

export function assert(cond, code, message, status = 400, details) {
  if (!cond) throw err(code, message, status, details);
}
