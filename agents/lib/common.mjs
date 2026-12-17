import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
export const AGENTS_DIR = path.join(REPO_ROOT, "agents");
export const REPORTS_DIR = path.join(AGENTS_DIR, "reports");
export const DAILY_REPORTS_DIR = path.join(REPORTS_DIR, "daily");
export const STATE_DIR = path.join(AGENTS_DIR, "state");

export const DEFAULT_LOCAL_PROJECTS_DIR = "/Users/shubhampaypare/Agent on work /projects";
export const INBOX_PREFIX = "agent-inbox/projects";
export const REPORTS_STORAGE_PREFIX = "agent-reports";

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function loadEnv() {
  const envPath = path.join(REPO_ROOT, ".env");
  const parsed = {};
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      parsed[key] = val;
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
  return {
    SUPABASE_URL: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || parsed.SUPABASE_URL || "",
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || parsed.SUPABASE_SERVICE_ROLE_KEY || "",
    SUPABASE_PUBLISHABLE_KEY:
      process.env.SUPABASE_PUBLISHABLE_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      parsed.SUPABASE_PUBLISHABLE_KEY ||
      "",
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || parsed.GEMINI_API_KEY || "",
    SITE_URL: process.env.SITE_URL || "https://www.projectbyai.com",
    LOCAL_PROJECTS_DIR: process.env.AGENT_PROJECTS_DIR || DEFAULT_LOCAL_PROJECTS_DIR,
  };
}

export function getSupabaseAdmin() {
  const env = loadEnv();
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.");
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  });
}

