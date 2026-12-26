import { PROVIDERS, loadSettings, saveSettings } from "./settings.js";

const $ = (id) => document.getElementById(id);
const s = await loadSettings();
$("enabled").checked = s.enabled;
$("provider").textContent = `판별: ${PROVIDERS[s.provider]}${s.provider === "api" && !s.apiKey ? " — ⚠️ API 키 없음" : ""}`;

const usd = (n) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
async function render() {
  const { stats = { requests: 0, apiCostUSD: 0, subscriptionEquivUSD: 0 }, daily = {} } = await chrome.storage.local.get(["stats", "daily"]);
  const todayStr = new Date().toLocaleDateString("sv-SE");
  $("today").textContent = `${daily.date === todayStr ? daily.count : 0} / ${s.dailyLimit}`;
  $("req").textContent = stats.requests.toLocaleString();
  $("api").textContent = usd(stats.apiCostUSD || 0);
  $("sub").textContent = usd(stats.subscriptionEquivUSD || 0);
}
render();

$("enabled").addEventListener("change", (e) => saveSettings({ enabled: e.target.checked }));
$("openOptions").addEventListener("click", () => chrome.runtime.openOptionsPage());
$("resetStats").addEventListener("click", async () => {
  await chrome.storage.local.remove("stats");
  render();
});
