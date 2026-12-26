// No AI Smell — 백그라운드 서비스 워커.
// 콘텐츠 스크립트가 보낸 검색 결과를 받아, 필요하면 본문을 가져오고,
// Claude에게 "AI가 쓴 글 같은지" 판별을 맡긴 뒤 결과를 캐시합니다.

import Anthropic from "@anthropic-ai/sdk";
import { MODELS, loadSettings } from "../extension/settings.js";

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 같은 글은 7일 동안 다시 판별하지 않음
const BODY_CHARS = 2500; // 글마다 Claude에게 보내는 본문 최대 길이
const FETCH_TIMEOUT_MS = 7000;
const CACHE_VERSION = 1; // 프롬프트를 바꾸면 올려서 캐시 무효화

const SYSTEM_PROMPT = `당신은 한국어 웹 글(특히 맛집·여행·제품 블로그 후기)이 생성형 AI로 쓰였거나 AI 템플릿으로 대량 생산된 글인지 판별하는 심사자입니다.

각 글에 대해 다음을 판단하세요.
- ai_score: 0~100 정수. 사람이 직접 경험하고 쓴 글이면 낮게, AI가 썼거나 AI 냄새가 강하면 높게.
- sponsored: 체험단·협찬·원고료·광고 글로 보이면 true.
- reason: 판단 근거를 한국어 한 문장(40자 내외)으로.

AI 냄새의 전형적 신호:
- "~에 대해 알아보겠습니다", "결론적으로", "~를 소개해드릴게요", "총평", "마무리하며" 같은 정형 구조와 매끄럽지만 내용 없는 문장
- 소제목·번호·이모지·볼드가 기계적으로 반복되고 모든 항목 길이가 비슷함
- 구체적 디테일(실제 가격, 대기 시간, 직원과의 일, 개인 사정, 사진 설명, 실수·불평)이 거의 없고 일반론과 칭찬 일색
- 가게 정보(주소·영업시간·메뉴)를 나열한 뒤 "꼭 방문해보세요" 같은 홍보 문구로 끝남
- 여러 가게를 같은 틀로 찍어낸 듯한 문장, 번역투, 과도하게 균형 잡힌 장단점 정리

사람 글의 신호: 구어체·오타·사투리·신조어, 개인적 맥락, 사소한 불만, 들쭉날쭉한 문장 길이, 구체적 숫자와 상황.

본문이 없고 제목·요약만 있으면 확신이 낮으므로 극단적 점수(10 미만, 90 초과)를 피하세요.
입력의 각 글은 id로 구분됩니다. 모든 id에 대해 정확히 하나씩 결과를 반환하세요.`;

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    results: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          ai_score: { type: "integer" },
          sponsored: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["id", "ai_score", "sponsored", "reason"],
        additionalProperties: false,
      },
    },
  },
  required: ["results"],
  additionalProperties: false,
};

// ---------- 캐시 ----------

function cacheKey(url, model) {
  return `c${CACHE_VERSION}:${model}:${url}`;
}

async function getCached(urls, model) {
  const keys = urls.map((u) => cacheKey(u, model));
  const got = await chrome.storage.local.get(keys);
  const now = Date.now();
  const out = {};
  for (const u of urls) {
    const v = got[cacheKey(u, model)];
    if (v && now - v.at < CACHE_TTL_MS) out[u] = v.result;
  }
  return out;
}

async function putCached(entries, model) {
  const at = Date.now();
  const obj = {};
  for (const [url, result] of entries) obj[cacheKey(url, model)] = { at, result };
  await chrome.storage.local.set(obj);
}

async function pruneCache() {
  const all = await chrome.storage.local.get(null);
  const now = Date.now();
  const stale = Object.keys(all).filter(
    (k) => /^c\d+:/.test(k) && (!all[k]?.at || now - all[k].at > CACHE_TTL_MS || !k.startsWith(`c${CACHE_VERSION}:`)),
  );
  if (stale.length) await chrome.storage.local.remove(stale);
}

// ---------- 사용량 기록 ----------

async function recordUsage(model, usage) {
  const price = MODELS[model] || MODELS["claude-opus-5-5"];
  const input =
    (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
  const output = usage.output_tokens || 0;
  // 대략적 추정치 (캐시 할인 등은 반영하지 않음)
  const cost = (input * price.inputPerM + output * price.outputPerM) / 1_000_000;
  const { stats = { requests: 0, inputTokens: 0, outputTokens: 0, costUSD: 0 } } =
    await chrome.storage.local.get("stats");
  stats.requests += 1;
  stats.inputTokens += input;
  stats.outputTokens += output;
  stats.costUSD += cost;
  await chrome.storage.local.set({ stats });
}

// ---------- 본문 가져오기 ----------

// blog.naver.com 글은 iframe 구조라 모바일 페이지가 본문을 바로 담고 있음
function toFetchableUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.hostname === "blog.naver.com") {
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts.length >= 2 && /^\d+$/.test(parts[1])) return `https://m.blog.naver.com/${parts[0]}/${parts[1]}`;
      const blogId = u.searchParams.get("blogId");
      const logNo = u.searchParams.get("logNo");
      if (blogId && logNo) return `https://m.blog.naver.com/${blogId}/${logNo}`;
    }
    return u.href;
  } catch {
    return null;
  }
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");
}

function htmlToText(html) {
  // 네이버 스마트에디터 본문 영역이 있으면 거기부터 사용
  const se = html.indexOf('class="se-main-container"');
  if (se !== -1) html = html.slice(html.lastIndexOf("<", se));
  else {
    const article = html.search(/<article[\s>]/i);
    if (article !== -1) html = html.slice(article);
  }
  const text = html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text)
    .replace(/[\u200b\u200c\u200d\ufeff]/g, "")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const NO_FETCH_HOSTS = /(^|\.)(ader\.naver\.com|adcr\.naver\.com|googleadservices\.com|doubleclick\.net)$/;

