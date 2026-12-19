-- =========================================================
-- ProjectbyAI Security Hardening Migration (Live Supabase)
-- Drops permissive public write/read policies (SEC-005) and
-- locks mutations to service_role or authenticated owners.
-- =========================================================

-- 1. library_projects: Public READ only; writes via Admin server functions (service_role)
REVOKE INSERT, UPDATE, DELETE ON public.library_projects FROM anon, authenticated;
GRANT SELECT ON public.library_projects TO anon, authenticated;
GRANT ALL ON public.library_projects TO service_role;
ALTER TABLE public.library_projects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anyone can select library_projects" ON public.library_projects;
DROP POLICY IF EXISTS "anyone can insert library_projects" ON public.library_projects;
DROP POLICY IF EXISTS "anyone can update library_projects" ON public.library_projects;
DROP POLICY IF EXISTS "anyone can delete library_projects" ON public.library_projects;
DROP POLICY IF EXISTS "service_role manages library_projects" ON public.library_projects;

CREATE POLICY "Public select library_projects"
  ON public.library_projects FOR SELECT
  USING (true);

CREATE POLICY "Service role manages library_projects"
  ON public.library_projects FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- If contributor_id column exists on library_projects, allow authenticated owners to submit/edit their own drafts
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'library_projects' AND column_name = 'contributor_id'
  ) THEN
    GRANT INSERT, UPDATE ON public.library_projects TO authenticated;
    DROP POLICY IF EXISTS "Contributors insert own projects" ON public.library_projects;
    CREATE POLICY "Contributors insert own projects"
      ON public.library_projects FOR INSERT
      TO authenticated
      WITH CHECK (auth.uid() = contributor_id);
  END IF;
END $$;

-- 2. blog_posts: Public READ only; writes via Admin server functions (service_role)
REVOKE INSERT, UPDATE, DELETE ON public.blog_posts FROM anon, authenticated;
GRANT SELECT ON public.blog_posts TO anon, authenticated;
GRANT ALL ON public.blog_posts TO service_role;
ALTER TABLE public.blog_posts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "anyone can select blog_posts" ON public.blog_posts;
DROP POLICY IF EXISTS "anyone can insert blog_posts" ON public.blog_posts;
DROP POLICY IF EXISTS "anyone can update blog_posts" ON public.blog_posts;
DROP POLICY IF EXISTS "anyone can delete blog_posts" ON public.blog_posts;
DROP POLICY IF EXISTS "service_role manages blog_posts" ON public.blog_posts;

CREATE POLICY "Public select blog_posts"
  ON public.blog_posts FOR SELECT
  USING (true);

CREATE POLICY "Service role manages blog_posts"
  ON public.blog_posts FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. coupons: Server functions validate and manage coupons (service_role)
DO $$
BEGIN
  IF to_regclass('public.coupons') IS NOT NULL THEN
    REVOKE INSERT, UPDATE, DELETE ON public.coupons FROM anon, authenticated;
    GRANT ALL ON public.coupons TO service_role;
    ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public select active coupons" ON public.coupons;
    CREATE POLICY "Public select active coupons"
      ON public.coupons FOR SELECT
      TO authenticated
      USING (active = true);
    DROP POLICY IF EXISTS "Service role manages coupons" ON public.coupons;
    CREATE POLICY "Service role manages coupons"
      ON public.coupons FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 4. contact_queries: Prevent authenticated students from reading/deleting private support messages
DO $$
BEGIN
  IF to_regclass('public.contact_queries') IS NOT NULL THEN
    REVOKE SELECT, UPDATE, DELETE ON public.contact_queries FROM anon, authenticated;
    GRANT ALL ON public.contact_queries TO service_role;
    ALTER TABLE public.contact_queries ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Allow read access to authenticated users" ON public.contact_queries;
    DROP POLICY IF EXISTS "Allow insert for everyone" ON public.contact_queries;
    DROP POLICY IF EXISTS "Service role manages contact_queries" ON public.contact_queries;
    CREATE POLICY "Service role manages contact_queries"
      ON public.contact_queries FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;
