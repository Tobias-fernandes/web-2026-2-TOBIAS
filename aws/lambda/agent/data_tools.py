"""Ferramentas que ligam o agente do chat aos dados da EJ de quem está logado.

Todas são de leitura. Elas não falam com o DynamoDB por conta própria: invocam
a Lambda da API de dados (DATA_FUNCTION) com o e-mail do usuário, exatamente
como o site faz via api.<site>. Assim o agente vê a mesma EJ, os mesmos
números e os mesmos relatórios da tela — e nunca a empresa de outra pessoa.

O financeiro e a carga da equipe seguem as permissões do site
(src/domain/access/permissions.ts): só presidência, vice-presidência e
diretores veem.
"""

from __future__ import annotations

import json
import os
from urllib.parse import urlencode

import boto3
from strands import tool

DATA_FUNCTION = os.environ.get("DATA_FUNCTION", "")
USER_POOL_ID = os.environ.get("COGNITO_USER_POOL_ID", "")
MAX_ITEMS = 40

_lambda = boto3.client("lambda")
_cognito = boto3.client("cognito-idp")
_email_cache: dict[str, str] = {}

# Rótulos em português, como o site mostra.
PROJECT_STATUS = {
    "planning": "planejamento", "inProgress": "em andamento", "review": "em revisão",
    "delivered": "entregue", "cancelled": "cancelado",
}
ROLES = {
    "president": "presidente", "vicePresident": "vice-presidente", "director": "diretor(a)",
    "manager": "gerente de projeto", "consultant": "consultor(a)", "trainee": "trainee",
}
LEADS = {"president", "vicePresident", "director"}


def email_for(username: str) -> str | None:
    """O e-mail do usuário do Cognito (o token de acesso não traz o e-mail)."""
    if not username:
        return None
    if username not in _email_cache:
        user = _cognito.admin_get_user(UserPoolId=USER_POOL_ID, Username=username)
        attrs = {a["Name"]: a["Value"] for a in user.get("UserAttributes", [])}
        if not attrs.get("email"):
            return None
        _email_cache[username] = attrs["email"].lower()
    return _email_cache[username]


def _reais(cents) -> str:
    value = (cents or 0) / 100
    return "R$ " + f"{value:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


def _money(data):
    """Troca todo campo `...Cents` por `..._reais` já formatado."""
    if isinstance(data, list):
        return [_money(item) for item in data]
    if isinstance(data, dict):
        out = {}
        for key, value in data.items():
            if key.endswith("Cents") and isinstance(value, (int, float)):
                out[key[: -len("Cents")] + "_reais"] = _reais(value)
            else:
                out[key] = _money(value)
        return out
    return data


class DataClient:
    """Chamadas à API de dados em nome de um usuário."""

    def __init__(self, email: str):
        self.email = email
        self._cache: dict[str, object] = {}

    def get(self, path: str, **query):
        query = {k: v for k, v in query.items() if v not in (None, "")}
        key = path + "?" + urlencode(query)
        if key in self._cache:
            return self._cache[key]
        event = {
            "rawPath": path,
            "rawQueryString": urlencode(query),
            "requestContext": {
                "http": {"method": "GET"},
                "authorizer": {"jwt": {"claims": {"email": self.email}}},
            },
        }
        res = _lambda.invoke(FunctionName=DATA_FUNCTION, Payload=json.dumps(event).encode())
        payload = json.loads(res["Payload"].read() or b"{}")
        body = json.loads(payload.get("body") or "null")
        if payload.get("statusCode", 500) >= 400:
            message = body.get("message") if isinstance(body, dict) else None
            raise RuntimeError(message or "A API de dados recusou a consulta.")
        self._cache[key] = body
        return body

    # Contexto usado por várias ferramentas ---------------------------------

    def me(self) -> dict:
        return self.get("/me")["profile"]

    def active_cycle(self) -> dict | None:
        cycles = self.get("/cycles") or []
        active = [c for c in cycles if c.get("status") == "active"]
        return (active or sorted(cycles, key=lambda c: c.get("startsAt", ""), reverse=True) or [None])[0]

    def names(self, path: str, field: str = "name") -> dict[str, str]:
        return {item["id"]: item.get(field, "") for item in self.get(path) or []}


