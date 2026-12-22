# Plano de rollback — integração Kiryat (Fase 14)

Como desfazer cada passo da liberação descrita em [MANUAL_DEPLOY.md](MANUAL_DEPLOY.md).

- O rollback geral do site continua em [14-RECUPERACAO-E-ROLLBACK.md](14-RECUPERACAO-E-ROLLBACK.md). Este plano cobre só a integração.
- **Nenhum destes procedimentos foi ensaiado**, porque nada foi publicado. Ensaiar em staging é parte do critério de saída.

## 1. Princípio

A integração foi construída para ser desligada sem reverter código:

- No Bit ela é opcional (`IDENT_ENABLED`, padrão `false`). Desligada, a criação de tokens funciona como antes.
- Se o Ident cair, o Bit guarda o evento na fila e reenvia depois; a criação do token não falha.
- Se o Scan cair, nem o Bit nem o Ident são afetados: ele só lê.
- Nenhum contrato inteligente foi alterado; não há rollback on-chain.

## 2. Gatilhos

Voltar atrás, sem esperar diagnóstico, se ocorrer qualquer um:

- Criação de token falhando ou mais lenta depois do deploy do Bit.
- Erro 5xx recorrente em rotas que já existiam.
- Dado administrativo ou segredo aparecendo em resposta pública.
- Preço publicado sem fonte (zero ou US$ 1 artificial).
- Fila `integration_outbox` crescendo sem entregar por mais de 1 hora.

## 3. Rollback por sistema

### Kiryat Bit

| Nível | Ação | Tempo | Efeito |
|---|---|---|---|
| 1 | `IDENT_ENABLED=false` no painel + novo deploy | minutos | o Bit para de enviar ao Ident; eventos já enfileirados ficam guardados |
| 2 | *Instant Rollback* na Vercel para o deploy anterior | minutos | volta o código anterior; a tabela `integration_outbox` fica no banco, sem uso |
| 3 | `git revert` do merge na branch de produção + `npx vercel --prod` autorizado | dezenas de minutos | histórico preservado; nunca `reset --hard` nem *force-push* |

**Banco:** não há *down-migration*. A migration `0014` só cria uma tabela; o código anterior a ignora, então **não é preciso removê-la** para reverter. Apagar a tabela só com autorização e depois de exportar o conteúdo.

### Kiryat Ident

| Problema | Ação |
|---|---|
| Serviço com defeito | parar o processo. O Bit passa a enfileirar; nada se perde |
| Versão nova com defeito | voltar ao código anterior e reiniciar com o **mesmo** arquivo de dados e as mesmas chaves |
| Arquivo de dados corrompido | restaurar o último backup. Os eventos que o Bit já tinha entregado depois do backup precisam ser reenviados: o reenvio é idempotente |
| Credencial de serviço comprometida | revogar a credencial no Ident e emitir outra; os tokens são de curta duração |
| Chave de assinatura comprometida | marcar a chave como comprometida (invalida o que ela assinou) e gerar outra |

### Kiryat Scan

| Problema | Ação |
|---|---|
| Qualquer defeito | *Instant Rollback* (Vercel) ou parar o processo. Não há dado a restaurar |
| Preço incorreto | `KIRYAT_PRICE` vazio desliga o motor de preço; o restante continua |
| Provedor externo instável | retirar o provedor de `KIRYAT_PRICE`/`KIRYAT_POOLS`; o disjuntor já isola falhas sozinho |
| Chave de API vazada | retirar a entrada do arquivo de `KIRYAT_API_KEYS_FILE` e reiniciar |

## 4. Ordem do rollback completo

Inversa à do deploy: **Bit → Scan → Ident**.

1. Bit: `IDENT_ENABLED=false` e novo deploy. Conferir a criação de um token de teste.
2. Scan: rollback ou desligamento.
3. Ident: parar. **Guardar** o arquivo de dados e as chaves; não apagar.

## 5. Conferência depois do rollback

- `curl https://www.kiryatbit.com/health` e `/api/factory/status` com os valores esperados.
- Login de teste devolve 401 em JSON.
- Criação de token funciona pelo fluxo normal.
- Contar as linhas pendentes de `integration_outbox` e registrar o número, para reprocessar depois.

## 6. O que não tem volta

- Um token registrado no Ident e já lido por terceiros: o registro pode ser marcado como revogado, mas quem já leu, leu.
- Qualquer submissão feita a plataformas externas (nenhuma foi feita).
- Transações on-chain (nenhuma faz parte desta liberação).

## 7. Registro

Todo rollback entra em [12-HISTORICO-DE-ATUALIZACOES.md](12-HISTORICO-DE-ATUALIZACOES.md) e, se houve erro novo, em [11-ERROS-E-SOLUCOES.md](11-ERROS-E-SOLUCOES.md) como `ERR-xxx`.
