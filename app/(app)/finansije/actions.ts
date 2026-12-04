"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { firstZodError } from "@/lib/actions";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { chunked, must, mustRows, selectAll, selectAllIn } from "@/lib/supabase/paginate";
import { previousWorkingDay } from "@/lib/date-belgrade";
import { APP_STATUS } from "@/lib/woo";
import { getSaldoPostarine } from "@/db/finance";
import { postageTaxOf } from "@/lib/tax";
import {
  createPayoutSchema,
  updatePayoutSchema,
  issueInvoiceSchema,
  markInvoicePaidSchema,
  setPayoutSettlementSchema,
  setCashReceivedSchema,
  settlePostageSchema,
  xexpressInvoiceSchema,
  updateXexpressInvoiceSchema,
} from "@/lib/validation/finance";

/*
 * Server akcije finansija (Korak 1.6, Admin-only — dira novac). Pišu kroz RLS
 * klijent (Admin ima *_admin_write politiku). Snapshot cene (order_items) se
 * NIKAD ne diraju. Eligibility se rekompjutuje u akciji (ne veruje se klijentu).
 */

export type FinanceActionState = {
  error: string | null;
  success?: string | null;
};

function revalidatePayouts(id?: string) {
  revalidatePath("/finansije");
  revalidatePath("/finansije/uplate");
  if (id) revalidatePath(`/finansije/uplate/${id}`);
}

/** id statusa „Isporučeno" (lookup po imenu, nikad hardkodovan UUID). */
async function deliveredStatusId(): Promise<string | null> {
  const supabase = await createClient();
  const res = await supabase
    .from("order_statuses")
    .select("id")
    .eq("name", APP_STATUS.delivered)
    .maybeSingle();
  return must<{ id: string } | null>(res, "status Isporučeno")?.id ?? null;
}

/**
 * Provera da su SVE porudžbine i dalje eligible za vezivanje uz uplatu:
 * xexpress + isporučeno + neuplaceno + payout_id null. Guard protiv stale
 * klijent liste / konkurentnog vezivanja. Vraća poruku greške ili null.
 */
async function assertLinkable(orderIds: string[]): Promise<string | null> {
  if (orderIds.length === 0) return null;
  const delivered = await deliveredStatusId();
  if (!delivered) return "Status „Isporučeno“ nije pronađen.";

  const supabase = await createClient();
  const rows = await selectAllIn<{ id: string }, string>(
    "provera kandidata za uplatu",
    orderIds,
    (chunk) =>
      supabase
        .from("orders")
        .select("id")
        .in("id", chunk)
        .eq("delivery_method", "xexpress")
        .eq("payment_status", "neuplaceno")
        .eq("status_id", delivered)
        .is("payout_id", null)
        .order("id", { ascending: true }),
  );

  if (rows.length !== orderIds.length) {
    return "Neke porudžbine više nisu dostupne za vezivanje (isporučene + neuplaćene). Osveži i pokušaj ponovo.";
  }
  return null;
}

export type CreatePayoutInput = z.input<typeof createPayoutSchema>;

