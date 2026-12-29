# Kiryat Global Connect — Fase 8: testes e liberação

- **Data:** 28/12/2026.
- **Situação:** **implantado em 29/12/2026 (UTC)** pelo responsável e conferido de fora (seção 7). Roteiro em [deploy/vps/README.md](../deploy/vps/README.md#kiryat-global-connect-apikiryatbitcom).
- Tudo o que está aqui como "ao vivo" rodou num serviço local, nesta máquina, lendo a mainnet e os serviços de produção
  do Scan e do Ident. Nada rodou na VPS.

## 1. Testes obrigatórios do prompt (seção 13)

Suíte: `cd kiryat-connect && npm test` → **70/70**, sem rede. "Ao vivo" = serviço local contra a mainnet.

| Exigência | Teste automatizado | Ao vivo |
|---|---|---|
| Leitura de todos os contratos existentes | `descoberta: token do cofre…`, `descoberta: caminho emissor + pool…` | 2 tokens da mainnet lidos (USDV, TRC); 8 da devnet na Fase 3 |
| Identificação de mints | `endereços: base58, curva e endereços derivados…`, `descoberta: conta falsa ou incoerente é rejeitada` | sim |
| Autoridades revogadas | `descoberta: mint com autoridades ativas aparece como está na rede`, `API de segurança: autoridades e regras…` | USDV e TRC: emissão e congelamento revogadas (Fase 4) |
| Supply total, bloqueado e circulante | `API de supply e reservas…`, `supply em um número…` | iguais ao Scan e ao Ident (seção 2) |
| Reservas USDT e USDC | `descoberta: reserva e preço saem de CADA cofre (não se presume USDC nem 1,00)` | USDC nos dois tokens. **Não existe cofre em USDT na mainnet:** só teste automatizado |
| Relação 1:1 | `contas do contrato: cofre na fase 1…`, `…cobertura abaixo de 100% aparece como é` | cobertura 100,00% nos dois; resgate líquido 0,98 |
| Liquidez | `API de mercado…`, rota `liquidity` | responde; os tokens não têm pool em DEX |
| Volume real de 24 horas | `API de mercado: volume, transações e atividade só com dado observado` | vem do Scan; sem negociação observada o campo sai vazio, com o motivo |
| Todos os endpoints | `OpenAPI: … toda rota documentada responde e toda rota servida está documentada` | 46 pedidos (todas as rotas documentadas, para os dois tokens): todos 200 |
| Segurança | `segurança: caminhos forjados…`, `segurança: erro interno não vaza…`, `só leitura por construção…`, `RPC: o cliente só expõe leitura…` | — |
| Limite de uso | `API: limite anônimo, cabeçalhos, 429 e chave de parceiro`, `API: atrás do proxy cada IP real tem o seu limite` | 429 conferido na Fase 5 |
| Atualização automática | `registro: idempotente…`, `histórico: só leitura real…` | varredura e histórico gravados em arquivo |
| Criação de um token novo | `token novo: criado na rede, entra sozinho no registro e em todas as rotas…` | **não feito:** criar token na rede exige assinar transação, o que este trabalho não faz |
| Recuperação de falhas de RPC | `ciclo: falha de RPC mantém o registro anterior…`, `RPC: … usa o próximo endpoint na falha`, `falha de leitura, falha de indexação e preço desatualizado…` | — |
| Dados desatualizados e indisponíveis | `leitura da rede: guarda por pouco tempo, envelhece com aviso e depois some`, `API de preço: sem a rede nada é publicado…` | — |
| Consistência entre API, Scan e Ident | — | 12 comparações, 12 iguais (seção 2) |

## 2. Consistência entre Global Connect, Scan e Ident

`node scripts/consistency-check.js`, só consulta. Evidência:
[integracao/evidencias/consistencia-global-connect-2026-12-28.json](../integracao/evidencias/consistencia-global-connect-2026-12-28.json).

| Campo | USDV | TRC | Comparado com |
|---|---|---|---|
| Supply total (unidades brutas) | igual | igual | Scan e Ident |
| Circulante (unidades brutas) | igual: 1.960.000 | igual: 4.900.000 | Scan e Ident |
| Reserva | igual: 1,96 | igual: 4,9 | Scan |
| Cobertura | igual: 100% | igual: 100% | Scan |
| Resgate líquido | igual: 0,98 | igual: 0,98 | Ident |
| Verificação | igual: verificado | igual: verificado | Ident |

O mesmo comando faz parte do roteiro de implantação: a API só é exposta se ele terminar sem divergência.

## 3. Módulos existentes não foram quebrados

| Módulo | Comando | Resultado |
|---|---|---|
| Kiryat Scan | `npm test` em `kiryat-scan` | 658/658 |
| Kiryat Ident | `npm test` em `kiryat-identity-trust` | 220/220 |
| Contratos, backend, frontend | não alterados em nenhuma fase | — |

Produção, conferida por HTTP em 28/12/2026: o Scan já serve a correção do `global-price` (`reserveAmount` presente) e o
Ident já mascara a carteira administradora nas rotas públicas. O manifesto assinado da TRC ainda traz o endereço
completo, porque foi assinado antes; some quando for publicado um manifesto novo.

## 4. Revisão de segurança

| Item do prompt (seção 10) | Situação |
|---|---|
| Rotas públicas só de leitura | `GET`, `HEAD`, `OPTIONS`; o resto é 405. Testado em todas as rotas |
| Nenhuma chave privada, seed ou assinatura | teste estático percorre o código e falha se aparecer assinatura, envio de transação ou chave privada. O cliente de RPC só conhece quatro métodos de consulta e não tem função genérica de chamada |
| Segredos só no servidor | a chave do RPC fica em arquivo, vai em cabeçalho e nunca em URL, log ou resposta. Chaves de parceiro e de administração: só o SHA-256 |
| Autenticação administrativa | chave obrigatória, porta própria presa a `127.0.0.1`, fora do proxy |
| Limite de uso e proteção contra abuso | por IP e por chave; URL limitada a 512 caracteres; tempos-limite no servidor; limite de tentativas na área administrativa |
| Validação de parâmetros | todo parâmetro é conferido contra formato fixo; valor inválido dá 400 e não volta na resposta |
| Injeção de SQL | não se aplica: o serviço não tem banco de dados. Tentativas são recusadas pela validação (testado) |
| Repetição e manipulação de pedidos administrativos | não há pedido administrativo que altere algo: a área só lê |
| CORS | leitura de qualquer origem, sem credenciais e sem métodos de escrita |
| HTTPS obrigatório | o serviço escuta só em `127.0.0.1`; o público chega pelo Traefik, com certificado. Fontes internas só por https |
| Registros de auditoria | acessos administrativos com o id da chave; pedidos públicos com erro; abertura e fechamento de alertas |
| Proteção do RPC | leitura guardada por 15 segundos, pedidos em lote, limite de uso na frente |
| Controle de acesso por função | um único papel (leitura), porque não existe ação a restringir |
| Dependências | nenhuma: `package.json` sem dependências (testado) |
| Carteira administradora | aparece só mascarada, 6 caracteres do meio (testado em todas as rotas) |

**Limites conhecidos, não corrigidos:**

1. O limite de uso vive na memória de um processo: reiniciar o serviço zera as janelas.
2. Se o serviço cair, ele não avisa. Falta um monitor externo de `https://api.kiryatbit.com/health` (decisão do responsável).
3. Os alertas ficam no painel e no log; não são enviados a nenhum canal.
4. Contadores de consultas zeram a cada reinício.
5. O binário da mainnet não foi comparado com o código-fonte lido (pendência da Fase 1).
6. Não houve teste de carga nem revisão por terceiros.

## 5. Critérios de aceitação do prompt (seção 16)

| Critério | Situação |
|---|---|
| Token criado entra sozinho no registro | atendido em teste automatizado; ao vivo, os dois tokens existentes foram achados sem cadastro |
| Identidade consultável publicamente | atendido (`/identity`), depende do Ident |
| Preço de referência de US$ 1 consultável | atendido como **valor declarado pelo emissor**, sempre ao lado do resgate líquido (0,98) e da cobertura. Decisão do responsável na Fase 1 |
| Supply verificável; bloqueado e circulante separados | atendido |
| Reservas verificáveis | atendido: saldo lido na rede, com a conta |
| Liquidez consultável | atendido; hoje não há pool em DEX |
| Volume real de 24 h consultável | atendido quando o Scan observa negociação; sem isso sai vazio com o motivo |
| Autoridades de emissão e congelamento verificáveis | atendido |
| Documentação suficiente para integração | atendido: OpenAPI 3.1, página `/v1/docs`, README. **Nenhuma plataforma externa confirmou integração** (Fase 6) |
| Sem cadastro manual por token | atendido |
| Nenhum contrato ou módulo existente quebrado | suítes do Scan e do Ident passando; contratos não tocados |
| **Em produção** | atendido em 29/12/2026: `https://api.kiryatbit.com` (seção 7) |

## 6. Depois de implantar

1. Rodar de fora: `node scripts/consistency-check.js --connect https://api.kiryatbit.com`.
2. Conferir `https://api.kiryatbit.com/v1/system/status` e `/v1/docs`.
3. Abrir a área administrativa pelo túnel e confirmar 0 alertas.
4. Decidir o monitor externo de disponibilidade e o canal dos alertas.

## 7. Implantação e conferência em produção (29/12/2026, UTC)

Executada pelo responsável na VPS. Conferida de fora, desta máquina, só com consultas.

| Conferência | Resultado |
|---|---|
| `https://api.kiryatbit.com/health` | `{"status":"ok"}` |
| Certificado | Let's Encrypt, válido até 29/03/2027 |
| `http://` (sem TLS) | 301 para `https://` |
| `/v1/docs` e `/v1/openapi.json` | 200 |
| Área administrativa pelo endereço público (`/admin`, `/admin/v1/overview`) | 404: não é pública |
| `POST` e `DELETE` em `/v1/tokens` | 405 |
| `/.env` | 404 |
| Todas as rotas documentadas, para USDV e TRC | 46 pedidos, todos 200 |
| Carteira administradora nas 46 respostas | endereço completo em nenhuma; aparece `***8W8UVz***` |
| Limite de uso | cabeçalhos `RateLimit-*` presentes, 60 por minuto |
| Estado | registro `ok`, 2 tokens, 2 verificados; RPC da Helius em uso, sem falhas; Scan e Ident respondendo |
| Consistência com Scan e Ident, contra o endereço público | 12 comparações, 12 iguais ([evidência](../integracao/evidencias/consistencia-global-connect-producao-2026-12-29.json)) |

**Ocorrência na implantação:** o serviço ficou cerca de 25 minutos reiniciando sem subir, antes de ser exposto, porque
`admin-keys.json` foi gravado sem as chaves e os colchetes. Nenhum serviço público foi afetado. A mensagem de erro
repetiu no log o conteúdo do arquivo (só o SHA-256, não a chave): corrigido no código, com teste, para a mensagem nunca
trazer conteúdo do arquivo. **Essa correção ainda não está na VPS** (entra no próximo `git pull` e reinício).

**Não conferido:** a área administrativa pelo túnel SSH; o limite por IP com dois endereços diferentes; o comportamento
depois de dias no ar.
