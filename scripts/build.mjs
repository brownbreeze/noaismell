// 빌드: node scripts/build.mjs [--store] [--watch]
//   기본  → dist/dev   : 구독(Claude Code) + API 키 방식 모두 포함. 직접 설치해서 쓰는 버전
//   --store → dist/store : API 키 방식만. 크롬 웹스토어 업로드용 (+ dist/noaismell-store-<버전>.zip)
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const store = process.argv.includes("--store");
const watch = process.argv.includes("--watch");
const out = store ? "dist/store" : "dist/dev";

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const f of ["content.js", "content.css", "ui.css", "options.html", "popup.html"]) cpSync(`src/${f}`, `${out}/${f}`);

const manifest = JSON.parse(readFileSync("src/manifest.json", "utf8"));
if (store) manifest.permissions = manifest.permissions.filter((p) => p !== "nativeMessaging");
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));

const opts = {
  entryPoints: ["src/background.js", "src/options.js", "src/popup.js"],
  outdir: out,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome120",
  minify: store,
  define: { __STORE__: String(store) },
  logLevel: "info",
};

if (watch) {
  const ctx = await esbuild.context(opts);
  await ctx.watch();
  console.log(`watching → ${out}`);
} else {
  await esbuild.build(opts);
  if (store) {
    const zip = `noaismell-store-${manifest.version}.zip`;
    rmSync(`dist/${zip}`, { force: true });
    execFileSync("zip", ["-qr", `../${zip}`, "."], { cwd: out });
    console.log(`zip → dist/${zip}`);
  }
  console.log(`built → ${out}`);
}
