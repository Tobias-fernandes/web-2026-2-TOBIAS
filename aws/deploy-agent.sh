#!/usr/bin/env bash
# Projeto final — chat de IA e domínios próprios. Idempotente.
#
#   S3 bucket        $NAME-agent-memory-2026.2   memória do agente (uma sessão por usuário)
#   Lambda (Node)    $NAME-chat-authorizer       valida o JWT do Cognito no $connect
#   Lambda (Python)  $NAME-chat-agent            agente Strands (agents/horacerta)
#   WebSocket API    $NAME-chat                  $connect (autorizador) · $disconnect · $default
#   ACM              api.$ZONE e chat.$ZONE      validados por DNS no Route 53
#   Domínios         api.$ZONE  → HTTP API $NAME-api ($default)
#                    chat.$ZONE → WebSocket API $NAME-chat (prod)
#
# Requer: aws/deploy.sh já executado (Cognito e HTTP API), aws/.secrets.env com
# GEMINI_API_KEY, e o pacote Python montado (ver build_agent_zip abaixo).
# Uso: AWS_PROFILE=learner-lab ./aws/deploy-agent.sh
set -euo pipefail
cd "$(dirname "$0")/.."

NAME="${NAME:-tobiasff}"
GROUP="${GROUP:-feliz}"
REGION="${AWS_REGION:-us-east-1}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION" AWS_PAGER=""

ZONE="$NAME.$GROUP.web.ufersa.dev.br"
MEMORY_BUCKET="$NAME-agent-memory-2026.2"
AUTH_FN="$NAME-chat-authorizer"
AGENT_FN="$NAME-chat-agent"
WS_NAME="$NAME-chat"
HTTP_NAME="$NAME-api"
POOL_NAME="$NAME-users"
CLIENT_NAME="AltoTechManager"
BUILD=.claude-out/agent-build

[[ -f aws/.secrets.env ]] && set -a && . aws/.secrets.env && set +a
: "${GEMINI_API_KEY:?GEMINI_API_KEY ausente em aws/.secrets.env}"

log() { printf '\n\033[1;35m==> %s\033[0m\n' "$*"; }
none() { [[ -z "$1" || "$1" == "None" ]]; }

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
ROLE_ARN="arn:aws:iam::$ACCOUNT_ID:role/LabRole"

POOL_ID=$(aws cognito-idp list-user-pools --max-results 60 \
  --query "UserPools[?Name=='$POOL_NAME'].Id | [0]" --output text)
CLIENT_ID=$(aws cognito-idp list-user-pool-clients --user-pool-id "$POOL_ID" \
  --query "UserPoolClients[?ClientName=='$CLIENT_NAME'].ClientId | [0]" --output text)
HOSTED_ZONE=$(aws route53 list-hosted-zones-by-name --dns-name "$ZONE" \
  --query "HostedZones[?Name=='$ZONE.'].Id | [0]" --output text | sed 's|/hostedzone/||')
log "Conta $ACCOUNT_ID · pool $POOL_ID · client $CLIENT_ID · zona $HOSTED_ZONE"

# --- pacote Python ------------------------------------------------------------
build_agent_zip() {
  rm -rf "$BUILD" && mkdir -p "$BUILD/pkg"
  agents/horacerta/.venv/bin/python -m pip install -q --target "$BUILD/pkg" \
    --platform manylinux2014_x86_64 --implementation cp --python-version 3.13 \
    --only-binary=:all: -r agents/horacerta/requirements.txt
  # boto3/botocore já vêm no runtime do Lambda.
  rm -rf "$BUILD"/pkg/{boto3,botocore,s3transfer}
  find "$BUILD/pkg" -name __pycache__ -prune -exec rm -rf {} +
  cp aws/lambda/agent/handler.py aws/lambda/agent/data_tools.py agents/horacerta/horacerta_agent.py "$BUILD/pkg/"
  (cd "$BUILD/pkg" && zip -qr ../agent.zip .)
}
log "Pacote do agente"
build_agent_zip
(cd aws/lambda/chat-authorizer && zip -qr "../../../$BUILD/authorizer.zip" .)

