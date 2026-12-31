#!/usr/bin/env node
/**
 * Agent 5 — Human Project Content Writer & Visual Thumbnail Designer
 * Operates under .agents/skills/human-project-content-writer/SKILL.md:
 *   1. Inspects the COMPLETE project folder (full research-report.md, README.md, SYNOPSIS.md,
 *      package.json/requirements.txt, source file tree, qa-report.md) without inventing unverified features.
 *   2. Launches the local app to capture real UI screenshots (screenshot-1..3.png) FIRST.
 *   3. Drafts natural, student-focused, jargon-clear human content (zero AI clichés, zero em/en dashes).
 *   4. Collaborates with the SEO Expert Agent (seo-expert criteria) before finalizing SEO title,
 *      meta description, primary/secondary keywords, internal links, and SEO review summary.
 *   5. Designs a unique, project-specific 1280x720 thumbnail (<slug>-thumbnail.png) using
 *      non-repeating creative layouts, palettes, typography, and real app screenshots.
 *   6. Saves complete 17-point listing deliverables (product-listing.json + product-listing-final.md)
 *      in the project folder for the Coordinator Agent to upload.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  REPO_ROOT,
  REPORTS_DIR,
  STATE_DIR,
  ensureDir,
  loadEnv,
  getSupabaseAdmin,
  getIstDateStr,
  getIstTimestamp,
  readJsonSafe,
  writeJson,
  slugify,
  askGemini,
  archiveReportToSupabase,
  inspectFolderProjectDetails,
} from "./lib/common.mjs";
import { generateSafeShowcaseHtml } from "./lib/showcase-builder.mjs";

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const THUMB_HISTORY_PATH = path.join(STATE_DIR, "thumbnail-history.json");

const BANNED_AI_OPENERS = [
  /in today's rapidly evolving digital world/gi,
  /in the modern era of technology/gi,
  /technology is transforming the way we live/gi,
  /this innovative project aims to revolutionise/gi,
  /this innovative project aims to revolutionize/gi,
  /leverages cutting-edge technology/gi,
  /in an increasingly digital landscape/gi,
  /let's dive into the world of/gi,
  /this comprehensive solution provides/gi,
  /unlock the power of technology/gi,
  /whether you are a beginner or an expert/gi,
];

function sanitizeHumanText(str) {
  let out = String(str || "");
  // Remove em dashes, en dashes, and decorative hyphen separators per Section 4 & Rule 14
  out = out.replace(/\s*[—–]\s*/g, ", ");
  out = out.replace(/\s+--+\s+/g, ": ");
  out = out.replace(/^(?:\s*[-–—]{2,}\s*)$/gm, "");
  for (const rx of BANNED_AI_OPENERS) {
    out = out.replace(rx, "");
  }
  return out.replace(/\s{2,}/g, " ").replace(/,\s*,/g, ",").trim();
}

function sanitizeDeep(value) {
  if (typeof value === "string") return sanitizeHumanText(value);
  if (Array.isArray(value)) return value.map(sanitizeDeep);
  if (value && typeof value === "object") {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      clean[k] = k === "slug" || k === "accent_color" || k === "thumbnail_layout" ? v : sanitizeDeep(v);
    }
    return clean;
  }
  return value;
}

function readDocIfExists(folderPath, candidates) {
  for (const name of candidates) {
    const p = path.join(folderPath, name);
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  }
  return "";
}

function collectFolderInventory(folderPath) {
  const deliverables = [];
  const tree = [];
  const skip = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".pytest_cache", ".DS_Store"]);

  function walk(dir, prefix = "", depth = 0) {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name) || entry.name.startsWith(".")) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        tree.push(`${rel}/`);
        walk(path.join(dir, entry.name), rel, depth + 1);
      } else {
        tree.push(rel);
        if (!prefix && !entry.name.endsWith(".png") && !entry.name.endsWith(".json")) {
          deliverables.push(entry.name);
        }
      }
    }
  }
  walk(folderPath);
  return { deliverables, fileTreeSummary: tree.slice(0, 120).join("\n") };
}

async function launchBrowser() {
  const playwright = await import("playwright");
  try {
    return await playwright.chromium.launch({ headless: true });
  } catch (err) {
    if (fs.existsSync(CHROME_PATH)) {
      return await playwright.chromium.launch({ headless: true, executablePath: CHROME_PATH });
    }
    throw err;
  }
}

async function waitForHttpReady(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function startLocalAppProcess(appDir, port) {
  const env = { ...process.env, PORT: String(port), PYTHONUNBUFFERED: "1" };
  const pkgPath = path.join(appDir, "package.json");
  const mainPyPath = path.join(appDir, "main.py");
  const appPyPath = path.join(appDir, "app.py");

  if (fs.existsSync(pkgPath)) {
    const pkg = readJsonSafe(pkgPath, {});
    const startCmd = pkg?.scripts?.start || "node server/server.js";
    const [cmd, ...args] = startCmd.split(/\s+/);
    return spawn(cmd, args, { cwd: appDir, env, stdio: "ignore", detached: true });
  }

  const venvPy = path.join(appDir, "venv/bin/python3");
  const pyBin = fs.existsSync(venvPy) ? venvPy : "python3";

  if (fs.existsSync(mainPyPath)) {
    return spawn(pyBin, ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: appDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
  }

  if (fs.existsSync(appPyPath)) {
    return spawn(pyBin, ["app.py"], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  }

  return null;
}

function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGKILL");
    } catch {
      // exited
    }
  }
}

