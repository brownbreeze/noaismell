// 옵션 페이지·팝업·백그라운드가 함께 쓰는 설정 정의.

export const MODELS = {
  "claude-opus-5-5": {
    label: "Claude Opus 5.5 (정확, 기본값)",
    inputPerM: 4,
    outputPerM: 20,
    fallbacks: true,
  },
  "claude-sonnet-5-5": {
    label: "Claude Sonnet 5.5 (중간)",
    inputPerM: 2,
    outputPerM: 10,
    fallbacks: true,
  },
  "claude-haiku-5-5": {
    label: "Claude Haiku 5.5 (가장 저렴, 약 40배 쌈)",
    inputPerM: 0.1,
    outputPerM: 0.5,
    fallbacks: false,
  },
};

export const DEFAULTS = {
  enabled: true,
  apiKey: "",
  model: "claude-opus-5-5",
  // 이 점수(0~100) 이상이면 'AI 의심'으로 처리
  threshold: 70,
  // "badge": 배지만 표시 / "dim": 흐리게 / "hide": 접어서 숨기기
  mode: "dim",
  // 검색 결과 요약문만이 아니라 실제 글 본문 앞부분까지 가져와 판별 (정확도↑, 토큰↑)
  fetchBody: true,
  sites: { naver: true, google: true },
};

export async function loadSettings() {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULTS, ...(stored.settings || {}), sites: { ...DEFAULTS.sites, ...(stored.settings?.sites || {}) } };
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}