upsert_lambda() { # nome runtime handler zip timeout memória env-json
  if aws lambda get-function --function-name "$1" >/dev/null 2>&1; then
    aws lambda update-function-code --function-name "$1" --zip-file "fileb://$4" >/dev/null
    aws lambda wait function-updated --function-name "$1"
    aws lambda update-function-configuration --function-name "$1" --runtime "$2" \
      --handler "$3" --timeout "$5" --memory-size "$6" --environment "$7" >/dev/null
  else
    aws lambda create-function --function-name "$1" --runtime "$2" --handler "$3" \
      --role "$ROLE_ARN" --zip-file "fileb://$4" --timeout "$5" --memory-size "$6" \
      --environment "$7" >/dev/null
  fi
  aws lambda wait function-updated --function-name "$1" 2>/dev/null ||
    aws lambda wait function-active --function-name "$1"
}

# --- memória ------------------------------------------------------------------
log "S3 $MEMORY_BUCKET"
aws s3api head-bucket --bucket "$MEMORY_BUCKET" 2>/dev/null ||
  aws s3api create-bucket --bucket "$MEMORY_BUCKET" >/dev/null
aws s3api put-public-access-block --bucket "$MEMORY_BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

# --- Lambdas ------------------------------------------------------------------
log "Lambda $AUTH_FN"
upsert_lambda "$AUTH_FN" nodejs22.x index.handler "$BUILD/authorizer.zip" 10 256 \
  "{\"Variables\":{\"COGNITO_USER_POOL_ID\":\"$POOL_ID\",\"COGNITO_CLIENT_ID\":\"$CLIENT_ID\"}}"
log "Lambda $AGENT_FN"
upsert_lambda "$AGENT_FN" python3.13 handler.handler "$BUILD/agent.zip" 60 1024 \
  "{\"Variables\":{\"GEMINI_API_KEY\":\"$GEMINI_API_KEY\",\"MEMORY_BUCKET\":\"$MEMORY_BUCKET\",\"GEMINI_MODEL\":\"${GEMINI_MODEL:-gemini-3.5-flash-lite}\",\"DATA_FUNCTION\":\"$NAME-data-api\",\"COGNITO_USER_POOL_ID\":\"$POOL_ID\"}}"
AUTH_ARN=$(aws lambda get-function --function-name "$AUTH_FN" --query Configuration.FunctionArn --output text)
AGENT_ARN=$(aws lambda get-function --function-name "$AGENT_FN" --query Configuration.FunctionArn --output text)
lambda_uri() { echo "arn:aws:apigateway:$REGION:lambda:path/2015-03-31/functions/$1/invocations"; }

# --- WebSocket API ------------------------------------------------------------
log "WebSocket API $WS_NAME"
WS_ID=$(aws apigatewayv2 get-apis --query "Items[?Name=='$WS_NAME'].ApiId | [0]" --output text)
if none "$WS_ID"; then
  WS_ID=$(aws apigatewayv2 create-api --name "$WS_NAME" --protocol-type WEBSOCKET \
    --route-selection-expression '$request.body.action' --query ApiId --output text)
fi
WS_AUTH=$(aws apigatewayv2 get-authorizers --api-id "$WS_ID" \
  --query "Items[?Name=='cognito-jwt'].AuthorizerId | [0]" --output text)
if none "$WS_AUTH"; then
  WS_AUTH=$(aws apigatewayv2 create-authorizer --api-id "$WS_ID" --name cognito-jwt \
    --authorizer-type REQUEST --authorizer-uri "$(lambda_uri "$AUTH_ARN")" \
    --identity-source 'route.request.querystring.token' --query AuthorizerId --output text)
fi
WS_INT=$(aws apigatewayv2 get-integrations --api-id "$WS_ID" --query 'Items[0].IntegrationId' --output text)
if none "$WS_INT"; then
  WS_INT=$(aws apigatewayv2 create-integration --api-id "$WS_ID" --integration-type AWS_PROXY \
    --integration-uri "$(lambda_uri "$AGENT_ARN")" --query IntegrationId --output text)
fi
for ROUTE in '$connect' '$disconnect' '$default'; do
  RID=$(aws apigatewayv2 get-routes --api-id "$WS_ID" --query "Items[?RouteKey=='$ROUTE'].RouteId | [0]" --output text)
  if none "$RID"; then
    if [[ "$ROUTE" == '$connect' ]]; then
      aws apigatewayv2 create-route --api-id "$WS_ID" --route-key "$ROUTE" \
        --target "integrations/$WS_INT" --authorization-type CUSTOM --authorizer-id "$WS_AUTH" >/dev/null
    else
      aws apigatewayv2 create-route --api-id "$WS_ID" --route-key "$ROUTE" \
        --target "integrations/$WS_INT" >/dev/null
    fi
  fi
