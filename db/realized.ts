import "server-only";

import { createClient } from "@/lib/supabase/server";
import { chunked, must, selectAll } from "@/lib/supabase/paginate";
import { belgradeDate } from "@/lib/date-belgrade";
import { rangeToUtcPrefilter } from "@/lib/period";
import { APP_STATUS } from "@/lib/woo";
import { taxOf } from "@/db/finance";

/*
 * „Stvarna zarada" (Dashboard) — zarada SAMO od porudžbina za koje je novac
 * stvarno stigao. Porudžbina ulazi ako je kreirana u periodu (`ordered_at`,
 * celi beogradski dani — isto kao ostale kartice), u statusu „Isporučeno"
 * (po IMENU) i naplaćena na jedan od tri načina:
 *   1. lična/keš prodaja — `payment_status = 'kes'` (bez poreza);
 *   2. XExpress, fakturisana — `orders.invoice_id` postavljen (izdavanje fakture
 *      ga kaskadno upisuje; uklj. istorijske `ISTORIJA-BACKFILL`);
 *   3. XExpress, keš od druga — uplata `settlement = 'kes'` sa „Keš primljen".
 * Zarada iz ZAMRZNUTIH `order_items` (`profit_at_sale ?? 0`, kao Dashboard).
 * Porez („Posle poreza") samo za XExpress (2 i 3), po stopi UPLATE
 * (`payouts.tax_rate_bp`) — isto pravilo kao faktura i „Drug mi duguje":
 * `taxOf` nad zbirom zarade porudžbina iste uplate. Bez uplate → bez poreza.
 */

export type RealizedEarnings = {
  zarada: number; // pre poreza
  porez: number;
  zaradaPosle: number;
  broj: number; // broj naplaćenih porudžbina
  brojKes: number; // od toga lične/keš prodaje (bez poreza)
};

type Row = {
  id: string;
  ordered_at: string;
  payment_status: string;
  invoice_id: string | null;
  payout_id: string | null;
  payout: { settlement: string; tax_rate_bp: number; cash_received_at: string | null } | null;
};

export async function computeRealizedEarnings({
  from,
  to,
}: {
  from: string;
  to: string;
}): Promise<RealizedEarnings> {
  const supabase = await createClient();

  const delivered = must<{ id: string } | null>(
    await supabase.from("order_statuses").select("id").eq("name", APP_STATUS.delivered).maybeSingle(),
    "stvarna zarada: status Isporučeno",
  );
  const empty = { zarada: 0, porez: 0, zaradaPosle: 0, broj: 0, brojKes: 0 };
  if (!delivered) return empty;

  const { gteUtc, ltUtc } = rangeToUtcPrefilter(from, to);
  const rows = await selectAll<Row>("stvarna zarada: orders", () =>
    supabase
      .from("orders")
      .select(
        "id, ordered_at, payment_status, invoice_id, payout_id, payout:payouts(settlement, tax_rate_bp, cash_received_at)",
      )
      .eq("status_id", delivered.id)
      .not("ordered_at", "is", null)
      .gte("ordered_at", gteUtc)
      .lt("ordered_at", ltUtc)
      .order("ordered_at", { ascending: true })
      .order("id", { ascending: true }),
  );

  // Naplaćene: keš prodaja, fakturisana, ili keš uplata koja je primljena.
  const paid: { row: Row; cash: boolean }[] = [];
  for (const o of rows) {
    const d = belgradeDate(o.ordered_at);
    if (d < from || d > to) continue;
    if (o.payment_status === "kes") paid.push({ row: o, cash: true });
    else if (o.invoice_id) paid.push({ row: o, cash: false });
    else if (o.payout?.settlement === "kes" && o.payout.cash_received_at) paid.push({ row: o, cash: false });
  }
  if (paid.length === 0) return empty;

  const profitByOrder = new Map<string, number>();
  for (const chunk of chunked(paid.map((p) => p.row.id))) {
    const items = await selectAll<{ order_id: string; profit_at_sale: number | null }>(
      "stvarna zarada: order_items",
      () =>
        supabase
          .from("order_items")
          .select("order_id, profit_at_sale")
          .in("order_id", chunk)
          .order("id", { ascending: true }),
    );
    for (const it of items) {
      profitByOrder.set(it.order_id, (profitByOrder.get(it.order_id) ?? 0) + (it.profit_at_sale ?? 0));
    }
  }

  let zarada = 0;
  let brojKes = 0;
  // Porez po uplati: Σ zarade porudžbina iste uplate × stopa uplate.
  const byPayout = new Map<string, { profit: number; bp: number }>();
  for (const { row, cash } of paid) {
    const profit = profitByOrder.get(row.id) ?? 0;
    zarada += profit;
    if (cash) {
      brojKes += 1;
      continue;
    }
    if (!row.payout_id || !row.payout) continue;
    const g = byPayout.get(row.payout_id) ?? { profit: 0, bp: row.payout.tax_rate_bp };
    g.profit += profit;
    byPayout.set(row.payout_id, g);
  }
  let porez = 0;
  for (const g of byPayout.values()) porez += taxOf(g.profit, g.bp);

  return { zarada, porez, zaradaPosle: zarada - porez, broj: paid.length, brojKes };
}
