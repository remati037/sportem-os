"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Banknote, Send, PackageCheck, Truck, Undo2, RotateCcw } from "lucide-react";
import { toast } from "sonner";

import type { OrderStatusRow } from "@/db/orders";
import { ConfirmDialog } from "@/components/patterns/confirm-dialog";
import { ReasonDialog } from "@/components/patterns/reason-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { changeOrderStatus, markCashSale, resolveReview, type OrderActionState } from "../actions";

const initial: OrderActionState = { error: null };

/** Poznati (seed) statusi toka — ids se razrešavaju po imenu na serveru. */
export type FlowIds = {
  created?: string;
  sent?: string;
  driver?: string;
  delivered?: string;
  cancelled?: string;
  returned?: string;
};

/*
 * Promena statusa porudžbine kroz tok (Korak 1.4) — Admin + Menadžer. Keš/lična
 * prodaja je Admin-only (dira novac). Sve ide kroz server akciju sa
 * service-role klijentom; zamrznute cene se ne diraju.
 */
export function OrderStatusControl({
  orderId,
  currentStatusId,
  statuses,
  flow,
  canCashSale,
}: {
  orderId: string;
  currentStatusId: string | null;
  statuses: OrderStatusRow[];
  flow: FlowIds;
  canCashSale: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [manualStatus, setManualStatus] = useState(currentStatusId ?? "");
  const [note, setNote] = useState("");
  // Kad je porudžbina plaćena/fakturisana, server traži izričitu potvrdu Admina.
  const [forcePrompt, setForcePrompt] = useState<{ statusId: string; note?: string } | null>(null);

  function run(fn: () => Promise<OrderActionState>, onOk?: () => void) {
    startTransition(async () => {
      const result = await fn();
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(result.success ?? "Sačuvano.");
      onOk?.();
      router.refresh();
    });
  }

  function changeTo(statusId: string, statusNote?: string, force?: boolean) {
    const fd = new FormData();
    fd.set("order_id", orderId);
    fd.set("status_id", statusId);
    if (statusNote) fd.set("note", statusNote);
    if (force) fd.set("force", "true");
    startTransition(async () => {
      const result = await changeOrderStatus(initial, fd);
      // Plaćena/fakturisana → otvori dijalog za izričitu Admin potvrdu (force).
      if (result.requiresForce) {
        setForcePrompt({ statusId, note: statusNote });
        return;
      }
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(result.success ?? "Sačuvano.");
      router.refresh();
    });
  }

  const forceStatusName = forcePrompt
    ? statuses.find((s) => s.id === forcePrompt.statusId)?.name
    : null;

  const isCancelled = currentStatusId === flow.cancelled || currentStatusId === flow.returned;
  const selectedName = statuses.find((s) => s.id === manualStatus)?.name;
  // Otkazivanje/vraćanje traži obavezan razlog (isto važi na serveru).
  const manualNeedsReason =
    manualStatus === flow.cancelled || manualStatus === flow.returned;

  function cashSale() {
    const fd = new FormData();
    fd.set("order_id", orderId);
    run(() => markCashSale(initial, fd));
  }

  return (
    <section className="border-border bg-surface shadow-soft rounded-lg border p-4">
      <h2 className="eyebrow mb-3">Status i tok</h2>

      {/* Brze akcije toka */}
      <div className="flex flex-wrap gap-2">
        {flow.sent && currentStatusId !== flow.sent && !isCancelled ? (
          <ConfirmDialog
            title="Označiti kao poslato?"
            description="Porudžbina prelazi u status Poslato."
            confirmLabel="Označi poslato"
            onConfirm={() => changeTo(flow.sent!)}
            trigger={
              <Button size="sm" disabled={pending}>
                <Send /> Označi poslato
              </Button>
            }
          />
        ) : null}
        {flow.driver && currentStatusId !== flow.driver && !isCancelled ? (
          <ConfirmDialog
            title="Slaviša vozi?"
            description="Porudžbina prelazi u status Slaviša vozi. WooCommerce se ne menja."
            confirmLabel="Slaviša vozi"
            onConfirm={() => changeTo(flow.driver!)}
            trigger={
              <Button size="sm" variant="subtle" disabled={pending}>
                <Truck /> Slaviša vozi
              </Button>
            }
          />
        ) : null}
        {flow.delivered && currentStatusId !== flow.delivered && !isCancelled ? (
          <ConfirmDialog
            title="Označiti kao isporučeno?"
            description="Porudžbina prelazi u status Isporučeno."
            confirmLabel="Označi isporučeno"
            onConfirm={() => changeTo(flow.delivered!)}
            trigger={
              <Button
                size="sm"
                variant={
                  currentStatusId === flow.sent ||
                  (flow.driver && currentStatusId === flow.driver)
                    ? "primary"
                    : "subtle"
                }
                disabled={pending}
              >
                <PackageCheck /> Označi isporučeno
              </Button>
            }
          />
        ) : null}
        {flow.cancelled && !isCancelled ? (
          <ReasonDialog
            title="Otkazati porudžbinu?"
            description="Porudžbina prelazi u status Otkazano. Unesite razlog otkazivanja."
            label="Razlog otkazivanja"
            placeholder="Zašto se porudžbina otkazuje?"
            confirmLabel="Otkaži"
            variant="danger"
            onConfirm={(reason) => changeTo(flow.cancelled!, reason)}
            trigger={
              <Button size="sm" variant="danger" disabled={pending}>
                <Undo2 /> Otkaži
              </Button>
            }
          />
        ) : null}
        {flow.returned && !isCancelled ? (
          <ReasonDialog
            title="Vratiti porudžbinu?"
            description="Porudžbina prelazi u status Vraćeno. Unesite razlog vraćanja."
            label="Razlog vraćanja"
            placeholder="Zašto se porudžbina vraća?"
            confirmLabel="Vrati"
            variant="danger"
            onConfirm={(reason) => changeTo(flow.returned!, reason)}
            trigger={
              <Button size="sm" variant="danger" disabled={pending}>
                <RotateCcw /> Vrati
              </Button>
            }
          />
        ) : null}
        {canCashSale ? (
          <ConfirmDialog
            title="Označiti kao keš/ličnu prodaju?"
            description="Postavlja Lično + Isplaćeno + Isporučeno i ne ulazi u fakturu."
            confirmLabel="Keš / Isplaćeno"
            onConfirm={cashSale}
            trigger={
              <Button size="sm" variant="subtle" disabled={pending}>
                <Banknote /> Keš / Isplaćeno
              </Button>
            }
          />
        ) : null}
      </div>

      {/* Ručna promena na bilo koji status + napomena */}
      <div className="border-border mt-4 space-y-2 border-t pt-4">
        <Label className="text-ink-faint text-xs">Ručna promena statusa</Label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Select value={manualStatus} onValueChange={setManualStatus}>
            <SelectTrigger className="h-9 w-full sm:w-48">
              <SelectValue placeholder="Izaberi status…" />
            </SelectTrigger>
            <SelectContent>
              {statuses.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={manualNeedsReason ? "Razlog (obavezno)" : "Napomena (opciono)"}
            className="h-9 w-full sm:flex-1"
          />
          <ConfirmDialog
            title="Promeniti status?"
            description={
              selectedName ? `Novi status: „${selectedName}".` : "Izaberite status iz liste."
            }
            confirmLabel="Sačuvaj"
            disabled={
              !manualStatus ||
              manualStatus === currentStatusId ||
              (manualNeedsReason && !note.trim())
            }
            onConfirm={() => changeTo(manualStatus, note.trim() || undefined)}
            trigger={
              <Button
                size="sm"
                variant="subtle"
                disabled={
                  pending ||
                  !manualStatus ||
                  manualStatus === currentStatusId ||
                  (manualNeedsReason && !note.trim())
                }
                className="w-full sm:w-auto"
              >
                Sačuvaj
              </Button>
            }
          />
        </div>
      </div>

      {/* Izričita potvrda: vraćanje/otkazivanje plaćene ili fakturisane porudžbine. */}
      <Dialog
        open={forcePrompt !== null}
        onOpenChange={(o) => {
          if (!o) setForcePrompt(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Plaćena porudžbina</DialogTitle>
            <DialogDescription>
              Ova porudžbina je označena kao plaćena/fakturisana. Prelazak u status
              {forceStatusName ? ` „${forceStatusName}"` : ""} je finansijski događaj — oznaka
              „plaćeno“ ostaje, menja se samo status. Nastaviti?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="subtle" onClick={() => setForcePrompt(null)}>
              Odustani
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={pending}
              onClick={() => {
                const p = forcePrompt;
                setForcePrompt(null);
                if (p) changeTo(p.statusId, p.note, true);
              }}
            >
              Ipak nastavi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Dugme „Razreši" za needs_review callout (Admin + Menadžer). */
export function ResolveReviewButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="subtle"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await resolveReview(orderId);
          if (result.error) {
            toast.error(result.error);
            return;
          }
          toast.success(result.success ?? "Razrešeno.");
          router.refresh();
        })
      }
    >
      Razreši
    </Button>
  );
}
