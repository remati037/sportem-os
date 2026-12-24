/*
 * Regex obrazac za pretragu teksta (PostgREST `imatch` = Postgres `~*`) kojoj su
 * svejedno kvačice i pismo: kupci pišu „Niš", „Nis" i „Ниш", pa `ilike` promaši
 * deo redova. Reči se traže redom, sa bilo čim između („hex 10" → „HEX Bučice -
 * 10 KG").
 */

/** Ćirilični unos se prvo svede na latinicu. */
const CYR_TO_LAT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", ђ: "đ", е: "e", ж: "ž", з: "z", и: "i",
  ј: "j", к: "k", л: "l", љ: "lj", м: "m", н: "n", њ: "nj", о: "o", п: "p", р: "r",
  с: "s", т: "t", ћ: "ć", у: "u", ф: "f", х: "h", ц: "c", ч: "č", џ: "dž", ш: "š",
}; // prettier-ignore

const C = "[cčćцчћ]";
const D = "[dđдђ]";
const Z = "[zžзж]";

/**
 * Latinično slovo (ili dvoslov) → sve što kupac može da napiše umesto njega.
 * Samo mala slova: `~*` sam izjednačava velika, i ćirilična i sa kvačicama.
 */
const VARIANTS: Record<string, string> = {
  c: C, č: C, ć: C,
  s: "[sšсш]", š: "[sšсш]",
  z: Z, ž: Z,
  d: D, đ: "(dj|дј|[dđдђ])", dj: "(dj|дј|[đђ])",
  dz: "([dд][zžзж]|[џ])", dž: "([dд][zžзж]|[џ])",
  lj: "(lj|лј|[љ])", nj: "(nj|нј|[њ])",
  a: "[aа]", b: "[bб]", e: "[eе]", f: "[fф]", g: "[gг]", h: "[hх]", i: "[iи]",
  j: "[jј]", k: "[kк]", l: "[lл]", m: "[mм]", n: "[nн]", o: "[oо]", p: "[pп]",
  r: "[rр]", t: "[tт]", u: "[uу]", v: "[vв]",
}; // prettier-ignore

/** Obrazac je ~20× duži od unosa, a ide u URL — predug unos bi oborio upit. */
const MAX_TERM = 40;

/** `null` kad u unosu nema nijednog slova ni cifre (nema šta da se traži). */
export function looseSearchPattern(input: string): string | null {
  const term = input
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .slice(0, MAX_TERM)
    .replace(/[а-џ]/g, (m) => CYR_TO_LAT[m] ?? m);
  if (!/[\p{L}\p{N}]/u.test(term)) return null;
  return (
    term
      // Regex i PostgREST specijalni znakovi → „bilo koji jedan znak".
      .replace(/[^\p{L}\p{N}\s/-]/gu, ".")
      .replace(/dj|d[zž]|lj|nj|[a-zčćšžđ]/g, (m) => VARIANTS[m] ?? m)
      .replace(/\s+/g, ".*")
  );
}

/** Uslov za PostgREST `or()`; vrednost pod navodnicima zbog zagrada u obrascu. */
export function looseMatch(column: string, pattern: string): string {
  return `${column}.imatch."${pattern}"`;
}
