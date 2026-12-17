#!/usr/bin/env node
/**
 * Agent 3 — Full-Stack Developer Agent (Frontend & Backend)
 * Executes development tasks assigned by Agent 4 (CEO Agent) in agents/state/dev-tasks.json,
 * validates via npm run build, rolls back automatically if a build breaks,
 * and submits work back to the CEO Agent for Agent 1 QA verification.
 */
import fs from "node:fs";
import path from "node:path";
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
  runCommandSafe,
  askGemini,
  archiveReportToSupabase,
} from "./lib/common.mjs";

const DEV_TASKS_PATH = path.join(STATE_DIR, "dev-tasks.json");

export async function runAgent3Developer({ maxTasks = 2, dryRun = false } = {}) {
  const env = loadEnv();
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);
  ensureDir(STATE_DIR);

  const taskState = readJsonSafe(DEV_TASKS_PATH, { tasks: [] });
  const pending = (taskState.tasks || []).filter((t) => t.status === "pending").slice(0, maxTasks);

  console.log(`[Agent 3 - Developer] Found ${pending.length} pending CEO-assigned dev task(s).`);

  const completedReports = [];

  for (const task of pending) {
    console.log(`[Agent 3 - Developer] Working on task [${task.id}]: ${task.title}`);
    if (dryRun) {
      completedReports.push({ id: task.id, title: task.title, status: "DRY_RUN_SKIPPED" });
      continue;
    }

    if (!env.GEMINI_API_KEY) {
      task.status = "blocked";
      task.notes = "GEMINI_API_KEY missing for autonomous code generation.";
      completedReports.push({ id: task.id, title: task.title, status: "BLOCKED", reason: task.notes });
      continue;
    }

    const fileSnapshots = {};
    const targetContexts = [];
    for (const relPath of task.targetFiles || []) {
      const absPath = path.join(REPO_ROOT, relPath);
      if (fs.existsSync(absPath)) {
        const content = fs.readFileSync(absPath, "utf8");
        fileSnapshots[absPath] = content;
        targetContexts.push(`FILE: ${relPath}\n\`\`\`\n${content.slice(0, 45000)}\n\`\`\``);
      } else {
        fileSnapshots[absPath] = null;
        targetContexts.push(`FILE: ${relPath} (does not exist yet — create if needed)`);
      }
    }

    try {
      const prompt = `
You are Agent 3 (Senior Full-Stack Developer Agent) working on projectbyai (TanStack Start + React + Vite + Tailwind + Supabase).
Execute the following task assigned by the CEO Agent:

TASK ID: ${task.id}
TITLE: ${task.title}
INSTRUCTIONS:
${task.description}

TARGET FILES:
${targetContexts.join("\n\n")}

CRITICAL RULES:
- Make minimal, surgical, bug-free changes.
- Only return exact string replacements where "target" matches an exact substring currently in the file (preserving whitespace), OR action "create" for a brand-new file.
- Never remove existing unrelated code or comments.
- Never introduce unimported components/icons.
- FACTUAL ACCURACY: For ProjectbyAI (Eduprojects Solution, https://www.projectbyai.com), use ONLY real verified platform facts (Academic project marketplace starting at ₹49 with source code, SYNOPSIS & viva Q&A; 70% contributor royalty; real routes /, /projects, /contributor, /blog, /contact, /privacy, /terms-and-condition, /refund; contact email contact@projectbyai.com). NEVER invent fake URLs like /docs or /app.

Return ONLY valid JSON:
{
  "summary": "1-2 sentence explanation of changes implemented",
  "edits": [
    {
      "path": "relative/path/from/repo/root",
      "action": "replace" | "create",
      "target": "exact substring to replace (required when action=replace)",
      "replacement": "new code"
    }
  ]
}
`;

      const plan = await askGemini(prompt, { expectJson: true, temperature: 0.1 });
      const touchedFiles = [];

      for (const edit of plan.edits || []) {
        const absPath = path.join(REPO_ROOT, edit.path);
        if (!absPath.startsWith(REPO_ROOT)) {
          throw new Error(`Unsafe path outside repo: ${edit.path}`);
        }
        if (edit.action === "create") {
          ensureDir(path.dirname(absPath));
          fs.writeFileSync(absPath, edit.replacement, "utf8");
          touchedFiles.push(edit.path);
        } else if (edit.action === "replace") {
          const current = fs.readFileSync(absPath, "utf8");
          if (!edit.target || !current.includes(edit.target)) {
            throw new Error(`Target snippet not found in ${edit.path}`);
          }
          const updated = current.replace(edit.target, edit.replacement);
          fs.writeFileSync(absPath, updated, "utf8");
          touchedFiles.push(edit.path);
        }
      }

      if (touchedFiles.length === 0) {
        task.status = "blocked";
        task.notes = "No edits produced by developer plan.";
        completedReports.push({ id: task.id, title: task.title, status: "NO_OP", reason: task.notes });
        continue;
      }

      // Verify build immediately before accepting edits
      const buildCheck = runCommandSafe("npm run build");
      if (!buildCheck.ok) {
        // Rollback cleanly so main never breaks
        for (const [absPath, orig] of Object.entries(fileSnapshots)) {
          if (orig === null) {
            if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
          } else {
            fs.writeFileSync(absPath, orig, "utf8");
          }
        }
        task.status = "failed";
        task.notes = `Build failed after edit, rolled back cleanly: ${buildCheck.stderr.slice(-500)}`;
        completedReports.push({ id: task.id, title: task.title, status: "ROLLED_BACK", reason: task.notes });
      } else {
        task.status = "completed_awaiting_qa";
        task.completedAt = new Date().toISOString();
        task.touchedFiles = touchedFiles;
        task.notes = plan.summary;
        completedReports.push({
          id: task.id,
          title: task.title,
          status: "COMPLETED_AWAITING_QA",
          touchedFiles,
          summary: plan.summary,
        });
      }
    } catch (err) {
      // Rollback any partial file writes
      for (const [absPath, orig] of Object.entries(fileSnapshots)) {
        if (orig === null) {
          if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
        } else {
          fs.writeFileSync(absPath, orig, "utf8");
        }
      }
      task.status = "failed";
      task.notes = err.message;
      completedReports.push({ id: task.id, title: task.title, status: "FAILED", reason: err.message });
    }
  }

  writeJson(DEV_TASKS_PATH, taskState);

  const report = {
    agent: "Agent 3 — Developer Agent",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    tasksProcessed: completedReports.length,
    remainingPending: (taskState.tasks || []).filter((t) => t.status === "pending").length,
    results: completedReports,
  };

  const mdLines = [
    `# Agent 3 — Developer Daily Execution Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Tasks Processed:** ${report.tasksProcessed}`,
    `- **Remaining Pending Tasks:** ${report.remainingPending}`,
    "",
    "## Task Breakdown",
    ...(completedReports.length === 0
      ? ["- No pending development tasks were assigned for this run."]
      : completedReports.map(
          (r) =>
            `- **[${r.id}] ${r.title}** -> **${r.status}**${r.touchedFiles ? ` (Files: \`${r.touchedFiles.join(", ")}\`)` : ""}${r.summary ? `\n  *Summary:* ${r.summary}` : ""}${r.reason ? `\n  *Notes:* ${r.reason}` : ""}`
        )),
    "",
  ];

  const mdContent = mdLines.join("\n");
  writeJson(path.join(REPORTS_DIR, `${dateStr}-dev-report.json`), report);
  fs.writeFileSync(path.join(REPORTS_DIR, `${dateStr}-dev-report.md`), mdContent, "utf8");

  try {
    const supabase = getSupabaseAdmin();
    await archiveReportToSupabase(supabase, `dev/${dateStr}-dev-report.md`, mdContent);
  } catch (err) {
    console.warn("Note: Could not archive dev report:", err.message);
  }

  console.log(`[Agent 3 - Developer] Finished. Processed ${completedReports.length} task(s).`);
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dryRun = process.argv.includes("--dry-run");
  runAgent3Developer({ dryRun })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Agent 3 Developer failed:", err);
      process.exit(1);
    });
}