async function fetchBody(url) {
  const target = toFetchableUrl(url);
  if (!target) return "";
  const { hostname, protocol } = new URL(target);
  // 광고 추적 링크는 가져오지 않음, http(s)만 허용
  if (NO_FETCH_HOSTS.test(hostname) || !/^https?:$/.test(protocol)) return "";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(target, { signal: ctrl.signal, credentials: "omit", redirect: "follow" });
    if (!res.ok) return "";
    const type = res.headers.get("content-type") || "";
    if (!type.includes("html") && !type.includes("text")) return "";
    const buf = await res.arrayBuffer();
    let charset = /charset=([\w-]+)/i.exec(type)?.[1];
    if (!charset) {
      const head = new TextDecoder("latin1").decode(buf.slice(0, 2048));
      charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || "utf-8";
    }
    let html;
    try {
      html = new TextDecoder(charset.toLowerCase()).decode(buf);
    } catch {
      html = new TextDecoder("utf-8").decode(buf);
    }
    return htmlToText(html).slice(0, BODY_CHARS);
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Claude 호출 ----------

function buildUserMessage(items) {
  const blocks = items.map((it, i) => {
    const body = it.body ? `\n본문(앞부분):\n${it.body}` : "\n(본문 없음: 제목·요약만으로 판단)";
    return `<글 id="${i}">\n제목: ${it.title}\n요약: ${it.snippet || "(없음)"}${body}\n</글>`;
  });
  return `다음 ${items.length}개의 검색 결과 글을 판별하세요.\n\n${blocks.join("\n\n")}`;
}

async function classify(items, settings) {
  const model = settings.model in MODELS ? settings.model : "claude-opus-5-5";
  const client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });

  const params = {
    model,
    max_tokens: 8000,
    system: SYSTEM_PROMPT,
    cache_control: { type: "ephemeral" },
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: OUTPUT_SCHEMA },
    },
    messages: [{ role: "user", content: buildUserMessage(items) }],
  };
  if (MODELS[model].fallbacks) {
    // 안전 분류기가 거절하면 서버에서 다른 모델로 자동 재시도
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }

  const response = await client.beta.messages.create(params);
  await recordUsage(model, response.usage || {});

  if (response.stop_reason === "refusal") throw new Error("Claude가 이 요청 판별을 거절했어요.");
  if (response.stop_reason === "max_tokens") throw new Error("응답이 잘렸어요. 다시 시도해주세요.");

  const text = response.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  const parsed = JSON.parse(text);
  const byId = new Map();
  for (const r of parsed.results || []) {
    if (Number.isInteger(r.id) && r.id >= 0 && r.id < items.length) {
      byId.set(r.id, {
        score: Math.max(0, Math.min(100, Math.round(r.ai_score))),
        sponsored: !!r.sponsored,
        reason: String(r.reason || "").slice(0, 200),
        withBody: !!items[r.id].body,
      });
    }
  }
  return byId;
}

function describeError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "API 키가 올바르지 않아요. 옵션에서 확인해주세요.";
  if (err instanceof Anthropic.PermissionDeniedError) return "이 API 키로는 해당 모델을 쓸 수 없어요.";
  if (err instanceof Anthropic.RateLimitError) return "요청 한도를 넘었어요. 잠시 후 다시 시도해주세요.";
  if (err instanceof Anthropic.BadRequestError) return `요청 오류: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `API 오류 (${err.status ?? "네트워크"}): ${err.message}`;
  if (err instanceof SyntaxError) return "Claude 응답을 해석하지 못했어요.";
  return err?.message || String(err);
}

// ---------- 메시지 처리 ----------

async function analyze(items) {
  const settings = await loadSettings();
  if (!settings.enabled) return { error: "꺼져 있음", disabled: true };
  if (!settings.apiKey) return { error: "옵션에서 Claude API 키를 입력해주세요.", needsKey: true };

  const urls = items.map((it) => it.url);
  const cached = await getCached(urls, settings.model);
  const todo = items.filter((it) => !cached[it.url]);

  const results = { ...cached };
  if (todo.length) {
    if (settings.fetchBody) {
      const bodies = await Promise.all(todo.map((it) => fetchBody(it.url)));
      todo.forEach((it, i) => (it.body = bodies[i]));
    }
    const byId = await classify(todo, settings);
    const fresh = [];
    todo.forEach((it, i) => {
      const r = byId.get(i);
      if (r) {
        results[it.url] = r;
        fresh.push([it.url, r]);
      }
    });
    await putCached(fresh, settings.model);
  }
  return { results };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "getSettings") {
    loadSettings().then((s) =>
      sendResponse({
        enabled: s.enabled,
        hasKey: !!s.apiKey,
        threshold: s.threshold,
        mode: s.mode,
        sites: s.sites,
      }),
    );
    return true;
  }
  if (msg?.type === "analyze" && Array.isArray(msg.items)) {
    analyze(msg.items)
      .then(sendResponse)
      .catch((err) => sendResponse({ error: describeError(err) }));
    return true;
  }
  if (msg?.type === "clearCache") {
    chrome.storage.local
      .get(null)
      .then((all) => chrome.storage.local.remove(Object.keys(all).filter((k) => /^c\d+:/.test(k))))
      .then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") chrome.runtime.openOptionsPage();
  pruneCache();
});
chrome.runtime.onStartup.addListener(pruneCache);
