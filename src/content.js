// No AI Smell — 지금 보고 있는 페이지의 "주요 콘텐츠" 하나만 판별해서 대기오염 표시처럼 보여줍니다.
//  - 검색 결과 목록(네이버·구글): 판별하지 않음. 이미 판별한 글에만 캐시 배지 (토큰 0)
//  - 구글 이미지 검색: 썸네일 수십 개는 건드리지 않고, 클릭해서 크게 연 이미지 한 장만
//  - 유튜브 영상: 제목·설명·자막(가능하면)
//  - 블로그·카페 등 자동 사이트: 본문을 뽑아서 자동 판별 / 그 밖의 긴 글: "판별하기" 버튼
//  - 어디서나: 이미지 우클릭 → "이 이미지 AI 판별"
(() => {
  if (window.__nasLoaded) return;
  window.__nasLoaded = true;

  const MIN_TEXT_AUTO = 400; // 자동 판별에 필요한 최소 본문 길이(자)
  const MIN_TEXT_BUTTON = 800; // 그 밖의 사이트에서 버튼을 띄울 최소 길이
  const isTop = window === window.top;
  const host = location.hostname;

  const send = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) =>
          resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : res),
        );
      } catch (e) {
        resolve({ error: String(e) });
      }
    });

  const clean = (s) => (s || "").replace(/새 창 열림/g, "").replace(/[\u200b\ufeff]/g, "").replace(/\s+/g, " ").trim();

  function levelOf(score) {
    if (score >= 70) return { key: "worst", label: "매우나쁨", emoji: "🔴" };
    if (score >= 50) return { key: "bad", label: "나쁨", emoji: "🟠" };
    if (score >= 30) return { key: "normal", label: "보통", emoji: "🟡" };
    return { key: "good", label: "좋음", emoji: "🟢" };
  }
  const CONF = { low: "확신 낮음", medium: "확신 보통", high: "확신 높음" };

  // 판별하지 않을 곳 (개인정보가 많거나 의미 없는 곳)
  const SKIP_HOSTS =
    /(^|\.)(mail\.google\.com|docs\.google\.com|drive\.google\.com|accounts\.google\.com|mail\.naver\.com|nid\.naver\.com|chromewebstore\.google\.com|claude\.ai|localhost)$/;
  if (SKIP_HOSTS.test(host) || location.protocol === "chrome-extension:") return;

  const hostMatches = (list) => list.some((h) => host === h || host.endsWith(`.${h}`));

  // ---------- 페이지 종류 ----------

  const isNaverSearch = /(^|\.)search\.naver\.com$/.test(host);
  const isGoogle = /(^|\.)google\.[a-z.]+$/.test(host);
  const params = new URLSearchParams(location.search);
  const isGoogleSearch = isGoogle && location.pathname === "/search";
  const isGoogleImages = isGoogleSearch && (params.get("tbm") === "isch" || params.get("udm") === "2");
  const isYouTube = /(^|\.)youtube\.com$/.test(host);

  // ---------- 대기오염 게이지 (Shadow DOM으로 페이지 CSS와 분리) ----------

  let gauge = null;

  function ensureGauge() {
    if (gauge) return gauge;
    const hostEl = document.createElement("div");
    hostEl.id = "nas-gauge-host";
    hostEl.style.cssText = "all: initial; position: fixed; top: 12px; right: 12px; z-index: 2147483647;";
    const root = hostEl.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .wrap { font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; color: #111827; }
        .pill { display: flex; align-items: center; gap: 8px; padding: 7px 12px; border-radius: 999px; cursor: pointer;
                background: #fff; box-shadow: 0 2px 12px rgba(0,0,0,.18); border: 2px solid var(--c, #d1d5db); user-select: none; }
        .dot { width: 12px; height: 12px; border-radius: 50%; background: var(--c, #d1d5db); flex: none; }
        .lvl { font-weight: 700; color: var(--c-text, #374151); }
        .pct { color: #374151; }
        .x { margin-left: 2px; color: #9ca3af; font-size: 15px; line-height: 1; padding: 0 2px; }
        .x:hover { color: #111827; }
        .panel { margin-top: 8px; width: 300px; padding: 12px 14px; border-radius: 12px; background: #fff; box-shadow: 0 6px 24px rgba(0,0,0,.18); display: none; }
        .open .panel { display: block; }
        .scale { display: flex; height: 8px; border-radius: 4px; overflow: hidden; margin: 6px 0 2px; position: relative; }
        .scale i { flex: 1; } .s1 { background: #22a06b; } .s2 { background: #e2b203; } .s3 { background: #f18d13; } .s4 { background: #e34935; }
        .needle { position: absolute; top: -3px; width: 3px; height: 14px; background: #111827; border-radius: 2px; transform: translateX(-1px); }
        .legend { display: flex; justify-content: space-between; font-size: 11px; color: #6b7280; }
        .reason { margin: 10px 0 6px; }
        ul { margin: 0; padding-left: 18px; color: #374151; }
        .meta { margin-top: 8px; font-size: 11px; color: #6b7280; }
        .tag { display: inline-block; margin-top: 6px; padding: 1px 8px; border-radius: 999px; background: #efe9ff; color: #5b3cc4; font-size: 12px; font-weight: 600; }
        .btns { display: flex; gap: 6px; margin-top: 10px; }
        button { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 6px; border: 1px solid #d1d5db; background: #fff; cursor: pointer; color: #111827; }
        button:hover { background: #f3f4f6; }
        .spin { width: 12px; height: 12px; border: 2px solid #d1d5db; border-top-color: #6b7280; border-radius: 50%; animation: r 0.8s linear infinite; }
        @keyframes r { to { transform: rotate(360deg); } }
        @media (prefers-color-scheme: dark) {
          .wrap { color: #f3f4f6; } .pill, .panel, button { background: #1f2937; color: #f3f4f6; } .pct, ul { color: #d1d5db; }
          .lvl { color: var(--c, #e5e7eb); } button { border-color: #4b5563; } button:hover { background: #374151; } .needle { background: #f3f4f6; }
        }
      </style>
      <div class="wrap"><div class="pill"></div><div class="panel"></div></div>`;
    (document.body || document.documentElement).append(hostEl);
    const wrap = root.querySelector(".wrap");
    const pill = root.querySelector(".pill");
    const panel = root.querySelector(".panel");
    pill.addEventListener("click", (e) => {
      if (e.target.closest(".x")) {
        hostEl.remove();
        gauge = null;
        return;
      }
      if (gauge.onPillClick) gauge.onPillClick();
      else wrap.classList.toggle("open");
    });
    gauge = { hostEl, wrap, pill, panel, onPillClick: null };
    return gauge;
  }

  const COLORS = { good: "#22a06b", normal: "#e2b203", bad: "#f18d13", worst: "#e34935" };
  const TEXT_COLORS = { good: "#17733a", normal: "#8a6a00", bad: "#b3600b", worst: "#b42318" };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function gaugeIdle(label, onClick) {
    const g = ensureGauge();
    g.wrap.classList.remove("open");
    g.pill.style.removeProperty("--c");
    g.pill.innerHTML = `<span class="dot"></span><span class="pct">${esc(label)}</span><span class="x" title="닫기">×</span>`;
    g.onPillClick = onClick;
  }

  function gaugePending(what) {
    const g = ensureGauge();
    g.wrap.classList.remove("open");
    g.pill.style.removeProperty("--c");
    g.pill.innerHTML = `<span class="spin"></span><span class="pct">${esc(what)} AI 판별 중…</span><span class="x" title="닫기">×</span>`;
    g.onPillClick = () => {};
  }

  function gaugeError(msg, retry) {
    const g = ensureGauge();
    g.pill.style.removeProperty("--c");
    g.pill.innerHTML = `<span class="dot"></span><span class="pct">판별 못 함</span><span class="x" title="닫기">×</span>`;
    g.panel.innerHTML = `<div class="reason">${esc(msg)}</div><div class="btns">${retry ? '<button data-a="retry">다시 시도</button>' : ""}<button data-a="options">설정</button></div>`;
    g.wrap.classList.add("open");
    g.onPillClick = null;
    bindPanelButtons(g, retry);
  }

  function gaugeResult(r, { what, cached, retry }) {
    const g = ensureGauge();
    const lv = levelOf(r.score);
    g.pill.style.setProperty("--c", COLORS[lv.key]);
    g.pill.style.setProperty("--c-text", TEXT_COLORS[lv.key]);
    g.pill.innerHTML = `<span class="dot"></span><span class="lvl">${lv.label}</span><span class="pct">${esc(what)} AI 작성 확률 ${r.score}%</span><span class="x" title="닫기">×</span>`;
    g.panel.innerHTML = `
      <div class="scale"><i class="s1"></i><i class="s2"></i><i class="s3"></i><i class="s4"></i><span class="needle" style="left:${r.score}%"></span></div>
      <div class="legend"><span>좋음</span><span>보통</span><span>나쁨</span><span>매우나쁨</span></div>
      <div class="reason">${esc(r.reason)}</div>
      ${r.signals?.length ? `<ul>${r.signals.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}
      ${r.sponsored ? '<span class="tag">💰 광고/협찬 의심</span>' : ""}
      <div class="meta">${CONF[r.confidence] || ""} · ${esc(r.provider === "api" ? "API" : "구독")} ${esc(r.model || "")}${cached ? " · 저장된 결과" : ""}</div>
      <div class="btns"><button data-a="retry">다시 판별</button><button data-a="options">설정</button></div>`;
    g.onPillClick = null;
    bindPanelButtons(g, retry);
  }

  function bindPanelButtons(g, retry) {
    g.panel.querySelector('[data-a="retry"]')?.addEventListener("click", () => retry?.());
    g.panel.querySelector('[data-a="options"]')?.addEventListener("click", () => send({ type: "openOptions" }));
  }

  async function runAnalysis(content, what, { force = false } = {}) {
    gaugePending(what);
    const res = await send({ type: "analyze", content, force });
    const retry = () => runAnalysis(content, what, { force: true });
    if (!res || res.error) {
      if (res?.code === "disabled") return gauge?.hostEl.remove();
      return gaugeError(res?.error || "알 수 없는 오류", res?.code === "needsSetup" ? null : retry);
    }
    gaugeResult(res.result, { what, cached: res.cached, retry });
  }

  // ---------- 본문 추출 ----------

  const BODY_SELECTORS = [
    ".se-main-container", // 네이버 블로그 스마트에디터
    "#postViewArea",
    ".post-view",
    "#tt-body-page .contents_style", // 티스토리
    ".tt_article_useless_p_margin",
    ".entry-content",
    ".article_view",
    "#articleBodyContents",
    "#dic_area", // 네이버 뉴스
    "article",
    "[role=main]",
    "main",
  ];

  function textOf(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll("script,style,noscript,nav,header,footer,aside,form,button,iframe,svg,[aria-hidden=true],.comment,#comments,.reply").forEach((n) => n.remove());
    return (c.innerText || c.textContent || "")
      .replace(/[\u200b\ufeff]/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n")
      .trim();
  }

  // 알려진 본문 영역 → 없으면 문단(p) 밀도가 가장 높은 요소
  function extractMain() {
    for (const sel of BODY_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) {
        const t = textOf(el);
        if (t.length >= MIN_TEXT_AUTO) return t;
      }
    }
    const scores = new Map();
    for (const p of document.querySelectorAll("p, .se-text-paragraph, li")) {
      const len = clean(p.textContent).length;
      if (len < 25) continue;
      const parent = p.parentElement;
      if (!parent) continue;
      scores.set(parent, (scores.get(parent) || 0) + len);
      const gp = parent.parentElement;
      if (gp) scores.set(gp, (scores.get(gp) || 0) + len / 2);
    }
    let best = null;
    let bestScore = 0;
    for (const [el, s] of scores) if (s > bestScore) [best, bestScore] = [el, s];
    return best ? textOf(best) : "";
  }

  function pageTitle() {
    // og:title이 사이트 이름이 아닌 실제 글 제목인 경우가 많아 우선 사용
    return clean(
      document.querySelector(".se-title-text, .se_title, .pcol1")?.textContent ||
        document.querySelector('meta[property="og:title"]')?.content ||
        document.querySelector("article h1, main h1, h1")?.textContent ||
        document.title,
    ).slice(0, 200);
  }

  // ---------- 일반 글 페이지 ----------

  function handleArticle(settings) {
    // 작은 iframe(광고·위젯)은 무시. 네이버 블로그처럼 본문이 큰 iframe 안에 있으면 그 안에서 동작
    if (!isTop && (window.innerWidth < 500 || window.innerHeight < 300)) return;
    const text = extractMain();
    const auto = hostMatches(settings.autoHosts);
    if (text.length < (auto ? MIN_TEXT_AUTO : MIN_TEXT_BUTTON)) return;
    const content = { kind: auto ? "article" : "generic", url: location.href, host, title: pageTitle(), text };
    if (auto) runAnalysis(content, "글");
    else if (settings.showButtonElsewhere) {
      // 먼저 저장된 결과가 있는지만 확인 (토큰 0)
      send({ type: "lookup", urls: [location.href] }).then((res) => {
        const r = res?.results?.[location.href];
        if (r) gaugeResult(r, { what: "글", cached: true, retry: () => runAnalysis(content, "글", { force: true }) });
        else gaugeIdle("🌫 이 글 AI 판별하기", () => runAnalysis(content, "글"));
      });
    }
  }

  // ---------- 유튜브 ----------

  async function fetchTranscript(videoId) {
    try {
      const html = await (await fetch(`/watch?v=${videoId}`, { credentials: "include" })).text();
      const m = /"captionTracks":(\[.*?\])/.exec(html);
      if (!m) return "";
      const tracks = JSON.parse(m[1]);
      const track = tracks.find((t) => t.languageCode === "ko") || tracks[0];
      if (!track?.baseUrl) return "";
      const json = await (await fetch(`${track.baseUrl}&fmt=json3`)).json();
      return (json.events || [])
        .flatMap((e) => (e.segs || []).map((s) => s.utf8))
        .join("")
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      return ""; // 자막을 못 가져와도 제목·설명으로 판별
    }
  }

  let ytLast = null;
  async function handleYouTube() {
    if (!isTop) return;
    const v = new URLSearchParams(location.search).get("v");
    if (location.pathname !== "/watch" || !v) {
      ytLast = null;
      gauge?.hostEl.remove();
      gauge = null;
      return;
    }
    if (ytLast === v) return;
    ytLast = v;
    gaugePending("영상");
    // 제목·설명이 SPA로 바뀔 시간을 줌
    await new Promise((r) => setTimeout(r, 2500));
    if (ytLast !== v) return;
    const title = clean(document.querySelector("h1.ytd-watch-metadata, #title h1")?.textContent || document.title.replace(/ - YouTube$/, ""));
    const channel = clean(document.querySelector("#owner #channel-name, ytd-channel-name")?.textContent);
    const desc = clean(
      document.querySelector("#description-inline-expander, #description")?.textContent ||
        document.querySelector('meta[name="description"]')?.content,
    );
    const transcript = await fetchTranscript(v);
    runAnalysis(
      {
        kind: "youtube",
        url: `https://www.youtube.com/watch?v=${v}`,
        host,
        title,
        meta: `채널: ${channel || "알 수 없음"}${transcript ? "" : " · 자막 없음(제목·설명만으로 판단)"}`,
        text: `[설명]\n${desc.slice(0, 2000)}\n\n[자막]\n${transcript || "(없음)"}`,
      },
      "영상",
    );
  }

  // ---------- 이미지 ----------

  function analyzeImage(imageUrl, caption) {
    if (!imageUrl || imageUrl.startsWith("blob:")) {
      gaugeError("이 이미지는 주소를 가져올 수 없어서 판별할 수 없어요.");
      return;
    }
    runAnalysis({ kind: "image", imageUrl, url: location.href, host, title: clean(caption).slice(0, 200) }, "이미지");
  }

  // 구글 이미지 검색: 클릭해서 미리보기가 열리면 가장 큰 이미지 한 장만
  function handleGoogleImages() {
    gaugeIdle("🖼 이미지를 클릭하면 그 한 장만 판별해요", () => {});
    let lastSrc = null;
    document.addEventListener(
      "click",
      () => {
        setTimeout(() => {
          const imgs = [...document.images].filter((im) => {
            const r = im.getBoundingClientRect();
            return r.width >= 250 && r.height >= 150 && r.bottom > 0 && r.top < innerHeight && /^https?:|^data:image/.test(im.currentSrc || im.src);
          });
          if (!imgs.length) return;
          // 원본 사이트 이미지 > 구글 썸네일(gstatic), 그다음 큰 순서
          imgs.sort((a, b) => {
            const ga = /gstatic\.com/.test(a.currentSrc || a.src) ? 1 : 0;
            const gb = /gstatic\.com/.test(b.currentSrc || b.src) ? 1 : 0;
            return ga - gb || b.width * b.height - a.width * a.height;
          });
          const img = imgs[0];
          const src = img.currentSrc || img.src;
          if (src === lastSrc) return;
          lastSrc = src;
          analyzeImage(src, img.alt);
        }, 1500);
      },
      true,
    );
  }

  // ---------- 검색 결과 페이지: 캐시 배지만 ----------

  function collectSearchLinks() {
    const out = [];
    if (isNaverSearch) {
      for (const box of document.querySelectorAll('[data-template-id="ugcItem"]')) {
        const a = box.querySelector("a .sds-comps-text-type-headline1")?.closest("a") || box.querySelector('a[data-heatmap-target=".tit"]');
        if (a) out.push(a);
      }
      out.push(...document.querySelectorAll("a.title_link, a.api_txt_lines.total_tit, a.link_tit"));
    } else if (isGoogleSearch) {
      for (const h3 of document.querySelectorAll("#search a h3, #rso a h3")) out.push(h3.closest("a"));
    }
    return out.filter((a) => a && !a.dataset.nas && /^https?:/.test(a.href));
  }

  async function badgeSearchResults() {
    const links = collectSearchLinks();
    if (!links.length) return;
    links.forEach((a) => (a.dataset.nas = "1"));
    const res = await send({ type: "lookup", urls: links.map((a) => a.href) });
    for (const a of links) {
      const r = res?.results?.[a.href];
      if (!r) continue;
      const lv = levelOf(r.score);
      const b = document.createElement("span");
      b.className = `nas-badge nas-${lv.key}`;
      b.textContent = `${lv.emoji} AI ${r.score}%`;
      b.title = `No AI Smell (전에 판별한 결과)\n${lv.label} · ${r.reason}`;
      a.insertAdjacentElement("beforebegin", b);
    }
  }

  // ---------- 시작 ----------

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "analyzeImage") analyzeImage(msg.imageUrl, "");
  });

  (async () => {
    const settings = await send({ type: "getSettings" });
    if (!settings || settings.error || !settings.enabled) return;

    if (isGoogleImages) return isTop && handleGoogleImages();
    if (isNaverSearch || isGoogleSearch) {
      if (!isTop || !settings.searchBadges) return;
      badgeSearchResults();
      let t;
      new MutationObserver(() => {
        clearTimeout(t);
        t = setTimeout(badgeSearchResults, 800);
      }).observe(document.body, { childList: true, subtree: true });
      return;
    }
    if (isYouTube) {
      if (!hostMatches(settings.autoHosts)) return;
      handleYouTube();
      document.addEventListener("yt-navigate-finish", handleYouTube);
      return;
    }
    if (isGoogle) return; // 구글의 다른 페이지(지도 등)는 건너뜀
    handleArticle(settings);
  })();
})();