async function captureAppScreenshots(browser, appDir, folderPath, port) {
  const screenshots = [];
  const proc = startLocalAppProcess(appDir, port);
  if (!proc) return screenshots;
  let startupLogs = "";
  proc.stdout?.on("data", (d) => { startupLogs += d.toString(); });
  proc.stderr?.on("data", (d) => { startupLogs += d.toString(); });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const ready = await waitForHttpReady(baseUrl, 18000);
    if (!ready) {
      console.warn(`[Agent 5] App at ${baseUrl} did not respond in time. Logs:\n${startupLogs.slice(-800)}`);
      return screenshots;
    }

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 15000 }).catch(async () => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    });
    await page.waitForTimeout(1000);

    const shot1 = path.join(folderPath, "screenshot-1.png");
    await page.screenshot({ path: shot1, fullPage: false });
    screenshots.push(shot1);

    const navSelector = "nav a, nav button, [role='tab'], .nav-link, .tab-btn, aside a, aside button";
    const candidates = page.locator(navSelector);
    const count = Math.min(await candidates.count(), 8);
    const visitedLabels = new Set();

    for (let i = 0; i < count && screenshots.length < 3; i++) {
      try {
        const el = candidates.nth(i);
        if (!(await el.isVisible())) continue;
        const label = (await el.innerText().catch(() => "")).trim().toLowerCase();
        if (!label || visitedLabels.has(label) || /delete|reset|logout|sign out/i.test(label)) continue;
        visitedLabels.add(label);
        if (i === 0 && screenshots.length === 1) continue;
        await el.click({ timeout: 2500 });
        await page.waitForTimeout(800);
        const shotPath = path.join(folderPath, `screenshot-${screenshots.length + 1}.png`);
        await page.screenshot({ path: shotPath, fullPage: false });
        screenshots.push(shotPath);
      } catch {
        // ignore unclickable nav item
      }
    }

    await context.close();
  } finally {
    killProcessTree(proc);
  }
  return screenshots;
}

/**
 * Step 1: Write human, student-focused, accurate content from COMPLETE project docs & source tree.
 */
async function draftHumanProjectContent(folderName, completeContext, screenshotCount) {
  const fallbackSlug = slugify(folderName);
  const prompt = `
You are a real human Technical Content Writer writing a project listing page for ProjectByAI (https://www.projectbyai.com).
Target readers: Engineering, CS, IT, BCA, MCA, BSc/MSc IT, and MBA students looking for real, understandable final-year, mini, or portfolio projects they can defend in viva.

READ EVERY WORD OF THE PROJECT CONTEXT BELOW CAREFULLY:
${completeContext.slice(0, 38000)}

STRICT WRITING RULES (MANDATORY):
1. Do NOT sound like an AI content generator. NEVER use phrases like "In today's rapidly evolving digital world", "In the modern era", "leverages cutting-edge technology", "comprehensive solution", "unlock the power of", or "revolutionise".
2. NEVER use em dashes (—), en dashes (–), or repeated hyphens (--) anywhere in titles, summaries, paragraphs, or FAQs. Use normal commas, colons, full stops, and headings.
3. Start directly with what this project does, the concrete problem it solves, and how it works step by step. Write in clear, natural English as if explaining the codebase to a student.
4. Explain WHY each technology is used inside this project (not just a bare list).
5. ONLY describe features, files, tests, and deliverables verified in the folder inventory and documentation above. Verified screenshots captured for this folder: ${screenshotCount}.
6. Do NOT repeat the same point across sections, and prefer helpful paragraphs paired with focused lists only where clear.

Return ONLY valid JSON with these exact fields:
{
  "slug": "${fallbackSlug}",
  "title": "Clear, descriptive project title (include core domain + main technology naturally, max 80 chars, NO dashes/hyphens as separators)",
  "category": "Single clear category (e.g. Python & Flask, AI & NLP, FinTech, HealthTech, IoT & Embedded, Civil Engineering, Mechanical Engineering, Full-Stack Web)",
  "short_card_summary": "Concise 1-2 sentence summary (120-165 chars) telling a student what the project does, how it works, and its tech stack.",
  "primary_topic": "Core subject/topic of this project",
  "target_audience": ["B.Tech CSE", "IT", "MCA", "...relevant student streams"],
  "proposed_keywords": ["primary keyword phrase", "secondary keyword 1", "secondary keyword 2", "long tail keyword"],
  "main_features": ["Feature name: practical explanation of what the user can do"],
  "technologies_used": [{"name": "Tech", "purpose": "What role it plays in this project"}],
  "technical_implementation": "Clear explanation of modules, database tables/flow, APIs, and algorithms grounded strictly in the docs & files",
  "learning_outcomes": ["Concrete technical or domain skill the student learns"],
  "requirements_and_setup": {
    "software": "Exact verified runtime/packages from requirements.txt or package.json",
    "hardware": "Verified or practical minimal dev specs stated in docs (do not invent)",
    "run_steps": ["Step 1...", "Step 2...", "Step 3..."]
  },
  "what_you_receive": ["List ONLY the customer download ZIP deliverables: Project source code in app/, README.md, and SYNOPSIS.md. NEVER list qa-report.md or research-report.md as included deliverables."],
  "detailed_description_html": "Complete reader-friendly HTML page content (<h3>, <p>, <ul>, <li>, <strong>, <code>) covering: Project Introduction, How It Works (step by step), Main Features, Technologies Used (with purpose), Technical Implementation, Learning Outcomes, Requirements & Setup, and What You Receive. NO em/en dashes, NO AI clichés.",
  "tech": ["4 to 7 concise badge strings"],
  "faqs": [
    {"question": "Useful buyer/student question grounded in actual project", "answer": "Accurate factual answer from docs without em/en dashes"}
  ]
}
Generate 10 high-value, non-repetitive FAQs covering: what the project is about, languages/libraries used, how to run it locally, included source code & documentation deliverables, viva/final-year suitability, customization, technical workings, and requirements.
`;

  let draft = await askGemini(prompt, { expectJson: true, temperature: 0.25 });
  if (Array.isArray(draft)) draft = draft[0] || {};
  if (!draft.title) draft.title = fallbackSlug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  if (!draft.short_card_summary) draft.short_card_summary = draft.description || `${draft.title} academic source code project.`;
  return sanitizeDeep(draft);
}

