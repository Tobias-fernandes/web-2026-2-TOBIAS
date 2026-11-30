import { useEffect, useState } from "react";

/**
 * What the reader sees between sending a question and the first word back.
 *
 * Three dots in an assistant bubble, plus a line saying what is going on: the
 * server's own note when it sends one ("Consultando o relógio oficial…"),
 * otherwise a message that changes with the wait — a cold start or a tool
 * call can take several seconds, and a silent spinner reads as stuck.
 */
const WAIT_MESSAGES: { after: number; text: string }[] = [
  { after: 0, text: "Pensando…" },
  { after: 4, text: "Organizando a resposta…" },
  { after: 10, text: "Ainda trabalhando nisso — algumas respostas levam alguns segundos." },
];

const TypingIndicator: React.FC<{ progress: string | null }> = ({ progress }) => {
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const fallback = [...WAIT_MESSAGES].reverse().find((m) => seconds >= m.after)!.text;
  const label = progress ?? fallback;

  return (
    <div role="status" aria-live="polite" className="flex flex-col items-start gap-1.5 self-start">
      <div className="flex items-center gap-1 rounded-lg rounded-bl-sm border border-linha bg-papel px-3.5 py-3">
        {[0, 160, 320].map((delay) => (
          <span
            key={delay}
            aria-hidden
            className="ponto-digitando size-1.5 rounded-full bg-violeta"
            style={{ animationDelay: `${delay}ms` }}
          />
        ))}
      </div>
      <p className="m-0 max-w-[85%] text-2xs text-tinta-suave">{label}</p>
    </div>
  );
};

export { TypingIndicator };
