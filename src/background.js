// No AI Smell — 백그라운드 서비스 워커.
// 콘텐츠 스크립트가 뽑아 보낸 "지금 보고 있는 페이지의 주요 콘텐츠"(글·영상 정보·이미지)를
// Claude에게 보내 AI 작성 확률을 받아오고, 결과를 캐시합니다.
// 판별 경로: (1) 내 Claude 구독 → 네이티브 메시징 → 이 Mac의 Claude Code  (2) Claude API 키

import Anthropic from "@anthropic-ai/sdk";
import { API_MODELS, IS_STORE, loadSettings } from "./settings.js";

const NATIVE_HOST = "com.noaismell.host";
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 같은 콘텐츠는 14일 동안 다시 판별하지 않음
const CACHE_VERSION = 2; // 프롬프트를 바꾸면 올려서 캐시 무효화
const MAX_TEXT_CHARS = 6000;
const MAX_IMAGE_BYTES = 4.5 * 1024 * 1024;

// ---------- 프롬프트와 출력 스키마 ----------

const TEXT_SYSTEM = `당신은 한국어 웹 콘텐츠(블로그 후기, 카페 글, 기사, 유튜브 영상 정보 등)가 생성형 AI로 쓰였거나 AI 템플릿으로 대량 생산된 것인지 판별하는 심사자입니다.

판단할 것:
- ai_score: 0~100 정수. 사람이 직접 경험하고 쓴 글이면 낮게, AI가 썼거나 AI 냄새가 강하면 높게.
- confidence: 판단 확신도 "low" | "medium" | "high". 글이 짧거나 정보가 부족하면 low.
- sponsored: 체험단·협찬·원고료·광고 글로 보이면 true.
- reason: 판단 근거를 한국어 1~2문장으로.
- signals: 판단에 쓴 구체적 신호를 짧은 한국어 구절로 최대 4개 (예: "정형화된 소제목 반복", "실제 대기 시간 언급").

AI 냄새의 전형적 신호:
- "~에 대해 알아보겠습니다", "결론적으로", "~를 소개해드릴게요", "총평", "마무리하며" 같은 정형 구조, 매끄럽지만 내용 없는 문장
- 소제목·번호·이모지·볼드가 기계적으로 반복되고 항목 길이가 비슷함
- 구체적 디테일(실제 가격, 대기 시간, 직원과의 일, 개인 사정, 사진 설명, 실수·불평)이 거의 없고 일반론과 칭찬 일색
- 가게·제품 정보를 나열한 뒤 "꼭 방문해보세요" 같은 홍보 문구로 끝남
- 번역투, 과하게 균형 잡힌 장단점 정리, 여러 대상을 같은 틀로 찍어낸 문장
- 유튜브: AI 음성·자동 생성 대본으로 보이는 설명, 키워드 나열식 제목, 출처 없는 짜깁기

사람 글의 신호: 구어체·오타·사투리·신조어, 개인적 맥락, 사소한 불만, 들쭉날쭉한 문장 길이, 구체적 숫자와 상황.
정보가 부족하면 극단적 점수(10 미만, 90 초과)를 피하고 confidence를 low로 하세요.`;

const IMAGE_SYSTEM = `당신은 이미지가 생성형 AI(Midjourney, DALL·E, Stable Diffusion, Imagen 등)로 만들어졌거나 AI로 크게 변형된 것인지 판별하는 심사자입니다.

판단할 것:
- ai_score: 0~100 정수. 실제 촬영 사진·사람이 그린 그림이면 낮게, AI 생성으로 보이면 높게.
- confidence: "low" | "medium" | "high". 요즘 AI 이미지는 구분이 어려우니 결정적 단서가 없으면 low.
- sponsored: 광고·홍보 이미지면 true.
- reason: 판단 근거를 한국어 1~2문장으로.
- signals: 구체적 단서를 짧은 한국어 구절로 최대 4개 (예: "손가락 개수 이상", "글자가 뭉개짐", "EXIF 없는 과도한 매끄러움", "자연스러운 노이즈와 초점").

AI 이미지 단서: 손·치아·귀걸이 등 세부 형태 오류, 뭉개진 글자·간판, 비대칭 안경·장신구, 배경 사물의 비논리적 융합, 과도하게 매끄러운 피부와 플라스틱 질감, 일관성 없는 조명·그림자, 지나치게 완벽한 구도.
실제 사진 단서: 센서 노이즈, 렌즈 왜곡·심도, 평범하고 어수선한 배경, 읽을 수 있는 실제 간판·글자, 자연스러운 흔들림.`;

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ai_score: { type: "integer" },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    sponsored: { type: "boolean" },
    reason: { type: "string" },
    signals: { type: "array", items: { type: "string" } },
  },
  required: ["ai_score", "confidence", "sponsored", "reason", "signals"],
  additionalProperties: false,
};

