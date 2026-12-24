import { after } from "next/server";
import * as Sentry from "@sentry/nextjs";

import { isBotUserAgent, QR_VIZIT_CODE, QR_VIZIT_TARGET, qrDevice, safeQrTarget } from "@/lib/qr";
import { createAdminClient } from "@/lib/supabase/admin";

/*
 * Javna ruta za QR sa vizit kartice: sportem.rs/vizit (302 u .htaccess) → ovde
 * → sajt. Upis ide u `after()` i nikad ne obara niti usporava preusmerenje —
 * posetilac uvek stigne na sajt, i kad baza ne radi.
 *
 * Mora 302 + no-store: sa keširanim odgovorom drugo skeniranje ne bi stiglo dovde.
 */

export const dynamic = "force-dynamic";

function toSite() {
  return new Response(null, {
    status: 302,
    headers: { Location: safeQrTarget(QR_VIZIT_TARGET), "Cache-Control": "no-store" },
  });
}

export function GET(request: Request) {
  const ua = request.headers.get("user-agent");
  const purpose = request.headers.get("sec-purpose") ?? request.headers.get("purpose") ?? "";

  if (!isBotUserAgent(ua) && !purpose.includes("prefetch")) {
    after(async () => {
      try {
        const { error } = await createAdminClient()
          .from("qr_scans")
          .insert({ code: QR_VIZIT_CODE, device: qrDevice(ua!) });
        if (error) throw new Error(`qr_scans: ${error.message}`);
      } catch (e) {
        Sentry.captureException(e);
      }
    });
  }

  return toSite();
}

// Bez ovoga bi Next HEAD zahteve provukao kroz GET i brojao ih kao skeniranja.
export function HEAD() {
  return toSite();
}