/** Nova uplata druga (T+1). Vezane porudžbine → „uplaćeno" + paid_at + payout_id. */
export async function createPayout(input: CreatePayoutInput): Promise<FinanceActionState> {
  await requireRole("admin");

  const parsed = createPayoutSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { amount, payout_date, delivery_date, notes, order_ids, shipping } = parsed.data;

  const blocked = await assertLinkable(order_ids);
  if (blocked) return { error: blocked };

  // Poštarina se upisuje samo na porudžbine koje ulaze u ovu uplatu.
  const linked = new Set(order_ids);
  if (shipping.some((s) => !linked.has(s.order_id))) {
    return { error: "Poštarina je uneta za porudžbinu koja nije izabrana." };
  }

  const supabase = await createClient();

  // Naplaćena poštarina iz dijaloga (zaboravljena na koraku „Poslato"). Upis
  // PRE uplate: ako uplata padne, ostaje samo tačna poštarina na porudžbini.
  // Grupisano po iznosu — obično je ista cifra na većini porudžbina.
  const byAmount = new Map<number, string[]>();
  for (const s of shipping) {
    byAmount.set(s.shipping_charged, [...(byAmount.get(s.shipping_charged) ?? []), s.order_id]);
  }
  for (const [shippingCharged, ids] of byAmount) {
    for (const chunk of chunked(ids)) {
      const { error: shipErr } = await supabase
        .from("orders")
        .update({ shipping_charged: shippingCharged })
        .in("id", chunk);
      if (shipErr) return { error: "Čuvanje poštarine nije uspelo." };
    }
  }

  const { data: payout, error: insErr } = await supabase
    .from("payouts")
    .insert({
      amount,
      payout_date,
      delivery_date: delivery_date ?? previousWorkingDay(payout_date),
      notes,
    })
    .select("id")
    .single();
  if (insErr || !payout) return { error: "Čuvanje uplate nije uspelo." };

  if (order_ids.length > 0) {
    const paidAt = new Date().toISOString();
    // Parčad po IN_CHUNK — dugačak `.in()` URL obori zahtev.
    for (const chunk of chunked(order_ids)) {
      const { error: updErr } = await supabase
        .from("orders")
        .update({ payout_id: payout.id, payment_status: "uplaceno", paid_at: paidAt })
        .in("id", chunk);
      if (updErr) {
        // Rollback: odveži sve već vezane pa obriši „prazan" red uplate.
        await supabase
          .from("orders")
          .update({ payout_id: null, payment_status: "neuplaceno", paid_at: null })
          .eq("payout_id", payout.id);
        await supabase.from("payouts").delete().eq("id", payout.id);
        return { error: "Vezivanje porudžbina nije uspelo." };
      }
    }
  }

  revalidatePayouts(payout.id);
  return {
    error: null,
    success:
      order_ids.length > 0
        ? `Uplata sačuvana, vezano porudžbina: ${order_ids.length}.`
        : "Uplata sačuvana.",
  };
}

export type UpdatePayoutInput = z.input<typeof updatePayoutSchema>;

/**
 * Izmena uplate: iznos/datumi/napomena + rekonfiguracija vezanih porudžbina.
 * Uklonjene se vraćaju na „neuplaćeno"; dodate se vezuju. Fakturisane vezane
 * porudžbine se ne smeju od-vezati (poremetile bi izdatu fakturu).
 */
export async function updatePayout(input: UpdatePayoutInput): Promise<FinanceActionState> {
  await requireRole("admin");

  const parsed = updatePayoutSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { id, amount, payout_date, delivery_date, notes, order_ids } = parsed.data;

  const supabase = await createClient();

  // Trenutno vezane porudžbine.
  const current = await selectAll<{ id: string; invoice_id: string | null }>(
    "vezane porudžbine uplate",
    () =>
      supabase
        .from("orders")
        .select("id, invoice_id")
        .eq("payout_id", id)
        .order("id", { ascending: true }),
  );
  const currentIds = new Set(current.map((o) => o.id));
  const nextIds = new Set(order_ids);

  const toUnlink = [...currentIds].filter((oid) => !nextIds.has(oid));
  const toLink = order_ids.filter((oid) => !currentIds.has(oid));

  // Fakturisane porudžbine se ne diraju.
  const invoicedUnlink = current.filter((o) => toUnlink.includes(o.id) && o.invoice_id !== null);
  if (invoicedUnlink.length > 0) {
    return { error: "Vezana porudžbina je fakturisana — ne može se ukloniti sa uplate." };
  }

  const blocked = await assertLinkable(toLink);
  if (blocked) return { error: blocked };

  const { error: payErr } = await supabase
    .from("payouts")
    .update({
      amount,
      payout_date,
      delivery_date: delivery_date ?? previousWorkingDay(payout_date),
      notes,
    })
    .eq("id", id);
  if (payErr) return { error: "Izmena uplate nije uspela." };

  for (const chunk of chunked(toUnlink)) {
    await supabase
      .from("orders")
      .update({ payout_id: null, payment_status: "neuplaceno", paid_at: null })
      .in("id", chunk);
  }
  const paidAt = new Date().toISOString();
  for (const chunk of chunked(toLink)) {
    await supabase
      .from("orders")
      .update({ payout_id: id, payment_status: "uplaceno", paid_at: paidAt })
      .in("id", chunk);
  }

  revalidatePayouts(id);
  return { error: null, success: "Uplata izmenjena." };
}

