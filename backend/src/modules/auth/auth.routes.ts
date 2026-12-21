import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { asyncHandler, created, ok } from '../../shared/http.js';
import { badRequest, conflict, unauthorized } from '../../shared/errors.js';
import { validateCpfCnpj } from '../kyc/cpf-cnpj.js';
import type { AuthService } from './auth.service.js';
import type { VerificationService } from '../verification/verification.service.js';
import type { AuthAuditService } from './auth-audit.service.js';
import type { AuthThrottleService, LockInfo } from './throttle.service.js';
import type { MfaService } from './mfa.service.js';

const RegisterBody = z.object({
  name: z.string({ required_error: 'name é obrigatório' }).trim().min(3, 'Informe seu nome completo.').max(120),
  email: z.string({ required_error: 'email é obrigatório' }).trim().toLowerCase().email('E-mail inválido.').max(254),
  phoneDdi: z.string({ required_error: 'phoneDdi é obrigatório' }).trim().regex(/^\d{1,4}$/, 'DDI inválido.'),
  phoneNumber: z
    .string({ required_error: 'phoneNumber é obrigatório' })
    .transform((s) => s.replace(/\D/g, ''))
    .pipe(z.string().min(8, 'Telefone inválido.').max(15)),
  wallet: z.string({ required_error: 'wallet é obrigatório' }).trim().max(200),
  password: z.string({ required_error: 'password é obrigatório' }).min(8, 'A senha precisa ter pelo menos 8 caracteres.').max(200),
  // CPF (11 dígitos) ou CNPJ (14), com ou sem máscara — rejeitado se os dígitos verificadores não baterem.
  cpfCnpj: z
    .string({ required_error: 'cpfCnpj é obrigatório' })
    .trim()
    .max(20)
    .transform((v, ctx) => {
      const doc = validateCpfCnpj(v);
      if (!doc) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'CPF/CNPJ inválido. Confira os dígitos.' });
        return z.NEVER;
      }
      return doc.digits;
    }),
  // Código de 6 dígitos enviado ao e-mail (obrigatório quando REGISTER_EMAIL_CODE_REQUIRED, o padrão).
  emailCode: z.string().trim().regex(/^\d{6}$/, 'O código deve ter 6 dígitos.').optional(),
});

const LoginBody = z.object({
  email: z.string({ required_error: 'email é obrigatório' }).trim().max(254),
  password: z.string({ required_error: 'password é obrigatório' }).max(200),
});

const ResetPasswordBody = z.object({
  email: z.string({ required_error: 'email é obrigatório' }).trim().toLowerCase().email('E-mail inválido.').max(254),
  code: z.string({ required_error: 'code é obrigatório' }).trim().regex(/^\d{6}$/, 'O código deve ter 6 dígitos.'),
  password: z.string({ required_error: 'password é obrigatório' }).min(8, 'A senha precisa ter pelo menos 8 caracteres.').max(200),
});

export function bearerToken(header: string | undefined): string {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!m) throw unauthorized('Envie o token de sessão no header Authorization: Bearer <token>.');
  return m[1]!;
}

const MfaCodeBody = z.object({ code: z.string({ required_error: 'code é obrigatório' }).trim().min(6).max(20) });
const MfaEnrollBody = z.object({ password: z.string({ required_error: 'password é obrigatório' }).max(200) });
const MfaDisableBody = MfaEnrollBody.merge(MfaCodeBody);

/**
 * POST /api/auth/register           → cria a conta e já devolve a sessão
 *                                     (exige CPF/CNPJ válido e, por padrão, o código
 *                                     de e-mail obtido em /api/verification/email/send)
 * POST /api/auth/login              → sessão nova (ou { mfaRequired, pendingToken } p/ contas com MFA)
 * POST /api/auth/mfa/verify         → passo 2 do login: pendingToken (Bearer) + código → sessão plena
 * POST /api/auth/mfa/totp/enroll    → inicia cadastro TOTP (Bearer + senha) — segredo devolvido UMA vez
 * POST /api/auth/mfa/totp/confirm   → confirma com código do app; devolve códigos de recuperação UMA vez
 * POST /api/auth/mfa/totp/disable   → desativa (Bearer + senha + código) — operação crítica
 * POST /api/auth/reset-password     → redefine a senha com o código enviado por e-mail
 * GET  /api/auth/me                 → usuário da sessão (Bearer)
 * POST /api/auth/logout             → revoga a sessão (Bearer)
 * POST /api/auth/logout-all         → revoga TODAS as sessões do usuário (Bearer)
 */
