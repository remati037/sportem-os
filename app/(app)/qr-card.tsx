import { QrCode } from "lucide-react";

import type { QrScanStats } from "@/db/qr";
import { datumVreme, num } from "@/lib/format";

/* Kartica „Vizit kartica" na Dashboardu — koliko puta je skeniran QR kod. */
export function QrCard({ data, periodLabel }: { data: QrScanStats | null; periodLabel: string }) {
  return (
    <section className="border-border bg-surface shadow-soft mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border px-4 py-4">
      <div>
        <div className="eyebrow flex items-center gap-1.5">
          <QrCode className="size-3.5" aria-hidden />
          Vizit kartica · skeniranja QR koda
        </div>
        <div className="num text-ink mt-1 text-2xl font-bold">
          {data ? num(data.total) : "—"}{" "}
          <span className="text-ink-faint text-sm font-medium">ukupno</span>
        </div>
      </div>
      {data ? (
        <dl className="flex gap-6 text-xs">
          <div>
            <dt className="text-ink-faint first-letter:uppercase">{periodLabel}</dt>
            <dd className="num text-ink font-semibold">{num(data.inPeriod)}</dd>
          </div>
          <div>
            <dt className="text-ink-faint">Poslednje</dt>
            <dd className="num text-ink font-semibold">{data.lastAt ? datumVreme(data.lastAt) : "—"}</dd>
          </div>
        </dl>
      ) : (
        <p className="text-ink-soft text-xs">Podaci trenutno nisu dostupni.</p>
      )}
    </section>
  );
}
