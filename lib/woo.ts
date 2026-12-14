import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

/*
 * WooCommerce webhook helperi (Korak 1.2).
 * Koristi ih webhook ruta (app/api/webhooks/woo) i backfill skripta (Korak 1.3).
 */

/* ── HMAC potpis ─────────────────────────────────────────────────────────── */

/**
 * Provera `x-wc-webhook-signature`: HMAC-SHA256 (base64) nad SIROVIM telom
 * zahteva, tajna = WOO_WEBHOOK_SECRET. Timing-safe poređenje.
 */
export function verifyWooSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.WOO_WEBHOOK_SECRET;
  if (!secret || !signature) return false;

  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const received = Buffer.from(signature, "base64");

  // timingSafeEqual baca izuzetak na različite dužine — proveri prvo.
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}

/**
 * Woo „ping" pri kreiranju/aktivaciji webhooka (`WC_Webhook::deliver_ping()`).
 * Telo je `{"webhook_id":N}` (JSON) ili `webhook_id=N` (form-encoded) i NEMA
 * potpis — mora se prepoznati PRE provere potpisa, inače padne na 401 i Woo ne
 * dozvoli snimanje. Ping ne nosi podatke po kojima delujemo — samo ACK 200.
 */
export function isWooPing(rawBody: string): boolean {
  const body = rawBody.trim();
  if (/^webhook_id=\d+$/.test(body)) return true;
  try {
    const p = JSON.parse(body);
    return typeof p === "object" && p !== null && "webhook_id" in p && !("id" in p);
  } catch {
    return false;
  }
}

/* ── Normalizacija ───────────────────────────────────────────────────────── */

/**
 * Srpski telefon u kanonski oblik za dedup kupaca (`customers.phone` UNIQUE):
 * skini sve osim cifara, `+381`/`00381`/`381` prefiks → `0`. Rezultat samo
 * cifre (npr. „+381 64/123-4567" → „0641234567"). Prekratko/prazno → null.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("00381")) digits = `0${digits.slice(5)}`;
  else if (digits.startsWith("381")) digits = `0${digits.slice(3)}`;
  if (digits.length < 6) return null;
  return digits;
}

/**
 * Woo decimalni string („12500.00") → integer RSD. Nikad float dalje u sistem
 * (CLAUDE.md 5). Nevalidno/prazno → null.
 */
export function parseRsd(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n);
}

/* ── Woo payload (loose šema — webhook ne sme pucati na varijacije) ──────── */

const wooAddress = z
  .looseObject({
    first_name: z.string().optional().default(""),
    last_name: z.string().optional().default(""),
    address_1: z.string().optional().default(""),
    address_2: z.string().optional().default(""),
    city: z.string().optional().default(""),
    postcode: z.string().optional().default(""),
    phone: z.string().optional().default(""),
    email: z.string().optional().default(""),
  })
  .optional();

const wooLineItem = z.looseObject({
  sku: z.string().nullish().default(""),
  name: z.string().nullish().default(""),
  quantity: z.coerce.number().int().positive().default(1),
  /** Ukupno naplaćeno za liniju (posle popusta) — izvor za mp_at_sale. */
  total: z.union([z.string(), z.number()]).nullish(),
  /** Jedinična cena — fallback ako total nedostaje. */
  price: z.union([z.string(), z.number()]).nullish(),
});

export const wooOrderSchema = z.looseObject({
  id: z.coerce.number().int().positive(),
  status: z.string().optional().default(""),
  date_created_gmt: z.string().nullish(),
  total: z.union([z.string(), z.number()]).nullish(),
  shipping_total: z.union([z.string(), z.number()]).nullish(),
  payment_method: z.string().nullish(),
  customer_note: z.string().nullish(),
  billing: wooAddress,
  shipping: wooAddress,
  line_items: z.array(wooLineItem).optional().default([]),
  /** Order meta (pokloni iz paketa „Sportem Offers" + Woo Order Attribution). */
  meta_data: z
    .array(z.looseObject({ key: z.string().nullish(), value: z.unknown() }))
    .optional()
    .default([]),
});

export type WooOrder = z.infer<typeof wooOrderSchema>;
export type WooLineItem = z.infer<typeof wooLineItem>;

/* ── Paketi (plugin „Sportem Offers") ────────────────────────────────────── */

/** Meta ključevi koje plugin upisuje na porudžbinu sa paketom. */
export const WOO_META_GIFT_TEXT = "sportem_pokloni_tekst";
export const WOO_META_FREE_SHIPPING = "sportem_besplatna_dostava";

/** Meta vrednost → tekst. Plugin šalje string; niz/broj se tolerišu (red po stavci). */
function metaText(value: unknown): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) {
    const lines = value.map(metaText).filter((v): v is string => Boolean(v));
    return lines.length > 0 ? lines.join("\n") : null;
  }
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).trim();
    return text || null;
  }
  return null;
}

function metaFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") return ["1", "yes", "da", "true"].includes(value.trim().toLowerCase());
  return false;
}

/**
 * Pokloni iz paketa sa Woo porudžbine (`meta_data`). Bez meta polja → prazno
 * (`giftText: null`, `freeShipping: false`) — većina porudžbina nema paket.
 */
export function wooPackageMeta(order: Pick<WooOrder, "meta_data">): {
  giftText: string | null;
  freeShipping: boolean;
} {
  const find = (key: string) => order.meta_data.find((m) => m.key === key)?.value;
  return {
    giftText: metaText(find(WOO_META_GIFT_TEXT)),
    freeShipping: metaFlag(find(WOO_META_FREE_SHIPPING)),
  };
}

/* ── Atribucija (WooCommerce Order Attribution, plan Reklame M3) ───────── */

const ATTR_PREFIX = "_wc_order_attribution_";

export type WooAttribution = {
  attr_source_type: string | null;
  attr_utm_source: string | null;
  attr_utm_medium: string | null;
  attr_utm_campaign: string | null;
  attr_utm_content: string | null;
  attr_referrer: string | null;
};

/**
 * Odakle je kupac došao (`_wc_order_attribution_*` u `meta_data`). Woo upisuje
 * „(none)" za prazno polje → null. Bez meta polja → sve null (stara porudžbina
 * ili isključen Order Attribution) — nikad ne baca.
 */
export function wooAttribution(order: Pick<WooOrder, "meta_data">): WooAttribution {
  const find = (key: string) => {
    const text = metaText(order.meta_data.find((m) => m.key === `${ATTR_PREFIX}${key}`)?.value);
    return text && text !== "(none)" ? text.slice(0, 500) : null;
  };
  return {
    attr_source_type: find("source_type"),
    attr_utm_source: find("utm_source"),
    attr_utm_medium: find("utm_medium"),
    attr_utm_campaign: find("utm_campaign"),
    attr_utm_content: find("utm_content"),
    attr_referrer: find("referrer"),
  };
}

/* ── Mapiranje statusa ───────────────────────────────────────────────────── */

/** Woo statusi koji znače otkazano/vraćeno. Ostali NE menjaju app status. */
const WOO_CANCELLED_STATUSES = new Set(["cancelled", "refunded", "failed", "trash"]);

export function isWooCancelled(status: string): boolean {
  return WOO_CANCELLED_STATUSES.has(status);
}

/** Nazivi app statusa iz `order_statuses` seed-a (lookup po imenu, ne UUID). */
export const APP_STATUS = {
  created: "Kreirano",
  sent: "Poslato",
  driver: "Slaviša vozi",
  delivered: "Isporučeno",
  cancelled: "Otkazano",
  returned: "Vraćeno",
} as const;

/**
 * „Otkazna" logika (gašenje toka, `cancelled_at`, blokada bulk slanja, Woo
 * `cancelled` push) važi za OBA statusa — „Otkazano" i „Vraćeno". Interno se
 * razlikuju, ka Woo-u su isti (`cancelled`).
 */
export const CANCELLED_STATUS_NAMES: readonly string[] = [
  APP_STATUS.cancelled,
  APP_STATUS.returned,
];

/**
 * „Na putu" statusi — isti lifecycle (`shipped_at`). „Slaviša vozi" je interna
 * oznaka da robu vozi naš vozač, a ne kurir.
 */
export const SHIPPED_STATUS_NAMES: readonly string[] = [APP_STATUS.sent, APP_STATUS.driver];

export function isShippedStatusName(name: string): boolean {
  return SHIPPED_STATUS_NAMES.includes(name);
}

export function isCancelStatusName(name: string): boolean {
  return CANCELLED_STATUS_NAMES.includes(name);
}

/**
 * App status ime (`order_statuses.name`) → Woo status slug (app → Woo push).
 * `null` = status se ne gura u Woo (custom, ne-seed status). Woo nema poseban
 * status za „Poslato" → mapira se na `processing` (odluka korisnika). „Otkazano"
 * i „Vraćeno" oba idu na Woo `cancelled` (Woo ne razlikuje).
 */
export function wooStatusForApp(appStatusName: string): string | null {
  switch (appStatusName) {
    case APP_STATUS.created:
      return "processing";
    case APP_STATUS.sent:
      return "processing";
    case APP_STATUS.driver:
      return null; // samo interno — Woo status se ne dira
    case APP_STATUS.delivered:
      return "completed";
    case APP_STATUS.cancelled:
      return "cancelled";
    case APP_STATUS.returned:
      return "cancelled";
    default:
      return null;
  }
}
