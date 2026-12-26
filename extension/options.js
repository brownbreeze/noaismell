import { MODELS, loadSettings, saveSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const status = (t) => {
  $("status").textContent = t;
  setTimeout(() => ($("status").textContent = ""), 2500);
};

for (const [id, m] of Object.entries(MODELS)) {
  const o = document.createElement("option");
  o.value = id;
  o.textContent = m.label;
  $("model").append(o);
}

const s = await loadSettings();
$("apiKey").value = s.apiKey;
$("model").value = s.model;
$("threshold").value = s.threshold;
$("thresholdVal").textContent = s.threshold;
document.querySelector(`input[name=mode][value=${s.mode}]`).checked = true;
$("fetchBody").checked = s.fetchBody;
$("site-naver").checked = s.sites.naver;
$("site-google").checked = s.sites.google;

$("threshold").addEventListener("input", (e) => ($("thresholdVal").textContent = e.target.value));

$("save").addEventListener("click", async () => {
  await saveSettings({
    apiKey: $("apiKey").value.trim(),
    model: $("model").value,
    threshold: Number($("threshold").value),
    mode: document.querySelector("input[name=mode]:checked").value,
    fetchBody: $("fetchBody").checked,
    sites: { naver: $("site-naver").checked, google: $("site-google").checked },
  });
  status("저장했어요. 검색 페이지를 새로고침하면 적용돼요.");
});

$("clearCache").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "clearCache" });
  status("캐시를 비웠어요.");
});
