/* =========================================================
   CMMD Auth — contas e sessão da Casa da Moeda Master Digital
   ---------------------------------------------------------
   As contas vivem no BACKEND (/api/auth/*): senha com scrypt no
   servidor, sessão via Bearer token (30 dias) revogável.
   O localStorage guarda apenas a sessão atual: token + um cache
   do usuário (nome, e-mail, flags de verificação) para a UI.
   ========================================================= */
(function () {
  'use strict';

  const SESSION_KEY = 'cmmd_session';

  /* ---------- API do backend ---------- */
  function apiUrl(path) {
    // API_URL === '' significa mesma origem (deploy na Vercel, site e API juntos).
    const base = (window.CMMD_ENV && typeof window.CMMD_ENV.API_URL === 'string')
      ? window.CMMD_ENV.API_URL
      // Sem env.js: localhost só em dev; em produção usa a mesma origem.
      : (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://localhost:3333' : '');
    return base.replace(/\/+$/, '') + path;
  }
  async function callApi(path, body, opts) {
    opts = opts || {};
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (opts.token) headers['Authorization'] = 'Bearer ' + opts.token;
      const res = await fetch(apiUrl(path), {
        method: opts.method || 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = json.error || {};
        return { ok: false, status: res.status, code: err.code || 'REQUEST_FAILED', message: err.message || 'Falha na solicitação. Tente novamente.', details: err.details };
      }
      return { ok: true, message: (json.data && json.data.message) || '', data: json.data };
    } catch (_) {
      // Sem `code`: indica indisponibilidade de rede (diferente de rejeição do servidor).
      return { ok: false, message: 'Servidor indisponível. Tente novamente em instantes.' };
    }
  }

  /* ---------- sessão local (token + cache do usuário) ---------- */
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)); }
    catch (_) { return null; }
  }
  function saveSession(session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  /* ---------- validações ---------- */
  const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const RE_SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/; // base58, 32–44 caracteres

  /* ---------- CPF/CNPJ (mesma regra de dígitos do backend) ---------- */
  const digitsOnly = (v) => String(v || '').replace(/\D/g, '');
  function isValidCpf(v) {
    const d = digitsOnly(v);
    if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
    const dv = (len) => { let s = 0; for (let i = 0; i < len; i++) s += +d[i] * (len + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r; };
    return dv(9) === +d[9] && dv(10) === +d[10];
  }
  function isValidCnpj(v) {
    const d = digitsOnly(v);
    if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
    const dv = (len) => { const w = len === 12 ? [5,4,3,2,9,8,7,6,5,4,3,2] : [6,5,4,3,2,9,8,7,6,5,4,3,2]; let s = 0; for (let i = 0; i < len; i++) s += +d[i] * w[i]; const r = s % 11; return r < 2 ? 0 : 11 - r; };
    return dv(12) === +d[12] && dv(13) === +d[13];
  }
  function isValidCpfCnpj(v) { const d = digitsOnly(v); return d.length === 11 ? isValidCpf(d) : d.length === 14 ? isValidCnpj(d) : false; }

  /** Campos do backend → campos do formulário (para destacar o campo certo). */
  const FIELD_MAP = { name: 'name', email: 'email', phoneDdi: 'phone', phoneNumber: 'phone', wallet: 'wallet', password: 'password', cpfCnpj: 'cpfCnpj', emailCode: 'emailCode' };

  const CMMDAuth = {
    isValidEmail: (v) => RE_EMAIL.test(String(v).trim()),
    isValidSolanaAddress: (v) => RE_SOLANA.test(String(v).trim()),
    isValidCpfCnpj: (v) => isValidCpfCnpj(v),

    getSession() {
      return loadSession();
    },

    /** Usuário da sessão atual (cache local; use refreshUser() para sincronizar). */
    currentUser() {
      const s = loadSession();
      return (s && s.user) || null;
    },

    /** Rebusca o usuário no backend e atualiza o cache (ex.: flags de verificação). */
    async refreshUser() {
      const s = loadSession();
      if (!s || !s.token) return null;
      const res = await callApi('/api/auth/me', undefined, { method: 'GET', token: s.token });
      if (res.ok) {
        s.user = res.data;
        s.name = res.data.name;
        s.wallet = res.data.wallet;
        saveSession(s);
        return res.data;
      }
      if (res.status === 401) { localStorage.removeItem(SESSION_KEY); }
      return null;
    },

    /** Redireciona para o login se não houver sessão. Usar no topo das páginas internas. */
    requireAuth() {
      if (!this.getSession()) {
        // Na raiz (/) o pathname não tem arquivo — usa index.html para não perder o ?next.
        const next = encodeURIComponent((location.pathname.split('/').pop() || 'index') + location.search);
        location.replace('login?next=' + next);
        return false;
      }
      return true;
    },

    /**
     * Cria a conta no backend. data: { name, email, phoneDdi, phoneNumber, wallet, password, cpfCnpj, emailCode }
     * O backend exige CPF/CNPJ com dígitos verificadores corretos e o código de 6
     * dígitos enviado ao e-mail (prova de que o e-mail é real).
     * Retorna { ok } ou { ok:false, field, message }.
     */
    async register(data) {
      const name = String(data.name || '').trim();
      const email = String(data.email || '').trim().toLowerCase();
      const phoneNumber = String(data.phoneNumber || '').replace(/\D/g, '');
      const wallet = String(data.wallet || '').trim();
      const password = String(data.password || '');
      const cpfCnpj = digitsOnly(data.cpfCnpj);
      const emailCode = digitsOnly(data.emailCode);

      // Pré-checagens locais (feedback imediato; o backend revalida tudo).
      if (name.length < 3) return { ok: false, field: 'name', message: 'Informe seu nome completo.' };
      if (!this.isValidEmail(email)) return { ok: false, field: 'email', message: 'E-mail inválido.' };
      if (!isValidCpfCnpj(cpfCnpj)) return { ok: false, field: 'cpfCnpj', message: 'CPF/CNPJ inválido. Confira os dígitos.' };
      if (phoneNumber.length < 8) return { ok: false, field: 'phone', message: 'Telefone inválido.' };
      if (!this.isValidSolanaAddress(wallet)) return { ok: false, field: 'wallet', message: 'Endereço Solana inválido (32–44 caracteres, formato base58).' };
      if (password.length < 8) return { ok: false, field: 'password', message: 'A senha precisa ter pelo menos 8 caracteres.' };
      if (emailCode.length !== 6) return { ok: false, field: 'emailCode', message: 'Digite os 6 dígitos do código enviado ao seu e-mail.' };

      const res = await callApi('/api/auth/register', {
        name, email,
        phoneDdi: String(data.phoneDdi || '55'),
        phoneNumber,
        wallet,
        password,
        cpfCnpj,
        emailCode,
      });
      if (!res.ok) {
        const detail = Array.isArray(res.details) ? res.details[0] : null;
        return { ok: false, field: (detail && FIELD_MAP[detail.field]) || null, message: (detail && detail.message) || res.message };
      }
      this._setSession(res.data);
      return { ok: true };
    },

    /**
     * Login no backend. Retorna { ok } ou { ok:false, message }.
     * Contas com MFA ativo devolvem { ok:true, mfaRequired:true, pendingToken } —
     * a sessão só é criada após verifyMfa() com o código do autenticador.
     */
    async login(email, password) {
      const res = await callApi('/api/auth/login', { email: String(email || ''), password: String(password || '') });
      if (!res.ok) return { ok: false, message: res.message };
      if (res.data && res.data.mfaRequired) {
        return { ok: true, mfaRequired: true, pendingToken: res.data.pendingToken };
      }
      this._setSession(res.data);
      return { ok: true };
    },

    /* ---------- MFA (TOTP) ---------- */
    /** Passo 2 do login: troca pendingToken + código (app ou recuperação) pela sessão plena. */
    async verifyMfa(pendingToken, code) {
      const res = await callApi('/api/auth/mfa/verify', { code: String(code || '').trim() }, { token: pendingToken });
      if (!res.ok) return { ok: false, message: res.message };
      this._setSession(res.data);
      return { ok: true };
    },

    /** MFA está ativo na conta logada? Retorna { ok, enabled }. */
    async mfaStatus() {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login.' };
      const res = await callApi('/api/auth/mfa/status', undefined, { method: 'GET', token: s.token });
      // Sessão recusada pelo servidor: apaga a cópia local. Sem isso, o login vê a sessão antiga e devolve
      // o usuário para a página de segurança, que volta ao login, em laço (ERR-022).
      if (res.status === 401) { localStorage.removeItem(SESSION_KEY); }
      return res.ok ? { ok: true, enabled: !!res.data.enabled } : res;
    },

    /** Inicia o cadastro TOTP (exige a senha). Retorna { ok, secret, otpauthUrl }. */
    async mfaEnroll(password) {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login.' };
      const res = await callApi('/api/auth/mfa/totp/enroll', { password: String(password || '') }, { token: s.token });
      return res.ok ? { ok: true, secret: res.data.secret, otpauthUrl: res.data.otpauthUrl } : res;
    },

    /** Confirma o cadastro com o código do app. Retorna { ok, recoveryCodes } (mostrados UMA vez). */
    async mfaConfirm(code) {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login.' };
      const res = await callApi('/api/auth/mfa/totp/confirm', { code: String(code || '').trim() }, { token: s.token });
      return res.ok ? { ok: true, recoveryCodes: res.data.recoveryCodes } : res;
    },

    /** Desativa o MFA (exige senha + código válido do app ou de recuperação). */
    async mfaDisable(password, code) {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login.' };
      return callApi('/api/auth/mfa/totp/disable', { password: String(password || ''), code: String(code || '').trim() }, { token: s.token });
    },

    /** Encerra TODAS as sessões (todos os dispositivos) e volta ao login. */
    async logoutAllDevices() {
      const s = loadSession();
      if (s && s.token) { await callApi('/api/auth/logout-all', {}, { token: s.token }); }
      localStorage.removeItem(SESSION_KEY);
      location.href = 'login';
    },

    /** Envia o código de confirmação do CADASTRO para o e-mail informado (antes de existir conta). */
    async sendRegisterEmailCode(email) {
      const mail = String(email || '').trim().toLowerCase();
      if (!this.isValidEmail(mail)) return { ok: false, message: 'E-mail inválido.' };
      return callApi('/api/verification/email/send', { email: mail });
    },

    /* ---------- recuperação de senha ---------- */
    /** Envia um código de redefinição de senha para o e-mail informado (resposta sempre genérica). */
    async sendPasswordReset(email) {
      const mail = String(email || '').trim().toLowerCase();
      if (!this.isValidEmail(mail)) return { ok: false, message: 'E-mail inválido.' };
      return callApi('/api/verification/email/send', { email: mail });
    },

    /** Redefine a senha usando o código recebido por e-mail. Retorna { ok } ou { ok:false, message }. */
    async resetPassword(email, code, newPassword) {
      const mail = String(email || '').trim().toLowerCase();
      const pass = String(newPassword || '');
      if (!this.isValidEmail(mail)) return { ok: false, message: 'E-mail inválido.' };
      if (!/^\d{6}$/.test(String(code || '').trim())) return { ok: false, message: 'O código deve ter 6 dígitos.' };
      if (pass.length < 8) return { ok: false, message: 'A nova senha precisa ter pelo menos 8 caracteres.' };
      const res = await callApi('/api/auth/reset-password', { email: mail, code: String(code).trim(), password: pass });
      if (!res.ok) return { ok: false, message: res.message };
      return { ok: true, message: res.message };
    },

    /* ---------- KYC (verificação de identidade) ---------- */
    isValidCpfCnpj: (v) => isValidCpfCnpj(v),

    /** Status do KYC do usuário logado: { status, cpfCnpj, submittedAt }. */
    async kycStatus() {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login.' };
      return callApi('/api/kyc/status', undefined, { method: 'GET', token: s.token });
    },

    /** Envia CPF/CNPJ + tipo (rg|cnh) + foto do documento + selfie com o documento (data URLs). */
    async submitKyc({ cpfCnpj, documentDataUrl, selfieDataUrl, docType, fullName }) {
      const s = loadSession();
      if (!s || !s.token) return { ok: false, message: 'Faça login para enviar a verificação.' };
      if (!isValidCpfCnpj(cpfCnpj)) return { ok: false, message: 'CPF/CNPJ inválido.' };
      if (docType !== 'rg' && docType !== 'cnh') return { ok: false, message: 'Selecione o tipo de documento (RG ou CNH).' };
      if (!/^data:image\//.test(String(documentDataUrl || ''))) return { ok: false, message: 'Envie uma foto do documento.' };
      if (!/^data:image\//.test(String(selfieDataUrl || ''))) return { ok: false, message: 'Tire a selfie segurando o documento.' };
      return callApi('/api/kyc/submit', { cpfCnpj: String(cpfCnpj), document: String(documentDataUrl), selfie: String(selfieDataUrl), docType, fullName: fullName || undefined }, { token: s.token });
    },

    /** Revela os links de Contrato ([data-contrato-link], escondidos por padrão) só para e-mails autorizados. */
    async revealContratoLinks() {
      const links = document.querySelectorAll('[data-contrato-link]');
      if (!links.length) return;
      const s = loadSession();
      if (!s || !s.token) return; // sem login → permanecem escondidos
      const res = await callApi('/api/access/contrato', undefined, { method: 'GET', token: s.token });
      if (res.ok) links.forEach((el) => { el.classList.remove('hidden'); el.style.display = ''; });
    },

    /** Revela os links do KUSP ([data-kusp-link], escondidos por padrão) só para quem tem papel no KUSP. */
    async revealKuspLinks() {
      const links = document.querySelectorAll('[data-kusp-link]');
      if (!links.length) return;
      const s = loadSession();
      if (!s || !s.token) return; // sem login → permanecem escondidos
      const res = await callApi('/api/kusp/roles', undefined, { method: 'GET', token: s.token });
      if (res.ok) links.forEach((el) => { el.classList.remove('hidden'); el.style.display = ''; });
    },

    /**
     * Revela os links do Kiryat Scan ([data-scan-link]) e do Identity & Trust ([data-identity-link]) só para administradores.
     * O endereço vem do servidor (GET /api/access/ferramentas); ferramenta sem endereço configurado continua escondida.
     */
    async revealAdminToolLinks() {
      const sel = { scan: '[data-scan-link]', identity: '[data-identity-link]' };
      if (!document.querySelector(sel.scan + ',' + sel.identity)) return;
      const s = loadSession();
      if (!s || !s.token) return; // sem login → permanecem escondidos
      const res = await callApi('/api/access/ferramentas', undefined, { method: 'GET', token: s.token });
      if (!res.ok || !res.data || !res.data.tools) return;
      Object.keys(sel).forEach((k) => {
        const url = res.data.tools[k];
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
        document.querySelectorAll(sel[k]).forEach((el) => { el.setAttribute('href', url); el.classList.remove('hidden'); el.style.display = ''; });
      });
    },

    logout() {
      const s = loadSession();
      if (s && s.token) { callApi('/api/auth/logout', {}, { token: s.token }); } // revoga no servidor (sem bloquear a UI)
      localStorage.removeItem(SESSION_KEY);
      location.href = 'login';
    },

    /** result: { token, expiresAt, user } vindo de /api/auth/register ou /login. */
    _setSession(result) {
      saveSession({
        token: result.token,
        expiresAt: result.expiresAt,
        email: result.user.email,
        name: result.user.name,
        wallet: result.user.wallet,
        user: result.user,
        loggedAt: new Date().toISOString(),
      });
    },

    /* ---------- confirmação de e-mail / telefone (API do backend) ---------- */
    /** Telefone do usuário logado em formato E.164 (+5511999998888). */
    _phoneE164() {
      const user = this.currentUser();
      if (!user || !user.phone) return null;
      return '+' + String(user.phone.ddi || '55').replace(/\D/g, '') + String(user.phone.number || '').replace(/\D/g, '');
    },

    async sendEmailConfirmation() {
      const user = this.currentUser();
      if (!user) return { ok: false, message: 'Faça login para confirmar o e-mail.' };
      return callApi('/api/verification/email/send', { email: user.email });
    },

    async sendPhoneConfirmation() {
      const phone = this._phoneE164();
      if (!phone) return { ok: false, message: 'Faça login para confirmar o telefone.' };
      return callApi('/api/verification/phone/send', { phone });
    },

    /** Valida o código recebido por e-mail; o backend marca email_verified na conta. */
    async confirmEmailCode(code) {
      const user = this.currentUser();
      if (!user) return { ok: false, message: 'Faça login para confirmar o e-mail.' };
      const res = await callApi('/api/verification/email/confirm', { email: user.email, code: String(code || '').trim() });
      if (res.ok) this._setVerified('emailVerified');
      return res;
    },

    /** Valida o código recebido por SMS; o backend marca phone_verified na conta. */
    async confirmPhoneCode(code) {
      const phone = this._phoneE164();
      if (!phone) return { ok: false, message: 'Faça login para confirmar o telefone.' };
      const res = await callApi('/api/verification/phone/confirm', { phone, code: String(code || '').trim() });
      if (res.ok) this._setVerified('phoneVerified');
      return res;
    },

    /** Atualiza o cache local (o registro no servidor já foi atualizado pela confirmação). */
    _setVerified(flag) {
      const s = loadSession();
      if (s && s.user) { s.user[flag] = true; saveSession(s); }
    },

    /** Insere no cabeçalho o nome do usuário e o botão "Sair". */
    mountUserChip() {
      const session = this.getSession();
      // Prefere um slot dedicado (ex.: ao lado do seletor de idioma); senão, cai na 1ª linha do header.
      const target = document.getElementById('cmmdAuthSlot') || document.querySelector('header > div');
      if (!session || !target || document.getElementById('cmmdUserChip')) return;
      const chip = document.createElement('div');
      chip.id = 'cmmdUserChip';
      chip.setAttribute('data-i18n-skip', '');
      chip.className = 'flex items-center gap-2';
      const firstName = (session.name || '').split(' ')[0] || session.email;
      chip.innerHTML =
        '<a href="seguranca" class="hidden max-w-[120px] truncate text-xs font-semibold text-white/80 hover:text-casa-gold hover:underline sm:inline-block" title="Segurança da conta — ' + session.email + '">' + firstName + '</a>' +
        '<button type="button" id="cmmdLogoutBtn" class="rounded-xl border border-white/25 bg-white/10 px-3 py-2 text-xs font-bold text-white transition hover:bg-white/20">Sair</button>';
      target.appendChild(chip);
      chip.querySelector('#cmmdLogoutBtn').addEventListener('click', () => CMMDAuth.logout());
    },

    /** Aviso "confirme seu e-mail/telefone" para quem pulou a etapa no cadastro. */
    mountVerificationBanner() {
      // SMS só é cobrado quando PHONE_VERIFICATION_REQUIRED='true' no ambiente (Twilio com plano).
      const phoneRequired = !!(window.CMMD_ENV && String(window.CMMD_ENV.PHONE_VERIFICATION_REQUIRED) === 'true');
      const render = () => {
        const user = this.currentUser();
        const existing = document.getElementById('cmmdVerifyBanner');
        const phoneOk = user && (user.phoneVerified || !phoneRequired);
        if (!user || (user.emailVerified && phoneOk)) { if (existing) existing.remove(); return; }
        if (existing) return;
        const pending = [];
        if (!user.emailVerified) pending.push('e-mail');
        if (phoneRequired && !user.phoneVerified) pending.push('telefone');
        const banner = document.createElement('div');
        banner.id = 'cmmdVerifyBanner';
        banner.setAttribute('data-i18n-skip', '');
        banner.className = 'mx-auto mt-4 flex max-w-5xl items-center justify-between gap-3 rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-100';
        banner.innerHTML =
          '<span>Confirme seu ' + pending.join(' e ') + ' para proteger sua conta.</span>' +
          '<a href="login?verify=1" class="shrink-0 rounded-xl border border-amber-300/50 bg-amber-300/20 px-3 py-1.5 text-xs font-bold text-amber-50 transition hover:bg-amber-300/30">Confirmar agora</a>';
        const main = document.querySelector('main') || document.body;
        main.insertBefore(banner, main.firstChild);
      };
      render();
      // Sincroniza com o servidor (flags podem ter mudado em outro dispositivo/aba).
      this.refreshUser().then(render);
    },
  };

  window.CMMDAuth = CMMDAuth;
})();