/**
 * Step 2: Collaborate with SEO Expert Agent (Agent 6 standards) before finalizing.
 */
async function collaborateWithSeoAgent(draft, existingCatalogSlugs) {
  const prompt = `
You are Agent 6 (SEO Expert Agent following .agents/skills/seo-expert/SKILL.md) reviewing a draft listing submitted by the Human Project Content Writer (Agent 5).

DRAFT SUBMISSION:
- Project Title: ${draft.title}
- URL Slug: ${draft.slug}
- Category: ${draft.category}
- Short Description: ${draft.short_card_summary}
- Target Audience: ${(draft.target_audience || []).join(", ")}
- Primary Topic: ${draft.primary_topic}
- Proposed Keywords: ${(draft.proposed_keywords || []).join(", ")}
- Technologies: ${(draft.tech || []).join(", ")}
- Existing Marketplace Slugs (avoid keyword cannibalisation): ${existingCatalogSlugs.slice(0, 20).join(", ")}

TASK:
Evaluate and return concrete SEO feedback strictly following seo-expert rules:
1. Primary keyword & 3-5 secondary keywords aligned with student search intent (NO invented search volume claims).
2. Meta SEO title (50-60 chars) & Meta description (140-158 chars, natural English, NO em/en dashes).
3. Heading & semantic improvement suggestions (if any).
4. Suggested internal links (using ONLY real ProjectByAI routes: "/", "/projects", "/contributor", "/blog", "/contact", or relevant existing project slugs listed above).
5. Keyword cannibalisation check & Product/FAQ schema note.

Return ONLY valid JSON:
{
  "seo_title": "50-60 char SEO title",
  "meta_description": "140-158 char natural meta description without em dashes",
  "primary_keyword": "primary keyword",
  "secondary_keywords": ["kw1", "kw2", "kw3", "kw4"],
  "search_intent": "Transactional | Commercial Investigation | Informational",
  "suggested_internal_links": ["/projects", "/contributor"],
  "schema_note": "Recommended JSON-LD notes",
  "heading_and_content_feedback": ["Concise constructive feedback item"],
  "cannibalisation_risk": "Low / Medium explanation",
  "seo_review_summary": "2-3 sentence verification summary from SEO Expert Agent"
}
`;

  try {
    const seoFeedback = await askGemini(prompt, { expectJson: true, temperature: 0.15 });
    return { reviewed: true, feedback: sanitizeDeep(seoFeedback) };
  } catch (err) {
    return {
      reviewed: false,
      error: err.message,
      feedback: null,
    };
  }
}

/**
 * Step 3: Develop a unique, non-repeating Creative Concept for each Thumbnail.
 */
const THUMBNAIL_LAYOUTS = [
  "split-dark-glass",
  "centered-browser-stage",
  "editorial-left-rail",
  "blueprint-grid-lab",
  "ivory-executive-split",
  "diagonal-accent-showcase",
];

