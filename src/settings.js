// 옵션 페이지·팝업·백그라운드가 함께 쓰는 설정 정의.
// __STORE__ 는 빌드 때 정해짐: 스토어 빌드(true)에는 구독(Claude Code) 방식이 빠짐.

export const IS_STORE = typeof __STORE__ !== "undefined" && __STORE__;

export const PROVIDERS = IS_STORE
  ? { api: "Claude API 키" }
  : { "claude-code": "내 Claude 구독 (이 Mac의 Claude Code)", api: "Claude API 키" };

// Claude Code(구독)에서 쓰는 모델 별칭
export const CC_MODELS = {
  opus: "Opus (가장 정확, 느림)",
  sonnet: "Sonnet (중간)",
  haiku: "Haiku (가장 빠름, 구독 사용량 적게)",
};

// API 키 방식에서 쓰는 모델과 가격($/1M 토큰)
export const API_MODELS = {
  "claude-opus-5-5": { label: "Claude Opus 5.5 (가장 정확)", inputPerM: 4, outputPerM: 20, fallbacks: true },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5 (중간)", inputPerM: 2, outputPerM: 10, fallbacks: true },
  "claude-haiku-5-5": { label: "Claude Haiku 5.5 (가장 저렴, 약 40배 쌈)", inputPerM: 0.1, outputPerM: 0.5, fallbacks: false },
};

// 들어가자마자 자동으로 판별하는 사이트 (블로그·카페·유튜브 등 사용자 글 위주)
export const DEFAULT_AUTO_HOSTS = [
  "blog.naver.com",
  "m.blog.naver.com",
  "cafe.naver.com",
  "post.naver.com",
  "in.naver.com",
  "tistory.com",
  "brunch.co.kr",
  "velog.io",
  "medium.com",
  "blogspot.com",
  "wordpress.com",
  "youtube.com",
];

export const DEFAULTS = {
  enabled: true,
  provider: IS_STORE ? "api" : "claude-code",
  ccModel: "opus",
  apiKey: "",
  apiModel: "claude-opus-5-5",
  autoHosts: DEFAULT_AUTO_HOSTS,
  // 자동 사이트가 아니어도 본문이 긴 페이지에는 "판별하기" 버튼을 띄움
  showButtonElsewhere: true,
  // 하루 최대 판별 횟수 (캐시된 결과 보기는 안 셈)
  dailyLimit: 50,
  // 검색 결과 페이지에서 이미 판별한 글에 배지 달기 (토큰 안 씀)
  searchBadges: true,
};

export async function loadSettings() {
  const { settings = {} } = await chrome.storage.local.get("settings");
  const s = { ...DEFAULTS, ...settings };
  if (!(s.provider in PROVIDERS)) s.provider = DEFAULTS.provider;
  return s;
}

export async function saveSettings(patch) {
  const next = { ...(await loadSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// 대기오염 단계: 점수(0~100) → 등급
export function levelOf(score) {
  if (score >= 70) return { key: "worst", label: "매우나쁨", emoji: "🔴" };
  if (score >= 50) return { key: "bad", label: "나쁨", emoji: "🟠" };
  if (score >= 30) return { key: "normal", label: "보통", emoji: "🟡" };
  return { key: "good", label: "좋음", emoji: "🟢" };
}
