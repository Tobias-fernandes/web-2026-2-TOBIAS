import { createPortal } from "react-dom";
import { Button } from "@/components/ui";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { useGuidedTour } from "./hooks";

/**
 * The first-access tour: one card per part of the system, with the menu item
 * it talks about lit up behind it.
 *
 * Opens by itself the first time each person enters, and again from the
 * "Guia do sistema" button. Avançar, Voltar and Parar — or →, ← and Esc.
 */
const GuidedTour: React.FC = () => {
  const tour = useGuidedTour();
  if (!tour.open || !tour.step) return null;

  const { step, spotlight, position } = tour;
  const titleId = `guia-${step.id}-titulo`;

  return createPortal(
    <div className="fixed inset-0 z-50">
      {spotlight ? (
        // The veil is this box's own shadow, so the highlighted item shows
        // through untouched and nothing else on the page can be clicked.
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-lg shadow-[0_0_0_9999px_var(--veu)] ring-2 ring-violeta transition-all duration-200 ease-out"
          style={spotlight}
        />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-veu" />
      )}
      {/* Swallows clicks on the page behind; the card is the only way on. */}
      <div aria-hidden className="fixed inset-0" />

      <div
        ref={tour.cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        key={step.id}
        className={cn(
          "toast-entrada fixed rounded-xl border border-linha bg-papel-alto p-5 text-tinta shadow-xl",
          !position &&
            "top-1/2 left-1/2 w-[min(400px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2",
        )}
        style={position ?? undefined}
      >
        <p className="m-0 text-2xs font-semibold tracking-[0.09em] text-violeta uppercase">
          Passo {tour.index + 1} de {tour.total}
        </p>
        <h2 id={titleId} className="mt-1.5 font-display text-md font-bold">
          {step.title}
        </h2>
        <p className="mt-2 mb-0 text-sm leading-relaxed text-tinta-suave">
          {step.body}
        </p>

        <div className="mt-4 flex gap-1.5" aria-hidden>
          {Array.from({ length: tour.total }, (_, i) => (
            <span
              key={i}
              className={cn(
                "h-1.5 rounded-full transition-all duration-200",
                i === tour.index ? "w-5 bg-violeta" : "w-1.5 bg-linha",
              )}
            />
          ))}
        </div>

        <div className="mt-5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={tour.finish}
            className="rounded-md px-2 py-1.5 text-sm font-medium text-tinta-suave hover:bg-papel hover:text-tinta"
          >
            Parar
          </button>
          <div className="flex gap-2">
            <Button
              variant="subtle"
              onClick={tour.back}
              disabled={tour.isFirst}
              className="px-3 py-2 text-sm"
            >
              <ChevronLeftIcon size={14} />
              Voltar
            </Button>
            <Button
              ref={tour.primaryRef}
              onClick={tour.next}
              className="px-3 py-2 text-sm"
            >
              {tour.isLast ? "Concluir" : "Avançar"}
              {!tour.isLast && <ChevronRightIcon size={14} />}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export { GuidedTour };
