// The app's static files, bundled into the Worker (see [[rules]] in wrangler.toml).
import indexHtml from "../public/index.html";
import manifest from "../public/manifest.webmanifest";
import iconSvg from "../public/icon.svg";
import icon180 from "../public/icon-180.png";

const FILES: Record<string, [string | ArrayBuffer, string]> = {
  "/": [indexHtml, "text/html; charset=utf-8"],
  "/index.html": [indexHtml, "text/html; charset=utf-8"],
  "/manifest.webmanifest": [manifest, "application/manifest+json"],
  "/icon.svg": [iconSvg, "image/svg+xml"],
  "/icon-180.png": [icon180, "image/png"],
  "/apple-touch-icon.png": [icon180, "image/png"],
  "/apple-touch-icon-precomposed.png": [icon180, "image/png"],
};

export function serveStatic(path: string): Response {
  const f = FILES[path];
  if (!f) return new Response("Not found", { status: 404 });
  return new Response(f[0], {
    headers: { "Content-Type": f[1], "Cache-Control": path === "/" || path.endsWith(".html") ? "no-cache" : "public, max-age=3600" },
  });
}