export function getIstDateStr(date = new Date()) {
  const ist = new Date(date.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const y = ist.getFullYear();
  const m = String(ist.getMonth() + 1).padStart(2, "0");
  const d = String(ist.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getIstTimestamp(date = new Date()) {
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: true }) + " IST";
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
}

export function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

export function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/^\d{4}-\d{2}-\d{2}-/, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".zip": "application/zip",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * Create a clean distributable ZIP archive for a date-wise project folder.
 * Bundles app/, README.md, SYNOPSIS.md, and any viva/doc files while skipping cache/venv/node_modules.
 */
export function createProjectZip(projectFolderPath, outputZipPath) {
  ensureDir(path.dirname(outputZipPath));
  const pyScript = `
import os, sys, zipfile

src_dir = sys.argv[1]
out_zip = sys.argv[2]
exclude_dirs = {'.git', 'node_modules', '__pycache__', '.venv', 'venv', '.next', '.output', '.tanstack', 'dist', 'build', '.pytest_cache'}
exclude_files = {'.DS_Store', 'Thumbs.db', 'product-listing.json', 'product-listing-final.md', 'thumbnail.png'}

with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in exclude_dirs]
        for f in files:
            if (
                f in exclude_files
                or f.endswith('.zip')
                or f.endswith('.pyc')
                or f.endswith('-thumbnail.png')
                or f.endswith('-thumbnail.webp')
                or (f.startswith('screenshot-') and f.endswith('.png'))
            ):
                continue
            full_path = os.path.join(root, f)
            rel_path = os.path.relpath(full_path, src_dir)
            zf.write(full_path, rel_path)
print("ZIP_CREATED:" + out_zip)
`;
  execFileSync("python3", ["-c", pyScript, projectFolderPath, outputZipPath], {
    stdio: "pipe",
  });
  return outputZipPath;
}

export async function uploadBufferToSupabase(supabase, storagePath, buffer, contentType) {
  const { error } = await supabase.storage
    .from("uploads")
    .upload(storagePath, buffer, {
      contentType,
      cacheControl: "3600",
      upsert: true,
    });
  if (error) throw new Error(`Storage upload failed (${storagePath}): ${error.message}`);
  const { data } = supabase.storage.from("uploads").getPublicUrl(storagePath);
  return data.publicUrl;
}

export async function askGemini(prompt, { expectJson = false, model = "gemini-3-flash-preview", temperature = 0.2 } = {}) {
  const env = loadEnv();
  if (!env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const models = [model, "gemini-2.5-flash", "gemini-3.5-flash-lite", "gemini-flash-latest"].filter(
    (v, i, a) => a.indexOf(v) === i
  );
  const body = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature,
      ...(expectJson ? { responseMimeType: "application/json" } : {}),
    },
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const activeModel = models[(attempt - 1) % models.length];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:generateContent?key=${env.GEMINI_API_KEY}`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      if (!text) throw new Error("Empty response from Gemini.");
      if (expectJson) {
        const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        return JSON.parse(cleaned);
      }
      return text;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  throw lastErr;
}

export function runCommandSafe(cmd, cwd = REPO_ROOT) {
  try {
    const out = execSync(cmd, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
    return { ok: true, code: 0, stdout: out, stderr: "" };
  } catch (err) {
    return {
      ok: false,
      code: err.status ?? 1,
      stdout: String(err.stdout || ""),
      stderr: String(err.stderr || err.message || ""),
    };
  }
}

export async function archiveReportToSupabase(supabase, storageSubPath, content, contentType = "text/markdown; charset=utf-8") {
  try {
    const url = await uploadBufferToSupabase(
      supabase,
      `${REPORTS_STORAGE_PREFIX}/${storageSubPath}`,
      Buffer.from(content, "utf8"),
      contentType
    );
    return url;
  } catch (err) {
    console.warn(`Could not archive report ${storageSubPath}:`, err.message);
    return null;
  }
}

/**
 * Normalizes project detail HTML before publishing to library_projects:
 * - Fixes missing spaces after sentence-ending periods (while preserving filenames, decimals, URLs)
 * - Breaks dense multi-sentence <p> blocks (> 2 sentences) into separate spaced paragraphs
 * - Cleans redundant spacing and converts bold-only section lines into structured <h3> headings
 */
export function formatProjectDetailHtml(rawHtml) {
  let html = String(rawHtml || "").trim();
  if (!html) return "";

  // Preserve URLs/emails/filenames while fixing missing space after sentence-ending punctuation
  // Matches: lowercase word (len>=2) + .!? + Uppercase word (len>=2), excluding known extensions & Node.js/Chart.js/Next.js
  html = html.replace(
    /([a-z]{2,})([.!?])([A-Z][a-zA-Z]{1,})/g,
    (full, before, punct, after) => {
      const lowerBefore = before.toLowerCase();
      if (["e", "i"].includes(lowerBefore) || ["Node", "React", "Next", "Vue", "Chart", "Express"].includes(after)) {
        return full;
      }
      return `${before}${punct} ${after}`;
    }
  );

  // Convert standalone <p><strong>Heading</strong></p> into <h3>Heading</h3> for consistent highlighted headings
  html = html.replace(/<p>\s*(?:<strong>|<b>)([^<]{3,75})(?:<\/strong>|<\/b>)\s*:?\s*<\/p>/gi, "<h3>$1</h3>");

  // Break long paragraphs (> 2 sentences) into smaller 2-sentence paragraphs for clear visual spacing
  html = html.replace(/<p([^>]*)>([\s\S]*?)<\/p>/gi, (full, attrs, inner) => {
    const trimmed = inner.trim();
    if (!trimmed || trimmed.includes("<ul") || trimmed.includes("<ol")) return full;
    // Split cleanly at sentence boundaries followed by space and uppercase letter (avoid splitting numbers/code tags)
    const sentences = trimmed.split(/(?<=[.!?])\s+(?=[A-Z<])/g).filter(Boolean);
    if (sentences.length <= 2) return `<p${attrs}>${trimmed}</p>`;
    const chunks = [];
    for (let i = 0; i < sentences.length; i += 2) {
      chunks.push(`<p${attrs}>${sentences.slice(i, i + 2).join(" ")}</p>`);
    }
    return chunks.join("\n");
  });

  // Clean excessive spaces between tags for deterministic HTML layout
  html = html.replace(/<\/h3>\s*<p/gi, "</h3>\n<p").replace(/<\/p>\s*<h3/gi, "</p>\n<h3").replace(/<\/ul>\s*<h3/gi, "</ul>\n<h3");
  return html.trim();
}
