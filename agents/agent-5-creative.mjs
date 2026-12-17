#!/usr/bin/env node
/**
 * Agent 5 — Creative Content, Thumbnail & Screenshot Agent
 * Reads each project's SYNOPSIS.md, README.md, research-report.md & qa-report.md:
 *   1. Writes marketplace content into product-listing.json (slug, title, short card summary,
 *      detailed HTML description, category, tech stack, ₹49 price, and 10 FAQ items).
 *   2. Launches the project locally on an isolated port & captures real browser screenshots
 *      (screenshot-1.png, screenshot-2.png, screenshot-3.png).
 *   3. Renders a branded 1280x720 thumbnail.png embedding the live app screenshot + badges.
 *   4. Saves all assets inside the project folder & hands off to Agent 2 (Coordinator).
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  REPO_ROOT,
  REPORTS_DIR,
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
} from "./lib/common.mjs";

const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function readDocIfExists(folderPath, candidates) {
  for (const name of candidates) {
    const p = path.join(folderPath, name);
    if (fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  }
  return "";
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
      // still booting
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
      stdio: "ignore",
      detached: true,
    });
  }

  if (fs.existsSync(appPyPath)) {
    return spawn(pyBin, ["app.py"], { cwd: appDir, env, stdio: "ignore", detached: true });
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
      // already exited
    }
  }
}

async function generateListingContent(folderName, docs) {
  const fallbackSlug = slugify(folderName);
  const prompt = `
You are Agent 5 (Creative Content & Product Specialist) for ProjectbyAI (https://www.projectbyai.com).
Read ALL project documentation below (SYNOPSIS / viva doc, README, research report, QA report) for "${folderName}" and produce complete marketplace listing content for the Coordinator Agent to upload into the Admin Panel Project Library.

REQUIREMENTS:
1. "slug": clean kebab-case URL slug (suggested: "${fallbackSlug}").
2. "title": compelling, clear project title (max 80 chars).
3. "short_card_summary": crisp 1-2 sentence card summary (max 160 chars) highlighting key capability & tech stack.
4. "detailed_description_html": clean HTML ONLY (<h3>, <p>, <ul>, <li>, <strong>; NO Markdown # or **; NO <script>). Cover:
   - Project Overview & Real-World Problem Solved
   - Key Features & Live Dashboard Modules
   - What You Get Inside the ₹49 ZIP Package (Source Code, Academic SYNOPSIS / Viva Report, README Setup Guide, Automated Tests)
   - Tech Stack & 3-Step Local Setup
5. "category": choose the cleanest category (e.g. "AI / NLP", "Machine Learning", "Web Development", "FinTech", "HealthTech", "IoT & Embedded", "Civil Engineering", "Mechanical Engineering", or "Full-Stack Python").
6. "tech": array of 4 to 7 concise tech stack strings.
7. "thumbnail_headline": punchy 4-7 word cover headline for the thumbnail banner.
8. "thumbnail_tagline": concise 8-14 word subtitle for the thumbnail banner.
9. "accent_color": hex color matching domain (pick from "#D97706", "#059669", "#2563EB", "#7C3AED", "#E11D48", "#0891B2").
10. "faqs": array of EXACTLY 10 helpful FAQ objects: [{"question": "...", "answer": "..."}]. Cover ZIP deliverables, college project + resume job search usage, local setup steps, database/architecture, key examiner viva questions, customization, and 4 project-specific Q&As.

Return ONLY valid JSON:
{
  "slug": "string",
  "title": "string",
  "short_card_summary": "string",
  "detailed_description_html": "string",
  "category": "string",
  "tech": ["string"],
  "thumbnail_headline": "string",
  "thumbnail_tagline": "string",
  "accent_color": "#D97706",
  "faqs": [{"question": "string", "answer": "string"}]
}

--- DOCUMENTATION ---
${docs.slice(0, 22000)}
`;

  const res = await askGemini(prompt, { expectJson: true, temperature: 0.25 });
  const faqs = Array.isArray(res.faqs) ? res.faqs.slice(0, 10) : [];
  while (faqs.length < 10) {
    faqs.push({
      question: `Can I use ${res.title || fallbackSlug} for both my college submission and job resume?`,
      answer:
        "Yes! The package includes clean commented source code, a formatted academic SYNOPSIS for college submission, setup README, and viva defense Q&A so you can also showcase and explain the architecture in technical job interviews.",
    });
  }

  return {
    folderName,
    slug: slugify(res.slug || fallbackSlug) || fallbackSlug,
    title: String(res.title || fallbackSlug).trim(),
    short_card_summary: String(res.short_card_summary || "").trim(),
    detailed_description_html: String(res.detailed_description_html || "").trim(),
    category: String(res.category || "Web Development").trim(),
    price: 49,
    tech: Array.isArray(res.tech) ? res.tech.slice(0, 7) : [],
    thumbnail_headline: String(res.thumbnail_headline || res.title || fallbackSlug).trim(),
    thumbnail_tagline: String(res.thumbnail_tagline || res.short_card_summary || "").trim(),
    accent_color: /^#[0-9A-Fa-f]{6}$/.test(res.accent_color || "") ? res.accent_color : "#D97706",
    faqs: faqs.map((f) => ({
      question: String(f.question || "").trim(),
      answer: String(f.answer || "").trim(),
    })),
    generatedAt: new Date().toISOString(),
  };
}

async function captureAppScreenshots(browser, appDir, folderPath, port) {
  const screenshots = [];
  const proc = startLocalAppProcess(appDir, port);
  if (!proc) return screenshots;

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const ready = await waitForHttpReady(baseUrl, 18000);
    if (!ready) return screenshots;

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 15000 }).catch(async () => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    });
    await page.waitForTimeout(1000);

    const shot1 = path.join(folderPath, "screenshot-1.png");
    await page.screenshot({ path: shot1, fullPage: false });
    screenshots.push(shot1);

    // Try clicking secondary nav tabs/buttons/links to capture 2 more distinct views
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
        if (i === 0 && screenshots.length === 1) continue; // skip first active tab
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

async function renderThumbnail(browser, folderPath, listing, primaryScreenshotPath) {
  const thumbPath = path.join(folderPath, "thumbnail.png");
  let screenshotDataUri = "";
  if (primaryScreenshotPath && fs.existsSync(primaryScreenshotPath)) {
    const b64 = fs.readFileSync(primaryScreenshotPath).toString("base64");
    screenshotDataUri = `data:image/png;base64,${b64}`;
  }

  const escapeHtml = (s) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const techBadges = (listing.tech || [])
    .slice(0, 5)
    .map(
      (t) =>
        `<span style="display:inline-flex;align-items:center;padding:6px 12px;border-radius:999px;background:rgba(255,255,255,0.88);border:1px solid #E2E8F0;font-size:13px;font-weight:700;color:#0F172A;">${escapeHtml(t)}</span>`
    )
    .join("");

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  body {
    width: 1280px; height: 720px; overflow: hidden;
    background: radial-gradient(circle at 12% 18%, #FFFBEB 0%, #FAF7F2 48%, #FEF3C7 100%);
    color: #0F172A; display: flex; align-items: center; justify-content: space-between;
    padding: 52px 56px; position: relative;
  }
  .glow {
    position: absolute; right: -120px; top: -120px; width: 620px; height: 620px; border-radius: 50%;
    background: radial-gradient(circle, ${listing.accent_color}26 0%, transparent 70%); pointer-events: none;
  }
  .left { width: 51%; z-index: 2; display: flex; flex-direction: column; gap: 20px; }
  .pill-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .cat-pill {
    padding: 7px 14px; border-radius: 999px; font-size: 13px; font-weight: 800; letter-spacing: 0.04em;
    text-transform: uppercase; background: ${listing.accent_color}1A; color: ${listing.accent_color};
    border: 1px solid ${listing.accent_color}44;
  }
  .price-pill {
    padding: 7px 14px; border-radius: 999px; font-size: 13px; font-weight: 800;
    background: #0F172A; color: #FFFFFF;
  }
  h1 { font-size: 44px; line-height: 1.12; font-weight: 900; letter-spacing: -0.02em; color: #0F172A; }
  p.sub { font-size: 19px; line-height: 1.45; color: #475569; font-weight: 500; }
  .tech { display: flex; flex-wrap: wrap; gap: 8px; padding-top: 4px; }
  .includes {
    display: flex; gap: 18px; font-size: 14px; font-weight: 700; color: #047857; padding-top: 6px;
  }
  .right { width: 46%; z-index: 2; display: flex; align-items: center; justify-content: center; }
  .browser {
    width: 100%; border-radius: 18px; overflow: hidden; background: #FFFFFF;
    border: 1px solid rgba(15,23,42,0.12);
    box-shadow: 0 28px 60px -15px rgba(15,23,42,0.28), 0 0 0 6px rgba(255,255,255,0.65);
    transform: perspective(1000px) rotateY(-4deg) rotateX(2deg);
  }
  .bar {
    height: 30px; background: #F1F5F9; border-bottom: 1px solid #E2E8F0;
    display: flex; align-items: center; gap: 7px; padding: 0 12px;
  }
  .dot { width: 10px; height: 10px; border-radius: 50%; }
  .shot { width: 100%; height: 390px; object-fit: cover; object-position: top center; display: block; background: #0F172A; }
  .brand { position: absolute; bottom: 26px; left: 56px; font-size: 14px; font-weight: 800; color: #64748B; letter-spacing: 0.02em; }
  .brand span { color: #D97706; }
</style>
</head>
<body>
  <div class="glow"></div>
  <div class="left">
    <div class="pill-row">
      <span class="cat-pill">${escapeHtml(listing.category)}</span>
      <span class="price-pill">₹49 • Ready for Viva</span>
    </div>
    <h1>${escapeHtml(listing.thumbnail_headline)}</h1>
    <p class="sub">${escapeHtml(listing.thumbnail_tagline)}</p>
    <div class="tech">${techBadges}</div>
    <div class="includes">
      <span>✓ Full Source Code</span>
      <span>✓ SYNOPSIS & Viva Q&A</span>
      <span>✓ Verified Setup</span>
    </div>
  </div>
  <div class="right">
    <div class="browser">
      <div class="bar">
        <span class="dot" style="background:#EF4444"></span>
        <span class="dot" style="background:#F59E0B"></span>
        <span class="dot" style="background:#10B981"></span>
        <span style="margin-left:8px;font-size:11px;color:#64748B;font-weight:600;">projectbyai.com • Live Verified UI</span>
      </div>
      ${
        screenshotDataUri
          ? `<img class="shot" src="${screenshotDataUri}" />`
          : `<div class="shot" style="display:flex;align-items:center;justify-content:center;color:#F8FAFC;font-size:24px;font-weight:800;padding:24px;text-align:center;">${escapeHtml(listing.title)}</div>`
      }
    </div>
  </div>
  <div class="brand">PROJECTBY<span>AI</span> • Verified Academic & Resume Projects</div>
</body>
</html>`;

  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.screenshot({ path: thumbPath });
  await page.close();
  return thumbPath;
}

export async function runAgent5Creative({ force = false, limit = 0, targetFolder = "" } = {}) {
  const env = loadEnv();
  const projectsDir = env.LOCAL_PROJECTS_DIR;
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);

  if (!fs.existsSync(projectsDir)) {
    throw new Error(`Projects directory not found: ${projectsDir}`);
  }

  let folders = fs
    .readdirSync(projectsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();

  if (targetFolder) {
    folders = folders.filter((f) => f === targetFolder || f.includes(targetFolder));
  }

  console.log(`[Agent 5 - Creative] Scanning ${folders.length} date-wise project folder(s)...`);

  const browser = await launchBrowser();
  const results = [];
  let portCounter = 5410;
  let generatedCount = 0;

  try {
    for (const folderName of folders) {
      const folderPath = path.join(projectsDir, folderName);
      const listingJsonPath = path.join(folderPath, "product-listing.json");
      const thumbPath = path.join(folderPath, "thumbnail.png");
      const shot1Path = path.join(folderPath, "screenshot-1.png");

      if (!force && fs.existsSync(listingJsonPath) && fs.existsSync(thumbPath) && fs.existsSync(shot1Path)) {
        results.push({ folder: folderName, action: "ALREADY_COMPLETE" });
        continue;
      }
      if (limit > 0 && generatedCount >= limit) {
        results.push({ folder: folderName, action: "DEFERRED_BY_LIMIT" });
        continue;
      }

      console.log(`[Agent 5 - Creative] Processing "${folderName}"...`);

      try {
        const synopsis = readDocIfExists(folderPath, ["SYNOPSIS.md", "synopsis.md", "VIVA.md", "viva.md"]);
        const readme = readDocIfExists(folderPath, ["README.md", "readme.md"]);
        const research = readDocIfExists(folderPath, ["research-report.md"]);
        const qa = readDocIfExists(folderPath, ["qa-report.md"]);
        const existingMd = readDocIfExists(folderPath, ["product-listing.md"]);

        const combinedDocs = [
          synopsis ? `=== SYNOPSIS / VIVA DOC ===\n${synopsis}` : "",
          readme ? `=== README.md ===\n${readme}` : "",
          existingMd ? `=== PRODUCT LISTING NOTES ===\n${existingMd}` : "",
          research ? `=== RESEARCH REPORT ===\n${research.slice(0, 6000)}` : "",
          qa ? `=== QA REPORT ===\n${qa.slice(0, 3000)}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");

        const listing =
          !force && fs.existsSync(listingJsonPath)
            ? readJsonSafe(listingJsonPath, null)
            : await generateListingContent(folderName, combinedDocs);

        writeJson(listingJsonPath, listing);

        // Capture real screenshots by running app/
        const appDir = path.join(folderPath, "app");
        let screenshots = [];
        if (fs.existsSync(appDir)) {
          screenshots = await captureAppScreenshots(browser, appDir, folderPath, portCounter++);
        }

        // Render studio 1280x720 thumbnail.png
        await renderThumbnail(browser, folderPath, listing, screenshots[0] || null);
        generatedCount++;

        results.push({
          folder: folderName,
          slug: listing.slug,
          title: listing.title,
          screenshotsCaptured: screenshots.length,
          hasThumbnail: fs.existsSync(thumbPath),
          faqCount: (listing.faqs || []).length,
          action: "GENERATED",
        });
      } catch (folderErr) {
        console.warn(`[Agent 5 - Creative] Error on "${folderName}": ${folderErr.message}`);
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

  const report = {
    agent: "Agent 5 — Creative Content, Thumbnail & Screenshot Agent",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    summary: {
      scanned: folders.length,
      generatedNow: results.filter((r) => r.action === "GENERATED").length,
      alreadyComplete: results.filter((r) => r.action === "ALREADY_COMPLETE").length,
    },
    results,
  };

  const mdLines = [
    `# Agent 5 — Creative Content, Thumbnail & Screenshot Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Folders Scanned:** ${report.summary.scanned}`,
    `- **Assets Generated Now:** ${report.summary.generatedNow}`,
    `- **Already Complete:** ${report.summary.alreadyComplete}`,
    "",
    "## Asset Details",
    ...results.map((r) =>
      r.action === "GENERATED"
        ? `- **${r.folder}** (\`${r.slug}\`) -> Generated \`thumbnail.png\`, **${r.screenshotsCaptured} live screenshot(s)**, \`product-listing.json\` (summary + HTML details + ${r.faqCount} FAQs)`
        : `- **${r.folder}** -> ${r.action}`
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
    `[Agent 5 - Creative] Completed. Generated: ${report.summary.generatedNow}, Already Complete: ${report.summary.alreadyComplete}`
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
      console.error("Agent 5 Creative failed:", err);
      process.exit(1);
    });
}
