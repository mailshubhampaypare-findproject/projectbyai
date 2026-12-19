-- Create contact_queries table
CREATE TABLE IF NOT EXISTS public.contact_queries (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  phone text,
  message text NOT NULL,
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Grant privileges (writes and reads handled via server functions using service_role)
REVOKE ALL ON public.contact_queries FROM anon, authenticated;
GRANT ALL ON public.contact_queries TO service_role;

-- Enable Row Level Security (RLS)
ALTER TABLE public.contact_queries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow insert for everyone" ON public.contact_queries;
DROP POLICY IF EXISTS "Allow read access to authenticated users" ON public.contact_queries;
DROP POLICY IF EXISTS "Allow service_role full access" ON public.contact_queries;
CREATE POLICY "Allow service_role full access" ON public.contact_queries
  FOR ALL TO service_role USING (true) WITH CHECK (true);
