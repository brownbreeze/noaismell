#!/usr/bin/env node
// No AI Smell — 크롬 네이티브 메시징 도우미.
// 크롬 확장이 보낸 판별 요청을 받아, 이 컴퓨터에 로그인된 Claude Code(`claude -p`)로 실행하고
// 결과 JSON을 돌려줍니다. API 키 없이 내 Claude 구독 사용량으로 동작해요.
//
// 프로토콜: stdin/stdout으로 [4바이트 길이(little-endian)][UTF-8 JSON] 메시지 1개씩.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const CLAUDE_BIN = process.env.NAS_CLAUDE_BIN || "claude";
const TIMEOUT_MS = 180_000;
const ALLOWED_MODELS = new Set(["opus", "sonnet", "haiku"]);
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

function readMessage() {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    process.stdin.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= 4) {
        const len = buf.readUInt32LE(0);
        if (buf.length >= 4 + len) resolve(JSON.parse(buf.subarray(4, 4 + len).toString("utf8")));
      }
    });
    process.stdin.on("end", () => reject(new Error("요청이 비어 있어요.")));
  });
}

function writeMessage(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf8");
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

function runClaude(args, stdinText, cwd) {
  return new Promise((resolve, reject) => {
    // USER가 없으면 Claude Code가 키체인에서 로그인 정보를 못 찾음
    const env = { ...process.env, USER: process.env.USER || userInfo().username };
    const child = spawn(CLAUDE_BIN, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Claude Code 응답이 너무 오래 걸려서 중단했어요."));
    }, TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new Error(`Claude Code를 실행하지 못했어요 (${e.code || e.message}). 설치 스크립트를 다시 실행해보세요.`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!out.trim()) return reject(new Error(err.trim().split("\n").slice(-3).join(" ") || `Claude Code 종료 코드 ${code}`));
      resolve(out);
    });
    child.stdin.end(stdinText);
  });
}

async function classify(req) {
  const model = ALLOWED_MODELS.has(req.model) ? req.model : "opus";
  // 빈 임시 폴더에서 실행: 프로젝트 CLAUDE.md·설정을 읽지 않게
  const cwd = mkdtempSync(join(tmpdir(), "noaismell-"));
  try {
    let prompt = String(req.prompt || "");
    let tools = "";
    if (req.image) {
      const ext = EXT[req.image.mediaType];
      if (!ext) throw new Error("지원하지 않는 이미지 형식이에요.");
      const file = join(cwd, `image.${ext}`);
      writeFileSync(file, Buffer.from(req.image.data, "base64"));
      prompt = `Read 도구로 ${file} 이미지를 열어 보고 판별하세요. 다른 파일은 열지 마세요.\n\n${prompt}`;
      tools = "Read";
    }
    const args = [
      "-p",
      "--output-format", "json",
      "--model", model,
      "--effort", "low",
      "--tools", tools,
      ...(tools ? ["--allowedTools", tools] : []),
      "--no-session-persistence",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--system-prompt", String(req.system || ""),
      "--json-schema", JSON.stringify(req.schema),
    ];
    const out = await runClaude(args, prompt, cwd);
    let j;
    try {
      j = JSON.parse(out);
    } catch {
      throw new Error(`Claude Code 출력을 해석하지 못했어요: ${out.slice(0, 200)}`);
    }
    if (j.is_error || !j.structured_output) {
      const msg = String(j.result || j.subtype || "알 수 없는 오류");
      if (/log ?in|auth|credential/i.test(msg)) throw new Error("Claude Code에 로그인되어 있지 않아요. 터미널에서 `claude`를 실행해 로그인해주세요.");
      throw new Error(`Claude Code 오류: ${msg.slice(0, 300)}`);
    }
    const usedModel = Object.keys(j.modelUsage || {})[0] || model;
    return { ok: true, result: j.structured_output, costUSD: j.total_cost_usd || 0, model: usedModel };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

try {
  const req = await readMessage();
  if (req?.type === "ping") writeMessage({ ok: true, pong: true });
  else if (req?.type === "classify") writeMessage(await classify(req));
  else writeMessage({ ok: false, error: "알 수 없는 요청이에요." });
} catch (e) {
  writeMessage({ ok: false, error: e?.message || String(e) });
}
process.exit(0);