function buildTextPrompt(c) {
  const kind = { article: "웹 글", youtube: "유튜브 영상", generic: "웹 페이지" }[c.kind] || "웹 페이지";
  return [
    `다음 ${kind}의 AI 작성 여부를 판별하세요.`,
    `사이트: ${c.host}`,
    `제목: ${c.title || "(없음)"}`,
    c.meta ? `부가 정보: ${c.meta}` : "",
    `본문:\n${(c.text || "").slice(0, MAX_TEXT_CHARS)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------- 캐시 키 ----------

// 같은 글을 다른 주소(모바일, iframe 등)로 봐도 같은 키가 되게 정규화
function canonicalKey(raw) {
  try {
    const u = new URL(raw);
    const h = u.hostname.replace(/^(www|m)\./, "");
    if (h === "blog.naver.com") {
      const parts = u.pathname.split("/").filter(Boolean);
      const blogId = u.searchParams.get("blogId") || parts[0];
      const logNo = u.searchParams.get("logNo") || (/^\d+$/.test(parts[1] || "") ? parts[1] : null);
      if (blogId && logNo) return `naverblog:${blogId}/${logNo}`;
    }
    if (h === "youtube.com" && u.pathname === "/watch" && u.searchParams.get("v")) return `yt:${u.searchParams.get("v")}`;
    if (h === "youtu.be") return `yt:${u.pathname.slice(1)}`;
    for (const p of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/.test(p)) u.searchParams.delete(p);
    return `${h}${u.pathname.replace(/\/$/, "")}${u.search}`;
  } catch {
    return raw;
  }
}

const ckey = (key) => `c${CACHE_VERSION}:${key}`;

async function getCachedMany(keys) {
  const got = await chrome.storage.local.get(keys.map(ckey));
  const now = Date.now();
  const out = {};
  for (const k of keys) {
    const v = got[ckey(k)];
    if (v && now - v.at < CACHE_TTL_MS) out[k] = v.result;
  }
  return out;
}

async function putCached(key, result) {
  await chrome.storage.local.set({ [ckey(key)]: { at: Date.now(), result } });
}

async function pruneCache() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const stale = Object.keys(all).filter(
    (k) => /^c\d+:/.test(k) && (!k.startsWith(`c${CACHE_VERSION}:`) || !all[k]?.at || now - all[k].at > CACHE_TTL_MS),
  );
  if (stale.length) await chrome.storage.local.remove(stale);
}

// ---------- 사용량·하루 한도 ----------

const today = () => new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD

async function checkDailyLimit(limit) {
  const { daily = {} } = await chrome.storage.local.get("daily");
  return daily.date !== today() || (daily.count || 0) < limit;
}

async function recordUsage(provider, costUSD) {
  const { daily = {}, stats = { requests: 0, apiCostUSD: 0, subscriptionEquivUSD: 0 } } = await chrome.storage.local.get([
    "daily",
    "stats",
  ]);
  const d = daily.date === today() ? daily : { date: today(), count: 0 };
  d.count += 1;
  stats.requests += 1;
  if (provider === "api") stats.apiCostUSD += costUSD;
  else stats.subscriptionEquivUSD += costUSD; // 구독은 실제 청구가 아니라 "API였다면" 환산액
  await chrome.storage.local.set({ daily: d, stats });
}

// ---------- 이미지 가져오기 ----------

function bytesToBase64(bytes) {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

async function fetchImage(url) {
  if (url.startsWith("data:")) {
    const m = /^data:(image\/[\w+.-]+);base64,(.*)$/.exec(url);
    if (!m) throw new Error("이 이미지 형식은 판별할 수 없어요.");
    return { mediaType: m[1], data: m[2] };
  }
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`이미지를 가져오지 못했어요 (${res.status}).`);
  const mediaType = (res.headers.get("content-type") || "").split(";")[0].trim();
  if (!/^image\/(jpeg|png|gif|webp)$/.test(mediaType)) throw new Error(`지원하지 않는 이미지 형식이에요 (${mediaType || "알 수 없음"}).`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error("이미지가 너무 커서 판별하지 않았어요.");
  return { mediaType, data: bytesToBase64(buf) };
}

// ---------- 판별: Claude API ----------

async function classifyWithApi(content, settings) {
  if (!settings.apiKey) throw new UserError("설정에서 Claude API 키를 입력해주세요.", "needsSetup");
  const model = settings.apiModel in API_MODELS ? settings.apiModel : "claude-opus-5-5";
  const client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });

  let userContent;
  if (content.kind === "image") {
    const img = await fetchImage(content.imageUrl);
    userContent = [
      { type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } },
      { type: "text", text: `이 이미지가 AI로 생성되었는지 판별하세요.\n출처 페이지: ${content.host}\n${content.title ? `주변 설명: ${content.title}` : ""}` },
    ];
  } else {
    userContent = buildTextPrompt(content);
  }

  const params = {
    model,
    max_tokens: 4000,
    system: content.kind === "image" ? IMAGE_SYSTEM : TEXT_SYSTEM,
    output_config: { effort: "low", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
    messages: [{ role: "user", content: userContent }],
  };
  if (API_MODELS[model].fallbacks) {
    // 안전 분류기가 거절하면 서버가 다른 모델로 자동 재시도
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  let response;
  try {
    response = await client.beta.messages.create(params);
  } catch (err) {
    throw new UserError(describeApiError(err));
  }
  if (response.stop_reason === "refusal") throw new UserError("Claude가 이 콘텐츠 판별을 거절했어요.");
  if (response.stop_reason === "max_tokens") throw new UserError("응답이 잘렸어요. 다시 시도해주세요.");

  const u = response.usage || {};
  const price = API_MODELS[model];
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  const cost = (input * price.inputPerM + (u.output_tokens || 0) * price.outputPerM) / 1_000_000;

  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { raw: JSON.parse(text), cost, model };
}

function describeApiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "API 키가 올바르지 않아요. 설정에서 확인해주세요.";
  if (err instanceof Anthropic.PermissionDeniedError) return "이 API 키로는 해당 모델을 쓸 수 없어요.";
  if (err instanceof Anthropic.RateLimitError) return "요청 한도를 넘었어요. 잠시 후 다시 시도해주세요.";
  if (err instanceof Anthropic.BadRequestError) return `요청 오류: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API 오류 (${err.status ?? "네트워크"}): ${err.message}`;
  return err?.message || String(err);
}

// ---------- 판별: 내 Claude 구독 (Claude Code, 네이티브 메시징) ----------

async function classifyWithClaudeCode(content, settings) {
  const req = {
    type: "classify",
    model: settings.ccModel || "opus",
    system: content.kind === "image" ? IMAGE_SYSTEM : TEXT_SYSTEM,
    schema: OUTPUT_SCHEMA,
  };
  if (content.kind === "image") {
    const img = await fetchImage(content.imageUrl);
    req.image = img;
    req.prompt = `이 이미지가 AI로 생성되었는지 판별하세요.\n출처 페이지: ${content.host}\n${content.title ? `주변 설명: ${content.title}` : ""}`;
  } else {
    req.prompt = buildTextPrompt(content);
  }

  let res;
  try {
    res = await chrome.runtime.sendNativeMessage(NATIVE_HOST, req);
  } catch (err) {
    const msg = String(err?.message || err);
    if (/not found|not installed|forbidden/i.test(msg))
      throw new UserError("Claude Code 도우미가 설치되지 않았어요. 설정 페이지의 설치 방법을 따라주세요.", "needsSetup");
    throw new UserError(`Claude Code 도우미 오류: ${msg}`);
  }
  if (!res?.ok) throw new UserError(res?.error || "Claude Code가 응답하지 않았어요.");
  return { raw: res.result, cost: res.costUSD || 0, model: res.model || settings.ccModel };
}

// ---------- 메시지 처리 ----------

class UserError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function normalize(raw, extra) {
  return {
    score: Math.max(0, Math.min(100, Math.round(Number(raw.ai_score) || 0))),
    confidence: ["low", "medium", "high"].includes(raw.confidence) ? raw.confidence : "low",
    sponsored: !!raw.sponsored,
    reason: String(raw.reason || "").slice(0, 400),
    signals: (Array.isArray(raw.signals) ? raw.signals : []).slice(0, 4).map((s) => String(s).slice(0, 60)),
    ...extra,
  };
}

const inflight = new Map(); // 같은 콘텐츠를 동시에 두 번 판별하지 않게

async function analyze(content, { force = false } = {}) {
  const settings = await loadSettings();
  if (!settings.enabled) throw new UserError("꺼져 있어요.", "disabled");
  const key = canonicalKey(content.kind === "image" ? content.imageUrl : content.url);

  if (!force) {
    const cached = (await getCachedMany([key]))[key];
    if (cached) return { result: cached, cached: true };
  }
  if (inflight.has(key)) return inflight.get(key);

  const job = (async () => {
    if (!(await checkDailyLimit(settings.dailyLimit)))
      throw new UserError(`오늘 판별 한도(${settings.dailyLimit}회)를 다 썼어요. 설정에서 바꿀 수 있어요.`, "limit");
    const provider = IS_STORE ? "api" : settings.provider;
    const { raw, cost, model } =
      provider === "api" ? await classifyWithApi(content, settings) : await classifyWithClaudeCode(content, settings);
    await recordUsage(provider, cost);
    const result = normalize(raw, { kind: content.kind, model, provider, at: Date.now() });
    if (!content.url?.startsWith("test:")) await putCached(key, result);
    return { result, cached: false };
  })();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const reply = (p) => {
    p.then(sendResponse).catch((err) =>
      sendResponse({ error: err instanceof UserError ? err.message : `오류: ${err?.message || err}`, code: err?.code }),
    );
    return true;
  };
  switch (msg?.type) {
    case "getSettings":
      return reply(
        loadSettings().then((s) => ({
          enabled: s.enabled,
          autoHosts: s.autoHosts,
          showButtonElsewhere: s.showButtonElsewhere,
          searchBadges: s.searchBadges,
        })),
      );
    case "analyze":
      return reply(analyze(msg.content, { force: !!msg.force }));
    case "lookup": // 검색 결과 페이지: 이미 판별한 글만 조회 (토큰 안 씀)
      return reply(
        (async () => {
          const keys = msg.urls.map(canonicalKey);
          const got = await getCachedMany(keys);
          return { results: Object.fromEntries(msg.urls.map((u, i) => [u, got[keys[i]]]).filter(([, r]) => r)) };
        })(),
      );
    case "openOptions":
      chrome.runtime.openOptionsPage();
      return false;
    case "clearCache":
      return reply(
        chrome.storage.local
          .get(null)
          .then((all) => chrome.storage.local.remove(Object.keys(all).filter((k) => /^c\d+:/.test(k))))
          .then(() => ({ ok: true })),
      );
    case "testProvider":
      return reply(
        analyze(
          { kind: "generic", url: `test:${Date.now()}`, host: "test", title: "연결 테스트", text: "오늘 점심은 회사 앞 김밥집. 참치김밥 맛있었음." },
          { force: true },
        ),
      );
    default:
      return false;
  }
});

// 우클릭 메뉴: 아무 이미지나 "AI 판별"
chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.create({ id: "nas-image", title: "No AI Smell: 이 이미지 AI 판별", contexts: ["image"] });
  if (details.reason === "install") chrome.runtime.openOptionsPage();
  pruneCache();
});
chrome.runtime.onStartup.addListener(pruneCache);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== "nas-image" || !tab?.id || !info.srcUrl) return;
  chrome.tabs.sendMessage(tab.id, { type: "analyzeImage", imageUrl: info.srcUrl }, { frameId: info.frameId ?? 0 }).catch(() => {});
});
