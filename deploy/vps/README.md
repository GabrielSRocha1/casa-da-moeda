# Deploy na VPS (Kiryat Ident e Kiryat Scan)

Arquivos prontos para copiar. Nenhum contém segredo. Pressupõe: código em `/opt/kiryat/repo`, usuário `kiryat`,
Traefik em modo host lendo `/docker/traefik/dynamic`, resolvedor `letsencrypt`.

| Serviço | Porta local | Domínio | Dados |
|---|---|---|---|
| Kiryat Ident | 127.0.0.1:8790 | ident.kiryatbit.com | /var/lib/kiryat-ident |
| Kiryat Scan | 127.0.0.1:8791 | scan.kiryatbit.com | /var/lib/kiryat-scan |

Ordem: Ident primeiro (administrador criado ANTES de ligar o serviço), depois Scan (cadastrado como cliente no Ident).
Atualizar depois (logado como root): o repositório pertence ao usuário `kiryat`, então o `git pull` roda como ele.
Como root, `git pull` direto falha com "detected dubious ownership"; não usar `safe.directory` nem puxar como root
(os arquivos novos ficariam com dono root).

```bash
sudo -u kiryat git -C /opt/kiryat/repo pull
systemctl restart kiryat-ident kiryat-scan
```

Sem `sudo` na máquina: `runuser -u kiryat -- git -C /opt/kiryat/repo pull`.
Backup obrigatório: `/var/lib/kiryat-ident` (registro e chaves de assinatura).

Cadastrar o Scan como cliente do Ident (serviço do Ident PARADO, variáveis de `/etc/kiryat/ident.env` carregadas):
`node scripts/add-service-client.js kiryat-scan "Kiryat Scan" tokens:read,verification:read /var/lib/kiryat-scan/ident-client.pem.pub`

## Kiryat Global Connect (api.kiryatbit.com)

**Executado pelo responsável em 2026-12-29 (UTC); conferido de fora por HTTP no mesmo dia.** Roteiro da Fase 8.
Quem executa é o responsável, como `root`. O serviço é só de leitura e não usa chave privada.
Relatório de liberação: [docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md](../../docs/KIRYAT_GLOBAL_CONNECT_LIBERACAO.md).

| Serviço | Porta local | Domínio | Dados |
|---|---|---|---|
| Kiryat Global Connect (API pública) | 127.0.0.1:8792 | api.kiryatbit.com | /var/lib/kiryat-connect |
| Área administrativa (opcional) | 127.0.0.1:8793 | nenhum: só por túnel SSH | — |

**Passo 1 — código e pasta de dados**

```bash
sudo -u kiryat git -C /opt/kiryat/repo pull
install -d -o kiryat -g kiryat -m 750 /var/lib/kiryat-connect
```

**Passo 2 — chave do RPC (própria deste serviço, não a do Scan)**

```bash
install -o kiryat -g kiryat -m 600 /dev/null /var/lib/kiryat-connect/helius.key
nano /var/lib/kiryat-connect/helius.key        # só a chave
sudo -u kiryat test -r /var/lib/kiryat-connect/helius.key && echo legivel     # conferir ANTES de ligar
```

**Passo 3 — configuração**

```bash
install -m 640 -g kiryat /opt/kiryat/repo/deploy/vps/connect.env.example /etc/kiryat/connect.env
```

**Passo 4 — área administrativa (opcional; pode ficar para depois)**

```bash
sudo -u kiryat node /opt/kiryat/repo/kiryat-connect/scripts/new-api-key.js operador
# o comando mostra a chave UMA vez (guardar num gerenciador de senhas) e a linha {"id":"operador","sha256":"..."}
install -o kiryat -g kiryat -m 600 /dev/null /var/lib/kiryat-connect/admin-keys.json
nano /var/lib/kiryat-connect/admin-keys.json   # colar a linha INTEIRA, com as chaves { }, entre colchetes: [ {"id":"operador","sha256":"..."} ]
python3 -m json.tool /var/lib/kiryat-connect/admin-keys.json   # conferir ANTES de ligar: sem erro = formato certo
nano /etc/kiryat/connect.env                   # tirar o # de KIRYAT_CONNECT_ADMIN_PORT e de KIRYAT_CONNECT_ADMIN_KEYS_FILE
```

**Passo 5 — ligar e conferir por dentro, ainda sem expor**

```bash
cp /opt/kiryat/repo/deploy/vps/kiryat-connect.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now kiryat-connect
sleep 20; systemctl is-active kiryat-connect                       # active
curl -s http://127.0.0.1:8792/v1/system/status | head -c 400       # registry.state "ok", tokens 2
cd /opt/kiryat/repo/kiryat-connect && sudo -u kiryat node scripts/consistency-check.js; echo "saida=$?"   # saida=0: igual ao Scan e ao Ident
```

Se `is-active` responder `activating`, o serviço está caindo e reiniciando: `journalctl -u kiryat-connect -n 30 --no-pager`.
Na implantação de 2026-12-29 isso aconteceu porque `admin-keys.json` foi gravado sem as chaves `{ }` e sem os colchetes.
No terminal, colar comandos curtos: linhas longas coladas quebraram em duas. **Não seguir para o passo 6 com `saida` diferente de 0.**

