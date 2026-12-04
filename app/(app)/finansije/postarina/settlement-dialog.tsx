"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Coins } from "lucide-react";
import { toast } from "sonner";

import { rsd } from "@/lib/format";
import { postageNetOf, postageTaxOf } from "@/lib/tax";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { settlePostage } from "../actions";

/*
 * Uplata poštarine (Korak 1.6c, Admin). Iznos je pred-popunjen trenutnim saldom
 * → klik snimi = saldo na 0, ali se sme izmeniti. Iznos ide sa predznakom:
 * plus = Simić uplaćuje Sportem-u (bili smo u plusu); minus = Sportem uplaćuje
 * Simiću (bili smo u minusu — taj trošak Admin ručno unese u Troškove).
 *
 * Porez (opciono, npr. 20 %): unosi se koliko je drug STVARNO uplatio; sa salda
 * se skida uplaćeno + porez. Saldo 74.300 @ 20 % → uplata 59.440, porez 14.860.
 */

/** „20" / „12,5" → bazni poeni (2000 / 1250); neispravno → null. */
function percentToBp(v: string): number | null {
  const t = v.trim().replace(",", ".");
  if (t === "") return 0;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n >= 100) return null;
  return Math.round(n * 100);
}
export function SettlementDialog({ balance }: { balance: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  const [amount, setAmount] = useState(String(balance));
  const [taxPct, setTaxPct] = useState("");
  const [notes, setNotes] = useState("");
  const [presetDone, setPresetDone] = useState(false);

  // Pri otvaranju pred-popuni iznos trenutnim saldom (poravnanje na nulu).
  if (open && !presetDone) {
    setPresetDone(true);
    setTaxPct("");
    setAmount(String(balance));
  }

  const bp = percentToBp(taxPct);

  // Promena stope → pred-popuni očekivanu uplatu (saldo posle poreza).
  function onTaxChange(v: string) {
    setTaxPct(v);
    const next = percentToBp(v);
    if (next !== null) setAmount(String(postageNetOf(balance, next)));
  }

  function submit() {
    startTransition(async () => {
      const result = await settlePostage({ amount, tax_rate_bp: bp ?? 0, notes });
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(result.success ?? "Uplata sačuvana.");
      setOpen(false);
      setNotes("");
      router.refresh();
    });
  }

  const parsed = Number(amount);
  const paid = Number.isInteger(parsed) ? parsed : 0;
  const tax = postageTaxOf(paid, bp ?? 0);
  const newBalance = Number.isInteger(parsed) ? balance - paid - tax : balance;

  const smer =
    balance > 0
      ? `Simić ti uplaćuje ${rsd(balance)}.`
      : balance < 0
        ? `Ti uplaćuješ Simiću ${rsd(Math.abs(balance))} (dodaj ručno kao trošak).`
        : "Saldo je na nuli — nema šta da se uplati.";

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setPresetDone(false);
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Coins /> Uplata poštarine
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Uplata poštarine</DialogTitle>
          <DialogDescription>
            {smer} Iznos je pred-popunjen trenutnim saldom — snimi da ga svedeš na nulu, ili unesi
            drugačiji iznos. Ako ide porez, upiši stopu — uplata se preračuna na iznos posle
            poreza, a porez se takođe skida sa salda. Iznos je sa predznakom (plus = Simić uplaćuje, minus = uplata Simiću).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="settle_tax">Porez (%)</Label>
            <Input
              id="settle_tax"
              inputMode="decimal"
              value={taxPct}
              onChange={(e) => onTaxChange(e.target.value)}
              placeholder="0 — bez poreza, npr. 20"
            />
            {bp === null ? (
              <p className="text-warning text-xs">Unesi stopu između 0 i 100.</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settle_amount">Koliko je uplaćeno (RSD)</Label>
            <Input
              id="settle_amount"
              type="number"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>

          {tax !== 0 ? (
            <div className="border-border text-ink-soft space-y-1 rounded-lg border px-4 py-2.5 text-sm">
              <div className="flex justify-between">
                <span>Uplaćeno</span>
                <span className="num">{rsd(paid)}</span>
              </div>
              <div className="flex justify-between">
                <span>Porez</span>
                <span className="num">{rsd(tax)}</span>
              </div>
              <div className="text-ink flex justify-between font-medium">
                <span>Skida se sa salda</span>
                <span className="num">{rsd(paid + tax)}</span>
              </div>
            </div>
          ) : null}

          <div className="border-border bg-surface-2 text-ink-soft flex items-center justify-between rounded-lg border px-4 py-2.5 text-sm">
            <span>Saldo posle uplate</span>
            <span
              className={"num font-semibold " + (newBalance === 0 ? "text-success" : "text-warning")}
            >
              {newBalance === 0 ? "0" : `${newBalance > 0 ? "+" : ""}${rsd(newBalance)}`}
            </span>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="settle_notes">Napomena (opciono)</Label>
            <Input
              id="settle_notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="npr. Simić uplatio u kešu"
            />
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="subtle" onClick={() => setOpen(false)}>
            Otkaži
          </Button>
          <Button type="button" disabled={pending || amount.trim() === "" || bp === null} onClick={submit}>
            Sačuvaj uplatu
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
