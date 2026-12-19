import { useState, useEffect } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  listInfluencersWithStats,
  toggleInfluencerStatus,
  recordInfluencerPayout,
} from "@/lib/projects.functions";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  RefreshCw,
  Search,
  Wallet,
  CheckCircle2,
  Loader2,
  X,
  PauseCircle,
  PlayCircle,
  AlertTriangle,
  Eye,
  Ticket,
} from "lucide-react";

export function AdminInfluencersPanel({ adminToken }: { adminToken: string }) {
  const fetchInfluencers = useServerFn(listInfluencersWithStats);
  const callToggleStatus = useServerFn(toggleInfluencerStatus);
  const callRecordPayout = useServerFn(recordInfluencerPayout);

  const [loading, setLoading] = useState(false);
  const [schemaReady, setSchemaReady] = useState(true);
  const [influencers, setInfluencers] = useState<any[]>([]);
  const [summary, setSummary] = useState({
    totalInfluencers: 0,
    totalClicks: 0,
    totalConversions: 0,
    totalEarnings: 0,
    totalDisbursed: 0,
    pendingWeeklySettlement: 0,
  });
  const [search, setSearch] = useState("");
  const [viewingLedger, setViewingLedger] = useState<any | null>(null);

  // Payout modal
  const [payoutTarget, setPayoutTarget] = useState<any | null>(null);
  const [payoutAmount, setPayoutAmount] = useState<number>(0);
  const [payoutUtr, setPayoutUtr] = useState("");
  const [payoutNotes, setPayoutNotes] = useState("");
  const [processingPayout, setProcessingPayout] = useState(false);

  const loadData = async () => {
    if (!adminToken) return;
    setLoading(true);
    try {
      const res = await fetchInfluencers({ data: { adminToken } });
      setSchemaReady(res?.schemaReady !== false);
      setInfluencers(res?.influencers || []);
      if (res?.summary) setSummary(res.summary);
    } catch (err: any) {
      toast.error("Failed to load influencers: " + (err.message || String(err)));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [adminToken]);

  const handleToggleStatus = async (inf: any) => {
    const nextStatus = inf.status === "active" ? "suspended" : "active";
    try {
      await callToggleStatus({ data: { adminToken, influencerId: inf.id, status: nextStatus } });
      toast.success(`${inf.name} (${inf.referral_code}) marked ${nextStatus}.`);
      await loadData();
    } catch (err: any) {
      toast.error(err.message || "Failed to update status");
    }
  };

  const openPayoutModal = (inf: any) => {
    setPayoutTarget(inf);
    setPayoutAmount(inf.unpaid_balance || 0);
    setPayoutUtr("");
    setPayoutNotes(`Weekly partner payout for ${inf.name} (${inf.referral_code})`);
  };

  const handleProcessPayout = async () => {
    if (!payoutTarget) return;
    if (payoutAmount <= 0) {
      toast.error("Enter a valid payout amount greater than 0.");
      return;
    }
    if (!payoutUtr.trim()) {
      toast.error("Enter a UPI / Bank UTR transaction reference number.");
      return;
    }
    setProcessingPayout(true);
    try {
      const method = payoutTarget.preferred_payout_method === "bank" ? "bank" : "upi";
      await callRecordPayout({
        data: {
          adminToken,
          influencer_id: payoutTarget.id,
          amount: Number(payoutAmount),
          payout_method: method,
          payout_details: payoutTarget.payout_details || {},
          utr_reference: payoutUtr.trim(),
          notes: payoutNotes.trim() || "Weekly partner referral payout",
        },
      });
      toast.success(`Recorded ₹${Number(payoutAmount).toLocaleString("en-IN")} payout for ${payoutTarget.name}.`);
      setPayoutTarget(null);
      await loadData();
    } catch (err: any) {
      toast.error("Failed to record payout: " + (err.message || String(err)));
    } finally {
      setProcessingPayout(false);
    }
  };

  const filtered = influencers.filter((inf) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (inf.name || "").toLowerCase().includes(q) ||
      (inf.email || "").toLowerCase().includes(q) ||
      (inf.referral_code || "").toLowerCase().includes(q) ||
      (inf.social_handle || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between gap-4 flex-wrap border-b pb-5">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">Influencers & Referral Partners</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Track creator referral links, 10% student coupons, 70%/15% commissions, and weekly UPI/Bank payouts.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadData} disabled={loading} className="gap-1.5">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {!schemaReady && (
        <Card className="border-amber-300 bg-amber-50 p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-700 mt-0.5 shrink-0" />
          <div className="text-sm text-amber-900 space-y-1">
            <div className="font-bold">Database Migration Pending</div>
            <p>
              Execute <code className="px-1.5 py-0.5 rounded bg-amber-100 font-mono text-xs">supabase_schema_influencer_referrals.sql</code> in the Supabase SQL Editor to create the partner tables.
            </p>
          </div>
        </Card>
      )}

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="text-xs font-semibold text-muted-foreground">Registered Partners</div>
          <div className="text-2xl font-extrabold mt-1">{summary.totalInfluencers}</div>
          <div className="text-[11px] text-muted-foreground mt-0.5">
            {summary.totalClicks} clicks • {summary.totalConversions} orders
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-semibold text-muted-foreground">Total Partner Commissions</div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1">
            ₹{Math.round(summary.totalEarnings).toLocaleString("en-IN")}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs font-semibold text-muted-foreground">Weekly Paid Out</div>
          <div className="text-2xl font-extrabold mt-1">
            ₹{Math.round(summary.totalDisbursed).toLocaleString("en-IN")}
          </div>
        </Card>
        <Card className="p-4 border-amber-200 bg-amber-50/50">
          <div className="text-xs font-semibold text-amber-800">Pending Weekly Settlement</div>
          <div className="text-2xl font-extrabold text-amber-700 mt-1">
            ₹{Math.round(summary.pendingWeeklySettlement).toLocaleString("en-IN")}
          </div>
        </Card>
      </div>

      {/* Search */}
      <div className="flex items-center gap-3">
        <div className="relative max-w-sm flex-1">
          <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search partner name, email, handle, or coupon..."
            className="pl-9"
          />
        </div>
      </div>

      {/* Directory Table */}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 border-b text-xs text-muted-foreground">
            <tr>
              <th className="text-left p-3.5">Partner</th>
              <th className="text-left p-3.5">Code / Handle</th>
              <th className="text-right p-3.5">Clicks / Sales</th>
              <th className="text-right p-3.5">Earned</th>
              <th className="text-right p-3.5">Unpaid Weekly</th>
              <th className="text-left p-3.5">Payout Method</th>
              <th className="text-center p-3.5">Status</th>
              <th className="text-right p-3.5">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-8 text-center text-muted-foreground text-xs">
                  {loading ? "Loading partners..." : "No referral partners registered yet."}
                </td>
              </tr>
            ) : (
              filtered.map((inf) => {
                const pd = inf.payout_details || {};
                const methodLabel =
                  inf.preferred_payout_method === "bank"
                    ? `Bank: ${pd.bank_account || "Missing"} (${pd.bank_ifsc || "-"})`
                    : `UPI: ${pd.upi_id || "Missing"}`;
                return (
                  <tr key={inf.id} className="hover:bg-slate-50/70">
                    <td className="p-3.5">
                      <div className="font-bold text-slate-900">{inf.name}</div>
                      <div className="text-xs text-muted-foreground">{inf.email}</div>
                    </td>
                    <td className="p-3.5">
                      <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-xs font-bold">
                        <Ticket className="h-3 w-3" /> {inf.referral_code}
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {inf.platform}: {inf.social_handle}
                      </div>
                    </td>
                    <td className="p-3.5 text-right text-xs">
                      <span className="font-semibold">{inf.clicks}</span> clicks /{" "}
                      <span className="font-bold text-slate-900">{inf.conversions}</span> orders
                    </td>
                    <td className="p-3.5 text-right font-semibold text-emerald-700">
                      ₹{Math.round(inf.lifetime_earnings).toLocaleString("en-IN")}
                    </td>
                    <td className="p-3.5 text-right font-bold text-amber-700">
                      ₹{Math.round(inf.unpaid_balance).toLocaleString("en-IN")}
                    </td>
                    <td className="p-3.5 text-xs text-muted-foreground max-w-[180px] truncate">{methodLabel}</td>
                    <td className="p-3.5 text-center">
                      <Badge className={inf.status === "active" ? "bg-emerald-600 text-white" : "bg-red-600 text-white"}>
                        {inf.status}
                      </Badge>
                    </td>
                    <td className="p-3.5 text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="outline" onClick={() => setViewingLedger(inf)} title="View Ledger">
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleToggleStatus(inf)}
                          title={inf.status === "active" ? "Pause Partner" : "Reactivate Partner"}
                        >
                          {inf.status === "active" ? (
                            <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                          ) : (
                            <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                          )}
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => openPayoutModal(inf)}
                          disabled={inf.unpaid_balance <= 0}
                          className="gap-1 text-xs"
                        >
                          <Wallet className="h-3.5 w-3.5" /> Pay
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </Card>

      {/* Ledger Modal */}
      {viewingLedger && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <Card className="max-w-3xl w-full max-h-[85vh] overflow-y-auto bg-white">
            <CardHeader className="flex flex-row items-center justify-between border-b pb-4">
              <div>
                <CardTitle>{viewingLedger.name} — Partner Ledger</CardTitle>
                <CardDescription>
                  Code: {viewingLedger.referral_code} • {viewingLedger.social_handle}
                </CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setViewingLedger(null)}>
                <X className="h-4 w-4" />
              </Button>
            </CardHeader>
            <CardContent className="p-6 space-y-6">
              <div>
                <h3 className="font-bold text-sm mb-2">Commission Sales ({viewingLedger.commissions?.length || 0})</h3>
                <div className="border rounded-lg overflow-hidden text-xs">
                  <table className="w-full">
                    <thead className="bg-slate-50 border-b">
                      <tr>
                        <th className="text-left p-2.5">Date</th>
                        <th className="text-left p-2.5">Project</th>
                        <th className="text-right p-2.5">Net Paid</th>
                        <th className="text-right p-2.5">Rate</th>
                        <th className="text-right p-2.5">Commission</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {(viewingLedger.commissions || []).map((c: any) => (
                        <tr key={c.id}>
                          <td className="p-2.5">{new Date(c.created_at).toLocaleDateString("en-IN")}</td>
                          <td className="p-2.5 font-medium">{c.project_title}</td>
                          <td className="p-2.5 text-right">₹{c.net_paid_amount}</td>
                          <td className="p-2.5 text-right">{c.commission_rate}%</td>
                          <td className="p-2.5 text-right font-bold text-emerald-700">+₹{c.commission_amount}</td>
                        </tr>
                      ))}
                      {(viewingLedger.commissions || []).length === 0 && (
                        <tr>
                          <td colSpan={5} className="p-4 text-center text-muted-foreground">
                            No referred orders yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="font-bold text-sm mb-2">Weekly Payouts ({viewingLedger.payouts?.length || 0})</h3>
                <div className="border rounded-lg overflow-hidden text-xs">
                  <table className="w-full">
                    <thead className="bg-slate-50 border-b">
                      <tr>
                        <th className="text-left p-2.5">Date</th>
                        <th className="text-left p-2.5">Method</th>
                        <th className="text-left p-2.5">UTR</th>
                        <th className="text-right p-2.5">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {(viewingLedger.payouts || []).map((p: any) => (
                        <tr key={p.id}>
                          <td className="p-2.5">{new Date(p.processed_at || p.created_at).toLocaleDateString("en-IN")}</td>
                          <td className="p-2.5 uppercase">{p.payout_method}</td>
                          <td className="p-2.5 font-mono">{p.utr_reference}</td>
                          <td className="p-2.5 text-right font-bold">₹{p.amount}</td>
                        </tr>
                      ))}
                      {(viewingLedger.payouts || []).length === 0 && (
                        <tr>
                          <td colSpan={4} className="p-4 text-center text-muted-foreground">
                            No payouts disbursed yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Payout Modal */}
      {payoutTarget && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <Card className="max-w-md w-full bg-white">
            <CardHeader className="border-b pb-4">
              <CardTitle>Record Weekly Partner Payout</CardTitle>
              <CardDescription>
                {payoutTarget.name} ({payoutTarget.referral_code})
              </CardDescription>
            </CardHeader>
            <CardContent className="p-5 space-y-4">
              <div className="p-3 rounded-lg bg-slate-50 border text-xs space-y-1">
                <div className="font-semibold">
                  Preferred Method: {payoutTarget.preferred_payout_method?.toUpperCase()}
                </div>
                {payoutTarget.preferred_payout_method === "bank" ? (
                  <div>
                    {payoutTarget.payout_details?.account_holder_name} • {payoutTarget.payout_details?.bank_name} •{" "}
                    {payoutTarget.payout_details?.bank_account} ({payoutTarget.payout_details?.bank_ifsc})
                  </div>
                ) : (
                  <div>UPI ID: {payoutTarget.payout_details?.upi_id || "Not provided"}</div>
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold">Payout Amount (INR)</label>
                <Input
                  type="number"
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(Number(e.target.value))}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold">UPI / Bank UTR Reference *</label>
                <Input
                  value={payoutUtr}
                  onChange={(e) => setPayoutUtr(e.target.value)}
                  placeholder="e.g. UTR3291049210"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold">Notes</label>
                <Input value={payoutNotes} onChange={(e) => setPayoutNotes(e.target.value)} />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setPayoutTarget(null)}>
                  Cancel
                </Button>
                <Button onClick={handleProcessPayout} disabled={processingPayout} className="gap-1.5">
                  {processingPayout ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  Confirm Payout
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
