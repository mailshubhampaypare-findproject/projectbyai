#!/usr/bin/env node
/**
 * Agent 2 — Coordinator & Marketplace Content Uploader
 * Monitors date-wise project folders in "Agent on work /projects/" (locally or via Supabase agent-inbox cloud sync),
 * packages source code + README + SYNOPSIS (viva doc) into a clean .zip, uploads thumbnail & screenshots,
 * generates marketplace metadata + 10 FAQs via Gemini, and publishes to library_projects at ₹49.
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
  slugify,
  askGemini,
  archiveReportToSupabase,
  formatProjectDetailHtml,
} from "./lib/common.mjs";

const UPLOAD_LOG_PATH = path.join(STATE_DIR, "upload-log.json");

async function fetchText(url) {
  if (!url) return "";
  try {
    const res = await fetch(url);
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

async function fetchCloudInboxIndex(env) {
  const indexUrl = `${env.SUPABASE_URL}/storage/v1/object/public/uploads/agent-inbox/index.json?t=${Date.now()}`;
  const res = await fetch(indexUrl);
  if (!res.ok) {
    throw new Error(`Could not load cloud agent-inbox index.json (HTTP ${res.status}). Run sync-agent-inbox.mjs from Mac first.`);
  }
  return await res.json();
}

async function generateMarketplaceListing(folderItem, docsText) {
  const fallbackSlug = folderItem.baseSlug || slugify(folderItem.folderName);
  const prompt = `
You are Agent 2 (Coordinator & Product Manager) for ProjectbyAI (https://www.projectbyai.com), an academic & resume project marketplace for students across all streams.
Read the following project documentation (README, SYNOPSIS/viva doc, and research/listing notes) for folder "${folderItem.folderName}" and generate the exact JSON payload required by the Admin Panel Project Library form.

STRICT RULES:
1. "slug": lowercase kebab-case URL slug (suggested: "${fallbackSlug}").
2. "title": clear, appealing academic + resume project title (max 85 chars).
3. "description": Short Card Summary (1-2 crisp sentences, max 170 chars) highlighting what the project does and its stack.
4. "long_description": Clean HTML ONLY (using <h3>, <p>, <ul>, <li>, <strong>; NO markdown # or ** syntax, NO <script>). Cover:
   - What Problem It Solves & Overview
   - Core Features & Live Dashboard Capabilities
   - What Is Included Inside the Download ZIP (Full Source Code, README Setup Guide, Academic SYNOPSIS / Viva Report, Automated Tests)
   - Tech Stack & Quick Start (3 steps)
5. "category": Choose 1 clean category such as "AI / NLP", "Machine Learning", "Web Development", "FinTech", "HealthTech", "IoT & Embedded", "Civil Engineering", "Mechanical Engineering", or "Full-Stack Python".
6. "tech": Array of 4 to 7 concise tech stack strings (e.g. ["Python 3.10", "Flask", "SQLite", "Chart.js", "Pytest"]).
7. "faqs": Array of EXACTLY 10 helpful FAQ objects: [{"question": "...", "answer": "..."}].
   Include FAQs covering:
   - What is included in this ₹49 download ZIP (code, README, SYNOPSIS, viva Q&A)?
   - Can I submit this for my college project AND add it to my resume for job interviews?
   - How easy is local setup / does it need paid API keys?
   - Tech stack & database architecture details
   - Key viva questions examiners ask about this project
   - Customization & deployment (Vercel/Render/localhost)
   - 3-4 project-specific technical & feature FAQs derived from README/SYNOPSIS.

Return ONLY valid JSON matching:
{
  "slug": "string",
  "title": "string",
  "description": "string",
  "long_description": "string (HTML)",
  "category": "string",
  "tech": ["string"],
  "faqs": [{"question": "string", "answer": "string"}]
}

--- PROJECT DOCS ---
${docsText.slice(0, 20000)}
`;

  const result = await askGemini(prompt, { expectJson: true, temperature: 0.2 });
  if (!Array.isArray(result.faqs) || result.faqs.length < 10) {
    const existing = Array.isArray(result.faqs) ? result.faqs : [];
    while (existing.length < 10) {
      existing.push({
        question: `How does ${result.title || fallbackSlug} help during college viva & job interviews?`,
        answer:
          "The package includes commented source code, a formatted academic synopsis, setup README, and viva defense Q&A so you can confidently explain system architecture, database flow, and key design choices.",
      });
    }
    result.faqs = existing.slice(0, 10);
  } else {
    result.faqs = result.faqs.slice(0, 10);
  }

  return {
    slug: slugify(result.slug || fallbackSlug) || fallbackSlug,
    title: String(result.title || fallbackSlug).trim(),
    description: String(result.description || "").trim(),
    long_description: String(result.long_description || "").trim(),
    category: String(result.category || "Web Development").trim(),
    tech: Array.isArray(result.tech) ? result.tech.slice(0, 8) : [],
    faqs: result.faqs.map((f) => ({
      question: String(f.question || "").trim(),
      answer: String(f.answer || "").trim(),
    })),
  };
}

export async function runAgent2Coordinator({ allowMissingThumbnail = false, dryRun = false } = {}) {
  const env = loadEnv();
  const supabase = getSupabaseAdmin();
  const dateStr = getIstDateStr();
  ensureDir(REPORTS_DIR);
  ensureDir(STATE_DIR);

  console.log("[Agent 2 - Coordinator] Checking available project folders & existing catalog...");

  // 1. If running on Mac where local folder exists, sync to cloud inbox first!
  let inboxIndex = null;
  if (fs.existsSync(env.LOCAL_PROJECTS_DIR)) {
    try {
      const { syncAgentInbox } = await import("../scripts/sync-agent-inbox.mjs");
      inboxIndex = await syncAgentInbox({ verbose: true });
    } catch (err) {
      console.warn("[Agent 2 - Coordinator] Local sync warning:", err.message);
    }
  }
  if (!inboxIndex) {
    inboxIndex = await fetchCloudInboxIndex(env);
  }

  // 2. Fetch existing projects from library_projects
  const { data: existingRows, error: exErr } = await supabase
    .from("library_projects")
    .select("*");
  if (exErr) throw new Error(`Failed to fetch library_projects: ${exErr.message}`);

  const sampleColumns = new Set(Object.keys((existingRows || [])[0] || {}));
  const supportsApprovalColumns = sampleColumns.has("status") && sampleColumns.has("is_approved");

  const existingBySlug = new Map();
  for (const row of existingRows || []) {
    existingBySlug.set(String(row.slug || "").toLowerCase(), row);
  }

  const uploadLog = readJsonSafe(UPLOAD_LOG_PATH, { projects: {} });
  const results = [];

  for (const item of inboxIndex.projects || []) {
    const slug = slugify(item.baseSlug || item.folderName);
    const existing = existingBySlug.get(slug);

    if (existing) {
      let agent5Meta = null;
      if (item.docUrls?.productListingJson) {
        try {
          const rawJson = await fetchText(item.docUrls.productListingJson);
          if (rawJson) {
            const parsed = JSON.parse(rawJson);
            if (parsed?.title && parsed?.short_card_summary && parsed?.detailed_description_html) {
              agent5Meta = parsed;
            }
          }
        } catch {
          // ignore
        }
      }

      const desiredThumb = item.thumbnailUrl
        ? `${item.thumbnailUrl}||${(agent5Meta?.title || existing.title || slug).replace(/\|/g, "")} Thumbnail`
        : existing.thumbnail;

      const formattedHtml = formatProjectDetailHtml(agent5Meta.detailed_description_html);
      const formattedSummary = formatProjectDetailHtml(agent5Meta.short_card_summary).replace(/<\/?[^>]+>/g, "").trim();

      const needsUpgrade =
        Boolean(agent5Meta && item.thumbnailUrl) &&
        (existing.thumbnail !== desiredThumb ||
          /[—–]/.test(`${existing.title} ${existing.description} ${existing.long_description}`) ||
          existing.thumbnail.includes("/media/thumbnail.") ||
          existing.title !== String(agent5Meta.title).trim() ||
          existing.long_description !== formattedHtml);

      if (needsUpgrade && !dryRun) {
        const updatePayload = {
          title: String(agent5Meta.title).trim(),
          description: formattedSummary,
          long_description: formattedHtml,
          category: String(agent5Meta.category || existing.category).trim(),
          tech: Array.isArray(agent5Meta.tech) ? agent5Meta.tech.slice(0, 8) : existing.tech,
          thumbnail: desiredThumb,
          screenshots: item.screenshotUrls?.length
            ? item.screenshotUrls.map((u, idx) => `${u}||${String(agent5Meta.title).trim()} Screenshot ${idx + 1}`)
            : existing.screenshots,
          zip_url: item.zipUrl || existing.zip_url,
          faqs: Array.isArray(agent5Meta.faqs) ? agent5Meta.faqs.slice(0, 10) : existing.faqs,
        };
        const { error: updErr } = await supabase
          .from("library_projects")
          .update(updatePayload)
          .eq("id", existing.id);
        if (updErr) {
          results.push({ folder: item.folderName, slug, action: "UPDATE_ERROR", reason: updErr.message });
        } else {
          results.push({
            folder: item.folderName,
            slug,
            title: updatePayload.title,
            url: `${env.SITE_URL}/projects/${slug}`,
            action: "UPDATED_CONTENT_AND_MEDIA",
          });
        }
      } else {
        results.push({ folder: item.folderName, slug, action: "ALREADY_PUBLISHED" });
      }
      continue;
    }

    if (!item.hasCodeZip || !item.zipUrl) {
      results.push({
        folder: item.folderName,
        slug,
        action: "SKIPPED_NO_ZIP",
        reason: "Missing app/ source code or ZIP archive.",
      });
      continue;
    }

    if (!item.hasThumbnail && !allowMissingThumbnail) {
      results.push({
        folder: item.folderName,
        slug,
        action: "WAITING_FOR_THUMBNAIL",
        reason: "Code ZIP + README + SYNOPSIS synced to cloud inbox; waiting for thumbnail/screenshots in folder.",
      });
      continue;
    }

    console.log(`[Agent 2 - Coordinator] Preparing upload for "${item.folderName}" -> /projects/${slug} ...`);

    // Load Agent 5 creative product-listing.json if available, else generate from docs
    let metadata = null;
    if (item.docUrls?.productListingJson) {
      try {
        const rawJson = await fetchText(item.docUrls.productListingJson);
        if (rawJson) {
          const parsed = JSON.parse(rawJson);
          if (parsed?.title && parsed?.short_card_summary && parsed?.detailed_description_html) {
            metadata = {
              slug: slugify(parsed.slug || slug) || slug,
              title: String(parsed.title).trim(),
              description: String(parsed.short_card_summary).trim(),
              long_description: String(parsed.detailed_description_html).trim(),
              category: String(parsed.category || "Web Development").trim(),
              tech: Array.isArray(parsed.tech) ? parsed.tech.slice(0, 8) : [],
              faqs: Array.isArray(parsed.faqs) ? parsed.faqs.slice(0, 10) : [],
            };
            console.log(`[Agent 2 - Coordinator] Using Agent 5 content & FAQs from product-listing.json for ${item.folderName}`);
          }
        }
      } catch (err) {
        console.warn(`[Agent 2 - Coordinator] Could not parse product-listing.json: ${err.message}`);
      }
    }

    if (!metadata) {
      const [readmeTxt, synopsisTxt, listingTxt, researchTxt] = await Promise.all([
        fetchText(item.docUrls?.readme),
        fetchText(item.docUrls?.synopsis || item.docUrls?.viva),
        fetchText(item.docUrls?.productListing),
        fetchText(item.docUrls?.researchReport),
      ]);

      const combinedDocs = [
        listingTxt ? `=== PRODUCT LISTING ===\n${listingTxt}` : "",
        readmeTxt ? `=== README ===\n${readmeTxt}` : "",
        synopsisTxt ? `=== SYNOPSIS & VIVA ===\n${synopsisTxt}` : "",
        researchTxt ? `=== RESEARCH REPORT ===\n${researchTxt.slice(0, 5000)}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      metadata = await generateMarketplaceListing(item, combinedDocs);
    }

    const payload = {
      slug: metadata.slug,
      title: metadata.title,
      description: formatProjectDetailHtml(metadata.description).replace(/<\/?[^>]+>/g, "").trim(),
      long_description: formatProjectDetailHtml(metadata.long_description),
      price: 49, // ₹49 fixed price per founder directive
      category: metadata.category,
      thumbnail:
        item.thumbnailUrl
          ? `${item.thumbnailUrl}||${metadata.title.replace(/\|/g, "")} Thumbnail`
          : "https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?auto=format&fit=crop&w=1200&q=80",
      screenshots: item.screenshotUrls?.length
        ? item.screenshotUrls.map((u, idx) => `${u}||${metadata.title.replace(/\|/g, "")} Screenshot ${idx + 1}`)
        : item.thumbnailUrl
        ? [`${item.thumbnailUrl}||${metadata.title.replace(/\|/g, "")} Preview`]
        : [],
      youtube_id: "",
      tech: metadata.tech,
      zip_url: item.zipUrl,
      faqs: metadata.faqs,
      ...(supportsApprovalColumns ? { status: "published", is_approved: true } : {}),
    };

    if (dryRun) {
      results.push({
        folder: item.folderName,
        slug: payload.slug,
        title: payload.title,
        price: payload.price,
        faqCount: payload.faqs.length,
        action: "DRY_RUN_READY",
      });
      continue;
    }

    const { error: insErr } = await supabase.from("library_projects").insert([payload]);
    if (insErr) {
      results.push({
        folder: item.folderName,
        slug: payload.slug,
        action: "UPLOAD_ERROR",
        reason: insErr.message,
      });
      continue;
    }

    uploadLog.projects[item.folderName] = {
      slug: payload.slug,
      title: payload.title,
      price: 49,
      uploadedAt: new Date().toISOString(),
      zipUrl: payload.zip_url,
      thumbnailUrl: payload.thumbnail,
      faqCount: payload.faqs.length,
    };

    results.push({
      folder: item.folderName,
      slug: payload.slug,
      title: payload.title,
      price: 49,
      faqCount: payload.faqs.length,
      url: `${env.SITE_URL}/projects/${payload.slug}`,
      action: "UPLOADED",
    });
  }

  writeJson(UPLOAD_LOG_PATH, uploadLog);

  const uploaded = results.filter((r) => r.action === "UPLOADED");
  const waitingThumb = results.filter((r) => r.action === "WAITING_FOR_THUMBNAIL");
  const already = results.filter((r) => r.action === "ALREADY_PUBLISHED");
  const errors = results.filter((r) => r.action === "UPLOAD_ERROR");

  const report = {
    agent: "Agent 2 — Coordinator & Marketplace Uploader",
    date: dateStr,
    generatedAt: getIstTimestamp(),
    summary: {
      totalInboxFolders: (inboxIndex.projects || []).length,
      uploadedNow: uploaded.length,
      alreadyPublished: already.length,
      waitingForThumbnail: waitingThumb.length,
      errors: errors.length,
    },
    results,
  };

  const mdLines = [
    `# Agent 2 — Coordinator & Marketplace Upload Report (${dateStr})`,
    `- **Generated At:** ${report.generatedAt}`,
    `- **Price Policy:** ₹49 per project`,
    `- **Total Date-Wise Folders Checked:** ${report.summary.totalInboxFolders}`,
    `- **Uploaded Today:** ${report.summary.uploadedNow}`,
    `- **Already Live:** ${report.summary.alreadyPublished}`,
    `- **Waiting for Thumbnail Image:** ${report.summary.waitingForThumbnail}`,
    `- **Errors:** ${report.summary.errors}`,
    "",
    "## Folder Status Details",
    ...results.map(
      (r) =>
        `- **${r.folder}** (\`${r.slug}\`) -> **${r.action}**${r.url ? ` ([Live Page](${r.url}))` : ""}${r.reason ? ` — ${r.reason}` : ""}`
    ),
    "",
  ];

  const mdContent = mdLines.join("\n");
  writeJson(path.join(REPORTS_DIR, `${dateStr}-coordinator-report.json`), report);
  fs.writeFileSync(path.join(REPORTS_DIR, `${dateStr}-coordinator-report.md`), mdContent, "utf8");

  await archiveReportToSupabase(supabase, `coordinator/${dateStr}-coordinator-report.md`, mdContent);
  console.log(
    `[Agent 2 - Coordinator] Done. Uploaded: ${uploaded.length}, Waiting thumbnail: ${waitingThumb.length}, Already live: ${already.length}`
  );
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const allowMissingThumbnail = process.argv.includes("--allow-no-thumbnail");
  const dryRun = process.argv.includes("--dry-run");
  runAgent2Coordinator({ allowMissingThumbnail, dryRun })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Agent 2 Coordinator failed:", err);
      process.exit(1);
    });
}
