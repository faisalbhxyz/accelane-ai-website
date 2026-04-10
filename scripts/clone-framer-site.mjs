import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { chromium } from "@playwright/test";
import mime from "mime-types";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TARGET_URL = process.env.TARGET_URL ?? "https://cyntch.framer.website/";
const OUT_DIR = process.env.OUT_DIR
  ? path.resolve(process.env.OUT_DIR)
  : path.resolve(__dirname, "..", "dist");

/**
 * Notes:
 * - This produces a *static* snapshot: it saves cross-origin static assets + the final HTML.
 * - Some Framer sites rely on runtime/edge APIs, third-party domains, or dynamic routing.
 *   Those can limit 1:1 fidelity offline; we'll still capture what's required for this landing page.
 */

function safeLocalPathFromUrl(u) {
  const url = new URL(u);
  let p = decodeURIComponent(url.pathname);
  if (!p || p === "/") p = "/index.html";
  // Remove leading slash
  p = p.replace(/^\/+/, "");
  // Basic safety: prevent traversal
  p = p.replace(/\.\./g, "__");
  return p;
}

function assetPathForUrl(u) {
  const url = new URL(u);
  const base = safeLocalPathFromUrl(u);
  return path.join("_assets", url.hostname, base);
}

function withHashIfNeeded(relPath, body) {
  // Avoid collisions for "index.html" like paths or empty names.
  const base = path.basename(relPath);
  const dir = path.dirname(relPath);
  const ext = path.extname(base);
  const name = ext ? base.slice(0, -ext.length) : base;
  const hash = crypto.createHash("sha1").update(body).digest("hex").slice(0, 10);
  const finalBase = `${name}.${hash}${ext || ""}`;
  return path.join(dir === "." ? "" : dir, finalBase);
}

async function ensureDirForFile(filePath) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
}

async function writeFileIfMissing(filePath, data) {
  try {
    await fs.access(filePath);
    return false;
  } catch {
    await ensureDirForFile(filePath);
    await fs.writeFile(filePath, data);
    return true;
  }
}

function isJsModulePath(p) {
  return p.endsWith(".mjs") || p.endsWith(".js");
}

function extractImportSpecifiers(jsText) {
  // Handles:
  // - import "x"
  // - import ... from "x"
  // - import("x")
  const out = new Set();
  const re = /\bimport\s*(?:\(\s*)?["']([^"'()]+)["']\s*\)?/g;
  let m;
  while ((m = re.exec(jsText))) out.add(m[1]);
  return [...out];
}

function localRelToRemoteBaseUrl(localRel) {
  // localRel: _assets/<host>/<path/to/file>
  const norm = localRel.replace(/\\/g, "/");
  const parts = norm.split("/");
  if (parts.length < 3 || parts[0] !== "_assets") return null;
  const host = parts[1];
  const dirParts = parts.slice(2, -1);
  return `https://${host}/${dirParts.join("/")}`;
}

async function fetchAndSaveAsset(remoteUrl, assetMap) {
  if (assetMap.has(remoteUrl)) return;
  const res = await fetch(remoteUrl, { redirect: "follow" });
  if (!res.ok) return;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) return;

  let contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  let rel = assetPathForUrl(remoteUrl);
  const ext = path.extname(rel);
  if (!ext) {
    const inferred = mime.extension(contentType.split(";")[0].trim());
    if (inferred) rel = `${rel}.${inferred}`;
  }

  let localRel = rel;
  const abs = path.join(OUT_DIR, localRel);
  const wrote = await writeFileIfMissing(abs, buf);
  if (!wrote) {
    localRel = withHashIfNeeded(localRel, buf);
    await writeFileIfMissing(path.join(OUT_DIR, localRel), buf);
  }
  assetMap.set(remoteUrl, localRel);
}

