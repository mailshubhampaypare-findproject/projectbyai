import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { rolldown } from "rolldown";
import { readJsonSafe } from "./common.mjs";

const SHOWCASE_CSP =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; img-src * data: blob:; style-src * 'unsafe-inline'; font-src * data:; script-src * 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; form-action 'none';">`;

function escapeInlineScript(code) {
  return String(code || "").replace(/<\/script/gi, "<\\/script");
}

function escapeInlineStyle(css) {
  return String(css || "").replace(/<\/style/gi, "<\\/style");
}

function posixNormalize(p) {
  return path.posix.normalize(p.startsWith("/") ? p : `/${p}`);
}

async function bundleEsModuleFromAssets(entryUrlPath, assetsMap) {
  const entryId = posixNormalize(entryUrlPath);
  if (!assetsMap.has(entryId)) return null;

  const bundle = await rolldown({
    input: entryId,
    plugins: [
      {
        name: "showcase-virtual-assets",
        resolveId(source, importer) {
          if (/^https?:\/\//i.test(source)) return { id: source, external: true };
          if (!importer) return posixNormalize(source);
          if (source.startsWith("/")) return posixNormalize(source);
          const baseDir = path.posix.dirname(importer);
          return posixNormalize(path.posix.join(baseDir, source));
        },
        load(id) {
          const norm = posixNormalize(id);
          const asset = assetsMap.get(norm);
          if (!asset) return null;
          return { code: asset.text, moduleType: "js" };
        },
      },
    ],
  });

  const { output } = await bundle.generate({ format: "iife", name: "ShowcaseApp" });
  await bundle.close();
  return output?.[0]?.code || null;
}

function buildShowcaseShimScript(apiExactMap, apiPathMap, pageHtmlMap) {
  const payloadJson = JSON.stringify({
    exact: apiExactMap,
    byPath: apiPathMap,
    pages: pageHtmlMap,
  }).replace(/<\/script/gi, "<\\/script");

  return `<script>
(function() {
  var __MOCKS__ = ${payloadJson};
  function showPreviewToast(msg) {
    try {
      var id = "__pba_showcase_toast__";
      var old = document.getElementById(id);
      if (old) old.remove();
      var el = document.createElement("div");
      el.id = id;
      el.textContent = msg;
      el.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:999999;background:#0f172a;color:#f8fafc;padding:10px 14px;border-radius:8px;font:600 12px/1.4 system-ui,sans-serif;box-shadow:0 10px 25px rgba(0,0,0,.25);border:1px solid #334155;max-width:340px;";
      document.body.appendChild(el);
      setTimeout(function() { if (el.parentNode) el.remove(); }, 3200);
    } catch (_) {}
  }

  try {
    if (typeof Navigator !== "undefined" && Navigator.prototype) {
      Object.defineProperty(Navigator.prototype, "serviceWorker", {
        get: function() { return { register: function() { return Promise.resolve({}); }, getRegistrations: function() { return Promise.resolve([]); } }; },
        configurable: true
      });
    }
  } catch (_) {}

  var origFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : null;
  window.fetch = function(input, init) {
    try {
      var rawUrl = typeof input === "string" ? input : (input && input.url) || "/";
      var method = ((init && init.method) || (typeof input !== "string" && input && input.method) || "GET").toUpperCase();
      var u = new URL(rawUrl, "http://localhost");
      var keyExact = u.pathname + u.search;

      if (method !== "GET" && method !== "HEAD") {
        showPreviewToast("Read-Only Showcase Mode: Purchase this project to run live backend updates.");
        return Promise.resolve(new Response(JSON.stringify({ ok: false, preview_mode: true, error: "Read-only showcase preview" }), {
          status: 403,
          headers: { "Content-Type": "application/json" }
        }));
      }

      if (Object.prototype.hasOwnProperty.call(__MOCKS__.exact, keyExact)) {
        return Promise.resolve(new Response(JSON.stringify(__MOCKS__.exact[keyExact]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        }));
      }
      if (Object.prototype.hasOwnProperty.call(__MOCKS__.byPath, u.pathname)) {
        return Promise.resolve(new Response(JSON.stringify(__MOCKS__.byPath[u.pathname]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        }));
      }
    } catch (_) {}
    if (origFetch) {
      return Promise.resolve(new Response(JSON.stringify({ ok: true, preview_mode: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      }));
    }
    return Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
  };

  document.addEventListener("submit", function(ev) {
    ev.preventDefault();
    showPreviewToast("Read-Only Showcase Mode: Purchase this project to submit & save data.");
  }, true);

  document.addEventListener("click", function(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
    try {
      var parsed = new URL(href, "http://localhost");
      if (Object.prototype.hasOwnProperty.call(__MOCKS__.pages, parsed.pathname)) {
        ev.preventDefault();
        document.open();
        document.write(__MOCKS__.pages[parsed.pathname]);
        document.close();
        return;
      }
    } catch (_) {}
    if (new RegExp("^https?://", "i").test(href) || href.startsWith("/")) {
      ev.preventDefault();
      showPreviewToast("Navigation disabled inside read-only showcase preview.");
    }
  }, true);
})();
</script>`;
}

async function inlineHtmlDocument(rawHtml, assetsMap, { shimScript = "" } = {}) {
  let html = String(rawHtml || "");

  // Strip manifest links that fail inside null-origin srcdoc
  html = html.replace(/<link[^>]+rel=["']manifest["'][^>]*>/gi, "");

  // Inline local stylesheets
  html = html.replace(/<link\b([^>]*?)href=["']([^"']+)["']([^>]*)>/gi, (full, pre, href, post) => {
    if (!/rel=["']stylesheet["']/i.test(full)) return full;
    if (/^https?:\/\//i.test(href)) return full;
    const norm = posixNormalize(href.split("?")[0]);
    const asset = assetsMap.get(norm);
    if (!asset) return "";
    return `<style data-href="${norm}">\n${escapeInlineStyle(asset.text)}\n</style>`;
  });

  // Inline local <img src="/..."> assets (e.g. /icon.svg, /static/...)
  html = html.replace(/(<img\b[^>]*?\bsrc=["'])(\/[^"']+)(["'][^>]*>)/gi, (full, prefix, srcPath, suffix) => {
    const norm = posixNormalize(srcPath.split("?")[0]);
    const asset = assetsMap.get(norm);
    if (!asset || !asset.base64) return full;
    const mime = asset.contentType?.split(";")[0] || "image/png";
    return `${prefix}data:${mime};base64,${asset.base64}${suffix}`;
  });

  // Inline classic & module <script src="/..."> tags sequentially
  const scriptRegex = /<script\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi;
  const parts = [];
  let lastIndex = 0;
  let m;
  while ((m = scriptRegex.exec(html)) !== null) {
    parts.push(html.slice(lastIndex, m.index));
    const fullTag = m[0];
    const attrs = `${m[1] || ""} ${m[3] || ""}`;
    const src = m[2];
    if (/^https?:\/\//i.test(src)) {
      parts.push(fullTag);
    } else {
      const norm = posixNormalize(src.split("?")[0]);
      const isModule = /type=["']module["']/i.test(attrs);
      if (isModule) {
        const bundled = await bundleEsModuleFromAssets(norm, assetsMap);
        if (bundled) {
          parts.push(`<script data-bundled-from="${norm}">\n${escapeInlineScript(bundled)}\n</script>`);
        } else {
          const asset = assetsMap.get(norm);
          parts.push(asset ? `<script>${escapeInlineScript(asset.text)}</script>` : "");
        }
      } else {
        const asset = assetsMap.get(norm);
        parts.push(asset ? `<script data-src="${norm}">\n${escapeInlineScript(asset.text)}\n</script>` : "");
      }
    }
    lastIndex = m.index + fullTag.length;
  }
  parts.push(html.slice(lastIndex));
  html = parts.join("");

  // Inject CSP + Showcase Shim cleanly at start of <head>
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (tag) => `${tag}\n  ${SHOWCASE_CSP}\n  ${shimScript}`);
  } else {
    html = `<!DOCTYPE html><html><head>${SHOWCASE_CSP}${shimScript}</head><body>${html}</body></html>`;
  }

  return html;
}

function startAppProcess(appDir, port) {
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

function killTree(proc) {
  if (!proc?.pid) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try {
      proc.kill("SIGKILL");
    } catch {}
  }
}

async function waitReady(url, timeoutMs = 18000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

/**
 * Generates `preview-showcase.html` for a runnable web app by attaching listeners
 * during Playwright navigation, capturing CSS/JS/JSON API data, and bundling into
 * a safe read-only self-contained HTML file.
 */
export async function generateSafeShowcaseHtml({ browser, appDir, folderPath, port, extraAssetsRoot }) {
  const proc = startAppProcess(appDir, port);
  if (!proc) return null;

  const baseUrl = `http://127.0.0.1:${port}`;
  const assetsMap = new Map();
  const apiExactMap = {};
  const apiPathMap = {};
  const rawPages = new Map();

  // Pre-read static/client JS files from disk in case an unvisited ES module wasn't fetched
  const staticRoots = [
    path.join(appDir, "static"),
    path.join(appDir, "client"),
    path.join(appDir, "client/public"),
    appDir,
  ].filter((d) => fs.existsSync(d));
  if (extraAssetsRoot && fs.existsSync(extraAssetsRoot)) staticRoots.push(extraAssetsRoot);

  function seedAssetFromDisk(urlPath) {
    const cleanRel = urlPath.replace(/^\/+/, "");
    for (const root of staticRoots) {
      const candidates = [
        path.join(root, cleanRel),
        path.join(root, cleanRel.replace(/^static\//, "")),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase();
          const mimeMap = {
            ".js": "application/javascript",
            ".css": "text/css",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".jpg": "image/jpeg",
          };
          const buf = fs.readFileSync(candidate);
          assetsMap.set(posixNormalize(urlPath), {
            contentType: mimeMap[ext] || "text/plain",
            text: buf.toString("utf8"),
            base64: buf.toString("base64"),
          });
          return;
        }
      }
    }
  }

  try {
    const ready = await waitReady(baseUrl, 18000);
    if (!ready) return null;

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    page.on("response", async (res) => {
      try {
        const u = new URL(res.url());
        if (u.origin !== baseUrl) return;
        const status = res.status();
        if (status >= 400) return;
        const ctype = (res.headers()["content-type"] || "").toLowerCase();
        const pathname = posixNormalize(u.pathname);

        if (ctype.includes("application/json") && res.request().method() === "GET") {
          const json = await res.json().catch(() => null);
          if (json !== null) {
            apiExactMap[pathname + u.search] = json;
            apiPathMap[pathname] = json;
          }
          return;
        }

        if (ctype.includes("text/html") && res.request().method() === "GET") {
          const text = await res.text().catch(() => null);
          if (text && !rawPages.has(pathname)) rawPages.set(pathname, text);
          return;
        }

        if (
          ctype.includes("javascript") ||
          ctype.includes("text/css") ||
          ctype.includes("svg") ||
          ctype.includes("image/")
        ) {
          const buf = await res.body().catch(() => null);
          if (buf) {
            assetsMap.set(pathname, {
              contentType: ctype,
              text: buf.toString("utf8"),
              base64: buf.toString("base64"),
            });
          }
        }
      } catch {
        // Ignore transient aborted responses
      }
    });

    await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 15000 }).catch(async () => {
      await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 15000 });
    });
    await page.waitForTimeout(900);

    // Click primary navigation items to populate all tab GET API calls
    const navSelector = "nav a, nav button, [role='tab'], .nav-link, .tab-btn, aside a, aside button";
    const candidates = page.locator(navSelector);
    const count = Math.min(await candidates.count(), 8);
    const visited = new Set();
    for (let i = 0; i < count; i++) {
      try {
        const el = candidates.nth(i);
        if (!(await el.isVisible())) continue;
        const label = (await el.innerText().catch(() => "")).trim().toLowerCase();
        if (!label || visited.has(label) || /delete|reset|logout|sign out/i.test(label)) continue;
        visited.add(label);
        await el.click({ timeout: 2500 });
        await page.waitForTimeout(550);
      } catch {
        // ignore unclickable elements
      }
    }

    await context.close();

    const rootHtml = rawPages.get("/");
    if (!rootHtml) return null;

    // Ensure any referenced static/client scripts/styles on disk are loaded into assetsMap
    for (const m of rootHtml.matchAll(/(?:src|href)=["'](\/[^"']+)["']/gi)) {
      const p = posixNormalize(m[1].split("?")[0]);
      if (!assetsMap.has(p)) seedAssetFromDisk(p);
    }
    // Also pre-seed all local JS files from client/js, static/js, src so rolldown resolves transitive imports
    for (const root of staticRoots) {
      const stack = [root];
      while (stack.length > 0) {
        const cur = stack.pop();
        for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
          const full = path.join(cur, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (entry.name.endsWith(".js") || entry.name.endsWith(".css")) {
            const rel = "/" + path.relative(root, full).replace(/\\/g, "/");
            if (!assetsMap.has(posixNormalize(rel))) seedAssetFromDisk(rel);
          }
        }
      }
    }

    const pageHtmlMap = {};
    for (const [pgPath, pgRaw] of rawPages.entries()) {
      if (pgPath === "/") continue;
      pageHtmlMap[pgPath] = await inlineHtmlDocument(pgRaw, assetsMap, {
        shimScript: buildShowcaseShimScript(apiExactMap, apiPathMap, {}),
      });
    }

    const finalHtml = await inlineHtmlDocument(rootHtml, assetsMap, {
      shimScript: buildShowcaseShimScript(apiExactMap, apiPathMap, pageHtmlMap),
    });

    const outPath = path.join(folderPath, "preview-showcase.html");
    fs.writeFileSync(outPath, finalHtml, "utf8");
    return outPath;
  } finally {
    killTree(proc);
  }
}
