"""Conversa com o agente Hora Certa no terminal.

    GEMINI_API_KEY=... python cli.py              # sessão "demo"
    GEMINI_API_KEY=... python cli.py --sessao ana # outra memória
    python cli.py --esquecer                      # apaga a memória da sessão

A memória fica em ./sessions/<sessão>/ (FileSessionManager do Strands): feche
o programa, abra de novo com a mesma sessão e o agente continua lembrando.
"""

from __future__ import annotations

import argparse
import shutil
from pathlib import Path

from strands.session.file_session_manager import FileSessionManager

from horacerta_agent import build_agent

STORAGE = Path(__file__).parent / "sessions"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--sessao", default="demo", help="ID da memória (padrão: demo)")
    parser.add_argument("--esquecer", action="store_true", help="apaga a memória e sai")
    args = parser.parse_args()

    if args.esquecer:
        shutil.rmtree(STORAGE / f"session_{args.sessao}", ignore_errors=True)
        print(f"Memória da sessão '{args.sessao}' apagada.")
        return

    memoria = FileSessionManager(session_id=args.sessao, storage_dir=str(STORAGE))
    agente = build_agent(session_manager=memoria, callback_handler=None)

    lembradas = len(agente.messages)
    print(f"Hora Certa — sessão '{args.sessao}' ({lembradas} mensagens na memória).")
    print("Digite 'sair' para encerrar.\n")

    while True:
        try:
            pergunta = input("Você: ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not pergunta:
            continue
        if pergunta.lower() in {"sair", "exit", "quit"}:
            break
        resposta = agente(pergunta)
        print(f"Agente: {str(resposta).strip()}\n")


if __name__ == "__main__":
    main()
