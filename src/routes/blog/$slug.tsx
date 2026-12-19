import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { MOCK_BLOG_POSTS } from "@/lib/blog-data";
import { ArrowLeft, Calendar, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import Footer from "@/components/Footer";
import { BrandLogo } from "@/components/BrandLogo";
import { SafeHtml } from "@/components/SafeHtml";

export const Route = createFileRoute("/blog/$slug")({
  head: ({ params }) => {
    return { meta: [{ title: `Blog Article — ScholarBuild` }] };
  },
  loader: async ({ params }) => {
    try {
      const { data } = await supabase
        .from("blog_posts")
        .select("*")
        .eq("slug", params.slug)
        .maybeSingle();

      const fallback = MOCK_BLOG_POSTS.find((p) => p.slug === params.slug);
      if (!data && !fallback) throw notFound();

      return { post: data || fallback };
    } catch (err) {
      const fallback = MOCK_BLOG_POSTS.find((p) => p.slug === params.slug);
      if (!fallback) throw notFound();
      return { post: fallback };
    }
  },
  component: BlogDetail,
});

function BlogDetail() {
  const { post } = Route.useLoaderData() as { post: any };

  const formatDate = (dateStr: string) => {
    return new Date(dateStr).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  return (
    <div 
      className="min-h-screen bg-white dark:bg-slate-950 flex flex-col"
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
    >
      <header className="max-w-4xl mx-auto w-full px-6 py-5 flex items-center justify-between border-b">
        <BrandLogo />
        <Button variant="ghost" size="sm" asChild>
          <Link to="/blog" className="flex items-center gap-2">
            <ArrowLeft className="h-4 w-4" /> Back to Blog
          </Link>
        </Button>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-12 flex-1 space-y-8">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-500">
            <span className="bg-primary/10 text-primary px-3 py-1 rounded-full text-xs font-semibold uppercase tracking-wider">
              {post.category || "General"}
            </span>
            <span className="text-slate-300">•</span>
            <div className="flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-slate-400" />
              <span>{formatDate(post.created_at)}</span>
            </div>
          </div>
          
          <h1 className="text-3xl md:text-5xl font-extrabold tracking-tight leading-tight text-slate-900 dark:text-white">
            {post.title}
          </h1>

          <div className="flex items-center gap-1.5 text-sm text-slate-500 font-medium pt-1">
            <User className="h-4 w-4 text-slate-400" />
            <span>By {post.author || "Sam Dere"}</span>
          </div>
        </div>

        <div className="aspect-[21/9] rounded-xl overflow-hidden shadow-elegant border my-8">
          <img
            src={post.thumbnail || "https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?auto=format&fit=crop&w=1200&q=80"}
            alt={post.title}
            className="w-full h-full object-cover"
          />
        </div>

        <div
          style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
        >
          <SafeHtml
            html={
              post.content.startsWith("<") || post.content.includes("</") || post.content.includes("<p>")
                ? post.content
                : post.content
                    .split("\n\n")
                    .map((para: string) => {
                      if (!para.trim()) return "";
                      if (para.startsWith("- ") || para.startsWith("* ")) {
                        const items = para
                          .split("\n")
                          .map((i) => `<li>${i.replace(/^(-\s*|\*\s*)/, "")}</li>`)
                          .join("");
                        return `<ul class="list-disc pl-5 my-4">${items}</ul>`;
                      }
                      return `<p class="my-4">${para.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")}</p>`;
                    })
                    .join("")
            }
            className="prose prose-slate dark:prose-invert max-w-none text-slate-700 dark:text-slate-300 leading-relaxed text-sm md:text-base blog-html-content"
          />
        </div>
      </main>

      <Footer />
    </div>
  );
}
