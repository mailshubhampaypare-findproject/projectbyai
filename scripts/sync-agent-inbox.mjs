#!/usr/bin/env node
/**
 * Syncs local date-wise project folders from:
 *   /Users/shubhampaypare/Agent on work /projects/<YYYY-MM-DD-slug>/
 * into Supabase Storage (uploads/agent-inbox/projects/<folder>/)
 * so Cloud Agents (GitHub Actions) can process & upload them to projectbyai.com
 * even while the MacBook is asleep or powered off.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  REPO_ROOT,
  INBOX_PREFIX,
  ensureDir,
  loadEnv,
  getSupabaseAdmin,
  readJsonSafe,
  writeJson,
  sha256File,
  slugify,
  getMimeType,
  createProjectZip,
  uploadBufferToSupabase,
} from "../agents/lib/common.mjs";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const CACHE_PATH = path.join(REPO_ROOT, "agents/state/.inbox-sync-cache.json");

function collectProjectAssets(folderPath, folderName) {
  const entries = fs.readdirSync(folderPath, { withFileTypes: true });
  const docs = {};
  const images = [];
  const existingZips = [];
  let hasAppDir = false;

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(folderPath, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === "app" || entry.name === "src") hasAppDir = true;
      if (["screenshots", "images", "media", "assets"].includes(entry.name.toLowerCase())) {
        for (const sub of fs.readdirSync(fullPath, { withFileTypes: true })) {
          if (sub.isFile() && IMAGE_EXTS.has(path.extname(sub.name).toLowerCase())) {
            images.push({ name: `${entry.name}/${sub.name}`, fileName: sub.name, path: path.join(fullPath, sub.name) });
          }
        }
      }
      continue;
    }

    const lower = entry.name.toLowerCase();
    const ext = path.extname(lower);
    if (IMAGE_EXTS.has(ext)) {
      images.push({ name: entry.name, fileName: entry.name, path: fullPath });
    } else if (ext === ".zip") {
      existingZips.push({ name: entry.name, path: fullPath });
    } else if (lower === "product-listing.json") {
      docs.productListingJson = fullPath;
    } else if ([".md", ".txt", ".pdf", ".docx"].includes(ext)) {
      if (lower.includes("readme")) docs.readme = fullPath;
      else if (lower.includes("synopsis") || lower.includes("viva") || lower.includes("report")) {
        if (lower.includes("qa-report")) docs.qaReport = fullPath;
        else if (lower.includes("research-report")) docs.researchReport = fullPath;
        else if (lower.includes("synopsis")) docs.synopsis = fullPath;
        else if (lower.includes("viva")) docs.viva = fullPath;
      } else if (lower.includes("product-listing")) {
        docs.productListing = fullPath;
      }
    }
  }

  // Classify thumbnail vs screenshots (supports thumbnail.* or descriptive <slug>-thumbnail.*)
  let thumbnail =
    images.find((img) => /^(thumbnail|thumb|cover)\b|-thumbnail\b/i.test(path.parse(img.fileName).name)) || null;
  let screenshots = images.filter((img) => img !== thumbnail);
  // If user dropped 1+ images in folder and none explicitly named thumbnail.*, use first as thumbnail and all/others as screenshots
  if (!thumbnail && images.length > 0) {
    thumbnail = images[0];
    screenshots = images.length > 1 ? images.slice(1) : [images[0]];
  } else if (thumbnail && screenshots.length === 0) {
    screenshots = [thumbnail];
  }

  // Parse date prefix if folder is YYYY-MM-DD-slug
  const dateMatch = folderName.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
  const projectDate = dateMatch ? dateMatch[1] : null;
  const baseSlug = slugify(folderName);

  return {
    folderName,
    projectDate,
    baseSlug,
    hasAppDir,
    docs,
    thumbnail,
    screenshots,
    existingZips,
  };
}

export async function syncAgentInbox({ force = false, verbose = true } = {}) {
  const env = loadEnv();
  const projectsDir = env.LOCAL_PROJECTS_DIR;

  if (!fs.existsSync(projectsDir)) {
    throw new Error(`Local Agent projects directory not found: ${projectsDir}`);
  }

  const supabase = getSupabaseAdmin();
  const cache = force ? {} : readJsonSafe(CACHE_PATH, {});
  const newCache = { ...cache };

  const folderEntries = fs
    .readdirSync(projectsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  const indexList = [];
  const tmpDir = path.join(os.tmpdir(), "projectbyai-inbox-zips");
  ensureDir(tmpDir);

  for (const dir of folderEntries) {
    const folderPath = path.join(projectsDir, dir.name);
    const info = collectProjectAssets(folderPath, dir.name);
    const remoteBase = `${INBOX_PREFIX}/${dir.name}`;

    // 1. Prepare clean customer ZIP containing ONLY project source (app/ or src/) + README.md + SYNOPSIS.md
    //    (excludes qa-report.md and research-report.md; those are synced separately under docs/ for internal agents)
    let zipUrl = null;
    let zipHash = null;
    const expectedZipName = `${info.baseSlug}.zip`;
    let localZipPath = null;

    if (info.hasAppDir) {
      localZipPath = path.join(tmpDir, expectedZipName);
      createProjectZip(folderPath, localZipPath);
    } else if (info.existingZips.length > 0) {
      localZipPath = info.existingZips[0].path;
    }

    if (localZipPath && fs.existsSync(localZipPath)) {
      zipHash = sha256File(localZipPath);
      const cacheKey = `${dir.name}/zip`;
      if (cache[cacheKey]?.hash === zipHash && cache[cacheKey]?.url) {
        zipUrl = cache[cacheKey].url;
      } else {
        const zipBuf = fs.readFileSync(localZipPath);
        zipUrl = await uploadBufferToSupabase(
          supabase,
          `${remoteBase}/${expectedZipName}`,
          zipBuf,
          "application/zip"
        );
        newCache[cacheKey] = { hash: zipHash, url: zipUrl };
        if (verbose) console.log(`[Sync] Uploaded ZIP: ${dir.name}/${expectedZipName}`);
      }
    }

    // 2. Sync docs (README, SYNOPSIS, viva, researchReport, productListing)
    const docUrls = {};
    for (const [docKey, docPath] of Object.entries(info.docs)) {
      if (!docPath || !fs.existsSync(docPath)) continue;
      const hash = sha256File(docPath);
      const cacheKey = `${dir.name}/doc/${docKey}`;
      const fileName = path.basename(docPath);
      if (cache[cacheKey]?.hash === hash && cache[cacheKey]?.url) {
        docUrls[docKey] = cache[cacheKey].url;
      } else {
        const url = await uploadBufferToSupabase(
          supabase,
          `${remoteBase}/docs/${fileName}`,
          fs.readFileSync(docPath),
          getMimeType(docPath)
        );
        newCache[cacheKey] = { hash, url };
        docUrls[docKey] = url;
        if (verbose) console.log(`[Sync] Uploaded doc: ${dir.name}/${fileName}`);
      }
    }

    // 3. Sync thumbnail image (preserve SEO-friendly descriptive filename)
    let thumbnailUrl = null;
    if (info.thumbnail && fs.existsSync(info.thumbnail.path)) {
      const hash = sha256File(info.thumbnail.path);
      const cacheKey = `${dir.name}/thumbnail/${info.thumbnail.fileName}`;
      const thumbFile = path.basename(info.thumbnail.fileName);
      if (cache[cacheKey]?.hash === hash && cache[cacheKey]?.url) {
        thumbnailUrl = cache[cacheKey].url;
      } else {
        const baseUrl = await uploadBufferToSupabase(
          supabase,
          `${remoteBase}/media/${thumbFile}`,
          fs.readFileSync(info.thumbnail.path),
          getMimeType(info.thumbnail.path)
        );
        thumbnailUrl = `${baseUrl}?v=${hash.slice(0, 8)}`;
        newCache[cacheKey] = { hash, url: thumbnailUrl };
        if (verbose) console.log(`[Sync] Uploaded thumbnail: ${dir.name}/${info.thumbnail.fileName}`);
      }
    }

    // 4. Sync screenshots
    const screenshotUrls = [];
    for (let i = 0; i < info.screenshots.length; i++) {
      const scr = info.screenshots[i];
      if (!fs.existsSync(scr.path)) continue;
      const hash = sha256File(scr.path);
      const cacheKey = `${dir.name}/screenshot/${scr.name}`;
      const ext = path.extname(scr.fileName).toLowerCase() || ".png";
      if (cache[cacheKey]?.hash === hash && cache[cacheKey]?.url) {
        screenshotUrls.push(cache[cacheKey].url);
      } else {
        const baseUrl = await uploadBufferToSupabase(
          supabase,
          `${remoteBase}/media/screenshot-${i + 1}${ext}`,
          fs.readFileSync(scr.path),
          getMimeType(scr.path)
        );
        const url = `${baseUrl}?v=${hash.slice(0, 8)}`;
        newCache[cacheKey] = { hash, url };
        screenshotUrls.push(url);
        if (verbose) console.log(`[Sync] Uploaded screenshot: ${dir.name}/${scr.name}`);
      }
    }

    // 5. Sync safe read-only showcase HTML (stored under previews/<slug>-showcase.html; never zipped into customer app package)
    let previewShowcaseUrl = null;
    const showcasePath = path.join(folderPath, "preview-showcase.html");
    if (fs.existsSync(showcasePath)) {
      const hash = sha256File(showcasePath);
      const cacheKey = `${dir.name}/preview-showcase`;
      if (cache[cacheKey]?.hash === hash && cache[cacheKey]?.url) {
        previewShowcaseUrl = cache[cacheKey].url;
      } else {
        const baseUrl = await uploadBufferToSupabase(
          supabase,
          `previews/${info.baseSlug}-showcase.html`,
          fs.readFileSync(showcasePath),
          "text/html; charset=utf-8"
        );
        previewShowcaseUrl = `${baseUrl}?v=${hash.slice(0, 8)}`;
        newCache[cacheKey] = { hash, url: previewShowcaseUrl };
        if (verbose) console.log(`[Sync] Uploaded safe showcase: previews/${info.baseSlug}-showcase.html`);
      }
    }

    const manifest = {
      folderName: dir.name,
      baseSlug: info.baseSlug,
      projectDate: info.projectDate,
      hasCodeZip: Boolean(zipUrl),
      hasThumbnail: Boolean(thumbnailUrl),
      hasShowcase: Boolean(previewShowcaseUrl),
      zipUrl,
      thumbnailUrl,
      previewShowcaseUrl,
      screenshotUrls,
      docUrls,
      syncedAt: new Date().toISOString(),
    };

    await uploadBufferToSupabase(
      supabase,
      `${remoteBase}/manifest.json`,
      Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
      "application/json; charset=utf-8"
    );

    indexList.push(manifest);
  }

  // Upload global index.json so Cloud Agent 2 can inspect all folders cleanly without listing filesystem
  const indexPayload = {
    updatedAt: new Date().toISOString(),
    totalFolders: indexList.length,
    projects: indexList,
  };
  await uploadBufferToSupabase(
    supabase,
    "agent-inbox/index.json",
    Buffer.from(JSON.stringify(indexPayload, null, 2), "utf8"),
    "application/json; charset=utf-8"
  );

  writeJson(CACHE_PATH, newCache);
  if (verbose) {
    console.log(
      `[Sync] Completed: ${indexList.length} project folders synced to Supabase Storage (agent-inbox/index.json).`
    );
  }
  return indexPayload;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const force = process.argv.includes("--force");
  syncAgentInbox({ force, verbose: true })
    .then((res) => {
      console.log(`Synced ${res.totalFolders} folders.`);
    })
    .catch((err) => {
      console.error("Inbox sync failed:", err);
      process.exit(1);
    });
}
