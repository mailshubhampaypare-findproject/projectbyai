-- =========================================================
-- Optional Project Showcase Preview Column
-- (Note: Preview bundles are stored safely in Supabase Storage
--  uploads/previews/<slug>-showcase.html with strict CSP;
--  no external preview_url input is exposed to Admin/Contributors.)
-- =========================================================
ALTER TABLE public.library_projects
  ADD COLUMN IF NOT EXISTS preview_showcase_url TEXT;