done
if aws apigatewayv2 get-stage --api-id "$WS_ID" --stage-name prod >/dev/null 2>&1; then
  aws apigatewayv2 create-deployment --api-id "$WS_ID" --stage-name prod >/dev/null
else
  aws apigatewayv2 create-stage --api-id "$WS_ID" --stage-name prod --auto-deploy >/dev/null
fi
for P in "$AUTH_FN:apigw-chat-auth" "$AGENT_FN:apigw-chat"; do
  aws lambda add-permission --function-name "${P%%:*}" --statement-id "${P##*:}" \
    --action lambda:InvokeFunction --principal apigateway.amazonaws.com \
    --source-arn "arn:aws:execute-api:$REGION:$ACCOUNT_ID:$WS_ID/*" >/dev/null 2>&1 || true
done

# --- certificados -------------------------------------------------------------
cert_for() { # domínio → ARN emitido (cria e valida por DNS se preciso)
  local arn
  arn=$(aws acm list-certificates --certificate-statuses ISSUED PENDING_VALIDATION \
    --query "CertificateSummaryList[?DomainName=='$1'].CertificateArn | [0]" --output text)
  if none "$arn"; then
    arn=$(aws acm request-certificate --domain-name "$1" --validation-method DNS \
      --query CertificateArn --output text)
    sleep 8
  fi
  if [[ "$(aws acm describe-certificate --certificate-arn "$arn" --query Certificate.Status --output text)" != ISSUED ]]; then
    local rec
    rec=$(aws acm describe-certificate --certificate-arn "$arn" \
      --query 'Certificate.DomainValidationOptions[0].ResourceRecord' --output json)
    aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE" --change-batch "$(python3 -c "
import json,sys; r=json.loads(sys.argv[1])
print(json.dumps({'Changes':[{'Action':'UPSERT','ResourceRecordSet':{'Name':r['Name'],'Type':r['Type'],'TTL':300,'ResourceRecords':[{'Value':r['Value']}]}}]}))" "$rec")" >/dev/null
    aws acm wait certificate-validated --certificate-arn "$arn" >&2
  fi
  echo "$arn"
}

custom_domain() { # domínio api-id estágio
  local cert target zone
  cert=$(cert_for "$1")
  if ! aws apigatewayv2 get-domain-name --domain-name "$1" >/dev/null 2>&1; then
    aws apigatewayv2 create-domain-name --domain-name "$1" \
      --domain-name-configurations "CertificateArn=$cert,EndpointType=REGIONAL,SecurityPolicy=TLS_1_2" >/dev/null
  fi
  if none "$(aws apigatewayv2 get-api-mappings --domain-name "$1" --query 'Items[0].ApiMappingId' --output text)"; then
    aws apigatewayv2 create-api-mapping --domain-name "$1" --api-id "$2" --stage "$3" >/dev/null
  fi
  read -r target zone < <(aws apigatewayv2 get-domain-name --domain-name "$1" \
    --query 'DomainNameConfigurations[0].[ApiGatewayDomainName,HostedZoneId]' --output text)
  aws route53 change-resource-record-sets --hosted-zone-id "$HOSTED_ZONE" --change-batch \
    "{\"Changes\":[{\"Action\":\"UPSERT\",\"ResourceRecordSet\":{\"Name\":\"$1\",\"Type\":\"A\",\"AliasTarget\":{\"HostedZoneId\":\"$zone\",\"DNSName\":\"$target\",\"EvaluateTargetHealth\":false}}}]}" >/dev/null
}

HTTP_ID=$(aws apigatewayv2 get-apis --query "Items[?Name=='$HTTP_NAME'].ApiId | [0]" --output text)
log "Domínio api.$ZONE → $HTTP_NAME"
custom_domain "api.$ZONE" "$HTTP_ID" '$default'
log "Domínio chat.$ZONE → $WS_NAME"
custom_domain "chat.$ZONE" "$WS_ID" prod

log "Pronto"
echo "VITE_API_URL=https://api.$ZONE"
echo "VITE_CHAT_WS_URL=wss://chat.$ZONE"
