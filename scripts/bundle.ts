/** esbuild settings shared by the dev server and the static build. */
import * as esbuild from "esbuild";
import { join } from "node:path";
import { ROOT } from "./compile.ts";
import { pretextPatch } from "./pretext-patch.ts";

const PRETEXT_NOTICE = "/* Bundles @chenglou/pretext (MIT); its license is in pretext.LICENSE beside this file. */";

/** Output path (without extension) to entry module. index.html loads js/main.js. */
const pageEntries = {
  "js/main": join(ROOT, "src/main.ts"),
};

const bootEntry = join(ROOT, "src/boot.ts");

function bootOptions(extra: esbuild.BuildOptions): esbuild.BuildOptions {
  return {
    entryPoints: { "js/boot": bootEntry },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    logLevel: "warning",
    ...extra,
  };
}

function options(extra: esbuild.BuildOptions): esbuild.BuildOptions {
  return {
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    banner: { js: PRETEXT_NOTICE },
    logLevel: "warning",
    plugins: [pretextPatch],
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
    entryPoints: {
      ...pageEntries,
      "js/studio": join(ROOT, "src/studio/main.ts"),
      "js/audit": join(ROOT, "src/audit.ts"),
      "js/site": join(ROOT, "src/site.ts"),
      "js/region": join(ROOT, "src/region.ts"),
      "js/collection": join(ROOT, "src/collection.ts"),
      "js/fit-geometry": join(ROOT, "src/fit-geometry.ts"),
      "js/fit-rules": join(ROOT, "src/fit-rules.ts"),
      "tests/browser-fit": join(ROOT, "tests/browser-fit.ts"),
    },
    outdir,
    splitting: true,
    chunkNames: "js/[name]-[hash]",
    sourcemap: "inline",
    write: false,
  }));
  const bootContext = await esbuild.context(bootOptions({ outdir, sourcemap: "inline", write: false }));
  return {
    async build() {
      const [mainResult, bootResult] = await Promise.all([context.rebuild(), bootContext.rebuild()]);
      const files = [...(mainResult.outputFiles ?? []), ...(bootResult.outputFiles ?? [])];
      return new Map(files.map(file => [file.path.slice(outdir.length).replaceAll("\\", "/"), file.text]));
    },
    dispose: () => Promise.all([context.dispose(), bootContext.dispose()]).then(() => undefined),
  };
}

/** Write the minified page bundles and bundled CSS under dist/. */
export async function writeBrowserBundle(dist: string): Promise<void> {
  await Promise.all([
    esbuild.build(options({ entryPoints: pageEntries, outdir: dist, minify: true, sourcemap: true, write: true })),
    esbuild.build(bootOptions({ outdir: dist, minify: true, sourcemap: true, write: true })),
  ]);
}

/** Bundle styles.css and all its @import sheets (including generated regions.css) into one minified dist/styles.css. */
export async function writeStylesBundle(dist: string, regionsCss: string): Promise<void> {
  const inlineRegions: esbuild.Plugin = {
    name: "inline-regions-css",
    setup(build) {
      build.onResolve({ filter: /^\.\/regions\.css$/ }, () => ({ path: "regions.css", namespace: "generated" }));
      build.onLoad({ filter: /.*/, namespace: "generated" }, () => ({ contents: regionsCss, loader: "css", resolveDir: ROOT }));
    },
  };
  await esbuild.build({
    entryPoints: [join(ROOT, "styles.css")],
    outfile: join(dist, "styles.css"),
    bundle: true,
    minify: true,
    external: ["./fonts/*", "fonts/*"],
    plugins: [inlineRegions],
    logLevel: "warning",
  });
}
