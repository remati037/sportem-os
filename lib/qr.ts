/* QR kod na vizit kartici — odredište i prepoznavanje uređaja (v. app/vizit/route.ts). */

export const QR_VIZIT_CODE = "vizit";
export const QR_VIZIT_TARGET = "https://sportem.rs/?utm_source=vizitkarta&utm_medium=qr";

/**
 * Zaštita od petlje: `sportem.rs/vizit` vodi na app `/vizit`, pa odredište nikad
 * ne sme biti neki `/vizit` — tada šaljemo na početnu.
 */
export function safeQrTarget(target: string): string {
  return /^\/vizit(\/|$)/i.test(new URL(target).pathname) ? "https://sportem.rs/" : target;
}

export type QrDevice = "iphone" | "android" | "drugo";

// Pregledi linka (Viber, WhatsApp, Facebook…) i pretraživači nisu skeniranja.
// Bez golog „viber|whatsapp|instagram": isti nazivi stoje i u UA ugrađenih browsera.
const BOT_RE =
  /(?<!cu)bot\b|crawl|spider|preview|facebookexternalhit|^whatsapp|^viber|headless|curl|wget|python|monitor|lighthouse/i;

export function isBotUserAgent(ua: string | null): boolean {
  return !ua || BOT_RE.test(ua);
}

export function qrDevice(ua: string): QrDevice {
  if (/iphone|ipad|ipod/i.test(ua)) return "iphone";
  if (/android/i.test(ua)) return "android";
  return "drugo";
}
