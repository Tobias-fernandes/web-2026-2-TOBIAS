"""Agente "Hora Certa" — Strands Agents + Gemini.

O que ele faz:
  * responde a hora oficial do Brasil consultando o relógio do NTP.br
    (https://relogio.ntp.br/horacerta/glight.php), através da ferramenta
    `hora_certa_brasil`;
  * lembra das mensagens anteriores: o histórico da conversa fica num
    session manager do Strands (arquivo local na CLI, S3 na Lambda), então a
    memória sobrevive até a reinícios do programa.

Por que a ferramenta chama `s.php` e não `glight.php`: a página glight.php é
só a casca visual do relógio — o horário é preenchido por JavaScript, que
busca `s.php?zone=<fuso>&ltime=<ms>`. Essa é a resposta que o próprio relógio
do NTP.br usa: "HH:MM:SS#<timestamp em ms>".

Modelo: Gemini (provider `strands.models.gemini`). O Bedrock, provider padrão
do Strands, não está liberado no AWS Academy Learner Lab.
"""

from __future__ import annotations

import os
import time
from datetime import datetime, timedelta, timezone
from urllib.request import Request, urlopen

from strands import Agent, tool
from strands.models.gemini import GeminiModel
from strands.session.session_manager import SessionManager

NTP_BR_PAGE = "https://relogio.ntp.br/horacerta/glight.php"
NTP_BR_ENDPOINT = "https://relogio.ntp.br/horacerta/s.php"

# Fusos oficiais do Brasil (horas em relação ao UTC). Sem horário de verão
# desde 2019.
FUSOS_BRASIL = {
    -2: "Fernando de Noronha",
    -3: "Brasília (horário oficial)",
    -4: "Amazonas, Mato Grosso, Rondônia e Roraima",
    -5: "Acre e sudoeste do Amazonas",
}

DIAS_SEMANA = [
    "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira",
    "sexta-feira", "sábado", "domingo",
]

SYSTEM_PROMPT = """Você é o Hora Certa, um assistente em português do Brasil.

Regras:
- Sempre que perguntarem a hora, a data ou o dia da semana, chame a ferramenta
  hora_certa_brasil. Nunca adivinhe nem use o seu próprio conhecimento de data.
- O padrão é o horário de Brasília (fuso -3). Se a pessoa citar um estado ou
  cidade de outro fuso, use o fuso correspondente.
- Diga que a fonte é o NTP.br (relógio oficial, mantido pelo NIC.br).
- Use o que a pessoa já contou na conversa (nome, cidade, preferências): você
  tem memória das mensagens anteriores.
- Respostas curtas, em texto simples, sem markdown."""


@tool
def hora_certa_brasil(fuso: int = -3) -> dict:
    """Consulta a hora oficial do Brasil no relógio do NTP.br.

    Args:
        fuso: Deslocamento em horas em relação ao UTC. Use -3 para Brasília
            (padrão), -2 para Fernando de Noronha, -4 para Amazonas/Mato
            Grosso/Rondônia/Roraima e -5 para o Acre.
    """
    if fuso not in FUSOS_BRASIL:
        return {
            "status": "error",
            "content": [{"text": f"Fuso {fuso} não existe no Brasil. Use -2, -3, -4 ou -5."}],
        }

    local_ms = int(time.time() * 1000)
    request = Request(
        f"{NTP_BR_ENDPOINT}?zone={fuso}&ltime={local_ms}",
        headers={"User-Agent": "horacerta-agent/1.0", "Referer": NTP_BR_PAGE},
    )
    with urlopen(request, timeout=10) as response:
        body = response.read().decode("latin-1").strip()

    # Resposta: "17:31:52#1795984312985" → hora visível e timestamp UTC em ms.
    visivel, _, timestamp_ms = body.partition("#")
    instante_utc = datetime.fromtimestamp(int(timestamp_ms) / 1000, tz=timezone.utc)
    local = instante_utc.astimezone(timezone(timedelta(hours=fuso)))

    texto = (
        f"Hora certa (NTP.br) — {FUSOS_BRASIL[fuso]}, UTC{fuso}: {visivel.strip()}, "
        f"{DIAS_SEMANA[local.weekday()]}, {local:%d/%m/%Y}. "
        f"Instante UTC: {instante_utc:%Y-%m-%d %H:%M:%S}. Fonte: {NTP_BR_PAGE}"
    )
    return {"status": "success", "content": [{"text": texto}]}


def build_model() -> GeminiModel:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("Defina GEMINI_API_KEY (chave do Google AI Studio).")
    return GeminiModel(
        client_args={"api_key": api_key},
        model_id=os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"),
        params={"temperature": 0.3},
    )


def build_agent(
    session_manager: SessionManager | None = None,
    system_prompt: str = SYSTEM_PROMPT,
    extra_tools: list | None = None,
    **kwargs,
) -> Agent:
    """O mesmo agente para a CLI e para a Lambda do chat; só a memória muda."""
    return Agent(
        model=build_model(),
        system_prompt=system_prompt,
        tools=[hora_certa_brasil, *(extra_tools or [])],
        session_manager=session_manager,
        **kwargs,
    )
