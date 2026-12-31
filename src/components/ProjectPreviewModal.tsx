import { useState, useEffect } from "react";
import { useServerFn } from "@tanstack/react-start";
import { getProjectShowcasePreview } from "@/lib/projects.functions";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ShieldCheck, Monitor, Smartphone, ShoppingCart, Loader2 } from "lucide-react";

interface ProjectPreviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  title: string;
  priceLabel: string;
  onBuyClick: () => void;
}

export function ProjectPreviewModal({
  open,
  onOpenChange,
  slug,
  title,
  priceLabel,
  onBuyClick,
}: ProjectPreviewModalProps) {
  const fetchShowcase = useServerFn(getProjectShowcasePreview);
  const [loading, setLoading] = useState(false);
  const [showcaseHtml, setShowcaseHtml] = useState<string | null>(null);
  const [loadedSlug, setLoadedSlug] = useState<string>("");
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");

  useEffect(() => {
    if (!open || !slug) return;
    if (loadedSlug === slug && showcaseHtml) return;
    let cancelled = false;
    setLoading(true);
    fetchShowcase({ data: { slug } })
      .then((res) => {
        if (cancelled) return;
        setShowcaseHtml(res?.available && res.html ? res.html : null);
        setLoadedSlug(slug);
      })
      .catch(() => {
        if (!cancelled) setShowcaseHtml(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, slug]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[96vw] sm:max-w-[94vw] w-[1240px] h-[90vh] p-0 overflow-hidden flex flex-col gap-0 bg-slate-100">
        <DialogHeader className="px-4 sm:px-6 py-3.5 pr-12 bg-white border-b flex-row items-center justify-between gap-3 space-y-0 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <DialogTitle className="text-base sm:text-lg font-bold text-slate-900 truncate">
                {title}
              </DialogTitle>
              <Badge className="bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[11px] gap-1 shrink-0">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Interactive Read-Only Showcase
              </Badge>
            </div>
            <DialogDescription className="text-xs text-muted-foreground mt-0.5 truncate">
              Explore the working UI with sample seed data. Purchase to download the complete source code &amp; documentation.
            </DialogDescription>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:flex items-center border rounded-md p-0.5 bg-slate-50">
              <Button
                type="button"
                variant={viewport === "desktop" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewport("desktop")}
              >
                <Monitor className="h-3.5 w-3.5" /> Desktop
              </Button>
              <Button
                type="button"
                variant={viewport === "mobile" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewport("mobile")}
              >
                <Smartphone className="h-3.5 w-3.5" /> Mobile
              </Button>
            </div>
            <Button
              size="sm"
              className="bg-gradient-primary font-semibold gap-1.5"
              onClick={() => {
                onOpenChange(false);
                onBuyClick();
              }}
            >
              <ShoppingCart className="h-3.5 w-3.5" /> Buy Now • {priceLabel}
            </Button>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 w-full overflow-hidden flex items-center justify-center p-2 sm:p-4">
          {loading ? (
            <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-7 w-7 animate-spin text-primary" />
              <span>Loading safe sandboxed showcase...</span>
            </div>
          ) : showcaseHtml ? (
            <div
              className={
                viewport === "mobile"
                  ? "w-[410px] max-w-full h-full rounded-2xl border-4 border-slate-800 shadow-2xl overflow-hidden bg-white transition-all"
                  : "w-full h-full rounded-lg border border-slate-200 shadow-lg overflow-hidden bg-white transition-all"
              }
            >
              <iframe
                title={`${title} Interactive Preview`}
                srcDoc={showcaseHtml}
                sandbox="allow-scripts"
                className="w-full h-full border-0 bg-white"
              />
            </div>
          ) : (
            <div className="text-center text-sm text-muted-foreground max-w-md space-y-2">
              <p className="font-semibold text-slate-800">Interactive showcase is not available for this package yet.</p>
              <p className="text-xs">You can review the full screenshots, features, and technical specifications on the project page.</p>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
