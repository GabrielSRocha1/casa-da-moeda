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