async function main() {
  await fs.rm(OUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUT_DIR, { recursive: true });

  const target = new URL(TARGET_URL);
  const origin = target.origin;

  const assetMap = new Map(); // url -> localPath
  const pendingWrites = [];

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "en-US"
  });
  const page = await context.newPage();

  page.on("response", (res) => {
    pendingWrites.push(
      (async () => {
        try {
          const url = res.url();
          const u = new URL(url);

          const req = res.request();
          if (req.method() !== "GET") return;
          const resourceType = req.resourceType();
          const status = res.status();
          if (status < 200 || status >= 300) return;

          // Only save static-ish assets; avoid XHR/fetch JSON APIs.
          const looksLikeAsset =
            resourceType === "stylesheet" ||
            resourceType === "script" ||
            resourceType === "image" ||
            resourceType === "font" ||
            resourceType === "media" ||
            resourceType === "document" ||
            resourceType === "other";

          if (!looksLikeAsset) return;

          const contentType = (res.headers()["content-type"] ?? "").toLowerCase();
          const isJson = contentType.includes("application/json");
          if (isJson) return;

          const body = await res.body();
          if (!body || body.length === 0) return;

          // Place all assets under _assets/<host>/... to avoid collisions.
          let rel = assetPathForUrl(url);

          // If no extension and not HTML, infer from content-type when possible
          const ext = path.extname(rel);
          if (!ext) {
            const inferred = mime.extension(contentType.split(";")[0].trim());
            if (inferred) rel = `${rel}.${inferred}`;
          }

          // De-dup by content hash when path collides.
          let localRel = rel;
          if (assetMap.has(url)) return;

          const abs = path.join(OUT_DIR, localRel);
          const wrote = await writeFileIfMissing(abs, body);
          if (!wrote) {
            // Collision: write with hash suffix
            localRel = withHashIfNeeded(localRel, body);
            await writeFileIfMissing(path.join(OUT_DIR, localRel), body);
          }

          assetMap.set(url, localRel);
        } catch {
          // Ignore single asset failures; we'll still save the final HTML.
        }
      })()
    );
  });

  await page.goto(TARGET_URL, { waitUntil: "networkidle" });
  // Give client-side hydration/animations a moment.
  await page.waitForTimeout(2500);

  await Promise.allSettled(pendingWrites);

  // Follow JS module imports that may not have been requested yet (dynamic/relative).
  // This avoids missing chunks like "./PX9h....mjs" that the browser resolves relative to a saved module URL.
  const jsQueue = [];
  for (const localRel of assetMap.values()) {
    if (isJsModulePath(localRel)) jsQueue.push(localRel);
  }
  const visitedJs = new Set(jsQueue);

  while (jsQueue.length > 0) {
    const localRel = jsQueue.shift();
    const baseUrl = localRelToRemoteBaseUrl(localRel);
    if (!baseUrl) continue;

    let text;
    try {
      text = await fs.readFile(path.join(OUT_DIR, localRel), "utf8");
    } catch {
      continue;
    }

    for (const spec of extractImportSpecifiers(text)) {
      // Only chase relative or absolute-path imports (no bare specifiers, no data:).
      if (spec.startsWith("data:") || spec.startsWith("blob:")) continue;
      if (!(spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/"))) continue;

      const remoteUrl = new URL(spec, `${baseUrl}/`).toString();
      await fetchAndSaveAsset(remoteUrl, assetMap);

      const addedLocalRel = assetMap.get(remoteUrl);
      if (addedLocalRel && isJsModulePath(addedLocalRel) && !visitedJs.has(addedLocalRel)) {
        visitedJs.add(addedLocalRel);
        jsQueue.push(addedLocalRel);
      }
    }
  }

  // Save the final rendered DOM as index.html, rewriting captured asset URLs to local paths.
  let html = await page.content();
  for (const [remoteUrl, localRel] of assetMap.entries()) {
    const localHref = `/${localRel.replace(/\\/g, "/")}`;
    html = html.split(remoteUrl).join(localHref);
  }
  await fs.writeFile(path.join(OUT_DIR, "index.html"), html, "utf8");

  // Write a minimal 404 -> index fallback for static servers (helps client-side routing).
  await fs.writeFile(path.join(OUT_DIR, "404.html"), html, "utf8");

  await browser.close();

  // Write a simple report.
  const report = {
    target: TARGET_URL,
    origin,
    outDir: OUT_DIR,
    assetsSaved: assetMap.size
  };
  await fs.writeFile(path.join(OUT_DIR, "_clone-report.json"), JSON.stringify(report, null, 2), "utf8");
  process.stdout.write(`Saved ${assetMap.size} assets into ${OUT_DIR}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

