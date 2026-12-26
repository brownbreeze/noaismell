import { MODELS, loadSettings, saveSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const s = await loadSettings();
$("enabled").checked = s.enabled;
$("keyWarn").hidden = !!s.apiKey;

async function renderStats() {
  const { stats = { requests: 0, inputTokens: 0, outputTokens: 0, costUSD: 0 } } = await chrome.storage.local.get("stats");
  $("req").textContent = stats.requests.toLocaleString();
  $("tok").textContent = `${stats.inputTokens.toLocaleString()} / ${stats.outputTokens.toLocaleString()}`;
  $("cost").textContent = `$${stats.costUSD.toFixed(stats.costUSD < 1 ? 4 : 2)} · ${MODELS[s.model]?.label.split(" (")[0] ?? s.model}`;
}
renderStats();

$("enabled").addEventListener("change", (e) => saveSettings({ enabled: e.target.checked }));
$("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("resetStats").addEventListener("click", async () => {
  await chrome.storage.local.remove("stats");
  renderStats();
});
