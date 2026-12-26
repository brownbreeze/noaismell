import { API_MODELS, CC_MODELS, DEFAULT_AUTO_HOSTS, PROVIDERS, loadSettings, saveSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const flash = (t) => {
  $("status").textContent = t;
  setTimeout(() => ($("status").textContent = ""), 2500);
};
const fill = (sel, entries) => {
  for (const [value, label] of entries) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    sel.append(o);
  }
};

fill($("ccModel"), Object.entries(CC_MODELS));
fill($("apiModel"), Object.entries(API_MODELS).map(([id, m]) => [id, m.label]));

const s = await loadSettings();

for (const [id, label] of Object.entries(PROVIDERS)) {
  const l = document.createElement("label");
  l.className = "inline";
  l.innerHTML = `<input type="radio" name="provider" value="${id}"> ${label}`;
  $("providers").append(l);
}
const syncProvider = () => {
  const p = document.querySelector("input[name=provider]:checked")?.value;
  $("cc-section").hidden = p !== "claude-code";
  $("api-section").hidden = p !== "api";
};
document.querySelector(`input[name=provider][value="${s.provider}"]`).checked = true;
document.querySelectorAll("input[name=provider]").forEach((r) => r.addEventListener("change", syncProvider));
syncProvider();

$("extId").textContent = chrome.runtime.id;
$("installCmd").textContent = `./native-host/install.sh ${chrome.runtime.id}`;
$("ccModel").value = s.ccModel;
$("apiKey").value = s.apiKey;
$("apiModel").value = s.apiModel;
$("autoHosts").value = s.autoHosts.join("\n");
$("showButtonElsewhere").checked = s.showButtonElsewhere;
$("searchBadges").checked = s.searchBadges;
$("dailyLimit").value = s.dailyLimit;

async function save() {
  const hosts = $("autoHosts").value.split(/\s+/).map((h) => h.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean);
  await saveSettings({
    provider: document.querySelector("input[name=provider]:checked").value,
    ccModel: $("ccModel").value,
    apiKey: $("apiKey").value.trim(),
    apiModel: $("apiModel").value,
    autoHosts: hosts.length ? hosts : DEFAULT_AUTO_HOSTS,
    showButtonElsewhere: $("showButtonElsewhere").checked,
    searchBadges: $("searchBadges").checked,
    dailyLimit: Math.max(1, parseInt($("dailyLimit").value, 10) || 50),
  });
}

$("save").addEventListener("click", async () => {
  await save();
  flash("저장했어요. 열려 있는 페이지는 새로고침하면 적용돼요.");
});

$("test").addEventListener("click", async () => {
  await save();
  $("testResult").textContent = "테스트 중… (구독 방식은 10초 이상 걸릴 수 있어요)";
  const res = await chrome.runtime.sendMessage({ type: "testProvider" });
  $("testResult").textContent = res?.error
    ? `❌ ${res.error}`
    : `✅ 연결됨 · 테스트 문장 AI 확률 ${res.result.score}% (${res.result.model})`;
});

$("clearCache").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clearCache" });
  flash("저장된 판별 결과를 지웠어요.");
});
