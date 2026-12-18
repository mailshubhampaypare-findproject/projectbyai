-- =========================================================
-- Influencer / Partner Referral Program Schema & Ledger
-- =========================================================

-- 1. Influencer Profiles (Instant Auto-Approved Creators)
CREATE TABLE IF NOT EXISTS public.influencer_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  social_handle TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'instagram', -- instagram, youtube, telegram, linkedin, other
  referral_code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'active', -- active, suspended
  preferred_payout_method TEXT NOT NULL DEFAULT 'upi', -- upi, bank
  payout_details JSONB NOT NULL DEFAULT '{}'::jsonb, -- { upi_id, upi_name, bank_name, bank_account, bank_ifsc, account_holder_name }
  total_withdrawn NUMERIC NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_influencer_profiles_user_id
  ON public.influencer_profiles (user_id);
CREATE INDEX IF NOT EXISTS idx_influencer_profiles_referral_code
  ON public.influencer_profiles (referral_code);

-- 2. Link Existing Coupons Table to Influencers (10% Student Discount Coupons)
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS influencer_id UUID REFERENCES public.influencer_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_influencer_coupon BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_coupons_influencer_id
  ON public.coupons (influencer_id);

-- 3. Referral Link Click Tracking
CREATE TABLE IF NOT EXISTS public.referral_clicks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  influencer_id UUID NOT NULL REFERENCES public.influencer_profiles(id) ON DELETE CASCADE,
  referral_code TEXT NOT NULL,
  landing_path TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_referral_clicks_influencer_id
  ON public.referral_clicks (influencer_id, created_at DESC);

-- 4. Referral Commissions Ledger (Server-Verified Sales Attribution)
CREATE TABLE IF NOT EXISTS public.referral_commissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  influencer_id UUID NOT NULL REFERENCES public.influencer_profiles(id) ON DELETE CASCADE,
  order_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID,
  project_slug TEXT,
  project_title TEXT NOT NULL,
  razorpay_payment_id TEXT NOT NULL UNIQUE,
  coupon_code TEXT,
  gross_amount NUMERIC NOT NULL,
  discount_amount NUMERIC NOT NULL DEFAULT 0,
  net_paid_amount NUMERIC NOT NULL,
  commission_rate NUMERIC NOT NULL, -- 70 for ProjectbyAI-owned, 15 for Contributor projects
  commission_amount NUMERIC NOT NULL,
  is_contributor_project BOOLEAN NOT NULL DEFAULT false,
  status TEXT NOT NULL DEFAULT 'credited', -- credited, reversed
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_referral_commissions_influencer_id
  ON public.referral_commissions (influencer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_commissions_order_user_id
  ON public.referral_commissions (order_user_id);

-- 5. Influencer Weekly Payouts Ledger (UPI & Bank Transfer)
CREATE TABLE IF NOT EXISTS public.influencer_payouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  influencer_id UUID NOT NULL REFERENCES public.influencer_profiles(id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL,
  payout_method TEXT NOT NULL DEFAULT 'upi', -- upi, bank
  payout_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  utr_reference TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'completed', -- completed, pending, failed
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_influencer_payouts_influencer_id
  ON public.influencer_payouts (influencer_id, created_at DESC);

-- 6. Strict RLS Policies (Reads scoped to owner; writes executed via server service_role)
ALTER TABLE public.influencer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.influencer_payouts ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.influencer_profiles, public.referral_clicks, public.referral_commissions, public.influencer_payouts TO authenticated;
GRANT ALL ON public.influencer_profiles, public.referral_clicks, public.referral_commissions, public.influencer_payouts TO service_role;

DROP POLICY IF EXISTS "Influencers select own profile" ON public.influencer_profiles;
CREATE POLICY "Influencers select own profile"
  ON public.influencer_profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Influencers update own payout details" ON public.influencer_profiles;
CREATE POLICY "Influencers update own payout details"
  ON public.influencer_profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Influencers select own clicks" ON public.referral_clicks;
CREATE POLICY "Influencers select own clicks"
  ON public.referral_clicks FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.influencer_profiles ip
      WHERE ip.id = influencer_id AND ip.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Influencers select own commissions" ON public.referral_commissions;
CREATE POLICY "Influencers select own commissions"
  ON public.referral_commissions FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.influencer_profiles ip
      WHERE ip.id = influencer_id AND ip.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Influencers select own payouts" ON public.influencer_payouts;
CREATE POLICY "Influencers select own payouts"
  ON public.influencer_payouts FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.influencer_profiles ip
      WHERE ip.id = influencer_id AND ip.user_id = auth.uid()
    )
  );
