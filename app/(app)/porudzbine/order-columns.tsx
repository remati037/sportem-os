"use client";

import { useState, useSyncExternalStore } from "react";
import { Columns3 } from "lucide-react";

import type { OrderListRow } from "@/db/orders";
import { rsd, datum } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { StatusPill } from "./status-pill";

/*
 * Izbor kolona liste porudžbina. „Br." i oznake (rizičan kupac, za proveru…)
 * su uvek vidljivi; ostalo korisnik uključuje kroz meni „Kolone". Izbor se
 * pamti na uređaju (localStorage, obrazac Računica → pogledi).
 */

export type OrderColumnKey =
  | "datum"
  | "kupac"
  | "telefon"
  | "adresa"
  | "ptt"
  | "grad"
  | "isporuka"
  | "placanje"
  | "napomena"
  | "status"
  | "iznos";

type OrderColumn = {
  key: OrderColumnKey;
  label: string;
  cellClass: string;
  headClass?: string;
  render: (o: OrderListRow) => React.ReactNode;
};

const PAYMENT_LABEL: Record<string, string> = {
  uplaceno: "Uplaćeno",
  kes: "Keš/Isplaćeno",
  neuplaceno: "Neuplaćeno",
};

/** Dug tekst se skraćuje; ceo je u `title`. */
function Truncated({ text }: { text: string | null }) {
  if (!text) return "—";
  return (
    <span className="block max-w-56 truncate" title={text}>
      {text}
    </span>
  );
}

/** Redosled ovde = redosled u tabeli i u meniju. */
export const ORDER_COLUMNS: OrderColumn[] = [
  {
    key: "datum",
    label: "Datum",
    cellClass: "num text-ink-soft",
    render: (o) => (o.ordered_at ? datum(o.ordered_at) : "—"),
  },
  {
    key: "kupac",
    label: "Kupac",
    cellClass: "text-ink",
    render: (o) => o.ship_name ?? o.customer?.name ?? "—",
  },
  {
    key: "telefon",
    label: "Telefon",
    cellClass: "num text-ink-soft",
    render: (o) => o.ship_phone ?? o.customer?.phone ?? "—",
  },
  {
    key: "adresa",
    label: "Adresa",
    cellClass: "text-ink-soft",
    render: (o) => <Truncated text={o.ship_address} />,
  },
  {
    key: "ptt",
    label: "Poštanski broj",
    cellClass: "num text-ink-soft",
    render: (o) => o.ship_postal_code || "—",
  },
  {
    key: "grad",
    label: "Grad",
    cellClass: "text-ink",
    render: (o) => <Truncated text={o.ship_city} />,
  },
  {
    key: "isporuka",
    label: "Isporuka",
    cellClass: "text-ink-soft",
    render: (o) => (o.delivery_method === "licno" ? "Lično" : "XExpress"),
  },
  {
    key: "placanje",
    label: "Plaćanje",
    cellClass: "text-ink-soft",
    render: (o) => PAYMENT_LABEL[o.payment_status] ?? o.payment_status,
  },
  {
    key: "napomena",
    label: "Napomena",
    cellClass: "text-ink-soft",
    render: (o) => <Truncated text={o.ship_note} />,
  },
  {
    key: "status",
    label: "Status",
    cellClass: "",
    render: (o) => (o.status ? <StatusPill name={o.status.name} color={o.status.color} /> : "—"),
  },
  {
    key: "iznos",
    label: "Iznos",
    cellClass: "num text-right",
    headClass: "text-right",
    render: (o) => (o.goods_total != null ? rsd(o.goods_total) : "—"),
  },
];

const DEFAULT_COLUMNS: OrderColumnKey[] = ["datum", "kupac", "grad", "status", "iznos"];

/** Oznake reda — uvek vidljive, da se upozorenje ne može slučajno sakriti. */
export function OrderFlags({ order: o }: { order: OrderListRow }) {
  return (
    <>
      {o.call_first ? <Badge variant="warning">Zvati pre slanja</Badge> : null}
      {o.needs_vp ? <Badge variant="warning">Nedostaje VP</Badge> : null}
      {o.needs_review ? <Badge variant="danger">Za proveru</Badge> : null}
      {o.risky_cancel_count > 0 ? (
        <Badge variant="danger">
          Rizičan kupac{o.risky_cancel_count > 1 ? ` (${o.risky_cancel_count})` : ""}
        </Badge>
      ) : null}
    </>
  );
}

const STORAGE_KEY = "sportem.porudzbine.kolone";
const NONE = "-";

function parseColumns(raw: string | null): OrderColumnKey[] | null {
  if (raw == null) return null;
  if (raw === NONE) return [];
  const saved = raw.split(",");
  const keys = ORDER_COLUMNS.map((c) => c.key).filter((k) => saved.includes(k));
  return keys.length > 0 ? keys : null;
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // privatni prozor / blokiran storage — podrazumevane kolone
  }
}

function subscribeStorage(cb: () => void) {
  window.addEventListener("storage", cb);
  return () => window.removeEventListener("storage", cb);
}

/** Izabrane kolone: izbor u ovoj poseti → izbor sa uređaja → podrazumevane. */
export function useOrderColumns() {
  const stored = useSyncExternalStore(subscribeStorage, readStored, () => null);
  const [picked, setPicked] = useState<OrderColumnKey[] | null>(null);
  const visible = picked ?? parseColumns(stored) ?? DEFAULT_COLUMNS;

  function save(next: OrderColumnKey[]) {
    setPicked(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next.length > 0 ? next.join(",") : NONE);
    } catch {
      /* nije bitno — izbor važi do napuštanja strane */
    }
  }

  return {
    visible,
    columns: ORDER_COLUMNS.filter((c) => visible.includes(c.key)),
    toggle: (key: OrderColumnKey) =>
      save(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key]),
    reset: () => save(DEFAULT_COLUMNS),
  };
}

export function OrderColumnsMenu({
  visible,
  onToggle,
  onReset,
}: {
  visible: OrderColumnKey[];
  onToggle: (key: OrderColumnKey) => void;
  onReset: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="subtle">
          <Columns3 /> Kolone
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>Prikaži kolone</DropdownMenuLabel>
        {ORDER_COLUMNS.map((c) => (
          <DropdownMenuCheckboxItem
            key={c.key}
            checked={visible.includes(c.key)}
            onCheckedChange={() => onToggle(c.key)}
            // Meni ostaje otvoren da se uključi više kolona odjednom.
            onSelect={(e) => e.preventDefault()}
          >
            {c.label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onReset}>Vrati podrazumevano</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
