// No AI Smell — 검색 결과 페이지에서 결과를 수집하고 판별 결과를 표시합니다.
(() => {
  const BATCH_SIZE = 6; // Claude 요청 한 번에 묶는 글 수
  const MARK = "data-nas"; // 이미 처리한 결과 컨테이너 표시
  const host = location.hostname;
  const site = host.includes("naver.com") ? "naver" : host.includes("google.") ? "google" : null;
  if (!site) return;

  let settings = null;
  const seenUrls = new Set();

  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : res));
      } catch (e) {
        resolve({ error: String(e) });
      }
    });

  const clean = (s) => (s || "").replace(/\s+/g, " ").replace(/새 창 열림/g, "").trim();

  // ---------- 결과 수집 (사이트별) ----------

  // 광고 클릭 추적 링크: 절대 가져오거나 판별 요청하지 않음 (광고 클릭으로 집계될 수 있음)
  const AD_HOSTS = /(^|\.)(ader\.naver\.com|adcr\.naver\.com|googleadservices\.com|doubleclick\.net)$/;
  const isAdUrl = (u) => {
    try {
      const x = new URL(u);
      return AD_HOSTS.test(x.hostname) || (x.hostname.startsWith("www.google.") && x.pathname === "/aclk");
    } catch {
      return false;
    }
  };

  const UGC_HOSTS = /(^|\.)(blog\.naver\.com|post\.naver\.com|cafe\.naver\.com|in\.naver\.com|tistory\.com|brunch\.co\.kr|velog\.io|medium\.com|egloos\.com|blog\.daum\.net)$/;

  function collectNaver() {
    const found = [];
    // 2025~ 네이버 SDS 레이아웃: 블로그/카페 결과 하나가 ugcItem 템플릿
    for (const box of document.querySelectorAll('[data-template-id="ugcItem"]')) {
      if (box.hasAttribute(MARK)) continue;
      const titleEl =
        box.querySelector("a .sds-comps-text-type-headline1")?.closest("a") ||
        box.querySelector('a[data-heatmap-target=".tit"], a[data-heatmap-target=".link"]');
      if (!titleEl) continue;
      const snippetEl = box.querySelector(".sds-comps-text-type-body1");
      found.push({
        box,
        anchor: titleEl,
        url: titleEl.href,
        title: clean(titleEl.textContent),
        snippet: clean(snippetEl?.textContent).slice(0, 400),
        ad: !!box.querySelector('[data-heatmap-target="articleSourceJSX_adtag"]'),
      });
    }
    // 예전 레이아웃 / 그 밖의 영역: 블로그류 링크를 찾아 가까운 li를 컨테이너로
    for (const a of document.querySelectorAll("a.title_link, a.api_txt_lines.total_tit, a.link_tit")) {
      const box = a.closest("li") || a.parentElement;
      if (!box || box.hasAttribute(MARK) || box.closest('[data-template-id="ugcItem"]')) continue;
      let h;
      try {
        h = new URL(a.href).hostname;
      } catch {
        continue;
      }
      if (!UGC_HOSTS.test(h)) continue;
      const snippetEl = box.querySelector(".dsc_link, .api_txt_lines.dsc_txt, .total_dsc");
      found.push({ box, anchor: a, url: a.href, title: clean(a.textContent), snippet: clean(snippetEl?.textContent).slice(0, 400) });
    }
    return found;
  }

  function collectGoogle() {
    const found = [];
    const root = document.getElementById("search") || document.getElementById("rso") || document.body;
    for (const h3 of root.querySelectorAll("a h3")) {
      const a = h3.closest("a");
      if (!a || !a.href.startsWith("http")) continue;
      let h;
      try {
        h = new URL(a.href).hostname;
      } catch {
        continue;
      }
      if (/(^|\.)google\./.test(h) || /youtube\.com$/.test(h)) continue;
      const box = a.closest(".MjjYud") || a.closest(".g") || a.closest("[data-hveid]") || a.parentElement;
      if (!box || box.hasAttribute(MARK)) continue;
      const title = clean(h3.textContent);
      const snippet = clean(box.innerText).replace(title, "").slice(0, 400);
      found.push({ box, anchor: a, url: a.href, title, snippet });
    }
    return found;
  }

  // ---------- 표시 ----------

  function makeBadge(state, text, tip) {
    const el = document.createElement("span");
    el.className = `nas-badge nas-${state}`;
    el.textContent = text;
    if (tip) el.title = tip;
    return el;
  }

  function placeBadge(item, badge) {
    item.badge?.remove();
    item.badge = badge;
    item.anchor.insertAdjacentElement("beforebegin", badge);
  }

  function applyResult(item, r) {
    const { threshold, mode } = settings;
    const flagged = r.score >= threshold;
    const mixed = !flagged && r.score >= Math.max(40, threshold - 30);
    const state = flagged ? "ai" : mixed ? "mixed" : "human";
    const label = flagged ? `🤖 AI 의심 ${r.score}` : mixed ? `🤔 애매 ${r.score}` : `✍️ 사람 ${r.score}`;
    const tip = `${r.reason}${r.withBody ? "" : "\n(본문을 못 가져와 제목·요약만으로 판단)"}`;
    const badge = makeBadge(state, label, tip);
    if (r.sponsored || item.ad) {
      const sp = makeBadge("sponsored", "💰 광고/협찬");
      badge.append(sp);
    }
    placeBadge(item, badge);

    item.box.classList.remove("nas-dim", "nas-hidden");
    item.toggle?.remove();
    if (!flagged || mode === "badge") return;
    if (mode === "dim") {
      item.box.classList.add("nas-dim");
    } else if (mode === "hide") {
      item.box.classList.add("nas-hidden");
      const t = document.createElement("button");
      t.type = "button";
      t.className = "nas-toggle";
      t.textContent = `🤖 AI 의심 글 숨김 (${r.score}) — ${item.title.slice(0, 40)} · 펼치기`;
      t.title = r.reason;
      t.addEventListener("click", () => {
        item.box.classList.remove("nas-hidden");
        t.remove();
      });
      item.box.insertAdjacentElement("beforebegin", t);
      item.toggle = t;
    }
  }

  let keyNoticeShown = false;
  function showNotice(text) {
    if (keyNoticeShown) return;
    keyNoticeShown = true;
    const n = document.createElement("div");
    n.className = "nas-notice";
    n.textContent = `No AI Smell: ${text}`;
    n.addEventListener("click", () => n.remove());
    document.body.append(n);
    setTimeout(() => n.remove(), 8000);
  }

  async function runBatch(batch) {
    const res = await send({
      type: "analyze",
      items: batch.map(({ url, title, snippet }) => ({ url, title, snippet })),
    });
    if (!res || res.error) {
      for (const it of batch) {
        seenUrls.delete(it.url); // 다음 스캔 때 다시 시도할 수 있게
        it.box.removeAttribute(MARK);
        it.badge?.remove();
      }
      if (res?.needsKey) showNotice("옵션에서 Claude API 키를 입력하면 검색 결과를 판별해요. (확장 아이콘 → 옵션)");
      else if (res?.error && !res.disabled) showNotice(res.error);
      return;
    }
    for (const it of batch) {
      const r = res.results?.[it.url];
      if (r) applyResult(it, r);
      else placeBadge(it, makeBadge("error", "판별 실패"));
    }
  }

  async function scan() {
    if (!settings?.enabled || !settings.hasKey || !settings.sites?.[site]) return;
    let items = (site === "naver" ? collectNaver() : collectGoogle()).filter((it) => {
      if (!it.url || !it.title || seenUrls.has(it.url)) {
        it.box.setAttribute(MARK, "dup");
        return false;
      }
      seenUrls.add(it.url);
      it.box.setAttribute(MARK, "1");
      return true;
    });
    const ads = items.filter((it) => it.ad || isAdUrl(it.url));
    for (const it of ads) placeBadge(it, makeBadge("sponsored", "💰 광고", "검색 광고 영역이라 판별하지 않았어요."));
    items = items.filter((it) => !ads.includes(it));
    if (!items.length) return;
    for (const it of items) placeBadge(it, makeBadge("pending", "AI 판별 중…"));
    const batches = [];
    for (let i = 0; i < items.length; i += BATCH_SIZE) batches.push(items.slice(i, i + BATCH_SIZE));
    await Promise.all(batches.map(runBatch));
  }

  let timer = null;
  const scheduleScan = () => {
    clearTimeout(timer);
    timer = setTimeout(scan, 600);
  };

  (async () => {
    settings = await send({ type: "getSettings" });
    if (!settings || settings.error || !settings.enabled) return;
    if (!settings.hasKey) {
      showNotice("옵션에서 Claude API 키를 입력하면 검색 결과를 판별해요. (확장 아이콘 → 옵션)");
      return;
    }
    scan();
    // 무한 스크롤·탭 전환 등으로 결과가 추가되면 다시 스캔
    new MutationObserver((muts) => {
      if (muts.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && !String(n.className).startsWith("nas-")))) scheduleScan();
    }).observe(document.body, { childList: true, subtree: true });
  })();
})();
