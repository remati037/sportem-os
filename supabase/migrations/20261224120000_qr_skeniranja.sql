-- ============================================================================
-- Skeniranja QR koda sa vizit kartice (24.12.2026, na zahtev korisnika)
--
-- QR vodi na https://sportem.rs/vizit → (302 u .htaccess) → app `/vizit`, koja
-- upiše jedan red ovde i preusmeri na sajt. Jedan red = jedno otvaranje linka.
-- Bez IP adrese i bez ikakvog identifikatora posetioca — samo vreme i vrsta
-- uređaja. `code` ostavlja mesta za druge štampane QR kodove.
--
-- Upis isključivo service role (javna ruta), zato nema write politike.
-- ============================================================================

create table public.qr_scans (
  id bigint generated always as identity primary key,
  code text not null default 'vizit' check (char_length(code) between 1 and 40),
  device text not null default 'drugo' check (device in ('iphone', 'android', 'drugo')),
  scanned_at timestamptz not null default now()
);

comment on table public.qr_scans is
  'Skeniranja štampanih QR kodova (vizit kartica). Bez IP-a i identifikatora posetioca.';

create index qr_scans_code_scanned_at_idx on public.qr_scans (code, scanned_at desc);

-- ── RLS: čitaju Admin + Menadžer; Logistika ništa; piše samo service role ──
alter table public.qr_scans enable row level security;

create policy "qr_scans_staff_select" on public.qr_scans
  for select to authenticated
  using ((select public.current_app_role()) in ('admin', 'manager'));

-- UNDO:
-- drop table public.qr_scans;
