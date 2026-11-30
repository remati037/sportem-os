"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Pencil } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import { updateOrderRecipient, type OrderActionState } from "../actions";

const initial: OrderActionState = { error: null };

export type RecipientValues = {
  ship_name: string | null;
  ship_phone: string | null;
  ship_address: string | null;
  ship_city: string | null;
  ship_postal_code: string | null;
  ship_note: string | null;
};

/*
 * Izmena podataka kupca na porudžbini (ime, telefon, adresa, napomena) — kad
 * kupac pogreši adresu pre slanja. Prikazuje se samo dok je porudžbina
 * „Kreirano" (server to i proverava). Menja snapshot na porudžbini + Woo.
 */
export function RecipientDialog({ orderId, values }: { orderId: string; values: RecipientValues }) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="subtle" size="sm">
          <Pencil className="size-3.5" />
          Izmeni
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Podaci kupca</DialogTitle>
          <DialogDescription>
            Menja se samo ova porudžbina (lista za slanje i WooCommerce).
          </DialogDescription>
        </DialogHeader>
        {/* Forma je unutar DialogContent-a → pri svakom otvaranju kreće od svežih vrednosti. */}
        <RecipientForm orderId={orderId} values={values} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RecipientForm({
  orderId,
  values,
  onDone,
}: {
  orderId: string;
  values: RecipientValues;
  onDone: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(values.ship_name ?? "");
  const [phone, setPhone] = useState(values.ship_phone ?? "");
  const [address, setAddress] = useState(values.ship_address ?? "");
  const [postal, setPostal] = useState(values.ship_postal_code ?? "");
  const [city, setCity] = useState(values.ship_city ?? "");
  const [note, setNote] = useState(values.ship_note ?? "");

  function save(e: React.FormEvent) {
    e.preventDefault();
    const fd = new FormData();
    fd.set("order_id", orderId);
    fd.set("ship_name", name);
    fd.set("ship_phone", phone);
    fd.set("ship_address", address);
    fd.set("ship_postal_code", postal);
    fd.set("ship_city", city);
    fd.set("ship_note", note);
    startTransition(async () => {
      const result = await updateOrderRecipient(initial, fd);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(result.success ?? "Sačuvano.");
      onDone();
      router.refresh();
    });
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <Field id="r-name" label="Ime i prezime">
        <Input id="r-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </Field>
      <Field id="r-phone" label="Telefon">
        <Input
          id="r-phone"
          type="tel"
          inputMode="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </Field>
      <Field id="r-address" label="Adresa">
        <Input id="r-address" value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <div className="grid grid-cols-[7rem_1fr] gap-3">
        <Field id="r-postal" label="Poštanski broj">
          <Input
            id="r-postal"
            inputMode="numeric"
            value={postal}
            onChange={(e) => setPostal(e.target.value)}
          />
        </Field>
        <Field id="r-city" label="Grad">
          <Input id="r-city" value={city} onChange={(e) => setCity(e.target.value)} />
        </Field>
      </div>
      <Field id="r-note" label="Napomena kupca">
        <Textarea id="r-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="subtle" onClick={onDone} disabled={pending}>
          Otkaži
        </Button>
        <Button type="submit" disabled={pending || !name.trim()}>
          {pending ? "Čuvam…" : "Sačuvaj"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-ink-faint text-xs">
        {label}
      </Label>
      {children}
    </div>
  );
}
