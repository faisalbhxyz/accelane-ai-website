import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");
const PUBLIC = path.join(ROOT, "public");

const DOM_DELETE_SNIPPET = `    <style>
      /* Hide ASAP to avoid FOUC before JS runs */
      #__framer-badge-container { display: none !important; }
      a.__framer-badge { display: none !important; }
    </style>
    <script>
      (() => {
        const removeNodes = () => {
          const selectors = [
            "a.framer-1ias1aa.framer-1a8c6kr",
            'a[href*="lemonsqueezy.com/buy/6295f84f-95d8-4501-92ba-dcd21128363a"]',
            // Framer badge
            "div#__framer-badge-container",
            "a.__framer-badge",
            "div#__framer-badge-container a.__framer-badge div.framer-13yxzio",
            'div#__framer-badge-container a.__framer-badge div[data-framer-name="Backdrop"]',
          ];

          for (const sel of selectors) {
            document.querySelectorAll(sel).forEach((el) => el.remove());
          }
        };

        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", removeNodes, { once: true });
        } else {
          removeNodes();
        }

        // In case Framer hydration (re)inserts nodes after DOMContentLoaded,
        // keep deleting for a short window.
        setTimeout(removeNodes, 2000);
        const interval = setInterval(removeNodes, 500);
        setTimeout(() => clearInterval(interval), 8000);
      })();
    </script>
`;

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function injectDomDeletes(htmlPath) {
  const html = await fs.readFile(htmlPath, "utf8");

  const startMarker = "<!-- Start of bodyEnd -->";
  const endMarker = "<!-- End of bodyEnd -->";
  const startIdx = html.indexOf(startMarker);
  const endIdx = html.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(`Could not find bodyEnd markers in ${htmlPath}`);
  }

  const before = html.slice(0, startIdx + startMarker.length);
  const after = html.slice(endIdx);
  const next = `${before}\n${DOM_DELETE_SNIPPET}${after}`;

  await fs.writeFile(htmlPath, next, "utf8");
}

async function main() {
  if (!(await exists(DIST))) {
    throw new Error(`dist/ not found at ${DIST}. Run npm run clone first.`);
  }

  await fs.mkdir(PUBLIC, { recursive: true });
  await fs.mkdir(path.join(PUBLIC, "framer"), { recursive: true });

  // Copy HTML
  const publicIndex = path.join(PUBLIC, "framer", "index.html");
  await fs.copyFile(path.join(DIST, "index.html"), publicIndex);

  // Copy assets
  const srcAssets = path.join(DIST, "_assets");
  const dstAssets = path.join(PUBLIC, "_assets");
  await fs.rm(dstAssets, { recursive: true, force: true });
  if (await exists(srcAssets)) {
    await fs.cp(srcAssets, dstAssets, { recursive: true });
  }

  // Persist browser-preview DOM deletes after syncing
  await injectDomDeletes(publicIndex);
  const publicCyntchIndex = path.join(PUBLIC, "_assets", "cyntch.framer.website", "index.html");
  if (await exists(publicCyntchIndex)) {
    await injectDomDeletes(publicCyntchIndex);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

