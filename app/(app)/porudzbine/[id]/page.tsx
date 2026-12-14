import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Gift, TriangleAlert } from "lucide-react";

import { requireRole } from "@/lib/auth";
import {
  getActiveVariantOptions,
  getOrderDetail,
  getOrderStatuses,
  getOrderStatusHistory,
} from "@/db/orders";
import { getOrderCancellationHistory, porudzbinePlural } from "@/db/customer-risk";
import { listTicketsForOrder } from "@/db/tickets";
import { getOrderCustomerContext } from "@/db/customers";
import { customerFlagMeta } from "@/lib/customers";
import { otkupOf } from "@/db/finance";
import { rsd, datum, datumVreme } from "@/lib/format";
import { APP_STATUS } from "@/lib/woo";
import { Badge } from "@/components/ui/badge";

import { RelatedTickets } from "../../tiketi/related-tickets";
import { AskAssistantButton } from "../../asistent/ask-button";
import { StatusPill } from "../status-pill";
import { OrderItemsEditor } from "./order-items-editor";
import { OrderStatusControl, ResolveReviewButton, type FlowIds } from "./order-status-control";
import { RecipientDialog } from "./recipient-dialog";
import { ShippingForm } from "./shipping-form";

export const dynamic = "force-dynamic";

/*
 * Detalj porudžbine (Korak 1.4). Sve cifre su ZAMRZNUTE vrednosti iz
 * order_items, nikad iz kataloga. Admin/Menadžer menjaju status kroz tok
 * (istorija „ko i kada"); Admin edituje stavke i radi keš prodaju; fakturisana
 * porudžbina je zaključana za edit stavki.
 */