/**
 * Brisanje uplate. FK je ON DELETE SET NULL → nulira samo payout_id, pa akcija
 * EKSPLICITNO vraća payment_status/paid_at. Odbija se ako je neka vezana
 * porudžbina fakturisana (uplata je preduslov fakture).
 */
export async function deletePayout(id: string): Promise<FinanceActionState> {
  await requireRole("admin");
  if (!id) return { error: "Neispravan unos." };

  const supabase = await createClient();

  const linked = await selectAll<{ id: string; invoice_id: string | null }>(
    "vezane porudžbine uplate (brisanje)",
    () =>
      supabase
        .from("orders")
        .select("id, invoice_id")
        .eq("payout_id", id)
        .order("id", { ascending: true }),
  );

  if (linked.some((o) => o.invoice_id !== null)) {
    return { error: "Uplata ima fakturisanu porudžbinu — ne može se obrisati." };
  }

  if (linked.length > 0) {
    await supabase
      .from("orders")
      .update({ payout_id: null, payment_status: "neuplaceno", paid_at: null })
      .eq("payout_id", id);
  }

  const { error } = await supabase.from("payouts").delete().eq("id", id);
  if (error) return { error: "Brisanje uplate nije uspelo." };

  revalidatePayouts();
  return { error: null, success: "Uplata obrisana." };
}

/* ── Fakture (invoices) — 1.6b, Admin-only ───────────────────────────────── */

function revalidateInvoices(id?: string) {
  revalidatePath("/finansije");
  revalidatePath("/finansije/fakture");
  if (id) revalidatePath(`/finansije/fakture/${id}`);
}

/**
 * Provera da su SVE izabrane uplate i dalje eligible za fakturu: postoje i još
 * nisu ni na jednoj fakturi (invoice_id null). Guard protiv stale klijent liste
 * / konkurentnog izdavanja. Vraća poruku greške ili null.
 */
async function assertInvoiceable(payoutIds: string[]): Promise<string | null> {
  if (payoutIds.length === 0) return "Izaberite bar jednu uplatu.";

  const supabase = await createClient();
  const rows = await selectAllIn<{ id: string }, string>(
    "provera nefakturisanih uplata",
    payoutIds,
    (chunk) =>
      supabase
        .from("payouts")
        .select("id")
        .in("id", chunk)
        .is("invoice_id", null)
        .eq("settlement", "faktura")
        .order("id", { ascending: true }),
  );

  if (rows.length !== payoutIds.length) {
    return "Neke uplate više nisu dostupne za fakturu (već fakturisane ili označene kao keš). Osveži i pokušaj ponovo.";
  }
  return null;
}

/* ── Način naplate uplate (faktura / keš) + porez ─────────────────────────── */

function revalidateSettlement(payoutId: string) {
  revalidatePath("/finansije/fakture");
  revalidatePayouts(payoutId);
}

export type SetPayoutSettlementInput = z.input<typeof setPayoutSettlementSchema>;

/**
 * Admin bira za NEfakturisanu uplatu: faktura ili keš + stopu poreza koji se
 * oduzima od zarade. Fakturisana uplata se ne menja (porez/način su tada deo
 * izdate fakture). Prelazak nazad na „faktura" briše oznaku primljenog keša.
 */
export async function setPayoutSettlement(
  input: SetPayoutSettlementInput,
): Promise<FinanceActionState> {
  await requireRole("admin");
  const parsed = setPayoutSettlementSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { payout_id, settlement, tax_percent } = parsed.data;

  const supabase = await createClient();
  const patch: Record<string, unknown> = { settlement, tax_rate_bp: tax_percent };
  if (settlement === "faktura") patch.cash_received_at = null;

  const res = await supabase
    .from("payouts")
    .update(patch)
    .eq("id", payout_id)
    .is("invoice_id", null)
    .select("id");
  const rows = mustRows<{ id: string }>(res, "način naplate uplate");
  if (rows.length === 0) {
    return { error: "Uplata je već fakturisana ili ne postoji — osveži stranu." };
  }

  revalidateSettlement(payout_id);
  return {
    error: null,
    success: settlement === "kes" ? "Uplata označena kao keš." : "Uplata ide na fakturu.",
  };
}

