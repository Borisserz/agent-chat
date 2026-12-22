/** Node 24 ESM resolve hook for extensionless relative TypeScript imports. */

import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CANDIDATE_SUFFIXES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !extname(specifier) &&
      context.parentURL?.startsWith("file:")
    ) {
      const basePath = fileURLToPath(new URL(specifier, context.parentURL));
      if (!isFile(basePath)) {
        for (const suffix of CANDIDATE_SUFFIXES) {
          const candidate = `${basePath}${suffix}`;
          if (isFile(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