export default async function PorudzbinaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  // „Nazad" čuva prethodne filtere liste (URL passthrough kroz `back` param).
  const backRaw = Array.isArray(sp.back) ? sp.back[0] : sp.back;
  const backHref = backRaw ? `/porudzbine?${decodeURIComponent(backRaw)}` : "/porudzbine";
  const { profile } = await requireRole("admin", "manager");
  const isAdmin = profile.role === "admin";

  const order = await getOrderDetail(id);
  if (!order) notFound();

  const [statuses, history, variantOptions, riskyHistory, tickets, customerCtx] = await Promise.all(
    [
      getOrderStatuses(),
      getOrderStatusHistory(order.id),
      isAdmin && !order.invoice_id ? getActiveVariantOptions() : Promise.resolve([]),
      getOrderCancellationHistory(order),
      listTicketsForOrder(order.id),
      getOrderCustomerContext(order.customer_id, order.id),
    ],
  );

  // Poznati (seed) statusi toka — razrešeni po imenu (nikad hardkodovan UUID).
  const flow: FlowIds = {
    created: statuses.find((s) => s.name === APP_STATUS.created)?.id,
    sent: statuses.find((s) => s.name === APP_STATUS.sent)?.id,
    driver: statuses.find((s) => s.name === APP_STATUS.driver)?.id,
    delivered: statuses.find((s) => s.name === APP_STATUS.delivered)?.id,
    cancelled: statuses.find((s) => s.name === APP_STATUS.cancelled)?.id,
    returned: statuses.find((s) => s.name === APP_STATUS.returned)?.id,
  };
  const currentStatusId = statuses.find((s) => s.name === order.status?.name)?.id ?? null;
  const canCashSale = isAdmin && !order.invoice_id && order.payment_status === "neuplaceno";

  const profitTotal = order.items.reduce((sum, i) => sum + (i.profit_at_sale ?? 0), 0);

  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-10 sm:px-6">
      <Link
        href={backHref}
        className="text-ink-soft hover:text-ink mb-6 inline-flex items-center gap-1.5 text-sm"
      >
        <ArrowLeft className="size-4" /> Nazad na porudžbine
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="eyebrow">Porudžbina</div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="num text-ink text-xl font-bold">
              {order.woo_order_id != null ? `#${order.woo_order_id}` : "Bez Woo broja"}
            </h1>
            {order.status ? (
              <StatusPill name={order.status.name} color={order.status.color} />
            ) : null}
            {order.needs_vp ? <Badge variant="warning">Nedostaje VP</Badge> : null}
            {order.invoice_id ? <Badge variant="info">Fakturisana</Badge> : null}
            {riskyHistory.length > 0 ? <Badge variant="danger">Rizičan kupac</Badge> : null}
          </div>
          {order.ordered_at ? (
            <div className="text-ink-soft text-sm">
              Kreirana: <span className="num">{datumVreme(order.ordered_at)}</span>
            </div>
          ) : null}
        </div>
        {order.woo_order_id != null ? (
          <AskAssistantButton
            question={`Analiziraj porudžbinu #${order.woo_order_id}: artikli, zarada i istorija ovog kupca. Ima li nešto na šta treba da obratim pažnju?`}
          />
        ) : null}
      </div>

      {order.needs_review ? (
        <div className="bg-danger-soft text-danger mb-6 flex items-start justify-between gap-2.5 rounded-lg px-4 py-3 text-sm">
          <div className="flex items-start gap-2.5">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-semibold">Potrebna ručna odluka</p>
              <p>{order.review_reason ?? "Porudžbina čeka proveru."}</p>
            </div>
          </div>
          <ResolveReviewButton orderId={order.id} />
        </div>
      ) : null}

      {riskyHistory.length > 0 ? (
        <div className="bg-danger-soft text-danger mb-6 flex items-start gap-2.5 rounded-lg px-4 py-3 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-semibold">Rizičan kupac</p>
            <p>
              Ranije otkazao/vratio {riskyHistory.length} {porudzbinePlural(riskyHistory.length)}{" "}
              (poklapanje po telefonu ili e-mailu):
            </p>
            <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
              {riskyHistory.map((h) => (
                <li key={h.id}>
                  <Link
                    href={`/porudzbine/${h.woo_order_id ?? h.id}`}
                    className="num font-medium underline"
                  >
                    {h.woo_order_id != null ? `#${h.woo_order_id}` : "porudžbina"}
                  </Link>
                  {h.ordered_at ? (
                    <span className="text-danger/80 num"> · {datum(h.ordered_at)}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {/* Pokloni iz paketa (plugin „Sportem Offers") — pakuju se uz porudžbinu. */}
      {order.gift_text || order.free_shipping ? (
        <div className="bg-green-soft text-green-deep mb-6 flex items-start gap-2.5 rounded-lg px-4 py-3 text-sm">
          <Gift className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold">Paket — spakuj poklone</p>
            {order.gift_text ? (
              <p className="break-words whitespace-pre-line">{order.gift_text}</p>
            ) : null}
            {order.free_shipping ? <p>Besplatna dostava iz paketa.</p> : null}
          </div>
        </div>
      ) : null}

      <div className="mb-6">
        <OrderStatusControl
          orderId={order.id}
          currentStatusId={currentStatusId}
          statuses={statuses}
          flow={flow}
          canCashSale={canCashSale}
        />
      </div>

      <div className="mb-8 grid gap-4 sm:grid-cols-2">
        <section className="border-border bg-surface shadow-soft rounded-lg border p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="eyebrow">Kupac i isporuka</h2>
            {order.status?.name === APP_STATUS.created ? (
              <RecipientDialog
                orderId={order.id}
                values={{
                  ship_name: order.ship_name ?? order.customer?.name ?? null,
                  ship_phone: order.ship_phone ?? order.customer?.phone ?? null,
                  ship_address: order.ship_address,
                  ship_city: order.ship_city,
                  ship_postal_code: order.ship_postal_code,
                  ship_note: order.ship_note,
                }}
              />
            ) : null}
          </div>
          <dl className="space-y-1.5 text-sm">
            <Row label="Ime" value={order.ship_name ?? order.customer?.name ?? "—"} />
            <Row label="Telefon" value={order.ship_phone ?? order.customer?.phone ?? "—"} num />
            <Row
              label="Adresa"
              value={
                [order.ship_address, order.ship_postal_code, order.ship_city]
                  .filter(Boolean)
                  .join(", ") || "—"
              }
            />
            {order.customer?.email ? <Row label="E-mail" value={order.customer.email} /> : null}
            {order.ship_note ? <Row label="Napomena" value={order.ship_note} /> : null}
            <Row
              label="Isporuka"
              value={order.delivery_method === "licno" ? "Lično" : "XExpress"}
            />
          </dl>

          {/* Oznake i poslednja beleška kupca (Kupci C3) */}
          {customerCtx ? (
            <div className="border-border mt-3 space-y-2 border-t pt-3">
              {customerCtx.flags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {customerCtx.flags.map((f) => {
                    const meta = customerFlagMeta(f);
                    return (
                      <Badge key={f} variant={meta.variant}>
                        {meta.label}
                      </Badge>
                    );
                  })}
                </div>
              ) : null}
              {customerCtx.latestNote ? (
                <div className="bg-surface-2 rounded-md px-3 py-2 text-sm">
                  <p className="text-ink-soft break-words whitespace-pre-wrap">
                    {customerCtx.latestNote.body}
                  </p>
                  <p className="text-ink-faint mt-1 text-xs">
                    {customerCtx.latestNote.authorName ?? "Nepoznat"} ·{" "}
                    <span className="num">{datum(customerCtx.latestNote.created_at)}</span>
                    {customerCtx.noteCount > 1
                      ? ` · još ${customerCtx.noteCount - 1} na profilu`
                      : ""}
                  </p>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2">
                {customerCtx.orderOrdinal != null && customerCtx.orderCount > 1 ? (
                  <span className="text-ink-soft text-xs">
                    <span className="num">{customerCtx.orderOrdinal}.</span> porudžbina ovog kupca
                    (od <span className="num">{customerCtx.orderCount}</span>)
                  </span>
                ) : (
                  <span className="text-ink-faint text-xs">Prva porudžbina ovog kupca</span>
                )}
                <Link
                  href={`/kupci/${customerCtx.repId}`}
                  className="text-green hover:text-green-deep inline-flex text-sm font-medium"
                >
                  Profil kupca →
                </Link>
              </div>
            </div>
          ) : null}
        </section>

        <section className="border-border bg-surface shadow-soft rounded-lg border p-4">
          <h2 className="eyebrow mb-3">Iznosi</h2>
          <dl className="space-y-1.5 text-sm">
            <Row
              label="Roba"
              value={order.goods_total != null ? rsd(order.goods_total) : "—"}
              num
            />
            <Row
              label="Poštarina (naplaćena)"
              value={order.shipping_charged != null ? rsd(order.shipping_charged) : "—"}
              num
            />
            <Row
              label="Otkupnina"
              value={rsd(otkupOf(order.goods_total, order.shipping_charged))}
              num
            />
            <Row
              label="Plaćanje"
              value={
                order.payment_status === "uplaceno"
                  ? "Uplaćeno"
                  : order.payment_status === "kes"
                    ? "Keš/Isplaćeno"
                    : "Neuplaćeno"
              }
            />
            {isAdmin ? (
              <Row
                label="Zarada"
                value={order.needs_vp ? "— (nedostaje VP)" : rsd(profitTotal)}
                num
              />
            ) : null}
          </dl>
        </section>
      </div>

      <div className="mb-8">
        <ShippingForm
          orderId={order.id}
          values={{
            shipping_charged: order.shipping_charged,
            shipping_actual: order.shipping_actual,
            weight_grams: order.weight_grams,
            package_count: order.package_count,
          }}
        />
      </div>

      <OrderItemsEditor
        orderId={order.id}
        items={order.items}
        isAdmin={isAdmin}
        locked={Boolean(order.invoice_id)}
        variantOptions={variantOptions}
      />

      {/* Tiketi vezani za ovu porudžbinu (T6) — samo čitanje + nov tiket. */}
      <RelatedTickets
        className="mt-8"
        tickets={tickets}
        emptyText="Nema tiketa vezanih za ovu porudžbinu."
        prefill={{
          order: {
            id: order.id,
            label: order.woo_order_id != null ? `#${order.woo_order_id}` : "Bez Woo broja",
            hint: order.ship_name ?? undefined,
          },
          customer: order.customer_id
            ? {
                id: order.customer_id,
                label: order.customer?.name ?? order.ship_name ?? "Bez imena",
                hint: order.customer?.phone ?? order.ship_phone ?? undefined,
              }
            : null,
        }}
      />

      <section className="mt-8">
        <h2 className="text-ink mb-3 text-base font-semibold">Istorija statusa</h2>
        {history.length === 0 ? (
          <p className="text-ink-soft text-sm">Još nema zabeleženih promena statusa.</p>
        ) : (
          <ol className="border-border bg-surface shadow-soft divide-border divide-y rounded-lg border">
            {history.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
                {h.toStatus ? (
                  <StatusPill name={h.toStatus.name} color={h.toStatus.color} />
                ) : (
                  <span className="text-ink-faint text-sm">—</span>
                )}
                <span className="text-ink-soft text-sm">{h.changedByName ?? "Sistem"}</span>
                <span className="num text-ink-faint text-sm">{datumVreme(h.created_at)}</span>
                {h.note ? <span className="text-ink-soft text-sm">· {h.note}</span> : null}
              </li>
            ))}
          </ol>
        )}
      </section>

      {order.woo_status ? (
        <p className="text-ink-faint mt-6 text-xs">
          WooCommerce status: <span className="num">{order.woo_status}</span>
        </p>
      ) : null}
    </main>
  );
}

function Row({ label, value, num: isNum }: { label: string; value: string; num?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-ink-soft shrink-0">{label}</dt>
      <dd className={`text-ink text-right font-medium ${isNum ? "num" : ""}`}>{value}</dd>
    </div>
  );
}