export type SetCashReceivedInput = z.input<typeof setCashReceivedSchema>;

/** Admin označava da je keš za keš-uplatu primljen (ili poništava oznaku). */
export async function setCashReceived(input: SetCashReceivedInput): Promise<FinanceActionState> {
  await requireRole("admin");
  const parsed = setCashReceivedSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { payout_id, received } = parsed.data;

  const supabase = await createClient();
  const res = await supabase
    .from("payouts")
    .update({ cash_received_at: received ? new Date().toISOString() : null })
    .eq("id", payout_id)
    .eq("settlement", "kes")
    .is("invoice_id", null)
    .select("id");
  const rows = mustRows<{ id: string }>(res, "keš primljen");
  if (rows.length === 0) {
    return { error: "Uplata nije označena kao keš — osveži stranu." };
  }

  revalidateSettlement(payout_id);
  return { error: null, success: received ? "Keš označen kao primljen." : "Oznaka poništena." };
}

export type IssueInvoiceInput = z.input<typeof issueInvoiceSchema>;

/**
 * Izdavanje fakture drugu od izabranih UPLATA. total_amount = Σ zamrznute zarade
 * (order_profit) svih porudžbina tih uplata, rekompjutovano server-side. Uplate
 * dobijaju invoice_id; njihove porudžbine dobijaju invoice_id (stavke se time
 * zaključavaju). Broj fakture je ručni — duplikat pada na 23505.
 *
 * K4: porudžbina čija zarada NIJE poznata (`order_profit.profit is null` — bar
 * jedna stavka bez VP) TVRDO ODBIJA fakturu. Ranije je ulazila kao 0.
 */
export async function issueInvoice(input: IssueInvoiceInput): Promise<FinanceActionState> {
  await requireRole("admin");

  const parsed = issueInvoiceSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { invoice_number, invoice_date, payout_ids } = parsed.data;

  const blocked = await assertInvoiceable(payout_ids);
  if (blocked) return { error: blocked };

  const supabase = await createClient();

  // Sve porudžbine izabranih uplata (parčad + paginacija; greška se PRIJAVLJUJE —
  // tiho prazno bi izdalo fakturu na 0 RSD i zaključalo stavke).
  const orderIds = (
    await selectAllIn<{ id: string }, string>("faktura: porudžbine uplata", payout_ids, (chunk) =>
      supabase.from("orders").select("id").in("payout_id", chunk).order("id", { ascending: true }),
    )
  ).map((o) => o.id);
  if (orderIds.length === 0) {
    return { error: "Izabrane uplate nemaju vezane porudžbine." };
  }

  // Rekompjutuj total iz zamrznutih stavki (ne veruj klijentskoj cifri).
  const profitRows = await selectAllIn<{ order_id: string; profit: number | null }, string>(
    "faktura: zarada porudžbina",
    orderIds,
    (chunk) =>
      supabase
        .from("order_profit")
        .select("order_id, profit")
        .in("order_id", chunk)
        .order("order_id", { ascending: true }),
  );

  /*
   * TVRDO ODBIJANJE (K4): `profit` je NULL kad IJEDNA stavka nema zamrznut VP
   * (nepoznat SKU → needs_vp). Do K4 je ovde stajalo `?? 0` — faktura bi se
   * izdala UMANJENA i pritom zaključala stavke (`assertEditable`), pa se cifra
   * više ne bi mogla ispraviti. Zarada koja nije poznata ne sme da uđe u fakturu.
   */
  const unknownIds = profitRows.filter((r) => r.profit === null).map((r) => r.order_id);
  if (unknownIds.length > 0) {
    const labels = await selectAllIn<{ id: string; woo_order_id: number | null }, string>(
      "faktura: porudžbine bez VP",
      unknownIds,
      (chunk) =>
        supabase
          .from("orders")
          .select("id, woo_order_id")
          .in("id", chunk)
          .order("id", { ascending: true }),
    );
    const numbers = labels.map((o) => (o.woo_order_id ? `#${o.woo_order_id}` : o.id.slice(0, 8)));
    const shown = numbers.slice(0, 10).join(", ");
    const rest = numbers.length > 10 ? ` i još ${numbers.length - 10}` : "";
    const one = numbers.length === 1;
    return {
      error:
        `${one ? "Porudžbina" : "Porudžbine"} ${shown}${rest} ${one ? "nema" : "nemaju"} ` +
        "unetu VP cenu na svim stavkama, pa zarada nije poznata i ne sme da uđe u fakturu. " +
        "Unesi VP na tim porudžbinama pa ponovi fakturisanje.",
    };
  }

  const total = profitRows.reduce((sum, r) => sum + (r.profit ?? 0), 0);

  const { data: invoice, error: insErr } = await supabase
    .from("invoices")
    .insert({
      invoice_number,
      period_from: invoice_date,
      period_to: invoice_date,
      total_amount: total,
      status: "izdato",
    })
    .select("id")
    .single();
  if (insErr || !invoice) {
    if ((insErr as { code?: string } | null)?.code === "23505") {
      return { error: "Faktura sa tim brojem već postoji." };
    }
    return { error: "Izdavanje fakture nije uspelo." };
  }

  /** Rollback: odveži sve (uplate i porudžbine) pa obriši fakturu. */
  const rollbackInvoice = async () => {
    await supabase.from("orders").update({ invoice_id: null }).eq("invoice_id", invoice.id);
    await supabase.from("payouts").update({ invoice_id: null }).eq("invoice_id", invoice.id);
    await supabase.from("invoices").delete().eq("id", invoice.id);
  };

  // Veži uplate za fakturu (parčad po IN_CHUNK).
  for (const chunk of chunked(payout_ids)) {
    const { error: payErr } = await supabase
      .from("payouts")
      .update({ invoice_id: invoice.id })
      .in("id", chunk);
    if (payErr) {
      await rollbackInvoice();
      return { error: "Vezivanje uplata za fakturu nije uspelo." };
    }
  }

  // Kaskadno veži porudžbine tih uplata (zaključava stavke; hrani detalj fakture).
  for (const chunk of chunked(orderIds)) {
    const { error: updErr } = await supabase
      .from("orders")
      .update({ invoice_id: invoice.id })
      .in("id", chunk);
    if (updErr) {
      await rollbackInvoice();
      return { error: "Vezivanje porudžbina za fakturu nije uspelo." };
    }
  }

  revalidateInvoices(invoice.id);
  revalidatePayouts();
  return {
    error: null,
    success: `Faktura ${invoice_number} izdata (${payout_ids.length} uplata).`,
  };
}

