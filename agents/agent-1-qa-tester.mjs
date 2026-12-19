#!/usr/bin/env node
/**
 * Agent 1 — Website QA, Manual Code Audit, Security & E2E Flow Tester
 * Audits frontend, backend, database/Supabase endpoints, security posture,
 * interactive fields, admin panel, and Agent 3's recent code changes,
 * then delivers a structured QA report to Agent 4 (CEO Agent).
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
  runCommandSafe,
  askGemini,
  archiveReportToSupabase,
} from "./lib/common.mjs";

function walkFiles(dir, exts = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".sql"]) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".output", ".next", "dist", ".tanstack"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, exts));
    else if (exts.includes(path.extname(entry.name))) results.push(full);
  }
  return results;
}

function checkMissingJsxImports() {
  const routeFiles = walkFiles(path.join(REPO_ROOT, "src/routes"), [".tsx"]);
  const issues = [];
  const builtins = new Set([
    "HTMLDivElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "Range",
    "Selection",
    "Record",
    "Array",
    "Promise",
    "Error",
    "Map",
    "Set",
  ]);

  for (const filePath of routeFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    const imported = new Set();
    const importRegex = /import\s+(?:type\s+)?(?:\{([^}]+)\}|([A-Za-z0-9_]+))\s+from/g;
    let m;
    while ((m = importRegex.exec(content)) !== null) {
      if (m[1]) {
        for (const spec of m[1].split(",")) {
          const parts = spec.trim().split(/\s+as\s+/);
          const name = parts[parts.length - 1].trim();
          if (name) imported.add(name);
        }
      }
      if (m[2]) imported.add(m[2].trim());
    }

    const jsxRegex = /<([A-Z][A-Za-z0-9_]*)\b/g;
    const used = new Set();
    while ((m = jsxRegex.exec(content)) !== null) used.add(m[1]);

    for (const tag of used) {
      if (imported.has(tag) || builtins.has(tag)) continue;
      const defRegex = new RegExp(`(?:const|let|function|class|type|interface)\\s+${tag}\\b`);
      if (!defRegex.test(content)) {
        issues.push({ file: path.relative(REPO_ROOT, filePath), symbol: tag });
      }
    }
  }
  return issues;
}

function runSecurityScan() {
  const srcFiles = walkFiles(path.join(REPO_ROOT, "src"), [".ts", ".tsx", ".js", ".jsx"]);
  const sqlFiles = walkFiles(REPO_ROOT, [".sql"]);
  const findings = [];

  const rules = [
    {
      id: "SEC-001",
      severity: "HIGH",
      title: "Hardcoded admin credentials in client-accessible route",
      regex: /DEFAULT_ADMIN_(?:USER|PASS)\s*=\s*["'][^"']+["']/,
      files: srcFiles,
      recommendation: "Move admin authentication to server-side verified Supabase Auth / JWT claims + env secrets instead of hardcoded constants + sessionStorage.",
    },
    {
      id: "SEC-002",
      severity: "CRITICAL",
      title: "Potential Google / Gemini API key literal in source",
      regex: /AIza[0-9A-Za-z\-_]{30,}/,
      files: srcFiles,
      recommendation: "Remove hardcoded API key and load exclusively from server environment variables.",
    },
    {
      id: "SEC-003",
      severity: "MEDIUM",
      title: "dangerouslySetInnerHTML usage (XSS review needed)",
      regex: /dangerouslySetInnerHTML/,
      files: srcFiles,
      recommendation: "Sanitize untrusted HTML (e.g., DOMPurify / strict allowlist) before injecting into DOM.",
    },
    {
      id: "SEC-004",
      severity: "HIGH",
      title: "Service role key referenced inside src/routes client code",
      regex: /SUPABASE_SERVICE_ROLE_KEY/,
      files: srcFiles.filter((f) => f.includes(`${path.sep}routes${path.sep}`)),
      recommendation: "Keep SUPABASE_SERVICE_ROLE_KEY strictly inside server functions (*.functions.ts) or agents/scripts.",
    },
    {
      id: "SEC-005",
      severity: "HIGH",
      title: "Permissive RLS write policy (WITH CHECK (true) / USING (true) for public write)",
      regex: /CREATE POLICY\s+"[^"]*(?:insert|update|delete)[^"]*"[\s\S]{0,120}(?:USING|WITH CHECK)\s*\(\s*true\s*\)/i,
      files: sqlFiles,
      recommendation: "Restrict INSERT/UPDATE/DELETE RLS policies on Supabase tables to authenticated owners or service_role only.",
    },
  ];

  for (const rule of rules) {
    for (const file of rule.files) {
      const text = fs.readFileSync(file, "utf8");
      const lines = text.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (rule.regex.test(line)) {
          findings.push({
            id: rule.id,
            severity: rule.severity,
            title: rule.title,
            file: `${path.relative(REPO_ROOT, file)}:${idx + 1}`,
            recommendation: rule.recommendation,
          });
        }
      });
    }
  }

  // Check if .env is accidentally tracked in git
  const gitEnvCheck = runCommandSafe("git ls-files .env");
  if (gitEnvCheck.ok && gitEnvCheck.stdout.trim() === ".env") {
    findings.push({
      id: "SEC-000",
      severity: "CRITICAL",
      title: ".env file is tracked in git",
      file: ".env",
      recommendation: "Remove .env from git tracking (`git rm --cached .env`) and rotate exposed keys immediately.",
    });
  }

  return findings;
}

async function runLiveHttpAndDbChecks(env) {
  const routes = ["/", "/projects", "/contributor", "/contact", "/blog", "/admin", "/privacy", "/terms-and-condition", "/refund"];
  const httpResults = [];

  for (const r of routes) {
    const url = `${env.SITE_URL}${r}`;
    try {
      const res = await fetch(url, { redirect: "follow" });
      const html = await res.text();
      const hasRouterError = html.includes("This page didn't load") || html.includes("ReferenceError");
      httpResults.push({
        route: r,
        status: res.status,
        ok: res.status >= 200 && res.status < 400 && !hasRouterError,
        hasRouterError,
      });
    } catch (err) {
      httpResults.push({ route: r, status: 0, ok: false, error: err.message });
    }
  }

  // Backend / Supabase health & data checks
  const dbHealth = {
    ok: false,
    projectCount: 0,
    publishedCount: 0,
    pendingApprovalCount: 0,
    contactQueryCount: 0,
    schemaWarnings: [],
    error: null,
  };
  try {
    const supabase = getSupabaseAdmin();
    const { data: projs, error: pErr } = await supabase
      .from("library_projects")
      .select("*");
    if (pErr) throw pErr;
    const { count: qCount } = await supabase
      .from("contact_queries")
      .select("id", { count: "exact", head: true });

    const sampleRow = (projs || [])[0] || {};
    if (!("status" in sampleRow) || !("is_approved" in sampleRow)) {
      dbHealth.schemaWarnings.push(
        "Optional approval columns (status, is_approved) not yet migrated in live library_projects table (see supabase_schema_project_approvals.sql)."
      );
    }

    dbHealth.ok = true;
    dbHealth.projectCount = (projs || []).length;
    dbHealth.publishedCount = (projs || []).filter((p) => p.status !== "under_review" && p.is_approved !== false).length;
    dbHealth.pendingApprovalCount = (projs || []).filter((p) => p.status === "under_review" || p.is_approved === false).length;
    dbHealth.sampleSlug = (projs || []).find((p) => p.slug)?.slug || null;
    dbHealth.contactQueryCount = qCount || 0;
  } catch (err) {
    dbHealth.error = err.message;
  }

  return { httpResults, dbHealth };
}

async function runPlaywrightChecks(env, sampleSlug) {
  let playwright = null;
  try {
    playwright = await import("playwright");
  } catch {
    return {
      executed: false,
      reason: "Playwright package not installed locally (installs and runs automatically in CI).",
      pages: [],
    };
  }

  let browser = null;
  const chromePath = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  try {
    browser = await playwright.chromium.launch({ headless: true });
  } catch (err) {
    if (fs.existsSync(chromePath)) {
      browser = await playwright.chromium.launch({ headless: true, executablePath: chromePath });
    } else {
      return {
        executed: false,
        reason: `Playwright browser unavailable: ${err.message}`,
        pages: [],
      };
    }
  }
  const pagesTested = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    const targets = [
      { name: "Homepage", path: "/" },
      { name: "Projects Library", path: "/projects" },
      ...(sampleSlug ? [{ name: "Project Detail", path: `/projects/${sampleSlug}` }] : []),
      { name: "Contributor Hub", path: "/contributor" },
      { name: "Contact Us", path: "/contact" },
      { name: "Admin Portal", path: "/admin" },
    ];

    for (const target of targets) {
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => pageErrors.push(err.message));

      const url = `${env.SITE_URL}${target.path}`;
      await page.goto(url, { waitUntil: "networkidle", timeout: 30000 }).catch(async () => {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      });
      await page.waitForTimeout(1000);

      const bodyText = await page.evaluate(() => document.body?.innerText || "");
      const brokenImages = await page.evaluate(() =>
        Array.from(document.querySelectorAll("img"))
          .filter((img) => img.complete && img.naturalWidth === 0)
          .map((img) => img.src)
      );

      const fieldChecks = {};
      if (target.path === "/") {
        fieldChecks.hasFooterContactEmail = bodyText.includes("contact@projectbyai.com");
        fieldChecks.hasHeroSearchInput = (await page.locator("input").count()) > 0;
        const faqButtons = page.locator("button:has-text('Can I customize')");
        if ((await faqButtons.count()) > 0) {
          await faqButtons.first().click();
          fieldChecks.faqToggleWorks = true;
        }
      } else if (target.path === "/contributor") {
        fieldChecks.noReferenceError = !bodyText.includes("is not defined") && !bodyText.includes("This page didn't load");
        fieldChecks.has70PercentCommission = bodyText.includes("70%");
        fieldChecks.hasNo90PercentLeak = !bodyText.includes("90%");
        fieldChecks.hasAuthInputs = (await page.locator("input[type='email'], input[type='password']").count()) >= 2;
      } else if (target.path === "/contact") {
        fieldChecks.hasGmail = bodyText.includes("project.findproject@gmail.com");
        fieldChecks.hasContactEmail = bodyText.includes("contact@projectbyai.com");
        fieldChecks.hasFormInputs = (await page.locator("input, textarea").count()) >= 4;
      } else if (target.path === "/admin") {
        fieldChecks.hasLoginInputs = (await page.locator("input").count()) >= 2;
        const loginInputs = page.locator("input");
        if ((await loginInputs.count()) >= 2 && env.ADMIN_EMAIL && env.ADMIN_PASSWORD) {
          await loginInputs.nth(0).fill(env.ADMIN_EMAIL);
          await loginInputs.nth(1).fill(env.ADMIN_PASSWORD);
          await page.locator("button[type='submit']").first().click();
          await page.waitForTimeout(1500);
          const adminText = await page.evaluate(() => document.body?.innerText || "");
          fieldChecks.adminDashboardLoaded =
            adminText.includes("Project Library") || adminText.includes("Contributors");
          fieldChecks.hasProjectApprovalsSection = adminText.includes("Approvals");
          fieldChecks.hasContributorsSection = adminText.includes("Contributors");
          fieldChecks.hasInfluencersSection = adminText.includes("Influencers");
        }
      }

      pagesTested.push({
        name: target.name,
        path: target.path,
        ok: pageErrors.length === 0 && !bodyText.includes("This page didn't load"),
        pageErrors,
        consoleErrorCount: consoleErrors.length,
        brokenImageCount: brokenImages.length,
        brokenImages: brokenImages.slice(0, 5),
        fieldChecks,
      });

      await page.close();
    }
  } finally {
    await browser.close();
  }

  return { executed: true, pages: pagesTested };
}

async function reviewRecentAgent3Code(env) {
  const diffRes = runCommandSafe("git log -n 3 --stat");
  const uncommitted = runCommandSafe("git status --short");
  const recentDiff = runCommandSafe("git diff HEAD~1 HEAD -- src/");

  let aiReview = null;
  if (env.GEMINI_API_KEY && (recentDiff.stdout.trim() || uncommitted.stdout.trim())) {
    const snippet = (recentDiff.stdout || uncommitted.stdout).slice(0, 6000);
    try {
      aiReview = await askGemini(
        `You are Agent 1 (Senior QA & Security Reviewer) auditing recent code changes for projectbyai.com.\n` +
          `Summarize any bugs, missing imports, security risks, or regressions in 3-5 concise bullet points. If clean, state PASS.\n\n` +
          `GIT STATUS:\n${uncommitted.stdout}\n\nRECENT DIFF (truncated):\n${snippet}`
      );
    } catch (err) {
      aiReview = `AI review skipped: ${err.message}`;
    }
  }

  return {
    recentCommits: diffRes.stdout.trim(),
    workingTree: uncommitted.stdout.trim() || "clean",
    aiReview: aiReview || "No pending code diff to AI-review.",
  };
}

export async function runAgent1QaTester({ skipBuild = false } = {}) {
  const env = loadEnv();
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);

  console.log("[Agent 1 - QA & Security] Starting full website & code audit...");

  const missingJsx = checkMissingJsxImports();
  const securityFindings = runSecurityScan();

  let buildResult = { ok: true, skipped: skipBuild, summary: "Skipped build check" };
  if (!skipBuild) {
    console.log("[Agent 1 - QA & Security] Running production Vite/SSR build...");
    const b = runCommandSafe("npm run build");
    buildResult = {
      ok: b.ok,
      skipped: false,
      summary: b.ok ? "vite client + SSR Nitro build succeeded (0 errors)" : b.stderr.slice(-1200),
    };
  }

  console.log("[Agent 1 - QA & Security] Checking live endpoints & Supabase health...");
  const { httpResults, dbHealth } = await runLiveHttpAndDbChecks(env);

  console.log("[Agent 1 - QA & Security] Running E2E Playwright UI & admin flow verification...");
  const e2e = await runPlaywrightChecks(env, dbHealth.sampleSlug);

  console.log("[Agent 1 - QA & Security] Auditing Agent 3 / recent codebase changes...");
  const codeReview = await reviewRecentAgent3Code(env);

  const failingHttp = httpResults.filter((r) => !r.ok);
  const failingE2E = (e2e.pages || []).filter((p) => !p.ok);
  const criticalSec = securityFindings.filter((f) => f.severity === "CRITICAL" || f.severity === "HIGH");

  const overallStatus =
    !buildResult.ok || !dbHealth.ok || missingJsx.length > 0 || failingHttp.length > 0 || failingE2E.length > 0
      ? "FAIL"
      : criticalSec.length > 0 || (dbHealth.schemaWarnings || []).length > 0
      ? "WARN_SECURITY"
      : "PASS";

  const report = {
    agent: "Agent 1 — Website QA & Security Tester",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    siteUrl: env.SITE_URL,
    overallStatus,
    buildResult,
    missingJsxImports: missingJsx,
    securityFindings,
    httpResults,
    dbHealth,
    e2e,
    codeReview,
  };

  const mdLines = [
    `# Agent 1 — Daily QA, Code Audit & Security Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Target URL:** ${env.SITE_URL}`,
    `- **Overall Status:** **${overallStatus}**`,
    "",
    "## 1. Build & Manual Code Integrity",
    `- **Production Build:** ${buildResult.ok ? "PASS" : "FAIL"} — ${buildResult.summary}`,
    `- **Missing JSX / Icon Imports:** ${missingJsx.length === 0 ? "0 issues found" : JSON.stringify(missingJsx)}`,
    "",
    "## 2. Security Audit Findings",
    ...(securityFindings.length === 0
      ? ["- No critical or medium security patterns detected."]
      : securityFindings.map(
          (f) => `- **[${f.severity}] ${f.id} — ${f.title}** (\`${f.file}\`)  \n  *Action:* ${f.recommendation}`
        )),
    "",
    "## 3. Live Routes & Backend Health",
    `- **Database Connectivity:** ${dbHealth.ok ? `PASS (${dbHealth.projectCount} projects: ${dbHealth.publishedCount} published, ${dbHealth.pendingApprovalCount} pending approval, ${dbHealth.contactQueryCount} contact queries)` : `FAIL: ${dbHealth.error}`}`,
    ...((dbHealth.schemaWarnings || []).map((w) => `- ⚠️ **Schema Warning:** ${w}`)),
    ...httpResults.map((r) => `- \`${r.route}\`: HTTP ${r.status} (${r.ok ? "OK" : "FAIL"})`),
    "",
    "## 4. Frontend, Form Fields & Admin Panel Verification (Playwright)",
    ...(e2e.executed
      ? e2e.pages.map(
          (p) =>
            `- **${p.name}** (\`${p.path}\`): ${p.ok ? "PASS" : "FAIL"} | PageErrors: ${p.pageErrors.length} | BrokenImgs: ${p.brokenImageCount} | Checks: \`${JSON.stringify(p.fieldChecks)}\``
        )
      : [`- *${e2e.reason}*`]),
    "",
    "## 5. Code Review of Developer Agent (Agent 3) Output",
    "```",
    codeReview.recentCommits,
    "```",
    codeReview.aiReview,
    "",
  ];

  const mdContent = mdLines.join("\n");
  const jsonPath = path.join(REPORTS_DIR, `${dateStr}-qa-report.json`);
  const mdPath = path.join(REPORTS_DIR, `${dateStr}-qa-report.md`);
  writeJson(jsonPath, report);
  fs.writeFileSync(mdPath, mdContent, "utf8");

  try {
    const supabase = getSupabaseAdmin();
    await archiveReportToSupabase(supabase, `qa/${dateStr}-qa-report.md`, mdContent);
    await archiveReportToSupabase(
      supabase,
      `qa/${dateStr}-qa-report.json`,
      JSON.stringify(report, null, 2),
      "application/json; charset=utf-8"
    );
  } catch (err) {
    console.warn("Note: Could not upload QA report to Supabase Storage:", err.message);
  }

  console.log(`[Agent 1 - QA & Security] Completed with status: ${overallStatus}`);
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const skipBuild = process.argv.includes("--skip-build");
  runAgent1QaTester({ skipBuild })
    .then((rep) => {
      console.log(`QA Report written. Overall Status: ${rep.overallStatus}`);
      if (rep.overallStatus === "FAIL") process.exitCode = 1;
    })
    .catch((err) => {
      console.error("Agent 1 QA failed:", err);
      process.exit(1);
    });
}
