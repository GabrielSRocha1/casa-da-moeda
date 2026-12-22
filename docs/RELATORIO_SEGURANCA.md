# Relatório de segurança — homologação final (Fase 14)

Auditoria de segurança da integração Kiryat Bit + Ident + Scan, feita em 22/12/2026 sobre a branch `feat/integracao-kiryat`.

- **Resultado:** nenhum achado crítico. **Dois achados altos**, ambos no segredo compartilhado do webhook do Kiryat Bit, que **já existem em produção** e não foram criados pela integração. Quatro médios, oito baixos.
- **Nenhum código foi alterado** nesta fase: os achados estão descritos, não corrigidos. Corrigir é decisão do responsável.
- **Método:** leitura do código por uma revisão independente, com os achados altos e médios reconferidos linha a linha; suítes automatizadas; auditoria de dependências; busca de segredos nos arquivos versionados.
- **Limite:** foi revisão de código e de testes. Não houve teste de invasão, e o ambiente publicado não foi inspecionado.

## 1. Achados

### Altos

**A1. Um segredo fixo libera tokens da tesouraria e contorna a dupla aprovação e o MFA** — já existia; confirmado no código.

- `backend/src/middlewares/webhook-auth.ts` compara o cabeçalho `x-webhook-secret` com um valor fixo. Não há assinatura do corpo, carimbo de tempo, número de uso único nem vínculo com o provedor de pagamento.
- Com esse cabeçalho, `PATCH /api/p2p/orders/:id/status` marca a ordem como `PAID` e depois `COMPLETED`, e `COMPLETED` dispara a entrega de tokens. Valor pago e identificador do Pix não são conferidos nesse caminho. A dupla aprovação e o MFA só existem nas rotas `/admin/orders/*`.
- O mesmo segredo protege as rotas de custódia do contrato (`/api/factory/pool|buy|sell|paused`), `/api/cofre-fees` e, **acrescentado pela integração**, `/api/factory/registry/process` (que só reprocessa a fila; não move valores).
- O operador digita esse segredo na página do contrato, que o guarda no `localStorage` do navegador.
- **Cenário:** o segredo vaza (script malicioso na página, máquina compartilhada, log). O atacante cria uma ordem para a própria carteira e a marca como paga e concluída, repetindo até o limite por ordem.
- **Recomendação:** assinatura HMAC do corpo com carimbo de tempo no webhook real; conferir valor e identificador do Pix antes de concluir; segredo separado por finalidade; não guardar o segredo no navegador.

**A2. A produção pode iniciar com o segredo de exemplo, que é público** — já existia; confirmado no código, **não confirmado no ambiente publicado**.

- `backend/src/config/env.ts` só exige o segredo (e recusa o valor de exemplo) quando `NODE_ENV === 'production'`. As outras proteções usam `NODE_ENV` **ou** `VERCEL_ENV`, justamente porque `NODE_ENV` já esteve gravado errado na Vercel uma vez.
- Se `NODE_ENV` estiver errado e `WEBHOOK_SECRET` vazio, o sistema assume em silêncio o valor de exemplo, que está no repositório. Nesse estado o achado A1 fica aberto a qualquer pessoa.
- **Ação imediata, sem código:** conferir no painel da Vercel que `WEBHOOK_SECRET` está definido com valor forte e que `NODE_ENV` é `production`.
- **Recomendação de código:** usar a mesma condição das outras proteções (`NODE_ENV` ou `VERCEL_ENV`).

### Médios

| # | Achado | Origem | Situação |
|---|---|---|---|
| M1 | **Inundação anônima do log de auditoria do Ident.** Cada chamada sem credencial a `/oauth/token` ou `/api/v1/service/*` grava uma entrada e regrava o arquivo de dados inteiro. O limite é de 600 por minuto por IP: o arquivo cresce sem teto e o serviço fica lento | integração | confirmado |
| M2 | **Apropriação de identidade de token.** A rota `/api/factory/created` atribui o emissor ao usuário logado. A conferência on-chain prova que a transação criou o mint pela plataforma, mas não liga quem pagou a transação a esse usuário. Um usuário autorizado pode registrar o mint de outro criador; o primeiro registro vence. O status "verificado" **não** é alcançável assim (exige assinatura da carteira) | integração | confirmado; é a decisão pendente "vincular token e emissor a uma carteira comprovada" |
| M3 | **Ordem Pix cotada com preço em ponto flutuante, de fonte única e possivelmente velho.** O preço é calculado em `float`, e sem cotação nova o anterior é mantido sem prazo de validade. Nenhum valor é inventado como 0 ou 1 | já existia | confirmado |
| M4 | **Dependências com aviso alto** (`bigint-buffer`, `toml`, `zod` 3) na cadeia Solana/Anchor do backend: 6 altos e 4 moderados | já existia | conhecido e aceito em [08-SEGURANCA.md](08-SEGURANCA.md); sem correção sem troca de versão principal |

### Baixos

