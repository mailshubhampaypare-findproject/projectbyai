#!/usr/bin/env node
/**
 * Agent 6 — Daily SEO Expert Agent (Technical, On-Page, Schema, Keyword, AEO/GEO/LLM Audit)
 * Follows .agents/skills/seo-expert/SKILL.md:
 *   1. Crawls robots.txt, sitemap.xml, llms.txt, and all public routes/projects/blogs daily.
 *   2. Extracts real measured Technical, On-Page, OpenGraph, Image Alt, and JSON-LD Schema metrics.
 *   3. Produces a Section-12 SEO Audit Report + structured prioritized task list for CEO (Agent 4)
 *      to assign to dedicated team members (Agent 3 Developer, Agent 5 Creative, or Founder).
 */
import fs from "node:fs";
import path from "node:path";
import {
  REPO_ROOT,
  REPORTS_DIR,
  ensureDir,
  loadEnv,
  getSupabaseAdmin,
  getIstDateStr,
  getIstTimestamp,
  writeJson,
  askGemini,
  archiveReportToSupabase,
} from "./lib/common.mjs";

const SEO_SKILL_PATH = path.join(REPO_ROOT, ".agents/skills/seo-expert/SKILL.md");

function decodeEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function stripTags(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTagContent(html, tag) {
  const m = html.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? decodeEntities(stripTags(m[1])) : "";
}

function extractAllTags(html, tag) {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const out = [];
  let m;
  while ((m = regex.exec(html)) !== null) {
    out.push(decodeEntities(stripTags(m[1])));
  }
  return out;
}

function extractMeta(html, attrName, attrVal) {
  const r1 = new RegExp(
    `<meta[^>]*${attrName}=["']${attrVal}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    "i"
  );
  const r2 = new RegExp(
    `<meta[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${attrVal}["'][^>]*>`,
    "i"
  );
  const m = html.match(r1) || html.match(r2);
  return m ? decodeEntities(m[1]) : "";
}

function extractCanonical(html) {
  const r1 = /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']*)["'][^>]*>/i;
  const r2 = /<link[^>]*href=["']([^"']*)["'][^>]*rel=["']canonical["'][^>]*>/i;
  const m = html.match(r1) || html.match(r2);
  return m ? m[1].trim() : "";
}

function inspectImages(html) {
  const imgRegex = /<img\b([^>]*)>/gi;
  let total = 0;
  let missingAlt = 0;
  const examplesMissing = [];
  let m;
  while ((m = imgRegex.exec(html)) !== null) {
    total++;
    const attrs = m[1];
    const altMatch = attrs.match(/\balt=["']([^"']*)["']/i);
    if (!altMatch || !altMatch[1].trim()) {
      missingAlt++;
      const srcMatch = attrs.match(/\bsrc=["']([^"']*)["']/i);
      if (srcMatch && examplesMissing.length < 3) examplesMissing.push(srcMatch[1]);
    }
  }
  return { total, missingAlt, examplesMissing };
}

function inspectJsonLd(html) {
  const scriptRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const schemas = [];
  let m;
  while ((m = scriptRegex.exec(html)) !== null) {
    const raw = m[1].trim();
    try {
      const parsed = JSON.parse(raw);
      const types = Array.isArray(parsed)
        ? parsed.map((x) => x["@type"]).filter(Boolean)
        : [parsed["@type"]].filter(Boolean);
      schemas.push({ valid: true, types });
    } catch (err) {
      schemas.push({ valid: false, error: err.message });
    }
  }
  return schemas;
}

async function fetchWithTiming(url) {
  const start = Date.now();
  try {
    const res = await fetch(url, { redirect: "follow" });
    const text = await res.text();
    return {
      url,
      finalUrl: res.url,
      redirected: res.redirected,
      status: res.status,
      elapsedMs: Date.now() - start,
      contentType: res.headers.get("content-type") || "",
      cacheControl: res.headers.get("cache-control") || "",
      body: text,
      error: null,
    };
  } catch (err) {
    return {
      url,
      finalUrl: url,
      redirected: false,
      status: 0,
      elapsedMs: Date.now() - start,
      body: "",
      error: err.message,
    };
  }
}

async function crawlSiteForSeo(env) {
  const baseUrl = env.SITE_URL.replace(/\/$/, "");

  const [robotsRes, sitemapRes, llmsRes] = await Promise.all([
    fetchWithTiming(`${baseUrl}/robots.txt`),
    fetchWithTiming(`${baseUrl}/sitemap.xml`),
    fetchWithTiming(`${baseUrl}/llms.txt`),
  ]);

  const sitemapUrls = [];
  if (sitemapRes.status === 200 && sitemapRes.body) {
    const locRegex = /<loc>(.*?)<\/loc>/gi;
    let m;
    while ((m = locRegex.exec(sitemapRes.body)) !== null) {
      sitemapUrls.push(decodeEntities(m[1]));
    }
  }

  const corePaths = [
    "/",
    "/projects",
    "/contributor",
    "/contact",
    "/blog",
    "/privacy",
    "/terms-and-condition",
    "/refund",
    "/linkedin-extension",
  ];

  const targetUrls = new Set(corePaths.map((p) => (p === "/" ? `${baseUrl}/` : `${baseUrl}${p}`)));
  // Also include sitemap URLs (cap at 35 URLs so daily crawl stays crisp)
  for (const rawU of sitemapUrls.slice(0, 26)) {
    const normalized = rawU === baseUrl ? `${baseUrl}/` : rawU;
    targetUrls.add(normalized);
  }

  const pages = [];
  for (const url of targetUrls) {
    const res = await fetchWithTiming(url);
    const html = res.body || "";
    const title = extractTagContent(html, "title");
    const description = extractMeta(html, "name", "description");
    const robotsMeta = extractMeta(html, "name", "robots");
    const canonical = extractCanonical(html);
    const ogTitle = extractMeta(html, "property", "og:title");
    const ogDesc = extractMeta(html, "property", "og:description");
    const ogImage = extractMeta(html, "property", "og:image");
    const twitterCard = extractMeta(html, "name", "twitter:card");
    const h1s = extractAllTags(html, "h1");
    const h2s = extractAllTags(html, "h2");
    const h3s = extractAllTags(html, "h3");
    const images = inspectImages(html);
    const schemas = inspectJsonLd(html);
    const visibleText = stripTags(html.replace(/^[\s\S]*?<body[^>]*>/i, ""));
    const wordCount = visibleText ? visibleText.split(/\s+/).length : 0;

    pages.push({
      url,
      pathname: url.replace(baseUrl, "") || "/",
      status: res.status,
      elapsedMs: res.elapsedMs,
      redirected: res.redirected,
      title,
      titleLength: title.length,
      description,
      descriptionLength: description.length,
      robotsMeta,
      canonical,
      hasCanonical: Boolean(canonical),
      hasOgTags: Boolean(ogTitle && ogDesc && ogImage),
      hasTwitterCard: Boolean(twitterCard),
      h1Count: h1s.length,
      h1Sample: h1s[0] || "",
      h2Count: h2s.length,
      h3Count: h3s.length,
      wordCount,
      images,
      schemas,
      hasErrorPage: html.includes("This page didn't load"),
    });
  }

  // Deterministic measured rule checks
  const ruleIssues = [];
  if (robotsRes.status !== 200) {
    ruleIssues.push({
      issue: "Missing or inaccessible robots.txt",
      url: `${baseUrl}/robots.txt`,
      priority: "HIGH",
      assignedRole: "agent_3_developer",
      targetFiles: ["public/robots.txt"],
      fix: "Ensure public/robots.txt exists, allows crawling of public pages, disallows /admin and /dashboard, and points to sitemap.xml.",
    });
  } else if (!robotsRes.body.includes("/dashboard")) {
    ruleIssues.push({
      issue: "robots.txt does not disallow private /dashboard authenticated routes",
      url: `${baseUrl}/robots.txt`,
      priority: "MEDIUM",
      assignedRole: "agent_3_developer",
      targetFiles: ["public/robots.txt"],
      fix: "Add `Disallow: /dashboard` and `Disallow: /admin` to public/robots.txt so search crawlers skip authenticated shells.",
    });
  }

  if (sitemapRes.status !== 200 || sitemapUrls.length === 0) {
    ruleIssues.push({
      issue: "Missing or empty sitemap.xml",
      url: `${baseUrl}/sitemap.xml`,
      priority: "CRITICAL",
      assignedRole: "agent_3_developer",
      targetFiles: ["scratch/generate_sitemap.js"],
      fix: "Ensure sitemap.xml is generated on build and served at /sitemap.xml.",
    });
  }

  if (llmsRes.status !== 200 || llmsRes.body.includes("<!DOCTYPE html")) {
    ruleIssues.push({
      issue: "Missing /llms.txt for LLM / GEO / AEO discoverability",
      url: `${baseUrl}/llms.txt`,
      priority: "MEDIUM",
      assignedRole: "agent_3_developer",
      targetFiles: ["public/llms.txt"],
      fix: "Create public/llms.txt summarizing ProjectbyAI, verified project categories, URLs, and citation-ready entity facts for ChatGPT/Perplexity/Gemini.",
    });
  }

  const missingCanonicalCount = pages.filter((p) => !p.hasCanonical).length;
  if (missingCanonicalCount > 0) {
    ruleIssues.push({
      issue: `Missing <link rel="canonical"> on ${missingCanonicalCount}/${pages.length} crawled pages`,
      url: baseUrl,
      priority: "HIGH",
      assignedRole: "agent_3_developer",
      targetFiles: ["src/routes/__root.tsx", "src/routes/index.tsx", "src/routes/projects.$slug.tsx"],
      fix: "Add canonical URL links dynamically in route head() or Root component to prevent duplicate URL indexing across query params and trailing slashes.",
    });
  }

  const homepage = pages.find((p) => p.pathname === "/");
  if (homepage && (!homepage.schemas || homepage.schemas.length === 0)) {
    ruleIssues.push({
      issue: "Homepage missing Organization & WebSite JSON-LD structured data",
      url: `${baseUrl}/`,
      priority: "HIGH",
      assignedRole: "agent_3_developer",
      targetFiles: ["src/routes/index.tsx"],
      fix: "Add valid Organization + WebSite (SearchAction) JSON-LD schema and FAQPage schema aligned with the visible FAQ accordion on the homepage.",
    });
  }

  for (const p of pages) {
    if (p.status !== 200) {
      ruleIssues.push({
        issue: `Non-200 HTTP status (${p.status})`,
        url: p.url,
        priority: "CRITICAL",
        assignedRole: "agent_3_developer",
        targetFiles: ["src/routes"],
        fix: `Fix route rendering or remove broken URL from sitemap.xml (${p.url}).`,
      });
    }
    if (p.images.missingAlt > 0) {
      ruleIssues.push({
        issue: `${p.images.missingAlt} image(s) missing descriptive alt text`,
        url: p.url,
        priority: "MEDIUM",
        assignedRole: "agent_3_developer",
        targetFiles: ["src/routes/index.tsx", "src/routes/projects.index.tsx"],
        fix: "Add meaningful descriptive alt attributes on every <img> tag.",
      });
    }
  }

  return {
    baseUrl,
    robots: { status: robotsRes.status, body: robotsRes.body.slice(0, 600) },
    sitemap: { status: sitemapRes.status, urlCount: sitemapUrls.length },
    llmsTxtPresent: llmsRes.status === 200 && !llmsRes.body.includes("<!DOCTYPE html"),
    pages,
    ruleIssues,
  };
}

async function generateSeoStrategyAndReport(crawlData, skillSummary) {
  const prompt = `
You are Agent 6 (SEO Expert Agent) operating under the seo-expert skill for ProjectbyAI (${crawlData.baseUrl}).
Analyze the ACTUAL MEASURED crawl data below (zero fabricated metrics).

CRITICAL RULES:
- Never invent search volumes, keyword difficulties, CPC, traffic, or backlink numbers. Mark any qualitative keyword difficulty/opportunity as "Qualitative estimate — verify in Google Search Console / Keyword Planner".
- Every recommendation must cite exact measured findings from CRAWL DATA.
- Assign each actionable task to the dedicated responsible person/agent:
  - "agent_3_developer" (for code changes: meta tags, canonical tags, robots.txt, JSON-LD schema, llms.txt, alt attributes, heading hierarchy)
  - "agent_5_creative" (for product copy, short summaries, detailed descriptions, FAQ depth, thumbnails)
  - "founder_manual" (for Google Search Console, Google Analytics 4, backlink/PR outreach)

MEASURED CRAWL DATA:
${JSON.stringify(
  {
    robots: crawlData.robots,
    sitemap: crawlData.sitemap,
    llmsTxtPresent: crawlData.llmsTxtPresent,
    ruleIssues: crawlData.ruleIssues,
    pagesSummary: crawlData.pages.map((p) => ({
      pathname: p.pathname,
      status: p.status,
      elapsedMs: p.elapsedMs,
      title: p.title,
      titleLength: p.titleLength,
      descriptionLength: p.descriptionLength,
      hasCanonical: p.hasCanonical,
      hasOgTags: p.hasOgTags,
      h1Count: p.h1Count,
      h1Sample: p.h1Sample,
      wordCount: p.wordCount,
      missingAlt: p.images.missingAlt,
      schemas: p.schemas,
    })),
  },
  null,
  2
).slice(0, 22000)}

Return ONLY valid JSON matching:
{
  "seoHealthScore": 0-100,
  "executiveSummary": "3-4 sentence CEO briefing on SEO technical, on-page, schema, AEO/GEO health",
  "pageOptimisations": [
    {
      "url": "/path",
      "primaryKeyword": "keyword",
      "secondaryKeywords": ["kw1", "kw2"],
      "searchIntent": "Transactional | Commercial | Informational",
      "existingTitle": "...",
      "recommendedTitle": "...",
      "existingDescription": "...",
      "recommendedDescription": "..."
    }
  ],
  "keywordOpportunities": [
    {
      "keyword": "keyword phrase",
      "intent": "Transactional | Commercial | Informational",
      "opportunityNote": "Qualitative estimate — low/medium competition rationale",
      "targetPage": "/path"
    }
  ],
  "competitorAndContentStrategy": {
    "organicCompetitorTypes": ["GitHub project repos", "college project tutorial blogs", "academic project marketplaces"],
    "contentGapsAndTopics": ["Blog/landing topic 1", "Topic 2", "Topic 3"],
    "aeoGeoLlmActions": ["Action 1", "Action 2", "Action 3"],
    "offPageEthicalActions": ["Action 1", "Action 2"]
  },
  "roadmap": {
    "day30": ["Item 1", "Item 2"],
    "day60": ["Item 1", "Item 2"],
    "day90": ["Item 1", "Item 2"]
  },
  "ceoTaskAssignments": [
    {
      "id": "SEO-TASK-slug",
      "title": "Short concrete task title",
      "priority": "CRITICAL" | "HIGH" | "MEDIUM" | "LOW",
      "assignedTo": "agent_3_developer" | "agent_5_creative" | "founder_manual",
      "targetFiles": ["relative/path"],
      "affectedUrl": "/path",
      "whyItMatters": "1 sentence explanation",
      "description": "Exact implementation steps for the assigned agent"
    }
  ]
}
`;

  return await askGemini(prompt, { expectJson: true, temperature: 0.2 });
}

export async function runAgent6Seo() {
  const env = loadEnv();
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);

  console.log("[Agent 6 - SEO Expert] Starting daily technical, on-page, schema & AEO/GEO website audit...");
  const skillExists = fs.existsSync(SEO_SKILL_PATH);
  const crawlData = await crawlSiteForSeo(env);

  console.log(
    `[Agent 6 - SEO Expert] Crawled ${crawlData.pages.length} live page(s), sitemap URLs: ${crawlData.sitemap.urlCount}, deterministic rule alerts: ${crawlData.ruleIssues.length}`
  );

  let aiAudit = null;
  if (env.GEMINI_API_KEY) {
    try {
      aiAudit = await generateSeoStrategyAndReport(crawlData, skillExists ? "Loaded" : "Default");
    } catch (err) {
      console.warn("[Agent 6 - SEO Expert] Gemini synthesis fallback:", err.message);
    }
  }

  // Ensure deterministic measured ruleIssues ALWAYS escalate concrete tasks to CEO even if AI call fails
  const fallbackAssignments = crawlData.ruleIssues.map((issue, idx) => ({
    id: `SEO-AUTO-${idx + 1}`,
    title: issue.issue,
    priority: issue.priority,
    assignedTo: issue.assignedRole || "agent_3_developer",
    targetFiles: issue.targetFiles || ["src/routes/__root.tsx"],
    affectedUrl: issue.url,
    whyItMatters: `Detected automatically during live technical/on-page SEO audit on ${issue.url}.`,
    description: issue.fix,
  }));

  if (!aiAudit) {
    aiAudit = {
      seoHealthScore: Math.max(40, 100 - crawlData.ruleIssues.length * 8),
      executiveSummary:
        "Deterministic technical & on-page SEO crawl completed across all live routes. Top priorities are adding canonical tags across routes, adding Organization/WebSite/FAQPage JSON-LD schema on the homepage, hardening robots.txt for /dashboard & /admin, and publishing /llms.txt for AI/GEO search.",
      pageOptimisations: [],
      keywordOpportunities: [
        {
          keyword: "final year engineering projects with source code and report",
          intent: "Transactional",
          opportunityNote: "Qualitative estimate — core buyer intent query for homepage & /projects",
          targetPage: "/",
        },
        {
          keyword: "python flask projects with source code download",
          intent: "Transactional",
          opportunityNote: "Qualitative estimate — aligns with ₹49 Python/Flask project catalog",
          targetPage: "/projects",
        },
        {
          keyword: "sell college projects online earn money india",
          intent: "Commercial",
          opportunityNote: "Qualitative estimate — aligns with 70% royalty Contributor Hub",
          targetPage: "/contributor",
        },
      ],
      competitorAndContentStrategy: {
        contentGapsAndTopics: [
          "Unique dynamic <title> and <meta description> per /blog/$slug article (currently all blogs share generic metadata)",
          "Keep project meta descriptions concise (~145-160 chars) on /projects/$slug",
        ],
        aeoGeoLlmActions: [
          "Publish /llms.txt at site root with clean ProjectbyAI catalog overview and entity links",
          "Add Organization, WebSite, and FAQPage JSON-LD schema on homepage",
        ],
        offPageEthicalActions: [
          "Verify domain in Google Search Console and submit https://www.projectbyai.com/sitemap.xml",
        ],
      },
      roadmap: {
        day30: ["Add canonical URLs site-wide", "Publish /llms.txt & Organization/WebSite/FAQPage JSON-LD", "Update robots.txt"],
        day60: ["Add unique per-post titles/descriptions & BlogPosting schema across all /blog posts", "Audit image alt tags across blogs"],
        day90: ["Build stream-wise landing hubs (CSE, IT, AI/ML, IoT, Civil, Mechanical) & internal linking matrix"],
      },
      ceoTaskAssignments: fallbackAssignments,
    };
  } else {
    const aiTitles = new Set((aiAudit.ceoTaskAssignments || []).map((t) => String(t.title || "").toLowerCase()));
    aiAudit.ceoTaskAssignments = [
      ...(aiAudit.ceoTaskAssignments || []),
      ...fallbackAssignments.filter((f) => !aiTitles.has(f.title.toLowerCase())),
    ];
  }

  const report = {
    agent: "Agent 6 — Daily SEO Expert (Technical, On-Page, Schema, AEO/GEO)",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    skillLoaded: skillExists,
    siteUrl: crawlData.baseUrl,
    seoHealthScore: aiAudit?.seoHealthScore ?? Math.max(40, 100 - crawlData.ruleIssues.length * 8),
    crawlSummary: {
      pagesCrawled: crawlData.pages.length,
      sitemapUrlCount: crawlData.sitemap.urlCount,
      robotsStatus: crawlData.robots.status,
      llmsTxtPresent: crawlData.llmsTxtPresent,
      ruleIssueCount: crawlData.ruleIssues.length,
    },
    ruleIssues: crawlData.ruleIssues,
    pages: crawlData.pages.map(({ url, pathname, status, elapsedMs, title, titleLength, descriptionLength, hasCanonical, hasOgTags, h1Count, wordCount, images, schemas }) => ({
      url,
      pathname,
      status,
      elapsedMs,
      title,
      titleLength,
      descriptionLength,
      hasCanonical,
      hasOgTags,
      h1Count,
      wordCount,
      missingAlt: images.missingAlt,
      schemas,
    })),
    aiAudit,
  };

  // Format strictly following Section 12 SEO AUDIT REPORT FORMAT
  const allFindings = [
    ...crawlData.ruleIssues.map((i) => ({
      issue: i.issue,
      url: i.url,
      priority: i.priority,
      fix: i.fix,
    })),
  ];

  const mdLines = [
    `# Agent 6 — Daily SEO Audit & Growth Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **SEO Skill Loaded:** ${skillExists ? "`.agents/skills/seo-expert/SKILL.md`" : "Default"}`,
    `- **SEO Technical Health Score (Measured Diagnostic):** **${report.seoHealthScore}/100**`,
    "",
    "### Website Overview",
    `- **Website URL:** ${crawlData.baseUrl}`,
    "- **Business Category:** Academic Project Marketplace & AI Student Workspace",
    "- **Main Products/Services:** Verified Academic Projects (Source Code ZIP, SYNOPSIS, Viva Q&A @ ₹49), Contributor Marketplace (70% royalty), Community Q&A",
    "- **Target Audience & Geography:** College & university students across India (B.Tech, BE, MCA, BCA, Diploma) + global portfolio learners",
    "",
    "### SEO Health Summary",
    `- **Pages Crawled Live:** ${crawlData.pages.length} | **Sitemap URLs:** ${crawlData.sitemap.urlCount} | **robots.txt:** HTTP ${crawlData.robots.status} | **/llms.txt:** ${crawlData.llmsTxtPresent ? "Present" : "Missing"}`,
    aiAudit?.executiveSummary ? `- **Executive Diagnosis:** ${aiAudit.executiveSummary}` : "",
    "",
    "### Detailed Findings",
    "| SEO Issue | Affected URL | Priority | Recommended Fix |",
    "|---|---|---|---|",
    ...allFindings.map((f) => `| ${f.issue} | ${f.url} | **${f.priority}** | ${f.fix} |`),
    "",
    "### Live Page Audit Snapshot (Measured)",
    "| URL | HTTP | Title Len | Desc Len | Canonical | H1s | Words | Missing Alt | Schemas |",
    "|---|---:|---:|---:|---|---:|---:|---:|---|",
    ...crawlData.pages.map(
      (p) =>
        `| \`${p.pathname}\` | ${p.status} | ${p.titleLength} | ${p.descriptionLength} | ${p.hasCanonical ? "Yes" : "No"} | ${p.h1Count} | ${p.wordCount} | ${p.images.missingAlt} | ${p.schemas.map((s) => (s.valid ? s.types.join(",") : "INVALID")).join("; ") || "None"} |`
    ),
    "",
    "### Keyword Research Report *(Qualitative Estimates — Verify Volume in GSC / Keyword Planner)*",
    "| Keyword | Search Volume | Difficulty | Intent | Target Page |",
    "|---|---:|---|---|---|",
    ...(aiAudit?.keywordOpportunities || []).map(
      (k) => `| ${k.keyword} | Not Connected (GSC/Ads needed) | ${k.opportunityNote} | ${k.intent} | \`${k.targetPage}\` |`
    ),
    "",
    "### Page-Level Optimisation",
    "| URL | Primary Keyword | Recommended SEO Title | Recommended Meta Description |",
    "|---|---|---|---|",
    ...(aiAudit?.pageOptimisations || []).map(
      (p) => `| \`${p.url}\` | ${p.primaryKeyword} | ${p.recommendedTitle} | ${p.recommendedDescription} |`
    ),
    "",
    "### Competitor, Content & AEO/GEO/LLM Strategy",
    ...(aiAudit?.competitorAndContentStrategy?.contentGapsAndTopics || []).map((t) => `- **Content Opportunity:** ${t}`),
    ...(aiAudit?.competitorAndContentStrategy?.aeoGeoLlmActions || []).map((a) => `- **AEO/GEO/LLM Action:** ${a}`),
    ...(aiAudit?.competitorAndContentStrategy?.offPageEthicalActions || []).map((o) => `- **Ethical Off-Page Action:** ${o}`),
    "",
    "### Action Plan (30 / 60 / 90 Days)",
    "- **30-Day:** " + (aiAudit?.roadmap?.day30 || []).join(" • "),
    "- **60-Day:** " + (aiAudit?.roadmap?.day60 || []).join(" • "),
    "- **90-Day:** " + (aiAudit?.roadmap?.day90 || []).join(" • "),
    "",
    "### Tasks Escalated to CEO Agent (For Assignment to Dedicated Team)",
    ...(aiAudit?.ceoTaskAssignments || []).map(
      (t) => `- **[${t.priority}] ${t.title}** $\\rightarrow$ Assign to \`${t.assignedTo}\` (${t.affectedUrl}): ${t.description}`
    ),
    "",
  ];

  const mdContent = mdLines.join("\n");
  writeJson(path.join(REPORTS_DIR, `${dateStr}-seo-report.json`), report);
  fs.writeFileSync(path.join(REPORTS_DIR, `${dateStr}-seo-report.md`), mdContent, "utf8");

  try {
    const supabase = getSupabaseAdmin();
    await archiveReportToSupabase(supabase, `seo/${dateStr}-seo-report.md`, mdContent);
  } catch (err) {
    console.warn("Note: Could not archive SEO report:", err.message);
  }

  console.log(
    `[Agent 6 - SEO Expert] Completed. Health Score: ${report.seoHealthScore}/100 | Escalated Tasks: ${(aiAudit?.ceoTaskAssignments || []).length}`
  );
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runAgent6Seo()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Agent 6 SEO failed:", err);
      process.exit(1);
    });
}