export type MarkInvoicePaidInput = z.input<typeof markInvoicePaidSchema>;

/** Označi fakturu kao plaćenu (Sportem platio drugu). Samo iz stanja „izdato". */
export async function markInvoicePaid(input: MarkInvoicePaidInput): Promise<FinanceActionState> {
  await requireRole("admin");

  const parsed = markInvoicePaidSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("invoices")
    .update({ status: "placeno" })
    .eq("id", parsed.data.id)
    .eq("status", "izdato")
    .select("id")
    .maybeSingle();
  if (error) return { error: "Izmena fakture nije uspela." };
  if (!data) return { error: "Faktura nije u stanju „izdato“." };

  revalidateInvoices(parsed.data.id);
  return { error: null, success: "Faktura označena kao plaćena." };
}

/**
 * Brisanje fakture. Re-otvara vezane porudžbine (invoice_id=null → nazad u
 * kandidate). Zaštićeni: „placeno" faktura i sintetička „ISTORIJA-BACKFILL".
 */
export async function deleteInvoice(id: string): Promise<FinanceActionState> {
  await requireRole("admin");
  if (!id) return { error: "Neispravan unos." };

  const supabase = await createClient();

  const inv = must<{ id: string; status: string; invoice_number: string | null } | null>(
    await supabase.from("invoices").select("id, status, invoice_number").eq("id", id).maybeSingle(),
    "faktura",
  );
  if (!inv) return { error: "Faktura nije pronađena." };
  if (inv.status === "placeno") {
    return { error: "Plaćena faktura se ne može obrisati." };
  }
  if (inv.invoice_number === "ISTORIJA-BACKFILL") {
    return { error: "Istorijska faktura (backfill) se ne može obrisati." };
  }

  // Re-otvori uplate i porudžbine pre brisanja (FK je SET NULL, ali eksplicitno
  // radi jasnoće — uplate se vraćaju u kandidate za fakturu).
  await supabase.from("payouts").update({ invoice_id: null }).eq("invoice_id", id);
  await supabase.from("orders").update({ invoice_id: null }).eq("invoice_id", id);

  const { error } = await supabase.from("invoices").delete().eq("id", id);
  if (error) return { error: "Brisanje fakture nije uspelo." };

  revalidateInvoices();
  revalidatePayouts();
  return { error: null, success: "Faktura obrisana." };
}