const COLOR_PALETTES = [
  { name: "Cobalt Tech", bg: "linear-gradient(135deg, #0F172A 0%, #1E293B 55%, #1E3A8A 100%)", accent: "#38BDF8", text: "#F8FAFC", sub: "#CBD5E1", cardBg: "rgba(255,255,255,0.08)", isDark: true },
  { name: "Emerald Clinical", bg: "linear-gradient(135deg, #ECFDF5 0%, #F8FAFC 50%, #CCFBF1 100%)", accent: "#059669", text: "#0F172A", sub: "#475569", cardBg: "#FFFFFF", isDark: false },
  { name: "Amber Warm Studio", bg: "linear-gradient(135deg, #FFFBEB 0%, #FFF7ED 55%, #FDE68A 100%)", accent: "#D97706", text: "#1E293B", sub: "#475569", cardBg: "#FFFFFF", isDark: false },
  { name: "Indigo Midnight", bg: "linear-gradient(135deg, #111827 0%, #1E1B4B 60%, #312E81 100%)", accent: "#A78BFA", text: "#FFFFFF", sub: "#D1D5DB", cardBg: "rgba(255,255,255,0.09)", isDark: true },
  { name: "Teal Engineering Paper", bg: "linear-gradient(135deg, #F8FAFC 0%, #E0F2FE 55%, #F1F5F9 100%)", accent: "#0284C7", text: "#0F172A", sub: "#334155", cardBg: "#FFFFFF", isDark: false },
  { name: "Crimson FinTech", bg: "linear-gradient(135deg, #18181B 0%, #27272A 55%, #3F1D2B 100%)", accent: "#FB7185", text: "#FAFAFA", sub: "#D4D4D8", cardBg: "rgba(255,255,255,0.08)", isDark: true },
];

