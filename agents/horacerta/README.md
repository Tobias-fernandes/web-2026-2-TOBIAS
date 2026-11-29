# Agente Hora Certa (Strands Agents)

Agente de IA feito com [Strands Agents](https://strandsagents.com) que:

- **responde a hora certa do Brasil** com a ferramenta `hora_certa_brasil`, que consulta
  o relógio oficial do NTP.br ([glight.php](https://relogio.ntp.br/horacerta/glight.php)).
  A página monta a hora por JavaScript a partir de `s.php?zone=<fuso>`, e a ferramenta chama
  esse mesmo endpoint. Atende os quatro fusos do país (padrão: Brasília, UTC-3);
- **lembra das mensagens anteriores**: o histórico fica num `FileSessionManager` do Strands
  (`sessions/`), então a memória continua depois que o programa é fechado.

O modelo é o Gemini (`strands.models.gemini`), porque o Bedrock não está liberado no
AWS Academy Learner Lab. O mesmo agente roda no chat do site (`aws/lambda/agent`),
com a memória no S3.

## Rodar

```bash
cd agents/horacerta
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export GEMINI_API_KEY=...          # Google AI Studio
.venv/bin/python cli.py            # sessão "demo"
.venv/bin/python cli.py --esquecer # apaga a memória da sessão
```

Roteiro de demonstração:

1. "Oi, meu nome é Tobias e moro em Pau dos Ferros." → "Que horas são?"
2. `sair`, abrir de novo → "Você lembra meu nome? Que horas são no Acre?"
