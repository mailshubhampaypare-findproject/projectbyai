#!/usr/bin/env node
/**
 * Agent 4 — CEO & Manager Agent
 * Orchestrates the daily 9:00 AM IST 4-agent company cycle:
 *   1. Reviews state & assigns daily work to Agents 1, 2, 3
 *   2. Executes Agent 2 (Coordinator) to publish ready projects (₹49, ZIP+README+Viva+10 FAQs)
 *   3. Executes Agent 1 (QA/Security Tester) on codebase, live site, fields & admin panel
 *   4. Executes Agent 3 (Developer) on CEO-assigned dev tasks & re-verifies via Agent 1
 *   5. Analyzes all metrics & writes the Daily CEO Executive Report
 */
import fs from "node:fs";
import path from "node:path";
import {
  REPO_ROOT,
  DAILY_REPORTS_DIR,
  STATE_DIR,
  ensureDir,
  loadEnv,
  getSupabaseAdmin,
  getIstDateStr,
  getIstTimestamp,
  readJsonSafe,
  writeJson,
  askGemini,
  archiveReportToSupabase,
} from "./lib/common.mjs";
import { runAgent1QaTester } from "./agent-1-qa-tester.mjs";
import { runAgent2Coordinator } from "./agent-2-coordinator.mjs";
import { runAgent3Developer } from "./agent-3-developer.mjs";
import { runAgent5Creative } from "./agent-5-creative.mjs";
import { runAgent6Seo } from "./agent-6-seo.mjs";

const CEO_PLAN_PATH = path.join(STATE_DIR, "ceo-plan.json");
const DEV_TASKS_PATH = path.join(STATE_DIR, "dev-tasks.json");

