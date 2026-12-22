#!/usr/bin/env sh
# Exemplos em curl. Ajuste BASE (sandbox local: http://127.0.0.1:8395/v1) e MINT.
BASE="${BASE:-https://{KIRYAT_API_URL}/v1}"
MINT="${MINT:-DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK}"

curl -s "$BASE/tokens"                              # todos os tokens
curl -s "$BASE/tokens/$MINT"                        # um token
curl -s "$BASE/tokens/$MINT/price"                  # valor de resgate + preço do contrato
curl -s "$BASE/tokens/$MINT/supply"
curl -s "$BASE/tokens/$MINT/reserves"
curl -s "$BASE/tokens/$MINT/identity"
curl -s "$BASE/tokens/$MINT/history?limit=10"
curl -s "$BASE/supply/$MINT/total"                  # texto puro
curl -s "$BASE/supply/$MINT/circulating"            # texto puro
curl -s "$BASE/tokenlist.json"
curl -s "$BASE/status"

# só baixa de novo se mudou
ETAG=$(curl -sI "$BASE/tokens/$MINT" | tr -d '\r' | awk 'tolower($1)=="etag:"{print $2}')
curl -s -o /dev/null -w "%{http_code}\n" -H "If-None-Match: $ETAG" "$BASE/tokens/$MINT"    # 304

# webhooks (chave no ambiente, nunca no comando nem no código)
curl -s -X POST "$BASE/webhooks" -H "Authorization: Bearer $KIRYAT_API_KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://seu-servidor.example/kiryat","events":["token.status_changed","token.reserve_changed"]}'
# curl -s -X DELETE "$BASE/webhooks/<id>" -H "Authorization: Bearer $KIRYAT_API_KEY"
