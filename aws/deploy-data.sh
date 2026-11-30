#!/usr/bin/env bash
# Backend de dados do sistema (o que troca a demonstração pelo uso real). Idempotente.
#
#   DynamoDB  $NAME-data-2026.2      dados de cada EJ (ver server/storage.ts)
#   Lambda    $NAME-data-api         server/handler.ts, empacotado com esbuild
#   HTTP API  $NAME-api              GET /me e ANY /{proxy+} com o autorizador JWT do Cognito;
#                                    POST /signup e GET /signup/cnpj-taken públicos
#
# Requer aws/deploy.sh já executado. Uso: AWS_PROFILE=learner-lab ./aws/deploy-data.sh
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="${NAME:-tobiasff}"
REGION="${AWS_REGION:-us-east-1}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""

TABLE="$NAME-data-2026.2"
FN="$NAME-data-api"
HTTP_NAME="$NAME-api"
POOL_NAME="$NAME-users"
OUT=.claude-out/data-api

log() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
none() { [[ -z "$1" || "$1" == "None" ]]; }

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 \
  --query "UserPools[?Name=='$POOL_NAME'].Id | [0]" --output text)

log "Bundle"
rm -rf "$OUT" && mkdir -p "$OUT"
npx esbuild server/handler.ts --bundle --platform=node --format=esm --target=node22 \
  --tsconfig=tsconfig.app.json --external:'@aws-sdk/*' '--define:import.meta.env={}' \
  --banner:js="import { createRequire } from 'module'; const require = createRequire(import.meta.url);" \
  --outfile="$OUT/index.mjs" --log-level=warning
(cd "$OUT" && zip -q data-api.zip index.mjs)

log "DynamoDB $TABLE"
if ! aws dynamodb describe-table --table-name "$TABLE" >/dev/null 2>&1; then
  aws dynamodb create-table --table-name "$TABLE" \
    --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
    --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$TABLE"
fi

log "Lambda $FN"
ENV="{\"Variables\":{\"DATA_TABLE\":\"$TABLE\",\"COGNITO_USER_POOL_ID\":\"$POOL_ID\"}}"
if aws lambda get-function --function-name "$FN" >/dev/null 2>&1; then
  aws lambda update-function-code --function-name "$FN" --zip-file "fileb://$OUT/data-api.zip" >/dev/null
  aws lambda wait function-updated --function-name "$FN"
  aws lambda update-function-configuration --function-name "$FN" --environment "$ENV" >/dev/null
else
  aws lambda create-function --function-name "$FN" --runtime nodejs22.x --handler index.handler \
    --role "arn:aws:iam::$ACCOUNT_ID:role/LabRole" --zip-file "fileb://$OUT/data-api.zip" \
    --timeout 20 --memory-size 512 --environment "$ENV" >/dev/null
fi
aws lambda wait function-updated --function-name "$FN" 2>/dev/null || aws lambda wait function-active --function-name "$FN"
FN_ARN=$(aws lambda get-function --function-name "$FN" --query Configuration.FunctionArn --output text)

log "Rotas em $HTTP_NAME"
API_ID=$(aws apigatewayv2 get-apis --query "Items[?Name=='$HTTP_NAME'].ApiId | [0]" --output text)
aws apigatewayv2 update-api --api-id "$API_ID" --cors-configuration \
  'AllowOrigins=*,AllowMethods=GET,POST,PUT,PATCH,DELETE,OPTIONS,AllowHeaders=authorization,content-type,MaxAge=3600' >/dev/null
AUTH_ID=$(aws apigatewayv2 get-authorizers --api-id "$API_ID" \
  --query "Items[?Name=='cognito'].AuthorizerId | [0]" --output text)
INT_ID=$(aws apigatewayv2 get-integrations --api-id "$API_ID" \
  --query "Items[?IntegrationUri=='$FN_ARN'].IntegrationId | [0]" --output text)
if none "$INT_ID"; then
  INT_ID=$(aws apigatewayv2 create-integration --api-id "$API_ID" --integration-type AWS_PROXY \
    --integration-uri "$FN_ARN" --payload-format-version 2.0 --query IntegrationId --output text)
fi
route() { # "MÉTODO /caminho" auth|public
  if none "$(aws apigatewayv2 get-routes --api-id "$API_ID" --query "Items[?RouteKey=='$1'].RouteId | [0]" --output text)"; then
    if [[ "$2" == auth ]]; then
      aws apigatewayv2 create-route --api-id "$API_ID" --route-key "$1" --target "integrations/$INT_ID" \
        --authorization-type JWT --authorizer-id "$AUTH_ID" >/dev/null
    else
      aws apigatewayv2 create-route --api-id "$API_ID" --route-key "$1" --target "integrations/$INT_ID" >/dev/null
    fi
  fi
}
route "GET /me" auth
route "ANY /{proxy+}" auth
# The ANY route requires a token, and a browser preflight carries none.
route "OPTIONS /{proxy+}" public
route "POST /signup" public
route "GET /signup/cnpj-taken" public
aws lambda add-permission --function-name "$FN" --statement-id apigw-data \
  --action lambda:InvokeFunction --principal apigateway.amazonaws.com \
  --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$API_ID/*" >/dev/null 2>&1 || true

log "Pronto: https://api.$NAME.feliz.web.ufersa.dev.br"