- **B1.** Cancelar e consultar ordem Pix não exigem login; a proteção é só o identificador aleatório, e parte dele aparece no identificador do Pix. (já existia)
- **B2.** A confirmação por código no painel do Ident não conta tentativas erradas.
- **B3.** O bloqueio de login do Ident é por IP: atrás de proxy sem `KIRYAT_TRUST_PROXY`, cinco erros bloqueiam todos os operadores.
- **B4.** Conversão em ponto flutuante de valores digitados na montagem de transações do contrato; são transações assinadas pelo usuário, o risco é só arredondamento. (já existia)
- **B5.** O backend busca o ícone de um token em endereço fornecido por terceiros, seguindo redirecionamentos e sem bloquear endereços internos. (já existia)
- **B6.** Os clientes do Ident no Bit e no Scan não recusam redirecionamento nem limitam o tamanho da resposta; o endereço é configuração do operador.
- **B7.** O arquivo de dados do Ident é JSON legível, com permissão restrita. Só os segredos de dois fatores são cifrados; chaves de API e sessões ficam como hash. Não é um "arquivo cifrado".
- **B8.** Chave da Helius de **devnet** escrita em `frontend/contrato.html`. Já consta como pública por desenho em [08-SEGURANCA.md](08-SEGURANCA.md); o impacto é consumo da cota.

## 2. O que foi conferido e está correto

| Área | Conclusão |
|---|---|
| **Autenticação entre sistemas** (Ident) | OAuth 2.0 *client credentials* com JWT EdDSA; algoritmo fixo, `kid` fixado, emissor, público e validade conferidos, `jti` de uso único, revogação imediata, erros genéricos, 30 pedidos por minuto no ponto de emissão |
| **Permissões** | Credencial só com escopos de leitura alcança apenas rotas de consulta: o Scan **não consegue gravar** no Ident. A credencial do Bit só mexe nos emissores que ela mesma criou; não promove, não publica e não concede selo |
| **Chaves de API** (Scan) | Guardadas como SHA-256, comparação em tempo constante, chave desconhecida recebe 401 com freio, escopo `monitor` exigido nas métricas |
| **Painel do Ident** | Chave com hash, dois fatores com proteção contra repetição, papéis, confirmação extra; nenhuma rota sem proteção |
| **Banco de dados** | Nenhum SQL montado por concatenação; nenhuma migration com `DROP` ou `TRUNCATE`; a tabela nova nasce com RLS ligada |
| **RPC e busca de arquivos** (Scan) | Lista de hosts permitidos, só HTTPS, sem redirecionamento, limite de tamanho, conferência do tipo real da imagem |
| **Exposição de informações** | Erros 500 genéricos; endereços dos provedores ocultados; cliente identificado por hash com sal no log de acesso; dados públicos sem campos administrativos |
| **Integridade dos dados** | Fila com identificador único de evento, reserva antes do envio, só transações finalizadas; reenvio não duplica (demonstrado ao vivo) |
| **Módulos financeiros** | Valores do P2P em `BigInt`; trava de linha e idempotência nas ordens; aprovação em duas mãos e idempotência na tesouraria KUSP. O motor de preço do Scan devolve `null` quando não há fonte confiável |
| **Segredos versionados** | Nenhuma chave privada, JWT, frase-semente, par de chaves ou chave de serviço em arquivo versionado (exceto B8). A referência ao Supabase na evidência é só um nome de host público |

Testes automatizados que cobrem isso: `backend/tests/admin-security.test.ts`, `security-hardening.test.ts`, `registry-ident.test.ts`; suíte de autenticação de serviço do Ident; `kiryat-scan/tests/universal-api.test.ts` e o teste de guarda do Scan. Todos passaram ([RELATORIO_TESTES.md](RELATORIO_TESTES.md)).

## 3. Não verificado

- Valores do ambiente publicado: `NODE_ENV`, `WEBHOOK_SECRET`, `TRUST_PROXY`, escopos reais de cada credencial.
- Políticas RLS no Supabase real.
- Histórico do Git em busca de segredos antigos.
- Programas on-chain (não fazem parte desta liberação).
- Em profundidade: rotas KUSP, tratamento de documentos do KYC, módulos B2B e de verificação, e o frontend quanto a injeção de script.
- Se o Ident confere por conta própria, na rede, a assinatura de criação e a carteira criadora.
- Webhook de pagamento real: o provedor Pix ainda é simulado, então não há assinatura de provedor para validar.

## 4. Parecer

- **A integração nova não introduziu achado crítico nem alto.** Os dois médios que ela introduziu (M1 e M2) têm impacto limitado: M1 é indisponibilidade do Ident; M2 não alcança o status "verificado".
- **A1 e A2 já estão em produção hoje**, com ou sem a integração. Não são motivo para segurar a integração em si, mas **A2 deve ser conferido no painel antes de qualquer deploy**, e A1 deve ser corrigido antes de ligar a entrega automática de tokens com Pix real.
- Recomendo tratar M1 e M2 antes de ligar `IDENT_ENABLED=true` em produção.