def make_data_tools(client: DataClient) -> list:
    """As ferramentas, presas ao usuário desta conversa."""

    def can_see_all() -> bool:
        return client.me().get("role") in LEADS

    @tool
    def resumo_da_gestao() -> dict:
        """Números da gestão atual da EJ: faturamento contratado e recebido, horas
        lançadas, projetos (em andamento, entregues, em planejamento), membros e
        clientes ativos, funil em aberto, satisfação média e o andamento de cada meta."""
        cycle = client.active_cycle()
        if not cycle:
            return {"aviso": "A EJ ainda não tem uma gestão cadastrada."}
        metrics = client.get("/reports/dashboard", cycleId=cycle["id"])
        progress = client.get(f"/reports/cycles/{cycle['id']}/progress") or {}
        goals = [
            {
                "meta": g["label"],
                "alvo": _reais(g["target"]) if g["format"] == "money" else g["target"],
                "atual": _reais(g["current"]) if g["format"] == "money" else g["current"],
                "percentual": f"{round(g['ratio'] * 100)}%",
            }
            for g in progress.get("goals", [])
        ]
        return {
            "gestao": progress.get("cycleName"),
            "inicio": cycle.get("startsAt"),
            "fim_previsto": progress.get("endsAt"),
            "percentual_do_ano_decorrido": f"{round((progress.get('elapsed') or 0) * 100)}%",
            "numeros": _money(metrics),
            "metas": goals,
        }

    @tool
    def listar_projetos(status: str = "") -> list:
        """Projetos da gestão atual, com cliente, situação, valor do contrato,
        prazo e responsável.

        Args:
            status: Filtro opcional: planning, inProgress, review, delivered
                ou cancelled. Vazio traz todos.
        """
        cycle = client.active_cycle()
        projects = client.get("/projects", cycleId=cycle and cycle["id"], status=status) or []
        clients = client.names("/clients")
        members = client.names("/members")
        return [
            {
                "projeto": p["name"],
                "cliente": clients.get(p.get("clientId"), "—"),
                "situacao": PROJECT_STATUS.get(p.get("status"), p.get("status")),
                "etapa": p.get("stage"),
                "valor": _reais(p.get("contractValueCents")),
                "inicio": p.get("startedAt"),
                "prazo": p.get("dueAt"),
                "responsavel": members.get(p.get("ownerId"), "—"),
                "nps": p.get("npsScore"),
            }
            for p in projects[:MAX_ITEMS]
        ]

    @tool
    def funil_comercial() -> dict:
        """O funil de vendas da gestão atual: quantidade e valor por etapa, e as
        negociações em aberto com cliente, valor e previsão de fechamento."""
        cycle = client.active_cycle()
        cycle_id = cycle and cycle["id"]
        summary = client.get("/reports/funnel", cycleId=cycle_id)
        deals = client.get("/deals", cycleId=cycle_id) or []
        clients = client.names("/clients")
        open_deals = [d for d in deals if not d.get("closedAt")]
        return {
            "resumo": _money(summary),
            "negociacoes_abertas": [
                {
                    "titulo": d["title"],
                    "cliente": clients.get(d.get("clientId"), "—"),
                    "etapa": d.get("stage"),
                    "valor": _reais(d.get("valueCents")),
                    "previsao_de_fechamento": d.get("expectedCloseAt"),
                }
                for d in open_deals[:MAX_ITEMS]
            ],
        }

    @tool
    def listar_clientes() -> list:
        """Clientes cadastrados da EJ, com segmento, situação e contato."""
        return [
            {
                "cliente": c["name"],
                "segmento": c.get("segment"),
                "situacao": c.get("status"),
                "contato": c.get("contactName"),
            }
            for c in (client.get("/clients") or [])[:MAX_ITEMS]
        ]

    @tool
    def listar_membros() -> list:
        """Quem está na gestão atual: nome, cargo, área e horas semanais previstas."""
        cycle = client.active_cycle()
        memberships = client.get("/memberships", cycleId=cycle and cycle["id"]) or []
        members = client.names("/members")
        areas = client.names("/work-areas")
        return [
            {
                "membro": members.get(m.get("memberId"), "—"),
                "cargo": ROLES.get(m.get("role"), m.get("role")),
                "area": areas.get(m.get("workAreaId"), "—"),
                "horas_semanais": m.get("weeklyHours"),
            }
            for m in memberships[:MAX_ITEMS]
            if not m.get("endsAt")
        ]

    @tool
    def fluxo_de_caixa() -> dict:
        """Financeiro da gestão atual: recebido, a receber, em atraso, pago, a pagar,
        saldo em caixa e as contas vencidas. Só para quem tem acesso ao financeiro."""
        if not can_see_all():
            return {"sem_permissao": "O financeiro só é visível para presidência e diretoria."}
        cycle = client.active_cycle()
        cycle_id = cycle and cycle["id"]
        summary = client.get("/reports/cash-flow", cycleId=cycle_id)
        overdue = client.get("/finance", cycleId=cycle_id, settlement="overdue") or []
        return {
            "resumo": _money(summary),
            "contas_vencidas": [
                {
                    "descricao": f.get("description"),
                    "tipo": "a receber" if f.get("kind") == "receivable" else "a pagar",
                    "valor": _reais(f.get("amountCents")),
                    "vencimento": f.get("dueAt"),
                }
                for f in overdue[:MAX_ITEMS]
            ],
        }

    @tool
    def carga_da_equipe() -> list:
        """Horas lançadas e ocupação de cada membro na gestão atual. Só para
        presidência e diretoria."""
        if not can_see_all():
            return [{"sem_permissao": "A carga da equipe só é visível para presidência e diretoria."}]
        cycle = client.active_cycle()
        return _money(client.get("/reports/workload", cycleId=cycle and cycle["id"]) or [])

    return [
        resumo_da_gestao,
        listar_projetos,
        funil_comercial,
        listar_clientes,
        listar_membros,
        fluxo_de_caixa,
        carga_da_equipe,
    ]
