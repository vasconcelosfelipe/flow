#!/usr/bin/env bash
# Roda na VPS: gera o token da Sol e liga a API. O valor nunca é impresso — vai
# para um arquivo legível só pelo dono, que a sessão da Sol move para o
# container dela. No .env do Flow fica apenas o hash.
#
#   bash deploy/gerar-token-sol.sh <id do espaço pessoal> [arquivo de saída]
#
# Rodar de novo troca o token (o anterior para de valer). Para desligar a API,
# apague SOL_TOKEN_HASH do .env e rode `docker compose up -d app`.
set -euo pipefail
cd "$(dirname "$0")/.."
ESPACO="${1:?informe o id do espaço pessoal}"
SAIDA="${2:-$HOME/sol-flow-secrets.json}"
umask 077

TOKEN=$(openssl rand -hex 32)
HASH=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)
printf '{"FLOW_API_URL": "https://flow.soduscore.com/api/sol", "FLOW_API_TOKEN": "%s"}\n' "$TOKEN" > "$SAIDA"
chmod 600 "$SAIDA"

sed -i '/^SOL_TOKEN_HASH=/d; /^SOL_ESPACO_ID=/d' .env
printf '\nSOL_TOKEN_HASH=%s\nSOL_ESPACO_ID=%s\n' "$HASH" "$ESPACO" >> .env
docker compose up -d app
echo "Token gravado em $SAIDA"