/* ── Poštarina (settlements) — 1.6c, Admin-only ──────────────────────────── */

export type SettlePostageInput = z.input<typeof settlePostageSchema>;

/**
 * Poravnanje salda poštarine (append-only ledger). Trenutni saldo se računa
 * server-side i upisuje u balance_before (istorija). „Poravnato keš" = amount
 * jednak trenutnom saldu → novi saldo 0. Iznos ide sa predznakom.
 */
export async function settlePostage(input: SettlePostageInput): Promise<FinanceActionState> {
  const { userId } = await requireRole("admin");

  const parsed = settlePostageSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { amount: paid, tax_rate_bp, notes } = parsed.data;
  // `paid` = stvarno uplaćeno; sa salda se skida bruto (uplaćeno + porez).
  const tax_amount = postageTaxOf(paid, tax_rate_bp);

  const { balance } = await getSaldoPostarine();

  const supabase = await createClient();
  const { error } = await supabase.from("postage_settlements").insert({
    amount: paid + tax_amount,
    tax_rate_bp: tax_amount === 0 ? 0 : tax_rate_bp,
    tax_amount,
    balance_before: balance,
    notes,
    created_by: userId,
  });
  if (error) return { error: "Čuvanje poravnanja nije uspelo." };

  revalidatePath("/finansije");
  revalidatePath("/finansije/postarina");
  return { error: null, success: "Uplata poštarine sačuvana." };
}

/* ── XExpress fakture poštarine ──────────────────────────────────────────── */

function revalidateXexpress(id?: string) {
  revalidatePath("/finansije");
  revalidatePath("/finansije/postarina");
  revalidatePath("/porudzbine");
  if (id) revalidatePath(`/finansije/postarina/fakture/${id}`);
}

/**
 * Provera da su porudžbine i dalje eligible za XExpress fakturu: xexpress +
 * uneta naplaćena poštarina + nevezane (ili vezane baš za `allowInvoiceId` kod
 * izmene). Guard protiv stale klijent liste / konkurentnog vezivanja.
 */
async function assertXexpressLinkable(
  orderIds: string[],
  allowInvoiceId?: string,
): Promise<string | null> {
  if (orderIds.length === 0) return "Izaberite bar jednu porudžbinu.";
  const supabase = await createClient();
  const rows = await selectAllIn<
    { id: string; delivery_method: string | null; xexpress_invoice_id: string | null },
    string
  >("provera XExpress kandidata", orderIds, (chunk) =>
    supabase
      .from("orders")
      .select("id, delivery_method, xexpress_invoice_id")
      .in("id", chunk)
      .order("id", { ascending: true }),
  );
  if (rows.length !== orderIds.length) return "Neke porudžbine nisu pronađene.";
  for (const r of rows) {
    if (r.delivery_method !== "xexpress")
      return "Samo XExpress porudžbine mogu biti na fakturi poštarine.";
    if (r.xexpress_invoice_id != null && r.xexpress_invoice_id !== allowInvoiceId)
      return "Neka porudžbina je već vezana za drugu XExpress fakturu.";
  }
  return null;
}

/**
 * Nova XExpress faktura poštarine (Admin). Vezuje izabrane porudžbine i upisuje
 * osnovicu stvarne poštarine u `orders.shipping_actual` (PDV se dodaje u
 * prikazu). Prolazna stavka — ne dira snapshot cene ni neto profit.
 */