**Passo 6 — expor**

```bash
cp /opt/kiryat/repo/deploy/vps/traefik-kiryat-connect.yml /docker/traefik/dynamic/
sleep 30
curl -s https://api.kiryatbit.com/health                            # {"status":"ok",...}
curl -s -o /dev/null -w "%{http_code}\n" https://api.kiryatbit.com/v1/docs               # 200
curl -s -o /dev/null -w "%{http_code}\n" https://api.kiryatbit.com/admin/v1/overview     # 404: a área administrativa não é pública
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://api.kiryatbit.com/v1/tokens     # 405: só leitura
```

**Área administrativa, do seu computador:** `ssh -L 8793:127.0.0.1:8793 usuario@vps` e abrir `http://127.0.0.1:8793/admin`.

**Voltar atrás** (tira do ar sem tocar em Scan, Ident ou contratos; os dados ficam em `/var/lib/kiryat-connect`):

```bash
rm /docker/traefik/dynamic/traefik-kiryat-connect.yml      # deixa de ser público
systemctl disable --now kiryat-connect                     # para o serviço
```

**Atualizar depois de um `git pull`:** `systemctl restart kiryat-connect`.

## RPC da Helius no Scan

A chave fica num arquivo lido pelo próprio serviço (usuário `kiryat`), por isso vai em `/var/lib/kiryat-scan/`, não em
`/etc/kiryat/` (lá o serviço recebeu `EACCES` e o Scan ficou em 502 — 2026-12-28). Executado na VPS em 2026-12-28.

```bash
install -o kiryat -g kiryat -m 600 /dev/null /var/lib/kiryat-scan/helius.key
nano /var/lib/kiryat-scan/helius.key      # só a chave
echo 'KIRYAT_HELIUS_KEY_FILE=/var/lib/kiryat-scan/helius.key' >> /etc/kiryat/scan.env
sudo -u kiryat test -r /var/lib/kiryat-scan/helius.key && echo legivel    # conferir ANTES de reiniciar
systemctl restart kiryat-scan
```

Conferir: `curl -s https://scan.kiryatbit.com/api/v1/providers/external` → `helius` na lista de provedores com
`"auth":"key-configured"` e fora de `notConfigured`. Se o Scan não subir: `journalctl -u kiryat-scan -n 30 --no-pager`.

No Ident o RPC é `KIRYAT_RPC_SOLANA` em `/etc/kiryat/ident.env` (URLs separadas por vírgula, com fallback). Em 2026-12-28 o
responsável confirmou que está na Helius; nenhuma rota pública mostra o RPC em uso, então conferir é ler o arquivo na VPS.

## Armazenamento dos metadados do Ident (dois destinos)

O painel (Metadados → "Gerar e publicar logo + JSON") grava o logo e o JSON em dois destinos. Variáveis em
`ident-storage.env.example`. **Ainda não conferido na VPS**: os comandos do IPFS abaixo não foram executados por quem os escreveu.

**Destino 1 — pasta na VPS.** O Ident grava em `/var/lib/kiryat-ident/cdn` e serve os arquivos em
`https://ident.kiryatbit.com/files/<sha256>.<svg|json>` (só leitura; o conteúdo é conferido contra o nome). Não precisa de
servidor web à parte nem de regra nova no Traefik.

```bash
install -d -o kiryat -g kiryat -m 750 /var/lib/kiryat-ident/cdn
```

**Destino 2 — nó IPFS (Kubo) em Docker.** API (5001) e gateway (8081) só em `127.0.0.1`; a porta 4001 é a de troca com a
rede IPFS (sem ela aberta no firewall, o arquivo fica guardado no nó mas outros gateways podem não achá-lo).

```bash
install -d -m 700 /var/lib/kiryat-ipfs
docker run -d --name kiryat-ipfs --restart unless-stopped --memory 768m \
  -e IPFS_PROFILE=lowpower \
  -v /var/lib/kiryat-ipfs:/data/ipfs \
  -p 127.0.0.1:5001:5001 -p 127.0.0.1:8081:8080 -p 4001:4001 -p 4001:4001/udp \
  ipfs/kubo:latest
curl -s -X POST http://127.0.0.1:5001/api/v0/id | head -c 200    # deve devolver o ID do nó
```

Depois: acrescentar as quatro variáveis a `/etc/kiryat/ident.env`, `systemctl restart kiryat-ident` e conferir
`curl -s https://ident.kiryatbit.com/api/v1/health` → `"storages":["cdn","ipfs"]`.

Limites: os dois destinos ficam na mesma máquina, então protegem contra arquivo corrompido ou serviço parado, não contra a
perda da VPS. Backup: `/var/lib/kiryat-ident` (já obrigatório) e `/var/lib/kiryat-ipfs`. A conferência de hash do IPFS lê
pelo gateway local, ou seja, confirma o conteúdo guardado, não que ele esteja acessível por gateways públicos.