async function fetchPlatformMetrics() {
  try {
    const supabase = getSupabaseAdmin();
    const [{ data: projs }, { count: usersCount }, { count: queriesCount }, { count: contribsCount }] =
      await Promise.all([
        supabase.from("library_projects").select("*"),
        supabase.from("profiles").select("id", { count: "exact", head: true }),
        supabase.from("contact_queries").select("id", { count: "exact", head: true }),
        supabase.from("contributor_profiles").select("id", { count: "exact", head: true }),
      ]);

    const allProjs = projs || [];
    const published = allProjs.filter((p) => p.status !== "under_review" && p.is_approved !== false);
    const pending = allProjs.filter((p) => p.status === "under_review" || p.is_approved === false);

    return {
      ok: true,
      totalLibraryProjects: allProjs.length,
      publishedProjects: published.length,
      pendingApprovals: pending.length,
      registeredStudents: usersCount || 0,
      contributors: contribsCount || 0,
      contactQueries: queriesCount || 0,
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export async function runAgent4Ceo({ dryRun = false, skipBuild = false, allowMissingThumbnail = false } = {}) {
  const env = loadEnv();
  const dateStr = getIstDateStr();
  ensureDir(DAILY_REPORTS_DIR);
  ensureDir(STATE_DIR);

  console.log(`\n======================================================`);
  console.log(`  AGENT 4 (CEO) — DAILY ORCHESTRATION CYCLE (${dateStr})`);
  console.log(`======================================================\n`);

  const ceoPlan = readJsonSafe(CEO_PLAN_PATH, { dailyAssignments: {} });
  ceoPlan.lastRunDate = dateStr;
  ceoPlan.lastRunTimestamp = getIstTimestamp();
  writeJson(CEO_PLAN_PATH, ceoPlan);

  // 1. Creative Agent (Agent 5) — read SYNOPSIS/README, write summary & details, launch app for screenshots & thumbnail
  let creativeReport = { agent: "Agent 5 — Creative", summary: { scanned: 0, generatedNow: 0, alreadyComplete: 0 }, results: [] };
  if (fs.existsSync(env.LOCAL_PROJECTS_DIR) && !dryRun) {
    console.log("[CEO] Dispatching Agent 5 (Creative Content, Thumbnail & Screenshots)...");
    try {
      creativeReport = await runAgent5Creative();
    } catch (err) {
      creativeReport = {
        agent: "Agent 5 — Creative",
        error: err.message,
        summary: { scanned: 0, generatedNow: 0, alreadyComplete: 0 },
        results: [],
      };
    }
  }

  // 2. Coordinator Agent (Agent 2) — process ready date-wise projects & upload at ₹49
  console.log("[CEO] Dispatching Agent 2 (Coordinator)...");
  let coordinatorReport;
  try {
    coordinatorReport = await runAgent2Coordinator({ allowMissingThumbnail, dryRun });
  } catch (err) {
    coordinatorReport = {
      agent: "Agent 2 — Coordinator",
      error: err.message,
      summary: { totalInboxFolders: 0, uploadedNow: 0, alreadyPublished: 0, waitingForThumbnail: 0, errors: 1 },
      results: [],
    };
  }

  // 3. SEO Expert Agent (Agent 6) — crawl live site, audit Technical/On-Page/Schema/AEO/GEO, escalate tasks to CEO
  console.log("[CEO] Dispatching Agent 6 (SEO Expert Daily Audit)...");
  let seoReport = { seoHealthScore: null, crawlSummary: {}, ruleIssues: [], aiAudit: null };
  try {
    seoReport = await runAgent6Seo();
  } catch (err) {
    seoReport = {
      agent: "Agent 6 — SEO Expert",
      error: err.message,
      seoHealthScore: null,
      crawlSummary: {},
      ruleIssues: [],
      aiAudit: null,
    };
  }

  // CEO evaluates SEO findings and assigns concrete tasks to dedicated team members
  const devTaskStateBefore = readJsonSafe(DEV_TASKS_PATH, { tasks: [] });
  const existingTitles = new Set((devTaskStateBefore.tasks || []).map((t) => String(t.title || "").toLowerCase()));
  const seoAssignmentsForDev = [];
  const seoAssignmentsForContent = [];
  const seoAssignmentsForFounder = [];

  for (const t of seoReport.aiAudit?.ceoTaskAssignments || []) {
    if (t.assignedTo === "agent_3_developer") {
      if (!existingTitles.has(String(t.title || "").toLowerCase())) {
        const isSafeAutoSeo =
          ["HIGH", "CRITICAL", "MEDIUM"].includes(t.priority) &&
          seoAssignmentsForDev.length < 2 &&
          Array.isArray(t.targetFiles) &&
          t.targetFiles.length > 0 &&
          !t.targetFiles.some((f) => f.includes("admin.tsx") || f.includes(".sql") || f.includes(".."));
        if (isSafeAutoSeo) {
          const newTask = {
            id: t.id || `SEO-${Date.now()}`,
            title: t.title,
            priority: String(t.priority || "medium").toLowerCase(),
            status: dryRun ? "pending_review" : "pending",
            autoApply: true,
            assignedBy: "CEO (from Agent 6 SEO)",
            targetFiles: t.targetFiles,
            description: `${t.whyItMatters || ""}\nImplementation: ${t.description}`,
          };
          devTaskStateBefore.tasks.push(newTask);
          existingTitles.add(t.title.toLowerCase());
          seoAssignmentsForDev.push(newTask);
        }
      }
    } else if (t.assignedTo === "agent_5_creative") {
      seoAssignmentsForContent.push(t);
    } else {
      seoAssignmentsForFounder.push(t);
    }
  }
  if (seoAssignmentsForDev.length > 0 && !dryRun) {
    devTaskStateBefore.updatedAt = new Date().toISOString();
    writeJson(DEV_TASKS_PATH, devTaskStateBefore);
    console.log(`[CEO] Assigned ${seoAssignmentsForDev.length} SEO task(s) to Agent 3 (Developer).`);
  }

  // 4. Developer Agent (Agent 3) — work on CEO-assigned pending tasks
  console.log("[CEO] Dispatching Agent 3 (Developer)...");
  let devReport;
  try {
    devReport = await runAgent3Developer({ dryRun });
  } catch (err) {
    devReport = { agent: "Agent 3 — Developer", error: err.message, tasksProcessed: 0, results: [] };
  }

  // 3. QA & Security Agent (Agent 1) — verify entire website, Admin Panel & Agent 3's code
  console.log("[CEO] Dispatching Agent 1 (QA & Security Tester)...");
  let qaReport;
  try {
    qaReport = await runAgent1QaTester({ skipBuild });
  } catch (err) {
    qaReport = {
      agent: "Agent 1 — QA & Security Tester",
      overallStatus: "ERROR",
      error: err.message,
      securityFindings: [],
      httpResults: [],
    };
  }

  // Reconcile Agent 3 dev tasks awaiting QA based on Agent 1 result
  const devTaskState = readJsonSafe(DEV_TASKS_PATH, { tasks: [] });
  let qaReconciledCount = 0;
  for (const t of devTaskState.tasks || []) {
    if (t.status === "completed_awaiting_qa") {
      t.status = qaReport.overallStatus === "FAIL" ? "qa_failed" : "verified_by_qa";
      t.qaVerifiedAt = new Date().toISOString();
      qaReconciledCount++;
    }
  }
  if (qaReconciledCount > 0) writeJson(DEV_TASKS_PATH, devTaskState);

  // 4. Platform KPIs & CEO Executive Analysis
  console.log("[CEO] Gathering platform KPIs & synthesizing Executive Plan...");
  const metrics = await fetchPlatformMetrics();

  let ceoSummary = "Executive synthesis unavailable (GEMINI_API_KEY not configured).";
  if (env.GEMINI_API_KEY) {
    try {
      ceoSummary = await askGemini(
        `You are Agent 4 (CEO & Manager) of ProjectbyAI (https://www.projectbyai.com).\n` +
          `Analyze today's reports from Agent 1 (QA/Security), Agent 2 (Coordinator), and Agent 3 (Developer), plus platform KPIs, and write crisp executive decisions:\n` +
          `1. Executive Health Verdict (Green/Yellow/Red)\n` +
          `2. Top Priority Actions Executed Today & Blockers (e.g., folders missing thumbnails, security items)\n` +
          `3. Tomorrow's Assignment Plan for Agents 1, 2, and 3.\n\n` +
          `METRICS: ${JSON.stringify(metrics)}\n` +
          `COORDINATOR SUMMARY: ${JSON.stringify(coordinatorReport.summary)}\n` +
          `QA OVERALL STATUS: ${qaReport.overallStatus} | SECURITY COUNT: ${(qaReport.securityFindings || []).length}\n` +
          `DEV TASKS PROCESSED: ${devReport.tasksProcessed}`
      );
    } catch (err) {
      ceoSummary = `Executive AI summary failed: ${err.message}`;
    }
  }

  const ceoMd = [
    `# Agent 4 — CEO Daily Executive Report (${dateStr})`,
    `- **Run Timestamp:** ${getIstTimestamp()}`,
    `- **Execution Mode:** ${dryRun ? "Dry Run" : process.env.GITHUB_ACTIONS ? "Cloud 24/7 Runner (GitHub Actions)" : "Local / Manual Run"}`,
    "",
    "## 1. Platform Metrics (Live Supabase)",
    metrics.ok
      ? [
          `- **Library Projects:** ${metrics.totalLibraryProjects} total (${metrics.publishedProjects} published, ${metrics.pendingApprovals} pending approval)`,
          `- **Registered Students:** ${metrics.registeredStudents}`,
          `- **Contributors:** ${metrics.contributors}`,
          `- **Contact Queries:** ${metrics.contactQueries}`,
        ].join("\n")
      : `- Metrics error: ${metrics.error}`,
    "",
    "## 2. Team Status Overview",
    `| Agent | Role | Status | Key Output |`,
    `|---|---|---|---|`,
    `| **Agent 1** | QA, Security & Code Tester | **${qaReport.overallStatus}** | Build: ${qaReport.buildResult?.ok ? "PASS" : "FAIL/SKIP"} • Security Alerts: ${(qaReport.securityFindings || []).length} • Live Routes: ${(qaReport.httpResults || []).filter((r) => r.ok).length}/${(qaReport.httpResults || []).length} OK |`,
    `| **Agent 5** | Creative Thumbnail & Content | **${creativeReport.error ? "ERROR" : "ACTIVE"}** | Generated Now: ${creativeReport.summary?.generatedNow || 0} • Complete: ${creativeReport.summary?.alreadyComplete || 0} / ${creativeReport.summary?.scanned || 0} |`,
    `| **Agent 2** | Marketplace Coordinator | **${coordinatorReport.error ? "ERROR" : "ACTIVE"}** | Uploaded: ${coordinatorReport.summary?.uploadedNow || 0} • Waiting Thumbnail: ${coordinatorReport.summary?.waitingForThumbnail || 0} • Live: ${coordinatorReport.summary?.alreadyPublished || 0} |`,
    `| **Agent 6** | Daily SEO Expert (Technical/AEO/GEO) | **${seoReport.error ? "ERROR" : "ACTIVE"}** | Health: ${seoReport.seoHealthScore ?? "N/A"}/100 • Pages Crawled: ${seoReport.crawlSummary?.pagesCrawled || 0} • Assigned to Dev: ${seoAssignmentsForDev.length} |`,
    `| **Agent 3** | Full-Stack Developer | **${devReport.error ? "ERROR" : "ACTIVE"}** | Tasks Processed: ${devReport.tasksProcessed || 0} • Pending Queue: ${(devTaskState.tasks || []).filter((t) => t.status === "pending").length} |`,
    "",
    "## 3. Coordinator Action Summary (Agent on work/projects → Project Library @ ₹49)",
    ...(coordinatorReport.results || []).slice(0, 20).map(
      (r) => `- \`${r.folder}\` -> **${r.action}**${r.url ? ` ([View](${r.url}))` : ""}${r.reason ? ` — ${r.reason}` : ""}`
    ),
    "",
    "## 4. Security & QA Highlights (Agent 1)",
    ...((qaReport.securityFindings || []).length === 0
      ? ["- All automated security rules passed cleanly."]
      : (qaReport.securityFindings || []).map((f) => `- **[${f.severity}] ${f.id}:** ${f.title} (\`${f.file}\`)`)),
    "",
    "## 5. SEO Audit & CEO Team Assignments (Agent 6 → Agent 4 → Agent 3 / Agent 5)",
    `- **Measured SEO Health Score:** ${seoReport.seoHealthScore ?? "N/A"}/100 | **Crawled Pages:** ${seoReport.crawlSummary?.pagesCrawled || 0} | **Rule Issues:** ${seoReport.crawlSummary?.ruleIssueCount || 0}`,
    ...seoAssignmentsForDev.map((t) => `- **Assigned to Agent 3 (Developer):** \`${t.id}\` — ${t.title}`),
    ...seoAssignmentsForContent.map((t) => `- **Assigned to Agent 5 (Content):** ${t.title}`),
    ...seoAssignmentsForFounder.map((t) => `- **Off-Page / Manual Founder Task:** ${t.title}`),
    "",
    "## 6. CEO Analysis & Next-Day Execution Plan",
    ceoSummary,
    "",
  ].join("\n");

  const ceoReportPath = path.join(DAILY_REPORTS_DIR, `${dateStr}-ceo-report.md`);
  fs.writeFileSync(ceoReportPath, ceoMd, "utf8");

  // Write GitHub Actions Step Summary when running in CI
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, ceoMd + "\n", "utf8");
  }

  try {
    const supabase = getSupabaseAdmin();
    await archiveReportToSupabase(supabase, `daily/${dateStr}-ceo-report.md`, ceoMd);
  } catch (err) {
    console.warn("Note: Could not archive CEO report:", err.message);
  }

  console.log(`\n[CEO] Daily Report published -> ${path.relative(REPO_ROOT, ceoReportPath)}\n`);
  return { ceoReportPath, qaReport, coordinatorReport, devReport, metrics };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes("--dry-run");
  const skipBuild = process.argv.includes("--skip-build");
  const allowMissingThumbnail = process.argv.includes("--allow-no-thumbnail");
  runAgent4Ceo({ dryRun, skipBuild, allowMissingThumbnail })
    .then((res) => {
      if (res.qaReport?.overallStatus === "FAIL") process.exitCode = 1;
    })
    .catch((err) => {
      console.error("Agent 4 CEO orchestration failed:", err);
      process.exit(1);
    });
}
