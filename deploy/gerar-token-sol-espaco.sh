#!/usr/bin/env bash
# Roda na VPS: gera um token da Sol preso a um espaço que não é o pessoal (ex.:
# a PUSH). O valor nunca é impresso — vai para um arquivo legível só pelo dono,
# na chave FLOW_API_TOKEN_<NOME>. No .env do Flow ficam só o hash e o espaço:
# SOL_TOKEN_HASH_<NOME> e SOL_ESPACO_ID_<NOME>. O token pessoal não muda.
#
#   bash deploy/gerar-token-sol-espaco.sh PUSH <id do espaço> [arquivo de saída]
#
# Rodar de novo troca o token desse espaço (o anterior para de valer). Para
# desligar, apague as duas linhas do .env e rode `docker compose up -d app`.
set -euo pipefail
cd "$(dirname "$0")/.."
NOME="${1:?informe o nome (ex.: PUSH)}"
ESPACO="${2:?informe o id do espaço}"
SAIDA="${3:-$HOME/sol-flow-token-${NOME,,}.json}"
[[ "$NOME" =~ ^[A-Z0-9]+$ ]] || { echo "Nome só com letras maiúsculas e números." >&2; exit 1; }
umask 077

TOKEN=$(openssl rand -hex 32)
HASH=$(printf %s "$TOKEN" | sha256sum | cut -d' ' -f1)
printf '{"FLOW_API_TOKEN_%s": "%s"}\n' "$NOME" "$TOKEN" > "$SAIDA"
chmod 600 "$SAIDA"
unset TOKEN

sed -i "/^SOL_TOKEN_HASH_${NOME}=/d; /^SOL_ESPACO_ID_${NOME}=/d" .env
printf '\nSOL_TOKEN_HASH_%s=%s\nSOL_ESPACO_ID_%s=%s\n' "$NOME" "$HASH" "$NOME" "$ESPACO" >> .env
docker compose up -d app
echo "Token gravado em $SAIDA"
