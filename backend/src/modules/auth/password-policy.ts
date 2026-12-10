import { badRequest } from '../../shared/errors.js';

/**
 * Política de senha (registro e redefinição):
 * - mínimo 8 / máximo 200 caracteres (validados no zod das rotas; scrypt usa a
 *   senha INTEIRA — não há truncamento silencioso, ao contrário do bcrypt);
 * - frases-senha e gerenciadores são bem-vindos: NÃO exigimos categorias de caracteres;
 * - bloqueia senhas comuns (lista embutida PT/EN) e senha derivada do próprio e-mail.
 *
 * Checagem contra vazamentos (HIBP k-anonymity) é uma decisão pendente do responsável
 * (chamada externa no caminho crítico) — ver docs/security/admin-auth-review.md §3.
 */

// Top de senhas comuns (PT-BR + global). Comparação em minúsculas, dígitos finais ignorados
// (cobre "senha123", "brasil2024" etc.). Lista curta de propósito: pega o grosso sem falso positivo.
const COMMON = new Set([
  'password', 'password1', 'senha', 'senha123', 'mudar123', 'minhasenha', 'souadmin',
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000', '12341234',
  'qwertyui', 'qwerty123', 'asdfghjk', 'abcdefgh', 'abc12345', 'a1b2c3d4', '1q2w3e4r',
  'iloveyou', 'welcome1', 'sunshine', 'football', 'baseball', 'dragon123', 'monkey123',
  'letmein1', 'trustno1', 'admin123', 'administrador', 'administrator', 'root1234',
  'brasil', 'brasil123', 'flamengo', 'corinthians', 'palmeiras', 'saopaulo', 'vasco123',
  'amorzinho', 'felicidade', 'segredo1', 'teamo123', 'jesuscristo', 'deusefiel',
]);

function normalized(password: string): string {
  return password.toLowerCase().replace(/[\s]/g, '');
}

/** Lança badRequest('WEAK_PASSWORD') quando a senha é comum ou derivada do e-mail. */
export function assertPasswordAcceptable(password: string, email?: string): void {
  const norm = normalized(password);
  const stripped = norm.replace(/[\d!@#$%^&*._-]+$/, ''); // "senha123!" → "senha"

  if (COMMON.has(norm) || (stripped.length >= 4 && COMMON.has(stripped))) {
    throw badRequest('WEAK_PASSWORD', 'Esta senha é muito comum. Use uma frase-senha longa ou um gerenciador de senhas.', [
      { field: 'password', message: 'Senha muito comum.' },
    ]);
  }

  if (email) {
    const local = email.toLowerCase().split('@')[0] ?? '';
    if (local.length >= 4 && (norm.includes(local) || stripped === local)) {
      throw badRequest('WEAK_PASSWORD', 'A senha não pode ser derivada do seu e-mail.', [
        { field: 'password', message: 'Senha derivada do e-mail.' },
      ]);
    }
  }
}