export async function createXexpressInvoice(
  input: z.infer<typeof xexpressInvoiceSchema>,
): Promise<FinanceActionState> {
  const { userId } = await requireRole("admin");
  const parsed = xexpressInvoiceSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { invoice_number, invoice_date, period_from, period_to, notes, orders } = parsed.data;

  const err = await assertXexpressLinkable(orders.map((o) => o.order_id));
  if (err) return { error: err };

  const supabase = await createClient();
  const { data: created, error: insErr } = await supabase
    .from("xexpress_invoices")
    .insert({ invoice_number, invoice_date, period_from, period_to, notes, created_by: userId })
    .select("id")
    .single();
  if (insErr || !created) {
    if (insErr?.code === "23505") return { error: "Broj fakture već postoji." };
    return { error: "Čuvanje XExpress fakture nije uspelo." };
  }

  const admin = createAdminClient();
  for (const o of orders) {
    const { error } = await admin
      .from("orders")
      .update({
        shipping_charged: o.shipping_charged,
        shipping_actual: o.shipping_actual,
        xexpress_invoice_id: created.id,
      })
      .eq("id", o.order_id);
    if (error) return { error: "Vezivanje porudžbina nije uspelo." };
  }

  revalidateXexpress(created.id);
  return { error: null, success: "XExpress faktura sačuvana." };
}

/**
 * Izmena XExpress fakture (Admin): header + skup porudžbina. Dodate/postojeće
 * dobijaju novu osnovicu + link; uklonjene se odvezuju i vraćaju `shipping_actual`
 * na null (da global saldo ne broji odvezane).
 */
export async function updateXexpressInvoice(
  input: z.infer<typeof updateXexpressInvoiceSchema>,
): Promise<FinanceActionState> {
  await requireRole("admin");
  const parsed = updateXexpressInvoiceSchema.safeParse(input);
  if (!parsed.success) return { error: firstZodError(parsed.error) };
  const { id, invoice_number, invoice_date, period_from, period_to, notes, orders } = parsed.data;

  const err = await assertXexpressLinkable(
    orders.map((o) => o.order_id),
    id,
  );
  if (err) return { error: err };

  const supabase = await createClient();
  const { error: updErr } = await supabase
    .from("xexpress_invoices")
    .update({ invoice_number, invoice_date, period_from, period_to, notes })
    .eq("id", id);
  if (updErr) {
    if (updErr.code === "23505") return { error: "Broj fakture već postoji." };
    return { error: "Izmena XExpress fakture nije uspela." };
  }

  const admin = createAdminClient();
  const keepIds = orders.map((o) => o.order_id);
  const currentRows = await selectAll<{ id: string }>("XExpress faktura: vezane porudžbine", () =>
    admin
      .from("orders")
      .select("id")
      .eq("xexpress_invoice_id", id)
      .order("id", { ascending: true }),
  );
  const removed = currentRows.map((r) => r.id).filter((oid) => !keepIds.includes(oid));
  for (const chunk of chunked(removed)) {
    const { error } = await admin
      .from("orders")
      .update({ shipping_actual: null, xexpress_invoice_id: null })
      .in("id", chunk);
    if (error) return { error: "Odvezivanje porudžbina nije uspelo." };
  }
  for (const o of orders) {
    const { error } = await admin
      .from("orders")
      .update({
        shipping_charged: o.shipping_charged,
        shipping_actual: o.shipping_actual,
        xexpress_invoice_id: id,
      })
      .eq("id", o.order_id);
    if (error) return { error: "Vezivanje porudžbina nije uspelo." };
  }

  revalidateXexpress(id);
  return { error: null, success: "XExpress faktura izmenjena." };
}

/**
 * Brisanje XExpress fakture (Admin): odveže porudžbine i očisti `shipping_actual`
 * (nazad na null), pa obriše fakturu. Global saldo se vraća na stanje pre.
 */
export async function deleteXexpressInvoice(id: string): Promise<FinanceActionState> {
  await requireRole("admin");
  const admin = createAdminClient();
  const { error: clrErr } = await admin
    .from("orders")
    .update({ shipping_actual: null, xexpress_invoice_id: null })
    .eq("xexpress_invoice_id", id);
  if (clrErr) return { error: "Odvezivanje porudžbina nije uspelo." };

  const supabase = await createClient();
  const { error } = await supabase.from("xexpress_invoices").delete().eq("id", id);
  if (error) return { error: "Brisanje XExpress fakture nije uspelo." };

  revalidateXexpress();
  return { error: null, success: "XExpress faktura obrisana." };
}
