-- ============================================================================
-- Uplata poštarine: porez (04.12.2026)
--
-- Kad drug izmiruje saldo poštarine, deo salda ide na porez (npr. 20 %), a on
-- uplaćuje ostatak. Admin upisuje stopu i koliko je STVARNO uplaćeno:
--   * paid        = uplaćeno (amount − tax_amount, računa se u app-u)
--   * tax_amount  = round(uplaćeno × bp / (10000 − bp))  → porez na „bruto" deo
--   * amount      = uplaćeno + porez = koliko se skida sa salda (postojeća kolona,
--                   getSaldoPostarine je ne dira — saldo i dalje Σ amount).
-- Primer: saldo +74.300, 20 % → drug uplati 59.440, porez 14.860, saldo 0.
-- Postojeći redovi: tax 0 → amount = uplaćeno (bez promene).
-- RLS nedirana (postojeće politike na postage_settlements pokrivaju kolone).
-- ============================================================================

alter table public.postage_settlements
  add column tax_rate_bp int not null default 0
    check (tax_rate_bp between 0 and 9999),
  add column tax_amount int not null default 0;

comment on column public.postage_settlements.tax_rate_bp is
  'Stopa poreza na poravnanje, u baznim poenima (2000 = 20 %).';
comment on column public.postage_settlements.tax_amount is
  'Porez u RSD (deo amount-a koji nije uplaćen). Uplaćeno = amount − tax_amount.';

-- UNDO:
-- alter table public.postage_settlements
--   drop column tax_amount,
--   drop column tax_rate_bp;
