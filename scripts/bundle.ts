/** esbuild settings shared by the dev server and the static build. */
import * as esbuild from "esbuild";
import { join } from "node:path";
import { ROOT } from "./compile.ts";

const PRETEXT_NOTICE = "/* Bundles @chenglou/pretext (MIT); its license is in pretext.LICENSE beside this file. */";

/** Output path (without extension) to entry module. index.html loads js/composition.js. */
const pageEntries = {
  "js/composition": join(ROOT, "src/composition.ts"),
};

function options(extra: esbuild.BuildOptions): esbuild.BuildOptions {
  return {
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    banner: { js: PRETEXT_NOTICE },
    logLevel: "warning",
    ...extra,
  };
}

export interface DevBundler {
  /** Rebuild incrementally; the map is keyed by URL path such as /js/composition.js. */
  build(): Promise<Map<string, string>>;
  dispose(): Promise<void>;
}

/* The page's bundle and the browser test module are built together with code
   splitting, so they share one instance of every module. Output stays in
   memory; nothing is written while developing. */
export async function createDevBundler(): Promise<DevBundler> {
  const outdir = join(ROOT, ".dev-bundle");
  const context = await esbuild.context(options({
    entryPoints: { ...pageEntries, "tests/browser-fit": join(ROOT, "tests/browser-fit.ts") },
    outdir,
    splitting: true,
    chunkNames: "js/[name]-[hash]",
    sourcemap: "inline",
    write: false,
  }));
  return {
    async build() {
      const result = await context.rebuild();
      return new Map((result.outputFiles ?? []).map(file => [file.path.slice(outdir.length).replaceAll("\\", "/"), file.text]));
    },
    dispose: () => context.dispose(),
  };
}

/** Write the page bundle and its source map under dist/js. */
export async function writeBrowserBundle(dist: string): Promise<void> {
  await esbuild.build(options({ entryPoints: pageEntries, outdir: dist, sourcemap: true, write: true }));
}
