import "server-only";

import * as Sentry from "@sentry/nextjs";

import { belgradeLocalToUtc } from "@/lib/date-belgrade";
import { shiftDate } from "@/lib/pdv";
import { QR_VIZIT_CODE } from "@/lib/qr";
import { createClient } from "@/lib/supabase/server";

/*
 * Skeniranja QR koda sa vizit kartice — ukupno, u periodu (celi beogradski dani)
 * i poslednje. Sporedan podatak: greška ide u Sentry i vraća null, Dashboard radi.
 */

export type QrScanStats = { total: number; inPeriod: number; lastAt: string | null };

export async function getQrScanStats(range: { from: string; to: string }): Promise<QrScanStats | null> {
  const supabase = await createClient();
  const gte = belgradeLocalToUtc(`${range.from} 00:00:00`)!;
  const lt = belgradeLocalToUtc(`${shiftDate(range.to, 1)} 00:00:00`)!;

  const [all, period] = await Promise.all([
    supabase
      .from("qr_scans")
      .select("scanned_at", { count: "exact" })
      .eq("code", QR_VIZIT_CODE)
      .order("scanned_at", { ascending: false })
      .limit(1),
    supabase
      .from("qr_scans")
      .select("id", { count: "exact" })
      .eq("code", QR_VIZIT_CODE)
      .gte("scanned_at", gte)
      .lt("scanned_at", lt)
      .limit(1),
  ]);

  const error = all.error ?? period.error;
  if (error) {
    Sentry.captureException(new Error(`qr_scans: ${error.message}`));
    return null;
  }
  return { total: all.count ?? 0, inPeriod: period.count ?? 0, lastAt: all.data?.[0]?.scanned_at ?? null };
}
