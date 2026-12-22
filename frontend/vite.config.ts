import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL(".", import.meta.url));
const envDir = resolve(root, "..");
let warnedProxyDown = false;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, envDir, "");
  const apiTarget =
    env.API_URL ||
    process.env.API_URL ||
    "http://127.0.0.1:8000";

  return {
    envDir,
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          main: resolve(root, "index.html"),
        },
        output: {
          manualChunks(id: string) {
            if (!id.includes("node_modules")) return undefined;
            if (
              id.includes("/node_modules/react/") ||
              id.includes("/node_modules/react-dom/") ||
              id.includes("/node_modules/scheduler/")
            ) {
              return "vendor-react";
            }
            if (
              id.includes("/node_modules/framer-motion/") ||
              id.includes("/node_modules/motion-dom/") ||
              id.includes("/node_modules/motion-utils/")
            ) {
              return "vendor-motion";
            }
            if (id.includes("/node_modules/highlight.js/")) {
              return "vendor-highlight";
            }
            return undefined;
          },
        },
      },
    },
    server: {
      host: true,
      port: 5173,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
          timeout: 0,
          proxyTimeout: 0,
          configure: (proxy) => {
            proxy.on("proxyRes", (proxyRes, req) => {
              warnedProxyDown = false;
              const url = String(req.url || "");
              if (
                !url.includes("/stream") &&
                !url.includes("/events") &&
                !url.includes("/chat")
              ) {
                return;
              }
              proxyRes.headers["cache-control"] = "no-cache, no-transform";
              proxyRes.headers["x-accel-buffering"] = "no";
              delete proxyRes.headers["content-length"];
            });
            proxy.on("error", (err, req) => {
              const code =
                err && typeof err === "object" && "code" in err
                  ? String((err as { code?: string }).code || "")
                  : "";
              const url = String(
                req && typeof req === "object" && "url" in req
                  ? (req as { url?: string }).url || ""
                  : "",
              );
              if (code === "ECONNREFUSED") {
                if (!warnedProxyDown) {
                  warnedProxyDown = true;
                  console.warn(`[vite api proxy] Backend unreachable at ${apiTarget}`);
                }
                return;
              }
              console.warn(`[vite api proxy] ${code || err.message} ${url}`);
            });
          },
        },
      },
    },
  };
});
