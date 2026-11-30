"""Chat do site — o agente Strands "Hora Certa" atrás da API WebSocket.

Rotas: $connect, $disconnect e $default apontam para cá. O $connect já chega
autenticado: a API tem um autorizador Lambda (aws/lambda/chat-authorizer) que
valida o token JWT do Cognito enviado em ?token= e entrega o `sub` do usuário
em requestContext.authorizer — em toda mensagem daquela conexão.

Memória: S3SessionManager do Strands, uma sessão por usuário (o `sub` do
Cognito), em s3://$MEMORY_BUCKET/agent-memory/. O agente lembra da conversa
mesmo depois de recarregar a página ou entrar de novo.

Cliente → servidor:  { "message": "..." }
Servidor → cliente:  {"type":"start"} · {"type":"chunk","message":"..."} ·
                     {"type":"end"} · {"type":"error","message":"..."}

Ambiente: GEMINI_API_KEY, MEMORY_BUCKET, GEMINI_MODEL (opcional).
Runtime: Python 3.13 · Handler: handler.handler · Role: LabRole · Timeout 60 s.
O pacote leva horacerta_agent.py (agents/horacerta) e as dependências — ver
aws/deploy-agent.sh.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os

import boto3
from strands.session.s3_session_manager import S3SessionManager

from horacerta_agent import SYSTEM_PROMPT, build_agent

log = logging.getLogger()
log.setLevel(logging.INFO)

REGION = os.environ.get("AWS_REGION", "us-east-1")
MEMORY_BUCKET = os.environ["MEMORY_BUCKET"]
MAX_MESSAGE_LENGTH = 2000

SITE_PROMPT = (
    SYSTEM_PROMPT
    + """

Você também é o assistente do AltoTech Manager, um sistema de gestão para
empresas juniores (metas, funil comercial, projetos, horas, fluxo de caixa e
relatórios). Se não souber algo sobre os dados do usuário, diga que não tem
acesso a eles. Para listas, use linhas começando com "- "."""
)


def _sender(request_context: dict):
    # Montado com o id da API, não com o domainName: pelo domínio próprio
    # (chat.tobiasff…) o mapeamento não tem o estágio no caminho e
    # /@connections não existiria ali.
    client = boto3.client(
        "apigatewaymanagementapi",
        endpoint_url=(
            f"https://{request_context['apiId']}.execute-api.{REGION}"
            f".amazonaws.com/{request_context['stage']}"
        ),
    )
    connection_id = request_context["connectionId"]

    def send(payload: dict) -> None:
        client.post_to_connection(
            ConnectionId=connection_id, Data=json.dumps(payload).encode()
        )

    return send


# What the widget shows while a tool runs, before any text exists.
TOOL_PROGRESS = {
    "hora_certa_brasil": "Consultando o relógio oficial do NTP.br…",
}


async def _answer(user_id: str, message: str, send) -> None:
    send({"type": "status", "message": "Lembrando da nossa conversa…"})
    memory = S3SessionManager(
        session_id=user_id, bucket=MEMORY_BUCKET, prefix="agent-memory"
    )
    agent = build_agent(
        session_manager=memory, system_prompt=SITE_PROMPT, callback_handler=None
    )
    send({"type": "status", "message": "Pensando…"})
    announced: set[str] = set()
    async for event in agent.stream_async(message):
        tool = event.get("current_tool_use") or {}
        name = tool.get("name") if isinstance(tool, dict) else None
        if name and name not in announced:
            announced.add(name)
            send({"type": "status", "message": TOOL_PROGRESS.get(name, "Consultando uma ferramenta…")})
        text = event.get("data")
        if isinstance(text, str) and text:
            send({"type": "chunk", "message": text})


def handler(event, context):
    request_context = event["requestContext"]
    route = request_context.get("routeKey")

    if route in ("$connect", "$disconnect"):
        return {"statusCode": 200}

    authorizer = request_context.get("authorizer") or {}
    user_id = authorizer.get("sub") or authorizer.get("principalId")
    if not user_id:
        return {"statusCode": 401}

    send = _sender(request_context)

    try:
        body = json.loads(event.get("body") or "{}")
    except json.JSONDecodeError:
        body = {}
    message = str(body.get("message") or "").strip()
    if not message:
        send({"type": "error", "message": "Mensagem vazia."})
        return {"statusCode": 200}
    if len(message) > MAX_MESSAGE_LENGTH:
        send({"type": "error", "message": f"Mensagem passa de {MAX_MESSAGE_LENGTH} caracteres."})
        return {"statusCode": 200}

    send({"type": "start"})
    try:
        asyncio.run(_answer(user_id, message, send))
        send({"type": "end"})
    except Exception:  # noqa: BLE001 — qualquer falha vira uma mensagem ao usuário
        log.exception("agent failure", extra={"user": user_id})
        send({"type": "error", "message": "O assistente não conseguiu responder agora. Tente de novo."})
    return {"statusCode": 200}
