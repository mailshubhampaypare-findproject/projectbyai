import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { BrandLogo } from "@/components/BrandLogo";
import Footer from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  getMyInfluencerDashboard,
  registerInfluencerPartner,
  updateInfluencerPayoutSettings,
} from "@/lib/projects.functions";
import {
  INFLUENCER_DISCOUNT_PERCENT,
  OWNED_PROJECT_COMMISSION_RATE,
  CONTRIBUTOR_PROJECT_COMMISSION_RATE,
  normalizeReferralCode,
  computeDiscountedPrice,
  computeInfluencerCommission,
} from "@/lib/referral";
import { toast } from "sonner";
import {
  Sparkles,
  Copy,
  Check,
  ArrowRight,
  DollarSign,
  Link2,
  Ticket,
  MousePointerClick,
  ShoppingBag,
  Wallet,
  CreditCard,
  Share2,
  LogOut,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";

export const Route = createFileRoute("/partner")({
  head: () => ({
    meta: [
      { title: "Partner & Influencer Program — Earn 70% Commission | projectbyAI" },
      {
        name: "description",
        content:
          "Join the projectbyAI Influencer & Campus Partner Program. Give students 10% off with your custom link and coupon code, earn 70% commission on every sale, and get weekly UPI/Bank payouts.",
      },
    ],
  }),
  component: PartnerPortalPage,
});

function PartnerPortalPage() {
  const navigate = useNavigate();
  const [user, setUser] = useState<any>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const callGetDashboard = useServerFn(getMyInfluencerDashboard);
  const callRegister = useServerFn(registerInfluencerPartner);
  const callUpdatePayout = useServerFn(updateInfluencerPayoutSettings);

  const [loadingDash, setLoadingDash] = useState(false);
  const [dashboard, setDashboard] = useState<any>(null);
  const [libraryProjects, setLibraryProjects] = useState<any[]>([]);
  const [selectedShareSlug, setSelectedShareSlug] = useState<string>("");

  // Interactive landing calculator state
  const [calcPrice, setCalcPrice] = useState<number>(49);
  const [calcMonthlySales, setCalcMonthlySales] = useState<number>(100);

  // Onboarding form state
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [platform, setPlatform] = useState<"instagram" | "youtube" | "telegram" | "linkedin" | "other">("instagram");
  const [socialHandle, setSocialHandle] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [payoutMethod, setPayoutMethod] = useState<"upi" | "bank">("upi");
  const [upiId, setUpiId] = useState("");
  const [upiName, setUpiName] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [accountHolderName, setAccountHolderName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Dashboard state
  const [dashTab, setDashTab] = useState<"commissions" | "payouts" | "settings">("commissions");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const u = data.session?.user ?? null;
      setUser(u);
      if (u?.user_metadata?.full_name) setName(u.user_metadata.full_name);
      setAuthChecked(true);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      const u = session?.user ?? null;
      setUser(u);
      if (u?.user_metadata?.full_name && !name) setName(u.user_metadata.full_name);
      setAuthChecked(true);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  const loadDashboard = async () => {
    if (!user) return;
    setLoadingDash(true);
    try {
      const [res, { data: projs }] = await Promise.all([
        callGetDashboard(),
        supabase.from("library_projects").select("slug, title, price").order("created_at", { ascending: false }),
      ]);
      setDashboard(res);
      setLibraryProjects(projs || []);
      if (projs?.length && !selectedShareSlug) {
        setSelectedShareSlug(projs[0].slug);
      }
      if (res?.profile) {
        const pd = res.profile.payout_details || {};
        setPhone(res.profile.phone || "");
        setPlatform(res.profile.platform || "instagram");
        setSocialHandle(res.profile.social_handle || "");
        setPayoutMethod(res.profile.preferred_payout_method || "upi");
        setUpiId(pd.upi_id || "");
        setUpiName(pd.upi_name || "");
        setBankName(pd.bank_name || "");
        setBankAccount(pd.bank_account || "");
        setBankIfsc(pd.bank_ifsc || "");
        setAccountHolderName(pd.account_holder_name || "");
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to load partner dashboard");
    } finally {
      setLoadingDash(false);
    }
  };

  useEffect(() => {
    if (user) {
      loadDashboard();
    }
  }, [user]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success("Copied to clipboard!");
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error("Copy failed. Please select and copy manually.");
    }
  };

  const buildPayoutDetails = () =>
    payoutMethod === "upi"
      ? { upi_id: upiId.trim(), upi_name: upiName.trim() }
      : {
          bank_name: bankName.trim(),
          bank_account: bankAccount.trim(),
          bank_ifsc: bankIfsc.trim().toUpperCase(),
          account_holder_name: accountHolderName.trim(),
        };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedCode = normalizeReferralCode(referralCode);
    if (cleanedCode.length < 4 || cleanedCode.length > 16) {
      toast.error("Referral code must be 4 to 16 letters or numbers.");
      return;
    }
    if (payoutMethod === "upi" && !upiId.trim()) {
      toast.error("Please enter your UPI ID for weekly payouts.");
      return;
    }
    if (payoutMethod === "bank" && (!bankAccount.trim() || !bankIfsc.trim())) {
      toast.error("Please complete your bank account and IFSC code.");
      return;
    }
    setSubmitting(true);
    try {
      await callRegister({
        data: {
          name: name.trim(),
          phone: phone.trim() || undefined,
          social_handle: socialHandle.trim(),
          platform,
          referral_code: cleanedCode,
          preferred_payout_method: payoutMethod,
          payout_details: buildPayoutDetails(),
        },
      });
      toast.success("Partner account activated! Your link & 10% coupon are live.");
      await loadDashboard();
    } catch (err: any) {
      toast.error(err.message || "Registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdatePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await callUpdatePayout({
        data: {
          phone: phone.trim() || undefined,
          social_handle: socialHandle.trim(),
          platform,
          preferred_payout_method: payoutMethod,
          payout_details: buildPayoutDetails(),
        },
      });
      toast.success("Partner payout details saved.");
      await loadDashboard();
    } catch (err: any) {
      toast.error(err.message || "Failed to update payout details");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
    setDashboard(null);
  };

  const { finalPrice: calcNetPaid } = computeDiscountedPrice(
    calcPrice,
    "percentage",
    INFLUENCER_DISCOUNT_PERCENT,
  );
  const { commissionAmount: calcCommissionPerSale } = computeInfluencerCommission(calcNetPaid, false);
  const calcMonthlyIncome = calcCommissionPerSale * calcMonthlySales;

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-sm text-muted-foreground">Loading Partner Portal...</div>
      </div>
    );
  }

  // =========================================================================
  // PUBLIC GROWTH LANDING PAGE (WHEN NOT SIGNED IN)
  // =========================================================================
  if (!user) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col justify-between">
        <header className="border-b border-border/80 bg-card/80 backdrop-blur sticky top-0 z-30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BrandLogo />
              <Badge
                variant="secondary"
                className="ml-2 font-medium text-xs bg-emerald-500/10 text-emerald-700 border border-emerald-500/20"
              >
                Partner Program
              </Badge>
            </div>

            <nav className="hidden md:flex items-center gap-6 text-xs font-semibold text-muted-foreground">
              <a href="#calculator" className="hover:text-foreground transition-colors">
                70% Calculator
              </a>
              <a href="#how-it-works" className="hover:text-foreground transition-colors">
                How It Works
              </a>
              <a href="#faqs" className="hover:text-foreground transition-colors">
                FAQs
              </a>
            </nav>

            <div className="flex items-center gap-3">
              <Link to="/projects">
                <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground text-xs">
                  Browse Projects
                </Button>
              </Link>
              <Button
                size="sm"
                className="text-xs font-semibold bg-primary text-primary-foreground shadow-xs"
                onClick={() => navigate({ to: "/auth", search: { redirect_to: "/partner" } })}
              >
                Join & Get Code
              </Button>
            </div>
          </div>
        </header>

        {/* Hero */}
        <section className="relative overflow-hidden border-b border-border/60 bg-gradient-to-b from-background via-muted/10 to-background py-14 lg:py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 grid lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-xs font-bold text-emerald-700">
                <Sparkles className="w-4 h-4 text-emerald-600" />
                <span>Students Get {INFLUENCER_DISCOUNT_PERCENT}% Off • You Earn {OWNED_PROJECT_COMMISSION_RATE}% Per Sale</span>
              </div>

              <div className="space-y-4">
                <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight leading-[1.1]">
                  Promote Verified Student Projects.{" "}
                  <span className="text-transparent bg-clip-text bg-gradient-to-r from-amber-500 via-primary to-orange-500">
                    Earn 70% Commission
                  </span>
                  .
                </h1>
                <p className="text-base sm:text-lg text-muted-foreground max-w-2xl leading-relaxed">
                  Share your referral link and custom coupon code on Instagram Reels, YouTube Shorts, Telegram, or WhatsApp campus groups. Students get an instant <strong>{INFLUENCER_DISCOUNT_PERCENT}% discount</strong>, and you earn <strong>{OWNED_PROJECT_COMMISSION_RATE}%</strong> of every projectbyAI library sale paid out weekly via UPI or Bank Transfer.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <Button
                  size="lg"
                  className="font-bold text-sm h-12 px-6 shadow-md gap-2"
                  onClick={() => navigate({ to: "/auth", search: { redirect_to: "/partner" } })}
                >
                  Start Promoting — Instant Approval <ArrowRight className="w-4 h-4" />
                </Button>
                <a href="#calculator">
                  <Button variant="outline" size="lg" className="font-semibold text-sm h-12 px-5 gap-2">
                    <DollarSign className="w-4 h-4 text-emerald-600" /> Calculate Earnings
                  </Button>
                </a>
              </div>

              <div className="grid grid-cols-3 gap-4 pt-4 border-t border-border/50 max-w-lg">
                <div>
                  <p className="text-xl font-bold text-foreground">{OWNED_PROJECT_COMMISSION_RATE}%</p>
                  <p className="text-xs text-muted-foreground">On ProjectbyAI Projects</p>
                </div>
                <div>
                  <p className="text-xl font-bold text-foreground">{INFLUENCER_DISCOUNT_PERCENT}% OFF</p>
                  <p className="text-xs text-muted-foreground">Student Coupon Discount</p>
                </div>
                <div>
                  <p className="text-xl font-bold text-foreground">Weekly</p>
                  <p className="text-xs text-muted-foreground">UPI / Bank Payouts</p>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5">
              <Card className="p-6 sm:p-8 shadow-xl border-2 border-primary/15 space-y-5 bg-card">
                <div className="space-y-1">
                  <Badge className="bg-amber-500/15 text-amber-700 border-amber-500/30 font-semibold">
                    Zero Minimum Payout
                  </Badge>
                  <h2 className="text-2xl font-bold">Get Your Link & Coupon in 30 Seconds</h2>
                  <p className="text-sm text-muted-foreground">
                    Sign in to choose your custom coupon code (like <code className="px-1.5 py-0.5 rounded bg-muted font-mono text-xs">TECH10</code>) and start earning today.
                  </p>
                </div>
                <ul className="space-y-3 text-sm text-muted-foreground">
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <span>Auto-approved immediately — no waiting for manual review.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <span>Earn on every qualifying order placed with your link or code.</span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                    <span>ProjectbyAI projects pay <strong>{OWNED_PROJECT_COMMISSION_RATE}%</strong>; third-party contributor projects pay <strong>{CONTRIBUTOR_PROJECT_COMMISSION_RATE}%</strong>.</span>
                  </li>
                </ul>
                <Button
                  size="lg"
                  className="w-full font-bold gap-2"
                  onClick={() => navigate({ to: "/auth", search: { redirect_to: "/partner" } })}
                >
                  Create Partner Account <ArrowRight className="w-4 h-4" />
                </Button>
              </Card>
            </div>
          </div>
        </section>

        {/* Interactive Calculator */}
        <section id="calculator" className="py-16 border-b border-border/60 bg-muted/20">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="text-center max-w-2xl mx-auto space-y-2">
              <Badge variant="outline" className="font-semibold">Earnings Breakdown</Badge>
              <h2 className="text-3xl font-extrabold">See How Much You Earn With 70% Commission</h2>
              <p className="text-sm text-muted-foreground">
                Commission is calculated on the net amount paid by the student after their 10% coupon discount.
              </p>
            </div>

            <Card className="p-6 sm:p-8 grid md:grid-cols-2 gap-8 items-center bg-card">
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Select Project Price
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[49, 499, 999].map((price) => (
                      <Button
                        key={price}
                        type="button"
                        variant={calcPrice === price ? "default" : "outline"}
                        onClick={() => setCalcPrice(price)}
                        className="font-bold"
                      >
                        ₹{price}
                      </Button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    Monthly Students Referring
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {[25, 100, 250, 500].map((cnt) => (
                      <Button
                        key={cnt}
                        type="button"
                        variant={calcMonthlySales === cnt ? "default" : "outline"}
                        onClick={() => setCalcMonthlySales(cnt)}
                        className="font-bold text-xs"
                      >
                        {cnt} sales
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/20 p-6 space-y-4">
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Student Pays ({INFLUENCER_DISCOUNT_PERCENT}% off ₹{calcPrice}):</span>
                  <span className="font-bold">₹{calcNetPaid}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-muted-foreground">Your Commission ({OWNED_PROJECT_COMMISSION_RATE}% per sale):</span>
                  <span className="font-bold text-emerald-700">₹{calcCommissionPerSale}</span>
                </div>
                <div className="pt-3 border-t border-emerald-500/20 flex justify-between items-baseline">
                  <span className="text-sm font-semibold">Estimated Monthly Payout:</span>
                  <span className="text-3xl font-extrabold text-emerald-700">
                    ₹{calcMonthlyIncome.toLocaleString("en-IN")}
                  </span>
                </div>
              </div>
            </Card>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="py-16 border-b border-border/60">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="text-center space-y-2">
              <h2 className="text-3xl font-extrabold">How the Partner Program Works</h2>
              <p className="text-sm text-muted-foreground">Built for college tech creators, Telegram admins, and campus mentors.</p>
            </div>
            <div className="grid md:grid-cols-3 gap-6">
              <Card className="p-6 space-y-3">
                <div className="h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                  <Ticket className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg">1. Claim Your Code</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Register on /partner and pick your custom code (e.g. ARJUN10). Your personal ?ref= link and 10% student coupon activate instantly.
                </p>
              </Card>
              <Card className="p-6 space-y-3">
                <div className="h-10 w-10 rounded-lg bg-amber-500/10 text-amber-600 flex items-center justify-center">
                  <Share2 className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg">2. Share Link or Coupon</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Share your link in bio (auto-applies your 10% discount across signup & checkout for 30 days) or mention your coupon verbally in Reels/Shorts.
                </p>
              </Card>
              <Card className="p-6 space-y-3">
                <div className="h-10 w-10 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                  <Wallet className="w-5 h-5" />
                </div>
                <h3 className="font-bold text-lg">3. Weekly UPI / Bank Payouts</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  Track every click and conversion live in your dashboard. Earnings settle weekly directly to your UPI ID or Bank account with zero minimum limit.
                </p>
              </Card>
            </div>
          </div>
        </section>

        {/* FAQs */}
        <section id="faqs" className="py-16">
          <div className="max-w-3xl mx-auto px-4 sm:px-6 space-y-6">
            <h2 className="text-2xl font-extrabold text-center">Partner Program FAQs</h2>
            <div className="space-y-4 text-sm">
              <Card className="p-5 space-y-1.5">
                <h3 className="font-bold">How are commissions calculated?</h3>
                <p className="text-muted-foreground">
                  Students save {INFLUENCER_DISCOUNT_PERCENT}% at checkout using your link or coupon. You earn {OWNED_PROJECT_COMMISSION_RATE}% of the net paid amount on ProjectbyAI-owned projects and {CONTRIBUTOR_PROJECT_COMMISSION_RATE}% on contributor-submitted projects.
                </p>
              </Card>
              <Card className="p-5 space-y-1.5">
                <h3 className="font-bold">Do I earn on repeat purchases?</h3>
                <p className="text-muted-foreground">
                  Yes! Every qualifying purchase completed with your referral link or coupon code credits commission to your ledger. Self-referrals on your own account are automatically excluded.
                </p>
              </Card>
              <Card className="p-5 space-y-1.5">
                <h3 className="font-bold">When and how do I get paid?</h3>
                <p className="text-muted-foreground">
                  Payouts run weekly via UPI or Direct Bank Transfer with zero minimum balance requirement. Every payout includes an official bank UTR reference inside your dashboard.
                </p>
              </Card>
            </div>
          </div>
        </section>

        <Footer />
      </div>
    );
  }

  // =========================================================================
  // AUTHENTICATED VIEW: LOADING / SCHEMA SETUP / ONBOARDING / PARTNER DASHBOARD
  // =========================================================================
  const profile = dashboard?.profile;
  const stats = dashboard?.stats || {
    clicks: 0,
    conversions: 0,
    grossSales: 0,
    totalEarned: 0,
    totalWithdrawn: 0,
    unpaidBalance: 0,
  };
  const originUrl = typeof window !== "undefined" ? window.location.origin : "https://www.projectbyai.com";
  const mainRefLink = profile ? `${originUrl}/projects?ref=${profile.referral_code}` : "";
  const projectRefLink =
    profile && selectedShareSlug ? `${originUrl}/projects/${selectedShareSlug}?ref=${profile.referral_code}` : "";

  return (
    <div className="min-h-screen bg-slate-50/70 flex flex-col justify-between">
      <header className="border-b bg-white sticky top-0 z-30">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BrandLogo />
            <Badge className="bg-emerald-500/10 text-emerald-700 border border-emerald-500/20 font-semibold">
              Partner Portal
            </Badge>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/projects">
              <Button variant="ghost" size="sm" className="text-xs">
                Project Library
              </Button>
            </Link>
            <Button variant="outline" size="sm" className="text-xs gap-1.5" onClick={handleSignOut}>
              <LogOut className="w-3.5 h-3.5" /> Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 flex-1 space-y-6">
        {loadingDash && !dashboard ? (
          <Card className="p-8 text-center text-sm text-muted-foreground">Loading your Partner Hub...</Card>
        ) : dashboard && !dashboard.schemaReady ? (
          <Card className="p-6 border-amber-300 bg-amber-50 space-y-2">
            <div className="flex items-center gap-2 text-amber-800 font-bold">
              <AlertTriangle className="w-5 h-5" /> Database Migration Needed
            </div>
            <p className="text-sm text-amber-900">
              Run <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono text-xs">supabase_schema_influencer_referrals.sql</code> in your Supabase SQL Editor to enable live partner registration, referral tracking, and weekly payouts.
            </p>
          </Card>
        ) : !profile ? (
          /* ONBOARDING FORM */
          <Card className="max-w-2xl mx-auto p-6 sm:p-8 space-y-6 bg-white shadow-sm">
            <div className="space-y-1.5">
              <Badge className="bg-emerald-500/10 text-emerald-700 border-emerald-500/20">
                Instant Activation • Earn {OWNED_PROJECT_COMMISSION_RATE}%
              </Badge>
              <h1 className="text-2xl font-extrabold text-slate-900">Activate Your Referral Link & Coupon Code</h1>
              <p className="text-sm text-muted-foreground">
                Students get {INFLUENCER_DISCOUNT_PERCENT}% off automatically when using your link or coupon, and you earn {OWNED_PROJECT_COMMISSION_RATE}% per sale with weekly UPI/Bank payouts.
              </p>
            </div>

            <form onSubmit={handleRegisterSubmit} className="space-y-4">
              <div className="grid sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Full Name *</label>
                  <Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Rahul Sharma" />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">WhatsApp / Phone</label>
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98XXXXXX10" />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Primary Channel *</label>
                  <select
                    value={platform}
                    onChange={(e) => setPlatform(e.target.value as any)}
                    className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
                  >
                    <option value="instagram">Instagram Reels / Page</option>
                    <option value="youtube">YouTube / Shorts</option>
                    <option value="telegram">Telegram Channel</option>
                    <option value="linkedin">LinkedIn</option>
                    <option value="other">WhatsApp / College Club / Other</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700">Social Handle / Channel Link *</label>
                  <Input
                    required
                    value={socialHandle}
                    onChange={(e) => setSocialHandle(e.target.value)}
                    placeholder="e.g. @rahul_codes"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">
                  Choose Your Unique Referral & Coupon Code (4–16 letters/numbers) *
                </label>
                <Input
                  required
                  maxLength={16}
                  value={referralCode}
                  onChange={(e) => setReferralCode(normalizeReferralCode(e.target.value))}
                  placeholder="e.g. RAHUL10"
                  className="uppercase font-mono font-bold tracking-wider"
                />
                <p className="text-xs text-muted-foreground">
                  Students enter this code for {INFLUENCER_DISCOUNT_PERCENT}% off, or click <code className="font-mono">projectbyai.com/?ref={referralCode || "YOURCODE"}</code>.
                </p>
              </div>

              <div className="pt-2 border-t space-y-3">
                <label className="text-xs font-bold text-slate-700 block">Weekly Payout Method *</label>
                <div className="grid grid-cols-2 gap-3">
                  <Button
                    type="button"
                    variant={payoutMethod === "upi" ? "default" : "outline"}
                    onClick={() => setPayoutMethod("upi")}
                  >
                    UPI ID (Instant)
                  </Button>
                  <Button
                    type="button"
                    variant={payoutMethod === "bank" ? "default" : "outline"}
                    onClick={() => setPayoutMethod("bank")}
                  >
                    Direct Bank Transfer
                  </Button>
                </div>

                {payoutMethod === "upi" ? (
                  <div className="grid sm:grid-cols-2 gap-3">
                    <Input required value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="yourname@okaxis" />
                    <Input value={upiName} onChange={(e) => setUpiName(e.target.value)} placeholder="Registered UPI Name" />
                  </div>
                ) : (
                  <div className="grid sm:grid-cols-2 gap-3">
                    <Input required value={accountHolderName} onChange={(e) => setAccountHolderName(e.target.value)} placeholder="Account Holder Name" />
                    <Input required value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Bank Name" />
                    <Input required value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} placeholder="Account Number" />
                    <Input required value={bankIfsc} onChange={(e) => setBankIfsc(e.target.value.toUpperCase())} placeholder="IFSC Code" />
                  </div>
                )}
              </div>

              <Button type="submit" size="lg" disabled={submitting} className="w-full font-bold">
                {submitting ? "Activating Partner Account..." : "Activate Link & 10% Coupon Code"}
              </Button>
            </form>
          </Card>
        ) : (
          /* ACTIVE PARTNER DASHBOARD */
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-2xl font-extrabold text-slate-900">Welcome, {profile.name}</h1>
                  <Badge className={profile.status === "active" ? "bg-emerald-600 text-white" : "bg-red-600 text-white"}>
                    {profile.status === "active" ? "Active Partner" : "Paused"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {profile.platform.toUpperCase()} • {profile.social_handle} • {OWNED_PROJECT_COMMISSION_RATE}% on ProjectbyAI / {CONTRIBUTOR_PROJECT_COMMISSION_RATE}% on Contributor projects
                </p>
              </div>
              <div className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-white border text-slate-700">
                Student Coupon Discount: <span className="text-emerald-700 font-bold">{INFLUENCER_DISCOUNT_PERCENT}% OFF</span>
              </div>
            </div>

            {/* Shareable Link & Coupon Toolbox */}
            <div className="grid md:grid-cols-2 gap-4">
              <Card className="p-5 bg-white space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-bold text-sm">
                    <Link2 className="w-4 h-4 text-primary" /> Your Referral Link
                  </div>
                  <span className="text-[11px] text-muted-foreground">Auto-applies 10% coupon</span>
                </div>
                <div className="flex gap-2">
                  <Input readOnly value={mainRefLink} className="font-mono text-xs bg-slate-50" />
                  <Button
                    size="sm"
                    onClick={() => handleCopy(mainRefLink, "mainLink")}
                    className="shrink-0 gap-1.5"
                  >
                    {copiedKey === "mainLink" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </Button>
                </div>
                {libraryProjects.length > 0 && (
                  <div className="pt-2 border-t space-y-1.5">
                    <label className="text-[11px] font-semibold text-muted-foreground block">
                      Or copy link for a specific project reel/video:
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={selectedShareSlug}
                        onChange={(e) => setSelectedShareSlug(e.target.value)}
                        className="flex-1 h-9 rounded-md border border-input bg-slate-50 px-2.5 text-xs"
                      >
                        {libraryProjects.map((p) => (
                          <option key={p.slug} value={p.slug}>
                            {p.title} (₹{p.price})
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleCopy(projectRefLink, "projLink")}
                        className="shrink-0 gap-1.5"
                      >
                        {copiedKey === "projLink" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        Copy Link
                      </Button>
                    </div>
                  </div>
                )}
              </Card>

              <Card className="p-5 bg-white space-y-3 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 font-bold text-sm">
                      <Ticket className="w-4 h-4 text-amber-600" /> Your Promo Coupon Code
                    </div>
                    <Badge variant="outline" className="text-emerald-700 border-emerald-200 bg-emerald-50">
                      {INFLUENCER_DISCOUNT_PERCENT}% OFF Active
                    </Badge>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      readOnly
                      value={profile.referral_code}
                      className="font-mono text-lg font-extrabold tracking-widest bg-amber-50/60 border-amber-200"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleCopy(profile.referral_code, "coupon")}
                      className="shrink-0 gap-1.5 h-10"
                    >
                      {copiedKey === "coupon" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      Copy Code
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Students who enter <strong>{profile.referral_code}</strong> manually at checkout get {INFLUENCER_DISCOUNT_PERCENT}% off and credit the sale to you automatically.
                </p>
              </Card>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Card className="p-4 bg-white space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                  <MousePointerClick className="w-4 h-4 text-blue-600" /> Link Clicks
                </div>
                <div className="text-2xl font-extrabold">{stats.clicks}</div>
              </Card>
              <Card className="p-4 bg-white space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                  <ShoppingBag className="w-4 h-4 text-purple-600" /> Referred Sales
                </div>
                <div className="text-2xl font-extrabold">{stats.conversions}</div>
              </Card>
              <Card className="p-4 bg-white space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                  <DollarSign className="w-4 h-4 text-emerald-600" /> Lifetime Earned
                </div>
                <div className="text-2xl font-extrabold text-emerald-700">
                  ₹{Math.round(stats.totalEarned).toLocaleString("en-IN")}
                </div>
              </Card>
              <Card className="p-4 bg-white space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                  <Wallet className="w-4 h-4 text-amber-600" /> Weekly Unpaid Balance
                </div>
                <div className="text-2xl font-extrabold text-amber-700">
                  ₹{Math.round(stats.unpaidBalance).toLocaleString("en-IN")}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Paid so far: ₹{Math.round(stats.totalWithdrawn).toLocaleString("en-IN")}
                </div>
              </Card>
            </div>

            {/* Ledger & Payout Tabs */}
            <div className="flex gap-2 border-b pb-2">
              <Button
                size="sm"
                variant={dashTab === "commissions" ? "default" : "ghost"}
                onClick={() => setDashTab("commissions")}
              >
                Referred Sales ({dashboard.commissions?.length || 0})
              </Button>
              <Button
                size="sm"
                variant={dashTab === "payouts" ? "default" : "ghost"}
                onClick={() => setDashTab("payouts")}
              >
                Weekly Payouts ({dashboard.payouts?.length || 0})
              </Button>
              <Button
                size="sm"
                variant={dashTab === "settings" ? "default" : "ghost"}
                onClick={() => setDashTab("settings")}
              >
                UPI / Bank Settings
              </Button>
            </div>

            {dashTab === "commissions" && (
              <Card className="bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left p-3.5">Date</th>
                      <th className="text-left p-3.5">Project</th>
                      <th className="text-right p-3.5">Net Paid</th>
                      <th className="text-right p-3.5">Rate</th>
                      <th className="text-right p-3.5">Commission</th>
                      <th className="text-center p-3.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(dashboard.commissions || []).length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-8 text-center text-muted-foreground text-xs">
                          No referred sales yet. Share your link or promo code <strong>{profile.referral_code}</strong> to start earning!
                        </td>
                      </tr>
                    ) : (
                      (dashboard.commissions || []).map((c: any) => (
                        <tr key={c.id} className="hover:bg-slate-50/70">
                          <td className="p-3.5 text-xs text-muted-foreground">
                            {new Date(c.created_at).toLocaleDateString("en-IN")}
                          </td>
                          <td className="p-3.5 font-medium">{c.project_title}</td>
                          <td className="p-3.5 text-right">₹{Number(c.net_paid_amount).toLocaleString("en-IN")}</td>
                          <td className="p-3.5 text-right text-xs font-semibold">{c.commission_rate}%</td>
                          <td className="p-3.5 text-right font-bold text-emerald-700">
                            +₹{Number(c.commission_amount).toLocaleString("en-IN")}
                          </td>
                          <td className="p-3.5 text-center">
                            <Badge variant="outline" className="text-[11px] capitalize">
                              {c.status}
                            </Badge>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </Card>
            )}

            {dashTab === "payouts" && (
              <Card className="bg-white overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left p-3.5">Processed Date</th>
                      <th className="text-left p-3.5">Method</th>
                      <th className="text-left p-3.5">UTR Reference</th>
                      <th className="text-right p-3.5">Amount</th>
                      <th className="text-center p-3.5">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {(dashboard.payouts || []).length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-8 text-center text-muted-foreground text-xs">
                          No weekly payouts recorded yet. Your unpaid balance settles automatically every week.
                        </td>
                      </tr>
                    ) : (
                      (dashboard.payouts || []).map((p: any) => (
                        <tr key={p.id} className="hover:bg-slate-50/70">
                          <td className="p-3.5 text-xs text-muted-foreground">
                            {new Date(p.processed_at || p.created_at).toLocaleDateString("en-IN")}
                          </td>
                          <td className="p-3.5 uppercase text-xs font-semibold">{p.payout_method}</td>
                          <td className="p-3.5 font-mono text-xs">{p.utr_reference}</td>
                          <td className="p-3.5 text-right font-bold">₹{Number(p.amount).toLocaleString("en-IN")}</td>
                          <td className="p-3.5 text-center">
                            <Badge className="bg-emerald-600 text-white text-[11px] capitalize">{p.status}</Badge>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </Card>
            )}

            {dashTab === "settings" && (
              <Card className="p-6 bg-white max-w-xl">
                <form onSubmit={handleUpdatePayout} className="space-y-4">
                  <div className="flex items-center gap-2 font-bold">
                    <CreditCard className="w-4 h-4 text-primary" /> Weekly Payout Details
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-xs font-semibold">WhatsApp / Phone</label>
                      <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98XXXXXX10" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-semibold">Social Handle</label>
                      <Input value={socialHandle} onChange={(e) => setSocialHandle(e.target.value)} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Button
                      type="button"
                      variant={payoutMethod === "upi" ? "default" : "outline"}
                      onClick={() => setPayoutMethod("upi")}
                    >
                      UPI ID
                    </Button>
                    <Button
                      type="button"
                      variant={payoutMethod === "bank" ? "default" : "outline"}
                      onClick={() => setPayoutMethod("bank")}
                    >
                      Bank Transfer
                    </Button>
                  </div>
                  {payoutMethod === "upi" ? (
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Input required value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="yourname@okaxis" />
                      <Input value={upiName} onChange={(e) => setUpiName(e.target.value)} placeholder="UPI Holder Name" />
                    </div>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-3">
                      <Input required value={accountHolderName} onChange={(e) => setAccountHolderName(e.target.value)} placeholder="Account Holder Name" />
                      <Input required value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Bank Name" />
                      <Input required value={bankAccount} onChange={(e) => setBankAccount(e.target.value)} placeholder="Account Number" />
                      <Input required value={bankIfsc} onChange={(e) => setBankIfsc(e.target.value.toUpperCase())} placeholder="IFSC Code" />
                    </div>
                  )}
                  <Button type="submit" disabled={submitting}>
                    {submitting ? "Saving..." : "Save Payout Settings"}
                  </Button>
                </form>
              </Card>
            )}
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}