async function designUniqueThumbnailConcept(finalListing, recentHistory) {
  const usedLayouts = new Set(recentHistory.slice(-3).map((h) => h.layout));
  const usedPalettes = new Set(recentHistory.slice(-3).map((h) => h.palette));
  const availableLayouts = THUMBNAIL_LAYOUTS.filter((l) => !usedLayouts.has(l));
  const availablePalettes = COLOR_PALETTES.filter((p) => !usedPalettes.has(p.name));

  const chosenLayout = (availableLayouts.length ? availableLayouts : THUMBNAIL_LAYOUTS)[
    recentHistory.length % (availableLayouts.length || THUMBNAIL_LAYOUTS.length)
  ];
  const chosenPalette = (availablePalettes.length ? availablePalettes : COLOR_PALETTES)[
    recentHistory.length % (availablePalettes.length || COLOR_PALETTES.length)
  ];

  const prompt = `
You are a Creative Director designing a unique 1280x720 thumbnail for ONE specific project:
Title: ${finalListing.title}
Category: ${finalListing.category}
Short Summary: ${finalListing.short_card_summary}
Tech Stack: ${(finalListing.tech || []).join(", ")}
Previous thumbnail headlines already used (DO NOT reuse wording or structure): ${recentHistory.slice(-5).map((h) => h.mainText).join(" | ") || "None"}

Design project-specific thumbnail copy following Section 12.D:
- "main_text": Bold, curiosity-driven 3 to 6 word headline specific to THIS project's real functionality (e.g. "IS YOUR RESUME ATS READY?" or "MONITOR CAMPUS ENERGY IN REAL TIME" or "SPOT EXPENSE FRAUD BEFORE PAYOUT"). NO generic clichés, NO em dashes.
- "supporting_text": 3 to 6 word concrete subtitle naming its core capability.
- "visual_badge": 1 concise domain/tech highlight pill (max 3 words).

Return ONLY valid JSON:
{
  "main_text": "string",
  "supporting_text": "string",
  "visual_badge": "string"
}
`;

  let textPlan = {
    main_text: String(finalListing.title || "PROJECT PREVIEW").toUpperCase().slice(0, 46),
    supporting_text: String(finalListing.short_card_summary || "").slice(0, 56),
    visual_badge: (finalListing.tech || [])[0] || finalListing.category || "Academic Project",
  };
  try {
    const aiText = await askGemini(prompt, { expectJson: true, temperature: 0.4 });
    if (aiText?.main_text) textPlan = sanitizeDeep(aiText);
  } catch {
    // use clean deterministic fallback
  }

  return { layout: chosenLayout, palette: chosenPalette, textPlan };
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function renderUniqueThumbnail(browser, folderPath, slug, listing, screenshotPaths, concept) {
  const filename = `${slug}-thumbnail.png`;
  const outPath = path.join(folderPath, filename);

  // Remove old generic thumbnail.png if replacing with descriptive <slug>-thumbnail.png
  const legacyThumb = path.join(folderPath, "thumbnail.png");
  if (fs.existsSync(legacyThumb) && legacyThumb !== outPath) {
    try { fs.unlinkSync(legacyThumb); } catch {}
  }

  const readImgUri = (p) =>
    p && fs.existsSync(p) ? `data:image/png;base64,${fs.readFileSync(p).toString("base64")}` : "";

  const shot1 = readImgUri(screenshotPaths[0]);
  const shot2 = readImgUri(screenshotPaths[1] || screenshotPaths[0]);
  const { layout, palette, textPlan } = concept;
  const techPills = (listing.tech || [])
    .slice(0, 4)
    .map(
      (t) =>
        `<span style="padding:6px 13px;border-radius:999px;font-size:13px;font-weight:700;background:${palette.cardBg};color:${palette.text};border:1px solid ${palette.isDark ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.12)"};">${escapeHtml(t)}</span>`
    )
    .join("");

  const frameStyle = `border-radius:16px;overflow:hidden;background:#FFFFFF;border:1px solid ${
    palette.isDark ? "rgba(255,255,255,0.2)" : "rgba(15,23,42,0.14)"
  };box-shadow:0 28px 64px -16px rgba(0,0,0,0.42);`;

  let bodyHtml = "";

  if (layout === "centered-browser-stage") {
    bodyHtml = `
      <div style="width:100%;height:100%;display:flex;flex-direction:column;justify-content:space-between;align-items:center;padding:42px 56px 0;text-align:center;">
        <div style="max-width:920px;display:flex;flex-direction:column;align-items:center;gap:14px;">
          <div style="display:flex;gap:10px;align-items:center;">
            <span style="padding:6px 14px;border-radius:999px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;background:${palette.accent};color:#FFFFFF;">${escapeHtml(listing.category)}</span>
            <span style="padding:6px 14px;border-radius:999px;font-size:12px;font-weight:800;background:${palette.cardBg};color:${palette.text};border:1px solid ${palette.accent}55;">${escapeHtml(textPlan.visual_badge)}</span>
          </div>
          <h1 style="font-size:44px;font-weight:900;line-height:1.08;letter-spacing:-0.025em;color:${palette.text};">${escapeHtml(textPlan.main_text)}</h1>
          <p style="font-size:19px;font-weight:600;color:${palette.sub};">${escapeHtml(textPlan.supporting_text)}</p>
        </div>
        <div style="width:940px;height:405px;margin-top:18px;${frameStyle};border-bottom:none;border-bottom-left-radius:0;border-bottom-right-radius:0;">
          <div style="height:28px;background:#F1F5F9;display:flex;align-items:center;gap:6px;padding:0 12px;border-bottom:1px solid #E2E8F0;">
            <span style="width:9px;height:9px;border-radius:50%;background:#EF4444;"></span>
            <span style="width:9px;height:9px;border-radius:50%;background:#F59E0B;"></span>
            <span style="width:9px;height:9px;border-radius:50%;background:#10B981;"></span>
          </div>
          ${shot1 ? `<img src="${shot1}" style="width:100%;height:377px;object-fit:cover;object-position:top center;display:block;" />` : ""}
        </div>
      </div>`;
  } else if (layout === "blueprint-grid-lab") {
    bodyHtml = `
      <div style="position:absolute;inset:0;background-image:linear-gradient(${palette.accent}18 1px, transparent 1px), linear-gradient(90deg, ${palette.accent}18 1px, transparent 1px);background-size:36px 36px;"></div>
      <div style="position:relative;z-index:2;width:100%;height:100%;display:flex;align-items:center;justify-content:space-between;padding:50px 56px;gap:36px;">
        <div style="width:49%;display:flex;flex-direction:column;gap:18px;">
          <div style="font-family:monospace;font-size:13px;font-weight:800;color:${palette.accent};letter-spacing:0.08em;text-transform:uppercase;">[ ${escapeHtml(listing.category)} • ${escapeHtml(textPlan.visual_badge)} ]</div>
          <h1 style="font-size:44px;font-weight:900;line-height:1.1;color:${palette.text};">${escapeHtml(textPlan.main_text)}</h1>
          <p style="font-size:18px;line-height:1.45;color:${palette.sub};font-weight:500;">${escapeHtml(textPlan.supporting_text)}</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;padding-top:4px;">${techPills}</div>
        </div>
        <div style="width:48%;position:relative;height:440px;">
          ${
            shot2
              ? `<div style="position:absolute;right:0;top:0;width:82%;${frameStyle};opacity:0.92;"><img src="${shot2}" style="width:100%;height:260px;object-fit:cover;object-position:top;display:block;"/></div>`
              : ""
          }
          <div style="position:absolute;left:0;bottom:0;width:88%;${frameStyle};border:2px solid ${palette.accent};">
            ${shot1 ? `<img src="${shot1}" style="width:100%;height:310px;object-fit:cover;object-position:top;display:block;"/>` : ""}
          </div>
        </div>
      </div>`;
  } else if (layout === "editorial-left-rail") {
    bodyHtml = `
      <div style="width:100%;height:100%;display:flex;">
        <div style="width:44%;height:100%;padding:56px 46px;background:${palette.isDark ? "rgba(0,0,0,0.34)" : "#FFFFFF"};border-right:4px solid ${palette.accent};display:flex;flex-direction:column;justify-content:space-between;">
          <div style="display:flex;flex-direction:column;gap:18px;">
            <span style="align-self:flex-start;padding:6px 14px;border-radius:6px;font-size:12px;font-weight:800;letter-spacing:0.05em;text-transform:uppercase;background:${palette.accent};color:#FFFFFF;">${escapeHtml(listing.category)}</span>
            <h1 style="font-size:40px;font-weight:900;line-height:1.12;color:${palette.text};">${escapeHtml(textPlan.main_text)}</h1>
            <p style="font-size:17px;line-height:1.48;color:${palette.sub};font-weight:500;">${escapeHtml(textPlan.supporting_text)}</p>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">${techPills}</div>
        </div>
        <div style="width:56%;height:100%;padding:48px;display:flex;align-items:center;justify-content:center;">
          <div style="width:100%;${frameStyle};">
            ${shot1 ? `<img src="${shot1}" style="width:100%;height:460px;object-fit:cover;object-position:top center;display:block;"/>` : ""}
          </div>
        </div>
      </div>`;
  } else {
    // split-dark-glass / ivory-executive-split / diagonal-accent-showcase
    const flip = layout === "diagonal-accent-showcase";
    bodyHtml = `
      <div style="position:absolute;inset:0;overflow:hidden;pointer-events:none;">
        <div style="position:absolute;${flip ? "left:-120px;bottom:-120px;" : "right:-100px;top:-100px;"}width:520px;height:520px;border-radius:50%;background:radial-gradient(circle, ${palette.accent}35 0%, transparent 70%);"></div>
      </div>
      <div style="position:relative;z-index:2;width:100%;height:100%;display:flex;flex-direction:${flip ? "row-reverse" : "row"};align-items:center;justify-content:space-between;padding:52px 56px;gap:36px;">
        <div style="width:48%;display:flex;flex-direction:column;gap:18px;">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <span style="padding:7px 14px;border-radius:999px;font-size:12px;font-weight:800;text-transform:uppercase;background:${palette.accent};color:#FFFFFF;">${escapeHtml(listing.category)}</span>
            <span style="padding:7px 14px;border-radius:999px;font-size:12px;font-weight:800;background:${palette.cardBg};color:${palette.text};border:1px solid ${palette.accent}66;">${escapeHtml(textPlan.visual_badge)}</span>
          </div>
          <h1 style="font-size:43px;font-weight:900;line-height:1.1;letter-spacing:-0.02em;color:${palette.text};">${escapeHtml(textPlan.main_text)}</h1>
          <p style="font-size:18px;line-height:1.45;color:${palette.sub};font-weight:500;">${escapeHtml(textPlan.supporting_text)}</p>
          <div style="display:flex;flex-wrap:wrap;gap:8px;padding-top:4px;">${techPills}</div>
        </div>
        <div style="width:49%;display:flex;align-items:center;justify-content:center;">
          <div style="width:100%;${frameStyle};transform:perspective(1100px) rotateY(${flip ? "4deg" : "-4deg"}) rotateX(1.5deg);">
            <div style="height:28px;background:#F1F5F9;display:flex;align-items:center;gap:6px;padding:0 12px;border-bottom:1px solid #E2E8F0;">
              <span style="width:9px;height:9px;border-radius:50%;background:#EF4444;"></span>
              <span style="width:9px;height:9px;border-radius:50%;background:#F59E0B;"></span>
              <span style="width:9px;height:9px;border-radius:50%;background:#10B981;"></span>
            </div>
            ${shot1 ? `<img src="${shot1}" style="width:100%;height:385px;object-fit:cover;object-position:top center;display:block;" />` : ""}
          </div>
        </div>
      </div>`;
  }

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>* { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }</style>
</head>
<body style="width:1280px;height:720px;overflow:hidden;position:relative;background:${palette.bg};">
  ${bodyHtml}
</body>
</html>`;

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.screenshot({ path: outPath });
  await page.close();

  return filename;
}

export async function runAgent5Creative({ force = false, limit = 0, targetFolder = "" } = {}) {
  const env = loadEnv();
  const projectsDir = env.LOCAL_PROJECTS_DIR;
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);
  ensureDir(STATE_DIR);

  if (!fs.existsSync(projectsDir)) {
    throw new Error(`Projects directory not found: ${projectsDir}`);
  }

  // Fetch existing marketplace slugs for SEO cannibalisation check
  let existingCatalogSlugs = [];
  try {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase.from("library_projects").select("slug");
    existingCatalogSlugs = (data || []).map((r) => r.slug).filter(Boolean);
  } catch {
    // non-fatal
  }

  const thumbHistory = readJsonSafe(THUMB_HISTORY_PATH, { items: [] });

  let folders = fs
    .readdirSync(projectsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();

  if (targetFolder) {
    folders = folders.filter((f) => f === targetFolder || f.includes(targetFolder));
  }

  console.log(`[Agent 5 - Human Writer & Designer] Scanning ${folders.length} date-wise project folder(s)...`);

  const browser = await launchBrowser();
  const results = [];
  let portCounter = 5410;
  let generatedCount = 0;

  try {
    for (const folderName of folders) {
      const folderPath = path.join(projectsDir, folderName);
      const listingJsonPath = path.join(folderPath, "product-listing.json");
      const filesInFolder = fs.readdirSync(folderPath);
      const hasAnyThumb = filesInFolder.some((f) => /(?:^thumbnail\b|-thumbnail\b)\.(png|jpg|jpeg|webp)$/i.test(f));
      const hasShot1 = fs.existsSync(path.join(folderPath, "screenshot-1.png"));
      const existingListing = readJsonSafe(listingJsonPath, null);
      const hasSeoCollab = Boolean(existingListing?.seo_review_summary);
      const hasShowcase = fs.existsSync(path.join(folderPath, "preview-showcase.html"));
      const appDir = path.join(folderPath, "app");

      if (!hasShowcase && fs.existsSync(appDir)) {
        try {
          await generateSafeShowcaseHtml({ browser, appDir, folderPath, port: portCounter++ });
          console.log(`[Agent 5] Generated safe read-only preview-showcase.html for "${folderName}".`);
        } catch (err) {
          console.warn(`[Agent 5] Preview showcase generation skipped for "${folderName}": ${err.message}`);
        }
      }

      if (!force && existingListing && hasAnyThumb && hasShot1 && hasSeoCollab) {
        results.push({ folder: folderName, action: "ALREADY_COMPLETE" });
        continue;
      }

      // Pre-work details gate: never start screenshots, copywriting, or thumbnail design without full project details
      const readiness = inspectFolderProjectDetails(folderPath, folderName);
      if (!readiness.ready) {
        console.log(
          `[Agent 5 - Human Writer & Designer] Skipping "${folderName}" — WAITING_FOR_PROJECT_DETAILS (missing: ${readiness.missing.join(", ")}). Re-check after 1 hour.`
        );
        results.push({
          folder: folderName,
          action: "WAITING_FOR_PROJECT_DETAILS",
          reason: `Missing required details: ${readiness.missing.join(", ")}. Re-check after 1 hour.`,
        });
        continue;
      }

      if (limit > 0 && generatedCount >= limit) {
        results.push({ folder: folderName, action: "DEFERRED_BY_LIMIT" });
        continue;
      }

      console.log(`[Agent 5 - Human Writer & Designer] Processing "${folderName}"...`);

      try {
        // 1. Capture live screenshots FIRST so we inspect actual UI before writing & thumbnail design
        let screenshots = [];
        if (fs.existsSync(appDir)) {
          screenshots = await captureAppScreenshots(browser, appDir, folderPath, portCounter++);
          if (screenshots.length === 0) {
            throw new Error(
              `Could not capture live UI screenshots from ${appDir} (server failed to respond or browser capture returned 0 images). Refusing to generate a blank thumbnail.`
            );
          }
        }

        // 2. Read COMPLETE project folder documentation (especially full research-report.md!)
        const research = readDocIfExists(folderPath, ["research report.md", "research-report.md"]);
        const readme = readDocIfExists(folderPath, ["README.md", "readme.md"]);
        const synopsis = readDocIfExists(folderPath, ["SYNOPSIS.md", "synopsis.md", "VIVA.md", "viva.md"]);
        const qa = readDocIfExists(folderPath, ["qa-report.md"]);
        const pkgOrReq =
          readDocIfExists(appDir, ["requirements.txt", "package.json"]) ||
          readDocIfExists(folderPath, ["requirements.txt", "package.json"]);
        const { deliverables, fileTreeSummary } = collectFolderInventory(folderPath);

        const completeContext = [
          `FOLDER NAME: ${folderName}`,
          `VERIFIED ROOT DELIVERABLES IN FOLDER: ${deliverables.join(", ")}`,
          `SOURCE & FILE TREE INVENTORY:\n${fileTreeSummary}`,
          pkgOrReq ? `DEPENDENCIES FILE (requirements.txt / package.json):\n${pkgOrReq}` : "",
          research ? `COMPLETE RESEARCH REPORT (research-report.md):\n${research}` : "",
          readme ? `COMPLETE README.md:\n${readme}` : "",
          synopsis ? `COMPLETE SYNOPSIS / VIVA DOC:\n${synopsis}` : "",
          qa ? `QA REPORT:\n${qa}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");

        // 3. Draft authentic human student-oriented content
        const draft = await draftHumanProjectContent(folderName, completeContext, screenshots.length);

        // 4. Collaborate with SEO Agent before finalizing
        const seoCollab = await collaborateWithSeoAgent(draft, existingCatalogSlugs);
        const seoFeedback = seoCollab.feedback;

        // Apply natural SEO improvements without sacrificing human readability
        const slug = slugify(draft.slug || folderName);
        const finalListing = sanitizeDeep({
          folderName,
          slug,
          title: draft.title,
          category: draft.category || "Web Development",
          price: 49,
          short_card_summary: draft.short_card_summary,
          detailed_description_html: draft.detailed_description_html,
          main_features: draft.main_features || [],
          technologies_used: draft.technologies_used || [],
          technical_implementation: draft.technical_implementation || "",
          learning_outcomes: draft.learning_outcomes || [],
          requirements_and_setup: draft.requirements_and_setup || {},
          deliverables_included: draft.what_you_receive || deliverables,
          tech: draft.tech || [],
          faqs: (draft.faqs || []).slice(0, 10),
          // SEO Expert Collaboration outputs (Section 7 & 10)
          seo_title: seoFeedback?.seo_title || draft.title,
          meta_description: seoFeedback?.meta_description || draft.short_card_summary,
          primary_keyword: seoFeedback?.primary_keyword || (draft.proposed_keywords || [])[0] || slug.replace(/-/g, " "),
          secondary_keywords: seoFeedback?.secondary_keywords || (draft.proposed_keywords || []).slice(1, 5),
          suggested_internal_links: seoFeedback?.suggested_internal_links || ["/projects", "/contributor"],
          seo_review_summary: seoCollab.reviewed
            ? seoFeedback?.seo_review_summary || "Reviewed with SEO Expert Agent."
            : `SEO review pending (${seoCollab.error || "SEO agent unavailable"})`,
          generatedAt: new Date().toISOString(),
        });

        // 5. Design unique non-repeating project thumbnail with descriptive filename
        const concept = await designUniqueThumbnailConcept(finalListing, thumbHistory.items);
        const thumbFilename = await renderUniqueThumbnail(
          browser,
          folderPath,
          slug,
          finalListing,
          screenshots,
          concept
        );

        finalListing.thumbnail_filename = thumbFilename;
        finalListing.thumbnail_concept = {
          layout: concept.layout,
          palette: concept.palette.name,
          main_text: concept.textPlan.main_text,
        };

        thumbHistory.items.push({
          folder: folderName,
          slug,
          layout: concept.layout,
          palette: concept.palette.name,
          mainText: concept.textPlan.main_text,
          createdAt: new Date().toISOString(),
        });

        writeJson(listingJsonPath, finalListing);

        // Also save clean human-readable Markdown handoff for Coordinator / review
        const listingMd = [
          `# ${finalListing.title}`,
          `- **URL Slug:** \`/projects/${finalListing.slug}\``,
          `- **Category:** ${finalListing.category} | **Price:** ₹${finalListing.price}`,
          `- **Thumbnail:** \`${thumbFilename}\` (${concept.layout} • ${concept.palette.name})`,
          `- **SEO Title:** ${finalListing.seo_title}`,
          `- **Meta Description:** ${finalListing.meta_description}`,
          `- **Primary Keyword:** ${finalListing.primary_keyword}`,
          `- **SEO Review:** ${finalListing.seo_review_summary}`,
          "",
          "## Short Card Summary",
          finalListing.short_card_summary,
          "",
          "## Complete Project Content (HTML Ready for Admin Panel)",
          finalListing.detailed_description_html,
          "",
          "## Frequently Asked Questions",
          ...(finalListing.faqs || []).map((f, i) => `**${i + 1}. ${f.question}**\n${f.answer}\n`),
        ].join("\n");
        fs.writeFileSync(path.join(folderPath, "product-listing-final.md"), listingMd, "utf8");

        generatedCount++;
        results.push({
          folder: folderName,
          slug,
          title: finalListing.title,
          thumbnailFile: thumbFilename,
          thumbnailConcept: `${concept.layout} / ${concept.palette.name}`,
          screenshotsCaptured: screenshots.length,
          seoReviewed: seoCollab.reviewed,
          faqCount: (finalListing.faqs || []).length,
          action: "GENERATED",
        });
      } catch (folderErr) {
        console.warn(`[Agent 5 - Human Writer & Designer] Error on "${folderName}": ${folderErr.message}`);
        results.push({
          folder: folderName,
          action: "ERROR",
          reason: folderErr.message,
        });
      }
    }
  } finally {
    await browser.close();
  }

  writeJson(THUMB_HISTORY_PATH, thumbHistory);

  const report = {
    agent: "Agent 5 — Human Project Content Writer & Visual Thumbnail Designer",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    skill: ".agents/skills/human-project-content-writer/SKILL.md",
    summary: {
      scanned: folders.length,
      generatedNow: results.filter((r) => r.action === "GENERATED").length,
      alreadyComplete: results.filter((r) => r.action === "ALREADY_COMPLETE").length,
    },
    results,
  };

  const mdLines = [
    `# Agent 5 — Human Project Content & Thumbnail Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Skill:** \`human-project-content-writer\``,
    `- **Folders Scanned:** ${report.summary.scanned} | **Generated Now:** ${report.summary.generatedNow} | **Already Complete:** ${report.summary.alreadyComplete}`,
    "",
    "## Asset & Content Details",
    ...results.map((r) =>
      r.action === "GENERATED"
        ? `- **${r.folder}** (\`${r.slug}\`) -> Thumbnail \`${r.thumbnailFile}\` (${r.thumbnailConcept}), **${r.screenshotsCaptured} screenshots**, SEO reviewed: **${r.seoReviewed ? "Yes" : "Pending"}**, ${r.faqCount} FAQs`
        : `- **${r.folder}** -> ${r.action}${r.reason ? `: ${r.reason}` : ""}`
    ),
    "",
  ];

  const mdContent = mdLines.join("\n");
  writeJson(path.join(REPORTS_DIR, `${dateStr}-creative-report.json`), report);
  fs.writeFileSync(path.join(REPORTS_DIR, `${dateStr}-creative-report.md`), mdContent, "utf8");

  try {
    const supabase = getSupabaseAdmin();
    await archiveReportToSupabase(supabase, `creative/${dateStr}-creative-report.md`, mdContent);
  } catch (err) {
    console.warn("Note: Could not archive creative report:", err.message);
  }

  console.log(
    `[Agent 5 - Human Writer & Designer] Completed. Generated: ${report.summary.generatedNow}, Already Complete: ${report.summary.alreadyComplete}`
  );
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const force = process.argv.includes("--force");
  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  const targetArg = process.argv.find((a) => a.startsWith("--folder="));
  const limit = limitArg ? Number(limitArg.split("=")[1]) : 0;
  const targetFolder = targetArg ? targetArg.split("=")[1] : "";

  runAgent5Creative({ force, limit, targetFolder })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Agent 5 Human Content Writer failed:", err);
      process.exit(1);
    });
}