export function authRoutes(
  service: AuthService,
  verification: VerificationService,
  guards: { verify: RequestHandler },
  security: {
    throttle: AuthThrottleService;
    audit: AuthAuditService;
    mfa: MfaService;
    registerEmailCodeRequired: boolean;
    /** Avisa o titular quando um bloqueio é aplicado (melhor esforço; nunca derruba o login). */
    notifyLock?: (email: string, lock: LockInfo) => Promise<void>;
  },
): Router {
  const router = Router();
  const { throttle, audit, mfa, registerEmailCodeRequired, notifyLock } = security;

  router.post(
    '/register',
    guards.verify,
    asyncHandler(async (req, res) => {
      const body = RegisterBody.parse(req.body);
      if (registerEmailCodeRequired && !body.emailCode) {
        throw badRequest('EMAIL_CODE_REQUIRED', 'Confirme seu e-mail: solicite o código de 6 dígitos e informe-o no cadastro.', [
          { field: 'emailCode', message: 'Informe o código de 6 dígitos enviado ao seu e-mail.' },
        ]);
      }
      // Duplicidades ANTES de consumir o código (não queima o código de quem errou o e-mail/CPF).
      if (await service.emailInUse(body.email)) {
        throw conflict('EMAIL_IN_USE', 'Já existe uma conta com este e-mail. Faça login.', [
          { field: 'email', message: 'Já existe uma conta com este e-mail.' },
        ]);
      }
      await service.assertCpfCnpjAvailable(body.cpfCnpj);
      // Prova de posse do e-mail: o código só chega a quem recebe as mensagens dele.
      if (body.emailCode) await verification.confirmEmailCode(body.email, body.emailCode);
      const { emailCode, ...input } = body;
      return created(res, await service.register({ ...input, emailVerified: Boolean(emailCode) }));
    }),
  );

  router.post(
    '/login',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { email, password } = LoginBody.parse(req.body);
      const ip = req.ip ?? 'unknown';

      // Trava persistida no banco ANTES de tocar na senha (vale entre instâncias serverless).
      try {
        await throttle.assertAllowed(email, ip);
      } catch (err) {
        await audit.log({ type: 'login.locked', email, req });
        throw err;
      }

      try {
        const result = await service.login(email, password);
        await throttle.onSuccess(email, ip);
        if ('mfaRequired' in result) {
          await audit.log({ type: 'login.mfa_pending', email, req });
        } else {
          await audit.log({ type: 'login.ok', userId: result.user.id, email, req });
        }
        return ok(res, result);
      } catch (err) {
        const lock = await throttle.onFailure(email, ip);
        await audit.log({ type: 'login.fail', email, req });
        if (lock) {
          await audit.log({ type: 'login.lock_applied', email, req, meta: { stage: lock.stage, hours: lock.hours } });
          // Só avisa conta que existe; falha de envio não muda a resposta.
          if (notifyLock && (await service.emailInUse(email))) await notifyLock(email, lock).catch(() => undefined);
        }
        throw err;
      }
    }),
  );

  // ------------------------------------------------------------------ MFA (TOTP)
  router.get(
    '/mfa/status',
    asyncHandler(async (req, res) => {
      const user = await service.userFromToken(bearerToken(req.header('authorization')));
      return ok(res, { enabled: await mfa.isEnabled(user.id) });
    }),
  );

  router.post(
    '/mfa/verify',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { code } = MfaCodeBody.parse(req.body);
      return ok(res, await mfa.verifyLogin(bearerToken(req.header('authorization')), code, req));
    }),
  );

  router.post(
    '/mfa/totp/enroll',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { password } = MfaEnrollBody.parse(req.body);
      const user = await service.userFromToken(bearerToken(req.header('authorization')));
      return ok(res, await mfa.enroll(user, password, req));
    }),
  );

  router.post(
    '/mfa/totp/confirm',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { code } = MfaCodeBody.parse(req.body);
      const token = bearerToken(req.header('authorization'));
      const user = await service.userFromToken(token);
      return ok(res, await mfa.confirm(user, code, service.tokenHashOf(token), req));
    }),
  );

  router.post(
    '/mfa/totp/disable',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { password, code } = MfaDisableBody.parse(req.body);
      const user = await service.userFromToken(bearerToken(req.header('authorization')));
      await mfa.disable(user, password, code, req);
      return ok(res, { disabled: true });
    }),
  );

  router.post(
    '/reset-password',
    guards.verify,
    asyncHandler(async (req, res) => {
      const { email, code, password } = ResetPasswordBody.parse(req.body);
      // Valida e consome o código enviado por e-mail (lança se inválido/expirado);
      // só então grava a nova senha e revoga as sessões.
      await verification.confirmEmailCode(email, code);
      await service.setPasswordByEmail(email, password);
      // Posse do e-mail comprovada: libera o bloqueio de login (senha e passo MFA) para quem redefiniu.
      const ip = req.ip ?? 'unknown';
      await throttle.release(email, ip);
      await throttle.release(`mfa:${email.trim().toLowerCase()}`, ip);
      await audit.log({ type: 'password.reset', email, req });
      return ok(res, { reset: true, message: 'Senha redefinida com sucesso. Faça login com a nova senha.' });
    }),
  );

  router.get(
    '/me',
    asyncHandler(async (req, res) => {
      return ok(res, await service.me(bearerToken(req.header('authorization'))));
    }),
  );

  router.post(
    '/logout',
    asyncHandler(async (req, res) => {
      await service.logout(bearerToken(req.header('authorization')));
      return ok(res, { loggedOut: true });
    }),
  );

  router.post(
    '/logout-all',
    asyncHandler(async (req, res) => {
      const user = await service.userFromToken(bearerToken(req.header('authorization')));
      const sessions = await service.logoutAll(user.id);
      await audit.log({ type: 'logout.all', userId: user.id, email: user.email, req, meta: { sessions } });
      return ok(res, { loggedOut: true, sessions });
    }),
  );

  return router;
}
