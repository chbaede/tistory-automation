// 스마트인포 데스크 — 티스토리 복지 정책 자동화 대시보드 (정적 GitHub Pages)

const STORAGE_KEY = "sid_published_posts_v1";
const SKIPPED_STORAGE_KEY = "sid_skipped_posts_v1";
const CHANNEL_STORAGE_KEY = "sid_channel_done_v1";
const INSIGHT_STORAGE_KEY = "sid_en_insights_v1";
const THEME_STORAGE_KEY = "sid_theme_v1";
const VAULT_LOCAL_KEY = "sid_vault_pw_v1";
const VAULT_SESSION_KEY = "sid_vault_pw_session_v1";
const VAULT_ALG = "PBKDF2-SHA256+AES-256-CBC+HMAC-SHA256";
const VAULT_DOMAIN_SEP = new TextEncoder().encode("sid-vault-v1");

const state = {
  settings: null,
  vaultEnabled: false,
  vaultPassword: null,
  vaultBaseKey: null,
  vaultBaseKeyPw: null,
  postsIndex: [],
  runs: [],
  runsUpdatedAt: "",
  usage: null,
  history: [],
  historyLoaded: false,
  settingsViewLoaded: false,
  selectedPostId: null,
  postCache: new Map(),
  activeView: "posts",
  activePostTab: "preview",
  filterBlog: "all",
  filterQuery: "",
  filterMonth: "all",
  filterCategory: "all",
  filterStatus: "pending",
  publishedMap: loadPublishedMap(),
  skippedMap: loadSkippedMap(),
  channelMap: loadChannelMap(),
  insightMap: loadInsightMap(),
  textFileCache: new Map(),
};

function loadChannelMap() {
  try {
    return JSON.parse(localStorage.getItem(CHANNEL_STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveChannelMap() {
  localStorage.setItem(CHANNEL_STORAGE_KEY, JSON.stringify(state.channelMap));
}

function isChannelDone(postId, ch) {
  return Boolean(state.channelMap[postId]?.[ch]);
}

function toggleChannelDone(postId, ch) {
  if (!state.channelMap[postId]) state.channelMap[postId] = {};
  state.channelMap[postId][ch] = !state.channelMap[postId][ch];
  saveChannelMap();
  if (state.selectedPostId === postId && state.postCache.has(postId)) {
    renderPostDetail(state.postCache.get(postId));
  }
}

function loadSkippedMap() {
  try {
    return JSON.parse(localStorage.getItem(SKIPPED_STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveSkippedMap() {
  try {
    localStorage.setItem(SKIPPED_STORAGE_KEY, JSON.stringify(state.skippedMap));
  } catch {
    // 무시
  }
}

function isSkipped(postId) {
  return Boolean(state.skippedMap[postId]);
}

function getDbPostStatus(postId) {
  const entry = state.postsIndex.find((p) => p.id === postId);
  const st = entry?.status;
  if (st === "published" || st === "skipped") return st;
  return null;
}

function getPostStatus(postId) {
  // 1순위: 데이터베이스(posts-index.json)에 저장된 상태
  const dbStatus = getDbPostStatus(postId);
  if (dbStatus) return dbStatus;
  // 2순위: 브라우저 localStorage에 저장된 상태
  if (isPublished(postId)) return "published";
  if (isSkipped(postId)) return "skipped";
  return "pending";
}

function isEffectivePublished(postId) {
  return getPostStatus(postId) === "published";
}

function isEffectiveSkipped(postId) {
  return getPostStatus(postId) === "skipped";
}

function applyTheme(theme) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // 무시
  }
  const deskBtn = document.getElementById("btn-theme-desktop");
  const mobBtn = document.getElementById("btn-theme-mobile");
  if (deskBtn) deskBtn.textContent = next === "dark" ? "☀️ 라이트 모드" : "🌙 다크 모드";
  if (mobBtn) mobBtn.textContent = next === "dark" ? "☀️" : "🌙";
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    saved = null;
  }
  const initial = saved || (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  applyTheme(initial);
}

function getStatusBadgeHtml(status) {
  if (status === "published") return `<span class="status-tag published">발행 완료</span>`;
  if (status === "skipped") return `<span class="status-tag skipped">발행 제외</span>`;
  return `<span class="status-tag pending">발행 대기</span>`;
}

function loadInsightMap() {
  try {
    return JSON.parse(localStorage.getItem(INSIGHT_STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveInsight(postId, text) {
  state.insightMap[postId] = text;
  try {
    localStorage.setItem(INSIGHT_STORAGE_KEY, JSON.stringify(state.insightMap));
  } catch {
    // 무시
  }
}

const LEGACY_BLOG_ALIAS = { ko: "smartinfo-desk", en: "global-policy" };

function getBlogs() {
  if (state.settings?.blogs?.length) return state.settings.blogs;
  return [
    {
      id: "smartinfo-desk",
      title: "SmartInfo Desk",
      lang: "ko",
      url: "https://smartinfo-desk.tistory.com/",
      new_post_url: "https://smartinfo-desk.tistory.com/manage/newpost",
      categories: [],
    },
    {
      id: "global-policy",
      title: "Global Policy",
      lang: "en",
      url: "https://global-policy.tistory.com/",
      new_post_url: "https://global-policy.tistory.com/manage/newpost",
      categories: [],
    },
  ];
}

function getPostBlogId(post) {
  const raw = (post?.blog || "").trim();
  if (raw && LEGACY_BLOG_ALIAS[raw]) return LEGACY_BLOG_ALIAS[raw];
  if (raw) return raw;
  return post?.lang === "en" ? "global-policy" : "smartinfo-desk";
}

function getBlogMeta(blogIdOrPost) {
  const id = typeof blogIdOrPost === "string"
    ? (LEGACY_BLOG_ALIAS[blogIdOrPost] || blogIdOrPost)
    : getPostBlogId(blogIdOrPost);
  const blogs = getBlogs();
  return blogs.find((b) => b.id === id) || blogs[0];
}

function getBlogBadgeHtml(blogIdOrPost) {
  const meta = getBlogMeta(blogIdOrPost);
  const cls = meta.lang === "en" ? "en" : "ko";
  return `<span class="lang-badge ${cls}">${escapeHtml(meta.title)}</span>`;
}

function loadPublishedMap() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function savePublishedMap() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.publishedMap));
  } catch {
    // 저장 공간 제한 시 무시
  }
}

function isPublished(postId) {
  return Boolean(state.publishedMap[postId]);
}

function togglePublished(postId) {
  if (getDbPostStatus(postId)) {
    showToast("이 글의 상태는 데이터베이스에 확정 저장되어 있습니다.");
    return;
  }
  if (state.publishedMap[postId]) {
    delete state.publishedMap[postId];
    showToast("발행 대기 상태로 변경했습니다.");
  } else {
    state.publishedMap[postId] = new Date().toISOString();
    delete state.skippedMap[postId];
    saveSkippedMap();
    showToast("발행 완료로 표시했습니다.");
  }
  savePublishedMap();
  renderStats();
  renderPostList();
  if (state.selectedPostId === postId && state.postCache.has(postId)) {
    renderPostDetail(state.postCache.get(postId));
  }
}

function toggleSkipped(postId) {
  if (getDbPostStatus(postId)) {
    showToast("이 글의 상태는 데이터베이스에 확정 저장되어 있습니다.");
    return;
  }
  if (state.skippedMap[postId]) {
    delete state.skippedMap[postId];
    showToast("발행 제외를 해제해 대기 상태로 돌렸습니다.");
  } else {
    state.skippedMap[postId] = new Date().toISOString();
    delete state.publishedMap[postId];
    savePublishedMap();
    showToast("발행 제외로 표시했습니다.");
  }
  saveSkippedMap();
  renderStats();
  renderPostList();
  if (state.selectedPostId === postId && state.postCache.has(postId)) {
    renderPostDetail(state.postCache.get(postId));
  }
}

function decodeBase64Utf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

function stripAdsFromHtml(html) {
  return html
    .replace(/<div class="sid-ad-slot[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildPreviewHtml(htmlWithAds) {
  // 대시보드 도메인에서 애드센스 스크립트가 실행되지 않도록 안전한 시각적 위치 표시 상자로 치환
  const displaySlot = state.settings?.adsense?.display_slot || "9426228178";
  const multiplexSlot = state.settings?.adsense?.multiplex_slot || "3998220215";
  const displayLabel = state.settings?.adsense?.display_comment || "스마트인포_디스플레이광고";

  let displayIdx = 0;
  return htmlWithAds
    .replace(/<div class="sid-ad-slot sid-ad-display"[^>]*>[\s\S]*?<\/div>/gi, () => {
      displayIdx += 1;
      return `<div class="ad-preview-placeholder"><strong>구글 애드센스 디스플레이 광고 #${displayIdx} (${escapeHtml(displayLabel)})</strong>슬롯 ID: ${escapeHtml(displaySlot)} · 실제 HTML 복사 시 정확한 광고 코드가 그대로 포함됩니다.</div>`;
    })
    .replace(/<div class="sid-ad-slot sid-ad-multiplex"[^>]*>[\s\S]*?<\/div>/gi, () => {
      return `<div class="ad-preview-placeholder"><strong>구글 애드센스 하단 멀티플렉스 광고 (autorelaxed)</strong>슬롯 ID: ${escapeHtml(multiplexSlot)} · 글 맨 마지막에 자동 배치됩니다.</div>`;
    })
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatKst(isoStr) {
  if (!isoStr) return "-";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  const tz = state.settings?.cron?.timezone || "Europe/Berlin";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

let toastTimer = null;
function showToast(message) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2300);
}

async function copyText(text, successMsg, triggerBtn = null) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(successMsg);
  }
  if (triggerBtn) {
    const prev = triggerBtn.dataset.origLabel || triggerBtn.textContent;
    triggerBtn.dataset.origLabel = prev;
    triggerBtn.textContent = "✓ 복사됨";
    triggerBtn.classList.add("copied-flash");
    clearTimeout(triggerBtn._copyTimer);
    triggerBtn._copyTimer = setTimeout(() => {
      triggerBtn.textContent = prev;
      triggerBtn.classList.remove("copied-flash");
    }, 1200);
  }
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function isEncryptedEnvelope(obj) {
  return (
    obj &&
    typeof obj === "object" &&
    obj.v === 1 &&
    obj.alg === VAULT_ALG &&
    typeof obj.ct === "string" &&
    typeof obj.mac === "string"
  );
}

async function getPbkdf2BaseKey(password) {
  if (state.vaultBaseKey && state.vaultBaseKeyPw === password) {
    return state.vaultBaseKey;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  state.vaultBaseKey = key;
  state.vaultBaseKeyPw = password;
  return key;
}

async function decryptEnvelope(envelope, password) {
  if (!isEncryptedEnvelope(envelope)) return envelope;
  const salt = b64ToBytes(envelope.salt);
  const iv = b64ToBytes(envelope.iv);
  const expectedMac = b64ToBytes(envelope.mac);
  const ciphertext = b64ToBytes(envelope.ct);
  const iterations = Number(envelope.iter || 200000);

  const keyMaterial = await getPbkdf2BaseKey(password);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    512
  );
  const derived = new Uint8Array(bits);
  const encKeyRaw = derived.slice(0, 32);
  const macKeyRaw = derived.slice(32, 64);

  const macKey = await crypto.subtle.importKey(
    "raw",
    macKeyRaw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const macInput = concatBytes(VAULT_DOMAIN_SEP, salt, iv, ciphertext);
  const valid = await crypto.subtle.verify("HMAC", macKey, expectedMac, macInput);
  if (!valid) {
    throw new Error("비밀번호가 올바르지 않습니다.");
  }

  const aesKey = await crypto.subtle.importKey("raw", encKeyRaw, "AES-CBC", false, ["decrypt"]);
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, aesKey, ciphertext);
  return JSON.parse(new TextDecoder("utf-8").decode(plainBuf));
}

async function fetchJson(path) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${path}${sep}t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path} 불러오기 실패 (${res.status})`);
  const data = await res.json();
  if (isEncryptedEnvelope(data)) {
    if (!state.vaultPassword) throw new Error("잠금 해제가 필요합니다.");
    return decryptEnvelope(data, state.vaultPassword);
  }
  return data;
}

async function fetchTextFile(path) {
  if (state.textFileCache.has(path)) return state.textFileCache.get(path);
  const res = await fetch(`${path}?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${path} 불러오기 실패 (${res.status})`);
  const txt = await res.text();
  state.textFileCache.set(path, txt);
  return txt;
}

// ============================================================================
// 초기 데이터 로드
// ============================================================================
async function loadAllData() {
  state.textFileCache.clear();
  state.postCache.clear();
  state.historyLoaded = false;
  state.settingsViewLoaded = false;

  try {
    // 초기 화면에 꼭 필요한 데이터만 우선 병렬 로드 (모바일 복호화 속도 최적화)
    const [settings, indexData, runsData, usageData] = await Promise.all([
      fetchJson("config/settings.json").catch(() => ({})),
      fetchJson("data/posts-index.json").catch(() => ({ posts: [] })),
      fetchJson("data/runs.json").catch(() => ({ runs: [] })),
      fetchJson("data/usage.json").catch(() => null),
    ]);

    state.settings = settings;
    state.postsIndex = indexData.posts || [];
    state.runs = runsData.runs || [];
    state.runsUpdatedAt = runsData.updated_at || "";
    state.usage = usageData;

    applySettingsLinks();
    populateMonthFilter();
    populateCategoryFilter();
    renderStats();
    renderPostList();
    renderUsage();
    renderRuns();

    const filteredInitial = getFilteredPosts();
    if (filteredInitial.length > 0) {
      const targetId =
        state.selectedPostId && filteredInitial.some((p) => p.id === state.selectedPostId)
          ? state.selectedPostId
          : filteredInitial[0].id;
      const isDesktop = window.innerWidth > 960;
      if (isDesktop || state.selectedPostId) {
        await selectPost(targetId, false);
      }
      schedulePrefetch(filteredInitial.slice(1, 3).map((p) => p.id));
    } else if (state.postsIndex.length > 0) {
      state.selectedPostId = null;
      const doneCnt = state.postsIndex.filter((p) => getPostStatus(p.id) === "published").length;
      document.getElementById("post-detail-content").innerHTML = `
        <div class="detail-empty">
          <p style="margin-bottom:14px;">현재 필터 조건(<strong>${state.filterStatus === "pending" ? "발행 대기" : "선택 필터"}</strong>)에 해당하는 글이 없습니다.</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            ${doneCnt > 0 ? `<button type="button" class="btn-primary" id="btn-empty-show-done">발행 완료 글 보기 (${doneCnt}편)</button>` : ""}
            <button type="button" class="btn-secondary" id="btn-empty-show-all">전체 글 보기 (${state.postsIndex.length}편)</button>
          </div>
        </div>
      `;
      document.getElementById("btn-empty-show-done")?.addEventListener("click", () => applyStatusFilter("published"));
      document.getElementById("btn-empty-show-all")?.addEventListener("click", () => applyStatusFilter("all"));
    } else {
      document.getElementById("post-detail-content").innerHTML =
        `<div class="detail-empty"><p>아직 생성된 블로그 글이 없습니다. 서버 Cron 테스트를 실행하면 자동으로 여기에 표시됩니다.</p></div>`;
    }

    if (state.activeView === "prompts") loadPromptTab();
    if (state.activeView === "cron") loadScriptTab();
    if (state.activeView === "settings") loadSettingsTab();
  } catch (err) {
    showToast(`데이터를 불러오지 못했습니다: ${err.message}`);
  }
}

async function loadSettingsTab() {
  if (!state.historyLoaded) {
    const historyData = await fetchJson("data/topics-history.json").catch(() => ({ topics: [] }));
    state.history = historyData.topics || [];
    state.historyLoaded = true;
  }
  await renderSettingsView();
  state.settingsViewLoaded = true;
}

function applySettingsLinks() {
  const blogs = getBlogs();
  const repoUrl = state.settings?.dashboard?.repo_url || "https://github.com/chbaede/tistory-automation";

  const writeList = document.getElementById("sidebar-write-list");
  if (writeList) {
    writeList.innerHTML = blogs
      .map(
        (b, idx) =>
          `<a class="ext-btn ${idx === 0 ? "primary" : "secondary"}" href="${escapeHtml(b.new_post_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)} 글쓰기</a>`
      )
      .join("");
  }

  const blogLinks = document.getElementById("sidebar-blog-links");
  if (blogLinks) {
    blogLinks.innerHTML = [
      ...blogs.map(
        (b) => `<a href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)}</a>`
      ),
      `<a id="link-github-repo" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>`,
    ].join("");
  }

  updateMobileWriteLink();
}

function updateMobileWriteLink() {
  const mobWrite = document.getElementById("link-mobile-write");
  if (!mobWrite) return;
  const activeBlog =
    state.filterBlog !== "all"
      ? getBlogMeta(state.filterBlog)
      : state.selectedPostId && state.postCache.has(state.selectedPostId)
        ? getBlogMeta(state.postCache.get(state.selectedPostId))
        : getBlogs()[0];
  mobWrite.href = activeBlog.new_post_url;
  mobWrite.textContent = `${activeBlog.title} 쓰기`;
}

function renderBlogFilterTabs() {
  const container = document.getElementById("blog-filter-tabs");
  if (!container) return;
  const blogs = getBlogs();
  const total = state.postsIndex.length;

  const tabs = [
    { id: "all", label: "전체", count: total },
    ...blogs.map((b) => ({
      id: b.id,
      label: b.title,
      count: state.postsIndex.filter((p) => getPostBlogId(p) === b.id).length,
    })),
  ];

  container.innerHTML = tabs
    .map(
      (t) => `
      <button type="button" class="blog-tab ${state.filterBlog === t.id ? "active" : ""}" data-blog="${escapeHtml(t.id)}" role="tab" aria-selected="${state.filterBlog === t.id}">
        ${escapeHtml(t.label)} <span class="blog-tab-cnt">${t.count}</span>
      </button>
    `
    )
    .join("");

  container.querySelectorAll(".blog-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterBlog = btn.dataset.blog;
      renderBlogFilterTabs();
      updateMobileWriteLink();
      populateMonthFilter();
      populateCategoryFilter();
      renderPostList();
      const filtered = getFilteredPosts();
      if (filtered.length > 0 && !filtered.some((p) => p.id === state.selectedPostId)) {
        selectPost(filtered[0].id, false);
      }
    });
  });
}

function getPostMonth(post) {
  const raw = String(post?.date || post?.created_at || "").trim();
  return /^\d{4}-\d{2}/.test(raw) ? raw.slice(0, 7) : "";
}

function populateMonthFilter() {
  const select = document.getElementById("month-filter");
  if (!select) return;
  const current = state.filterMonth || select.value || "all";
  const counts = new Map();
  let totalForBlog = 0;

  state.postsIndex.forEach((p) => {
    const bid = getPostBlogId(p);
    if (state.filterBlog !== "all" && bid !== state.filterBlog) return;
    totalForBlog += 1;
    const ym = getPostMonth(p);
    if (ym) counts.set(ym, (counts.get(ym) || 0) + 1);
  });

  const months = [...counts.keys()].sort((a, b) => b.localeCompare(a));
  select.innerHTML = `<option value="all">전체 월 (${totalForBlog}편)</option>`;
  months.forEach((ym) => {
    const [y, m] = ym.split("-");
    const opt = document.createElement("option");
    opt.value = ym;
    opt.textContent = `${y}년 ${Number(m)}월 (${counts.get(ym)}편)`;
    select.appendChild(opt);
  });

  if (months.includes(current)) {
    select.value = current;
  } else {
    state.filterMonth = "all";
    select.value = "all";
  }
}

function populateCategoryFilter() {
  const select = document.getElementById("category-filter");
  if (!select) return;
  const current = select.value;
  const cats = new Set();
  const blogs = getBlogs();
  blogs.forEach((b) => {
    if (state.filterBlog === "all" || state.filterBlog === b.id) {
      (b.categories || []).forEach((c) => cats.add(c));
    }
  });
  state.postsIndex.forEach((p) => {
    const bid = getPostBlogId(p);
    if ((state.filterBlog === "all" || state.filterBlog === bid) && p.category) {
      cats.add(p.category);
    }
  });

  select.innerHTML = `<option value="all">전체 카테고리</option>`;
  [...cats].forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    select.appendChild(opt);
  });
  if ([...cats].includes(current)) {
    select.value = current;
  } else {
    state.filterCategory = "all";
  }
}

function getPublishRuns() {
  return (state.runs || []).filter((r) => {
    const msg = String(r.message || "");
    if (msg.includes("푸시 및 암호화 연동 테스트")) return false;
    // 글을 실제 생성했거나, 글 생성 시도 중 실패/부분성공한 실행만 표시
    return Number(r.generated_count || 0) > 0 || r.status === "failed" || r.status === "partial";
  });
}

function renderStats() {
  const total = state.postsIndex.length;
  const publishedCount = state.postsIndex.filter((p) => isEffectivePublished(p.id)).length;
  const skippedCount = state.postsIndex.filter((p) => isEffectiveSkipped(p.id)).length;
  const pendingCount = total - publishedCount - skippedCount;

  document.getElementById("stat-total").textContent = `${total}편`;
  document.getElementById("stat-pending").textContent = `${pendingCount}편`;
  document.getElementById("stat-published").textContent = skippedCount > 0 ? `${publishedCount}편 (제외 ${skippedCount})` : `${publishedCount}편`;

  renderBlogFilterTabs();

  const badge = document.getElementById("badge-pending");
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.style.display = pendingCount > 0 ? "inline-flex" : "none";
  }

  const usageEl = document.getElementById("stat-usage");
  if (usageEl) {
    const gemini = state.usage?.groups?.find((g) => /gemini/i.test(g.name)) || state.usage?.groups?.[0];
    if (gemini && gemini.buckets?.length) {
      const wk = gemini.buckets.find((b) => b.window === "weekly");
      const h5 = gemini.buckets.find((b) => b.window === "5h");
      const items = [];
      if (wk?.remaining_pct != null) items.push({ label: "주간", pct: Math.round(wk.remaining_pct) });
      if (h5?.remaining_pct != null) items.push({ label: "5시간", pct: Math.round(h5.remaining_pct) });
      if (items.length) {
        const minPct = Math.min(...items.map((i) => i.pct));
        const overall = getQuotaTier(minPct);
        usageEl.innerHTML = `
          <div class="stat-quota" title="클릭하여 쿼터 상세 보기">
            <div class="stat-quota-head">
              <span class="quota-pill ${overall.cls}">${overall.label}</span>
              <span class="stat-quota-nums">${items
                .map((i) => {
                  const t = getQuotaTier(i.pct);
                  return `<span class="quota-num ${t.cls}">${i.label} ${i.pct}%</span>`;
                })
                .join(`<span class="quota-sep">·</span>`)}</span>
            </div>
            <div class="stat-quota-bars">
              ${items
                .map((i) => {
                  const t = getQuotaTier(i.pct);
                  return `<div class="stat-quota-track"><div class="stat-quota-fill ${t.cls}" style="width:${Math.max(0, Math.min(100, i.pct))}%;"></div></div>`;
                })
                .join("")}
            </div>
          </div>
        `;
        usageEl.style.cursor = "pointer";
        usageEl.onclick = () => switchView("runs");
      } else {
        usageEl.textContent = "-";
      }
    } else {
      usageEl.textContent = "수집 전";
    }
  }

  const publishRuns = getPublishRuns();
  const lastRunEl = document.getElementById("stat-last-run");
  lastRunEl.classList.remove("danger", "warn", "success");
  if (publishRuns.length > 0) {
    const r = publishRuns[0];
    const statusKo = r.status === "success" ? "성공" : r.status === "partial" ? "부분성공" : "실패";
    lastRunEl.textContent = `${formatKst(r.finished_at)} (${statusKo} · ${r.generated_count}편)`;
    if (r.status === "failed") lastRunEl.classList.add("danger");
    else if (r.status === "partial") lastRunEl.classList.add("warn");
  } else {
    lastRunEl.textContent = "실행 이력 없음";
  }

  renderRunAlertBanner();
}

function renderRunAlertBanner() {
  const banner = document.getElementById("run-alert-banner");
  if (!banner) return;
  const latest = getPublishRuns()[0];
  if (!latest || latest.status === "success") {
    banner.hidden = true;
    banner.innerHTML = "";
    return;
  }

  const isFailed = latest.status === "failed";
  const triggerKo = latest.trigger === "cron" ? "자동 Cron" : "수동 실행";
  const titleText = isFailed
    ? `최근 ${triggerKo} 발행 실패 (${formatKst(latest.finished_at || latest.started_at)})`
    : `최근 ${triggerKo} 일부 실패 (${latest.generated_count}/${latest.requested_count}편 생성 · ${formatKst(latest.finished_at || latest.started_at)})`;
  const msgText = latest.message || "상세 오류 메시지가 기록되지 않았습니다.";

  banner.className = `run-alert ${isFailed ? "" : "partial"}`;
  banner.hidden = false;
  banner.innerHTML = `
    <div class="run-alert-body">
      <div class="run-alert-title">${escapeHtml(titleText)}</div>
      <div class="run-alert-msg">${escapeHtml(msgText)}</div>
    </div>
    <div class="run-alert-actions">
      <button type="button" class="btn-secondary" id="btn-copy-latest-err">오류 복사</button>
      <button type="button" class="btn-ghost" id="btn-goto-runs">실행 기록 보기</button>
    </div>
  `;

  document.getElementById("btn-copy-latest-err")?.addEventListener("click", () => {
    copyText(`[${latest.run_id}] ${titleText}\n${msgText}`, "최근 오류 로그를 복사했습니다.");
  });
  document.getElementById("btn-goto-runs")?.addEventListener("click", () => {
    switchView("runs");
  });
}

// ============================================================================
// 글 목록 & 상세 워크벤치
// ============================================================================
function getBaseFilteredPosts() {
  const q = state.filterQuery.trim().toLowerCase();
  return state.postsIndex.filter((p) => {
    const bid = getPostBlogId(p);
    if (state.filterBlog !== "all" && bid !== state.filterBlog) return false;
    if (state.filterMonth !== "all" && getPostMonth(p) !== state.filterMonth) return false;
    if (state.filterCategory !== "all" && p.category !== state.filterCategory) return false;
    if (q) {
      const hay = `${p.title} ${p.policy_name} ${p.main_keyword} ${(p.tags || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function getFilteredPosts() {
  return getBaseFilteredPosts().filter((p) => {
    const status = getPostStatus(p.id);
    return state.filterStatus === "all" || status === state.filterStatus;
  });
}

function updateStatusTabCounts() {
  const base = getBaseFilteredPosts();
  const counts = { all: base.length, pending: 0, published: 0, skipped: 0 };
  base.forEach((p) => {
    const st = getPostStatus(p.id);
    if (counts[st] != null) counts[st] += 1;
  });
  const labels = { all: "전체", pending: "대기", published: "완료", skipped: "제외" };
  document.querySelectorAll(".segmented .seg-btn").forEach((btn) => {
    const st = btn.dataset.status;
    if (labels[st]) {
      btn.innerHTML = `${labels[st]} <span class="seg-cnt">${counts[st] ?? 0}</span>`;
    }
  });
}

function applyStatusFilter(status, resetOthers = false) {
  if (state.activeView !== "posts") switchView("posts");
  if (resetOthers) {
    state.filterQuery = "";
    state.filterMonth = "all";
    state.filterCategory = "all";
    const sIn = document.getElementById("search-input");
    const mSel = document.getElementById("month-filter");
    const cSel = document.getElementById("category-filter");
    if (sIn) sIn.value = "";
    if (mSel) mSel.value = "all";
    if (cSel) cSel.value = "all";
  }
  state.filterStatus = status;
  document.querySelectorAll(".segmented .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.status === status);
  });
  renderPostList();
  const filtered = getFilteredPosts();
  if (filtered.length > 0 && !filtered.some((p) => p.id === state.selectedPostId)) {
    selectPost(filtered[0].id, false);
  }
}

async function fetchAndCachePost(postId) {
  if (state.postCache.has(postId)) return state.postCache.get(postId);
  const idxEntry = state.postsIndex.find((p) => p.id === postId);
  const dataFile = idxEntry?.data_file || `data/posts/${postId}.json`;
  const fullPost = await fetchJson(dataFile);
  if (fullPost.html_b64) {
    fullPost._decodedHtml = decodeBase64Utf8(fullPost.html_b64);
  } else if (fullPost.markdown_b64) {
    const md = decodeBase64Utf8(fullPost.markdown_b64);
    fullPost._decodedHtml = `<div class="sid-article" style="white-space:pre-wrap;line-height:1.75;font-size:15px;">${escapeHtml(md)}</div>`;
  } else {
    fullPost._decodedHtml = "";
  }
  fullPost._cleanHtml = stripAdsFromHtml(fullPost._decodedHtml);
  state.postCache.set(postId, fullPost);
  return fullPost;
}

function schedulePrefetch(postIds) {
  const queue = (postIds || []).filter((id) => id && !state.postCache.has(id)).slice(0, 2);
  if (!queue.length) return;
  const runNext = () => {
    const nextId = queue.shift();
    if (!nextId || state.postCache.has(nextId)) return;
    fetchAndCachePost(nextId)
      .catch(() => {})
      .finally(() => {
        if (queue.length) setTimeout(runNext, 250);
      });
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(runNext, { timeout: 1500 });
  } else {
    setTimeout(runNext, 450);
  }
}

function updateSelectedListItem(postId) {
  const container = document.getElementById("post-list");
  if (!container) return;
  container.querySelectorAll(".post-item").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.postId === postId);
  });
}

function renderPostList() {
  updateStatusTabCounts();
  const container = document.getElementById("post-list");
  const filtered = getFilteredPosts();

  if (filtered.length === 0) {
    const baseAll = getBaseFilteredPosts().length;
    const isPendingEmpty = state.filterStatus === "pending" && baseAll > 0;
    container.innerHTML = `
      <div class="empty-state">
        <p style="margin:0 0 10px;">${isPendingEmpty ? "대기 중인 글이 없습니다." : "조건에 맞는 글이 없습니다."}</p>
        <div style="display:flex;gap:6px;justify-content:center;flex-wrap:wrap;">
          ${isPendingEmpty ? `<button type="button" class="btn-secondary" id="btn-list-show-done">완료 글 보기</button>` : ""}
          <button type="button" class="btn-ghost" id="btn-list-reset">필터 초기화</button>
        </div>
      </div>
    `;
    document.getElementById("btn-list-show-done")?.addEventListener("click", () => applyStatusFilter("published"));
    document.getElementById("btn-list-reset")?.addEventListener("click", () => applyStatusFilter("all", true));
    return;
  }

  container.innerHTML = filtered
    .map((p) => {
      const status = getPostStatus(p.id);
      const selected = p.id === state.selectedPostId;
      const blogMeta = getBlogMeta(p);
      const scoreClass = p.seo_score >= 85 ? "seo-chip" : "seo-chip warn";
      const lenLabel =
        blogMeta.lang === "en" && p.word_count
          ? `${Number(p.word_count).toLocaleString("ko-KR")} words`
          : `${Number(p.char_count_total || 0).toLocaleString("ko-KR")}자`;
      return `
        <button type="button" class="post-item ${selected ? "selected" : ""} ${status === "skipped" ? "is-skipped" : ""}" data-post-id="${escapeHtml(p.id)}" role="listitem">
          <div class="post-item-top">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              ${getBlogBadgeHtml(p)}
              <span class="cat-tag">${escapeHtml(p.category || "정책")}</span>
              ${p.has_shorts ? `<span class="shorts-pill">Shorts</span>` : ""}
            </div>
            ${getStatusBadgeHtml(status)}
          </div>
          <h3 class="post-item-title">${escapeHtml(p.title)}</h3>
          <div class="post-item-meta">
            <span>${escapeHtml(p.date)}</span>
            <span>${lenLabel}</span>
            <span class="${scoreClass}">SEO ${p.seo_score ?? "-"}점</span>
          </div>
        </button>
      `;
    })
    .join("");

  container.querySelectorAll(".post-item").forEach((btn) => {
    btn.addEventListener("click", () => selectPost(btn.dataset.postId, true));
  });
}

async function selectPost(postId, openMobileDetail = true) {
  state.selectedPostId = postId;
  updateSelectedListItem(postId);

  const layout = document.getElementById("posts-layout");
  if (openMobileDetail && window.innerWidth <= 960) {
    layout.classList.add("mobile-detail-open");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  const contentEl = document.getElementById("post-detail-content");
  if (!state.postCache.has(postId)) {
    contentEl.innerHTML = `<div class="detail-empty"><p>글 본문을 불러오는 중입니다...</p></div>`;
    try {
      await fetchAndCachePost(postId);
    } catch (err) {
      if (state.selectedPostId !== postId) return;
      contentEl.innerHTML = `<div class="detail-empty"><p>글을 불러오지 못했습니다: ${escapeHtml(err.message)}</p></div>`;
      return;
    }
  }

  if (state.selectedPostId !== postId) return;
  renderPostDetail(state.postCache.get(postId));

  // 인접 다음 글 백그라운드 프리페치 (클릭 체감 지연 0ms)
  const filtered = getFilteredPosts();
  const curIdx = filtered.findIndex((p) => p.id === postId);
  if (curIdx !== -1) {
    const neighbors = [filtered[curIdx + 1]?.id, filtered[curIdx + 2]?.id].filter(Boolean);
    schedulePrefetch(neighbors);
  }
}

function buildFinalEnglishHtml(post, includeAds = true) {
  let html = includeAds ? post._decodedHtml || "" : post._cleanHtml || "";
  const insight = (state.insightMap[post.id] || "").trim();

  if (insight) {
    const insightBlock = `\n<div style="background: #f0f9ff; border-left: 4px solid #0284c7; padding: 16px 18px; border-radius: 0 8px 8px 0; margin: 24px 0;">\n  <p style="margin: 0 0 6px; font-weight: 700; color: #0c4a6e;">Editor's Note &amp; Practical Takeaway</p>\n  <p style="margin: 0; color: #1e293b;">${escapeHtml(insight).replace(/\n/g, "<br/>")}</p>\n</div>\n`;
    const multiIdx = html.indexOf('<div class="sid-ad-slot sid-ad-multiplex"');
    if (multiIdx !== -1) {
      html = html.slice(0, multiIdx) + insightBlock + html.slice(multiIdx);
    } else {
      const lastDiv = html.lastIndexOf("</div>");
      if (lastDiv !== -1) {
        html = html.slice(0, lastDiv) + insightBlock + html.slice(lastDiv);
      } else {
        html += insightBlock;
      }
    }
  }
  return html.trim();
}

function buildKoSummaryHtml(post) {
  const ks = post.koSummary || {};
  const bullets = Array.isArray(ks.bullets) ? ks.bullets : post.summary_bullets || [];
  const beforeAfter = ks.beforeAfter || "";
  const factCheck = ks.factCheckNotes || "";
  return `
    <div class="ko-review-box">
      <div class="ko-review-title">한글 요약 보기 (검수용 · 복사 시 제외됨)</div>
      ${
        bullets.length
          ? `<ul class="ko-review-list">${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
          : `<p style="margin:0 0 8px;font-size:13.5px;color:var(--ink-muted);">한글 요약 정보가 없습니다.</p>`
      }
      ${
        beforeAfter || factCheck
          ? `
        <div class="ko-review-grid">
          ${beforeAfter ? `<div class="ko-review-card"><strong>변경 전후 핵심 포인트</strong>${escapeHtml(beforeAfter)}</div>` : ""}
          ${factCheck ? `<div class="ko-review-card"><strong>팩트체크 주의사항</strong>${escapeHtml(factCheck)}</div>` : ""}
        </div>
      `
          : ""
      }
    </div>
  `;
}

function renderPostDetail(post) {
  const status = getPostStatus(post.id);
  const done = status === "published";
  const skipped = status === "skipped";
  const audit = post.audit || {};
  const blogMeta = getBlogMeta(post);
  const isEn = blogMeta.lang === "en";
  const writeUrl = blogMeta.new_post_url;
  updateMobileWriteLink();

  const mobStatus = document.getElementById("mobile-detail-status");
  if (mobStatus) {
    mobStatus.innerHTML = getStatusBadgeHtml(status);
  }

  const validTabs = isEn
    ? ["preview", "ko_summary", "both", "html", "shorts", "threads", "seo", "meta"]
    : ["preview", "html", "seo", "meta"];
  if (!validTabs.includes(state.activePostTab)) {
    state.activePostTab = "preview";
  }

  const lengthInfo = isEn
    ? `${Number(audit.word_count || 0).toLocaleString("ko-KR")} words (${Number(audit.char_count_total || 0).toLocaleString("ko-KR")}자)`
    : `본문 ${Number(audit.char_count_total || 0).toLocaleString("ko-KR")}자 (공백 제외 ${Number(audit.char_count_no_space || 0).toLocaleString("ko-KR")}자)`;

  const savedInsight = isEn ? state.insightMap[post.id] || "" : "";

  const hasShorts = Boolean(post.youtube_shorts && post.youtube_shorts.cards?.length);
  const hasThreads = Boolean(post.threads_post && post.threads_post.body);
  const chBlogDone = done || isChannelDone(post.id, "blog");
  const chShortsDone = isChannelDone(post.id, "shorts");
  const chThreadsDone = isChannelDone(post.id, "threads");

  const actionAreaHtml = isEn
    ? `
      <div class="copy-action-stack">
        <div class="copy-action-row">
          <button type="button" class="channel-check ${chBlogDone ? "checked" : ""}" id="chk-ch-blog" title="Blog 발행 체크">${chBlogDone ? "✓" : ""}</button>
          <span class="channel-label"><span class="channel-dot blog"></span>Blog</span>
          <button type="button" class="btn-secondary" id="act-copy-title">1. 제목 복사</button>
          <button type="button" class="btn-secondary" id="act-copy-tags">2. 태그 복사</button>
          <button type="button" class="btn-primary" id="act-copy-html">3. HTML 복사 (광고 포함)</button>
          <span class="spacer"></span>
          <button type="button" class="btn-success-toggle ${done ? "is-done" : ""}" id="act-toggle-done">
            ${done ? "✓ 발행 완료됨" : "발행 완료 표시"}
          </button>
          <button type="button" class="btn-skip-toggle ${skipped ? "is-skipped" : ""}" id="act-toggle-skip">
            ${skipped ? "✕ 발행 제외됨" : "발행 제외"}
          </button>
          <a class="btn-ghost" href="${escapeHtml(writeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(blogMeta.title)} 글쓰기</a>
        </div>

        <div class="copy-action-row">
          <button type="button" class="channel-check ${chShortsDone ? "checked" : ""}" id="chk-ch-shorts" title="YouTube Shorts 업로드 체크" ${hasShorts ? "" : "disabled"}>${chShortsDone ? "✓" : ""}</button>
          <span class="channel-label"><span class="channel-dot shorts"></span>YouTube Shorts</span>
          <button type="button" class="btn-secondary" id="act-yt-title" ${hasShorts ? "" : "disabled"}>1. 제목 복사</button>
          <button type="button" class="btn-secondary" id="act-yt-desc" ${hasShorts ? "" : "disabled"}>2. 설명 복사</button>
          <button type="button" class="btn-secondary" id="act-yt-pin" ${hasShorts ? "" : "disabled"}>3. 댓글 복사</button>
          <span class="spacer"></span>
          <a class="btn-ghost" href="https://www.youtube.com/upload" target="_blank" rel="noopener noreferrer">영상 올리기</a>
        </div>

        <div class="copy-action-row">
          <button type="button" class="channel-check ${chThreadsDone ? "checked" : ""}" id="chk-ch-threads" title="Threads 업로드 체크" ${hasThreads ? "" : "disabled"}>${chThreadsDone ? "✓" : ""}</button>
          <span class="channel-label"><span class="channel-dot threads"></span>Threads</span>
          <button type="button" class="btn-secondary" id="act-th-body" ${hasThreads ? "" : "disabled"}>1. 본문 복사</button>
          <button type="button" class="btn-secondary" id="act-th-tag" ${hasThreads ? "" : "disabled"}>2. 태그 복사</button>
          <span class="spacer"></span>
          <a class="btn-ghost" href="https://www.threads.net/" target="_blank" rel="noopener noreferrer">Threads 올리기</a>
        </div>
      </div>
    `
    : `
      <div class="copy-action-bar">
        <button type="button" class="btn-secondary" id="act-copy-title">1. 제목 복사</button>
        <button type="button" class="btn-secondary" id="act-copy-tags">2. 태그 복사</button>
        <button type="button" class="btn-primary" id="act-copy-html">3. HTML 복사 (광고 포함)</button>
        <span class="spacer"></span>
        <button type="button" class="btn-success-toggle ${done ? "is-done" : ""}" id="act-toggle-done">
          ${done ? "✓ 발행 완료됨" : "발행 완료 표시"}
        </button>
        <button type="button" class="btn-skip-toggle ${skipped ? "is-skipped" : ""}" id="act-toggle-skip">
          ${skipped ? "✕ 발행 제외됨" : "발행 제외"}
        </button>
        <a class="btn-ghost" href="${escapeHtml(writeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(blogMeta.title)} 글쓰기</a>
      </div>
    `;

  const contentEl = document.getElementById("post-detail-content");
  contentEl.className = "";
  contentEl.innerHTML = `
    <div class="workbench-header">
      <div class="workbench-meta-row">
        ${getBlogBadgeHtml(post)}
        <span class="cat-tag">${escapeHtml(post.category)}</span>
        ${getStatusBadgeHtml(status)}
        <span>작성일 ${escapeHtml(post.date)}</span>
        <span>${lengthInfo}</span>
        <span class="${(audit.seo_score || 0) >= 85 ? "seo-chip" : "seo-chip warn"}">SEO ${audit.seo_score ?? "-"}점</span>
      </div>

      <h2 class="workbench-title">${escapeHtml(post.title)}</h2>

      ${actionAreaHtml}

      ${isEn ? buildKoSummaryHtml(post) : ""}
      ${
        isEn
          ? `
        <div class="insight-box">
          <label for="en-insight-input">영문 인사이트 추가 (선택 · 「HTML 복사」 시 영문 본문 하단에 콜아웃 박스로 자동 포함)</label>
          <textarea id="en-insight-input" class="insight-textarea" placeholder="Optional: Add your own English insight or practical tip before copying...">${escapeHtml(savedInsight)}</textarea>
        </div>
      `
          : ""
      }
    </div>

    <div class="subtab-bar" id="post-subtabs">
      <button type="button" class="subtab ${state.activePostTab === "preview" ? "active" : ""}" data-tab="preview">실제 화면 미리보기</button>
      ${isEn ? `<button type="button" class="subtab ${state.activePostTab === "ko_summary" ? "active" : ""}" data-tab="ko_summary">한글 요약</button>` : ""}
      ${isEn ? `<button type="button" class="subtab ${state.activePostTab === "both" ? "active" : ""}" data-tab="both">함께 보기</button>` : ""}
      <button type="button" class="subtab ${state.activePostTab === "html" ? "active" : ""}" data-tab="html">HTML 코드</button>
      ${isEn ? `<button type="button" class="subtab ${state.activePostTab === "shorts" ? "active" : ""}" data-tab="shorts">YouTube Shorts</button>` : ""}
      ${isEn ? `<button type="button" class="subtab ${state.activePostTab === "threads" ? "active" : ""}" data-tab="threads">Threads</button>` : ""}
      <button type="button" class="subtab ${state.activePostTab === "seo" ? "active" : ""}" data-tab="seo">SEO · 품질 점검</button>
      <button type="button" class="subtab ${state.activePostTab === "meta" ? "active" : ""}" data-tab="meta">제목 · 태그 · 출처</button>
    </div>

    <div class="workbench-body" id="post-tab-panel"></div>
  `;

  document.getElementById("en-insight-input")?.addEventListener("input", (e) => {
    saveInsight(post.id, e.target.value);
    if (["preview", "both", "html"].includes(state.activePostTab)) {
      renderPostTabPanel(post);
    }
  });
  document.getElementById("act-copy-title").addEventListener("click", (e) => {
    copyText(post.title, "제목을 복사했습니다.", e.currentTarget);
  });
  document.getElementById("act-copy-tags").addEventListener("click", (e) => {
    copyText(post.tags_csv || (post.tags || []).join(", "), `추천 태그 ${(post.tags || []).length}개를 복사했습니다.`, e.currentTarget);
  });
  document.getElementById("act-copy-html").addEventListener("click", (e) => {
    const htmlToCopy = isEn ? buildFinalEnglishHtml(post, true) : post._decodedHtml;
    copyText(htmlToCopy, "애드센스 포함 전체 HTML을 복사했습니다. 티스토리 HTML 모드에 붙여넣으세요.", e.currentTarget);
  });
  document.getElementById("act-toggle-done").addEventListener("click", () => {
    togglePublished(post.id);
  });
  document.getElementById("act-toggle-skip").addEventListener("click", () => {
    toggleSkipped(post.id);
  });

  if (isEn) {
    const sh = post.youtube_shorts || {};
    const th = post.threads_post || {};
    document.getElementById("chk-ch-blog")?.addEventListener("click", () => toggleChannelDone(post.id, "blog"));
    document.getElementById("chk-ch-shorts")?.addEventListener("click", () => toggleChannelDone(post.id, "shorts"));
    document.getElementById("chk-ch-threads")?.addEventListener("click", () => toggleChannelDone(post.id, "threads"));
    document.getElementById("act-yt-title")?.addEventListener("click", (e) => {
      copyText(sh.youtube_title || sh.title || "", "YouTube Shorts 제목을 복사했습니다.", e.currentTarget);
    });
    document.getElementById("act-yt-desc")?.addEventListener("click", (e) => {
      copyText(sh.youtube_description || "", "YouTube Shorts 설명을 복사했습니다.", e.currentTarget);
    });
    document.getElementById("act-yt-pin")?.addEventListener("click", (e) => {
      copyText(sh.pinned_comment || "", "YouTube Shorts 고정 댓글을 복사했습니다.", e.currentTarget);
    });
    document.getElementById("act-th-body")?.addEventListener("click", (e) => {
      copyText((th.body || "").trim(), "Threads 영어 본문을 복사했습니다.", e.currentTarget);
    });
    document.getElementById("act-th-tag")?.addEventListener("click", (e) => {
      const tag = String(th.topic_tag || "").trim().replace(/^#/, "");
      copyText(tag, `Threads 태그 '${tag}'를 복사했습니다.`, e.currentTarget);
    });
  }

  contentEl.querySelectorAll("#post-subtabs .subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activePostTab = btn.dataset.tab;
      contentEl.querySelectorAll("#post-subtabs .subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderPostTabPanel(post);
    });
  });

  renderPostTabPanel(post);
}

function renderPostTabPanel(post) {
  const panel = document.getElementById("post-tab-panel");
  if (!panel) return;
  const isEn = getBlogMeta(post).lang === "en";
  const fullHtml = isEn ? buildFinalEnglishHtml(post, true) : post._decodedHtml;
  const cleanHtml = isEn ? buildFinalEnglishHtml(post, false) : post._cleanHtml;

  if (state.activePostTab === "ko_summary") {
    panel.innerHTML = buildKoSummaryHtml(post);
    return;
  }

  if (state.activePostTab === "both") {
    const safePreview = buildPreviewHtml(fullHtml);
    panel.innerHTML = `
      <div class="split-view">
        <div class="preview-frame">${safePreview}</div>
        <div>${buildKoSummaryHtml(post)}</div>
      </div>
    `;
    return;
  }

  if (state.activePostTab === "preview") {
    const safePreview = buildPreviewHtml(fullHtml);
    panel.innerHTML = `<div class="preview-frame">${safePreview}</div>`;
    return;
  }

  if (state.activePostTab === "html") {
    panel.innerHTML = `
      <div class="code-toolbar">
        <span class="meta-pill">티스토리 에디터 우측 상단 [기본모드 → HTML] 전환 후 그대로 붙여넣으세요.</span>
        <div style="display:flex; gap:8px;">
          <button type="button" class="btn-ghost" id="btn-copy-clean-html">광고 제외 HTML 복사</button>
          <button type="button" class="btn-primary" id="btn-copy-full-html-2">광고 포함 전체 HTML 복사</button>
        </div>
      </div>
      <pre class="code-view">${escapeHtml(fullHtml)}</pre>
    `;
    document.getElementById("btn-copy-clean-html").addEventListener("click", () => {
      copyText(cleanHtml, "광고를 제외한 순수 HTML을 복사했습니다.");
    });
    document.getElementById("btn-copy-full-html-2").addEventListener("click", () => {
      copyText(fullHtml, "애드센스 포함 전체 HTML을 복사했습니다.");
    });
    return;
  }

  if (state.activePostTab === "shorts") {
    const sh = post.youtube_shorts;
    if (!sh || !Array.isArray(sh.cards) || sh.cards.length === 0) {
      panel.innerHTML = `<div class="detail-empty"><p>이 글에는 아직 YouTube Shorts JSON 데이터가 없습니다. 새로 생성되는 Global Policy 글부터 자동 생성됩니다.</p></div>`;
      return;
    }

    const slug = sh.slug || post.id;
    const jsonFile = `${slug}.json`;
    const fallbackFlag =
      post.region === "US" ? "🇺🇸" : post.region === "UK" ? "🇬🇧" : post.region === "DE" ? "🇩🇪" : "🇪🇺";
    const cardGenPayload = {
      slug,
      region: post.region || "",
      title: sh.title || post.title,
      blog_url: sh.blog_url || "https://policy.yocto.co.kr/",
      brand: sh.brand || "GLOBAL POLICY BRIEF",
      flag: sh.flag || fallbackFlag,
      cards: sh.cards,
    };
    const pureJsonStr = JSON.stringify(cardGenPayload, null, 2);
    const writeFileCmd = `cat <<'EOF' > ${jsonFile}\n${pureJsonStr}\nEOF`;
    const runCmd = `python3 card_gen.py ${jsonFile}`;
    const oneShotCmd = `${writeFileCmd}\n${runCmd}`;

    panel.innerHTML = `
      <div class="shorts-cmd-card">
        <h4>MacBook 원클릭 Shorts MP4 생성 (${escapeHtml(jsonFile)})</h4>
        <p class="shorts-cmd-desc"><code>card_gen.py</code>와 <code>card_template.html</code>이 있는 폴더에서 아래 커맨드를 붙여넣으면 JSON 생성과 MP4 렌더링이 한 번에 실행됩니다.</p>
        <div class="shorts-btn-row">
          <button type="button" class="btn-primary" id="btn-shorts-oneshot">JSON 생성 + MP4 실행 커맨드 복사</button>
          <button type="button" class="btn-secondary" id="btn-shorts-write-cmd">JSON 생성 커맨드만 복사</button>
          <button type="button" class="btn-secondary" id="btn-shorts-run-cmd">실행 명령어 복사</button>
          <button type="button" class="btn-ghost" id="btn-shorts-copy-json">순수 JSON 복사</button>
          <button type="button" class="btn-ghost" id="btn-shorts-download">.json 다운로드</button>
        </div>
        <div class="cmd-box">
          <pre>${escapeHtml(runCmd)}</pre>
          <button type="button" class="btn-copy-mini" id="btn-shorts-run-mini">복사</button>
        </div>
      </div>

      <div class="shorts-meta-grid">
        <div class="meta-block" style="margin-bottom:0;">
          <div class="meta-block-head">
            <h4>YouTube Shorts 제목</h4>
            <button type="button" class="btn-secondary" id="btn-copy-yt-title">복사</button>
          </div>
          <pre class="shorts-meta-pre">${escapeHtml(sh.youtube_title || sh.title || "")}</pre>
        </div>

        <div class="meta-block" style="margin-bottom:0;">
          <div class="meta-block-head">
            <h4>YouTube 설명 (Description)</h4>
            <button type="button" class="btn-secondary" id="btn-copy-yt-desc">복사</button>
          </div>
          <pre class="shorts-meta-pre">${escapeHtml(sh.youtube_description || "")}</pre>
        </div>

        <div class="meta-block" style="margin-bottom:0;">
          <div class="meta-block-head">
            <h4>고정 댓글 (Pinned Comment)</h4>
            <button type="button" class="btn-secondary" id="btn-copy-yt-pin">복사</button>
          </div>
          <pre class="shorts-meta-pre">${escapeHtml(sh.pinned_comment || "")}</pre>
        </div>
      </div>

      <h4 style="margin: 0 0 10px; font-size: 14.5px;">${escapeHtml(cardGenPayload.flag)} ${escapeHtml(cardGenPayload.brand)} · 카드 스토리보드 미리보기 (${sh.cards.length}장)</h4>
      <div class="storyboard-grid">
        ${sh.cards
          .map(
            (c, idx) => `
          <div class="story-card ${c.type === "warning" ? "warning" : ""}">
            <div class="story-card-top">
              <span class="story-badge">${escapeHtml(c.badge)}</span>
              <span class="story-idx">${idx + 1} / ${sh.cards.length}</span>
            </div>
            <div class="story-headline">${escapeHtml(c.headline)}</div>
            <div class="story-highlight">${escapeHtml(c.highlight)}</div>
            <div class="story-subtext">${escapeHtml(c.subtext)}</div>
            <div class="story-narration">🎙 ${escapeHtml(c.narration)}</div>
          </div>
        `
          )
          .join("")}
      </div>

      <details class="shorts-json-details">
        <summary>card_gen.py 입력용 전체 JSON 원문 보기 (${escapeHtml(jsonFile)})</summary>
        <pre class="code-view" style="margin-top:8px;">${escapeHtml(pureJsonStr)}</pre>
      </details>
    `;

    document.getElementById("btn-shorts-oneshot")?.addEventListener("click", () => {
      copyText(oneShotCmd, "MacBook 터미널 붙여넣기용 전체 커맨드(JSON 생성 + MP4 실행)를 복사했습니다.");
    });
    document.getElementById("btn-shorts-write-cmd")?.addEventListener("click", () => {
      copyText(writeFileCmd, `${jsonFile} 생성 커맨드를 복사했습니다.`);
    });
    document.getElementById("btn-shorts-run-cmd")?.addEventListener("click", () => {
      copyText(runCmd, `${runCmd} 명령어를 복사했습니다.`);
    });
    document.getElementById("btn-shorts-run-mini")?.addEventListener("click", () => {
      copyText(runCmd, `${runCmd} 명령어를 복사했습니다.`);
    });
    document.getElementById("btn-shorts-copy-json")?.addEventListener("click", () => {
      copyText(pureJsonStr, "순수 JSON을 복사했습니다.");
    });
    document.getElementById("btn-shorts-download")?.addEventListener("click", () => {
      const blob = new Blob([pureJsonStr + "\n"], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = jsonFile;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast(`${jsonFile} 파일을 다운로드했습니다.`);
    });
    document.getElementById("btn-copy-yt-title")?.addEventListener("click", () => {
      copyText(sh.youtube_title || sh.title || "", "YouTube Shorts 제목을 복사했습니다.");
    });
    document.getElementById("btn-copy-yt-desc")?.addEventListener("click", () => {
      copyText(sh.youtube_description || "", "YouTube 설명을 복사했습니다.");
    });
    document.getElementById("btn-copy-yt-pin")?.addEventListener("click", () => {
      copyText(sh.pinned_comment || "", "고정 댓글을 복사했습니다.");
    });
    return;
  }

  if (state.activePostTab === "threads") {
    const th = post.threads_post;
    if (!th || !th.body) {
      panel.innerHTML = `<div class="detail-empty"><p>이 글에는 아직 Threads 요약 데이터가 없습니다. 새로 생성되는 Global Policy 글부터 자동 생성됩니다.</p></div>`;
      return;
    }

    const slug = post.youtube_shorts?.slug || post.id;
    const bodyText = th.body.trim();
    const tagText = String(th.topic_tag || "").trim().replace(/^#/, "");

    panel.innerHTML = `
      <div class="shorts-cmd-card">
        <h4>Threads 6장 카드 캐러셀 업로드용</h4>
        <p class="shorts-cmd-desc"><code>output/${escapeHtml(slug)}/card_1.png</code> ~ <code>card_6.png</code> 이미지 6장과 함께 아래 영어 본문(2~3줄)과 토픽 태그 1개를 붙여넣으세요.</p>
        <div class="shorts-btn-row" style="margin-bottom:0;">
          <button type="button" class="btn-primary" id="btn-copy-threads-body">Threads 본문 복사 (${bodyText.length}자)</button>
          <button type="button" class="btn-secondary" id="btn-copy-threads-tag">Threads 태그 복사 (${escapeHtml(tagText)})</button>
        </div>
      </div>

      <div class="shorts-meta-grid">
        <div class="meta-block" style="margin-bottom:0;">
          <div class="meta-block-head">
            <h4>Threads 본문 (2~3줄 영어 요약 · ${bodyText.length} / 500자)</h4>
            <button type="button" class="btn-secondary" id="btn-copy-threads-body-2">복사</button>
          </div>
          <pre class="shorts-meta-pre">${escapeHtml(bodyText)}</pre>
        </div>

        <div class="meta-block" style="margin-bottom:0;">
          <div class="meta-block-head">
            <h4>Threads 토픽 태그 (1개)</h4>
            <button type="button" class="btn-secondary" id="btn-copy-threads-tag-2">복사</button>
          </div>
          <div class="copy-line-item" style="margin-bottom:0;">
            <span><strong>${escapeHtml(tagText)}</strong></span>
            <span class="meta-pill">Threads 주제 태그 칸에 붙여넣기</span>
          </div>
        </div>
      </div>
    `;

    const copyBody = () => copyText(bodyText, "Threads 영어 본문을 복사했습니다.");
    const copyTag = () => copyText(tagText, `Threads 태그 '${tagText}'를 복사했습니다.`);
    document.getElementById("btn-copy-threads-body")?.addEventListener("click", copyBody);
    document.getElementById("btn-copy-threads-body-2")?.addEventListener("click", copyBody);
    document.getElementById("btn-copy-threads-tag")?.addEventListener("click", copyTag);
    document.getElementById("btn-copy-threads-tag-2")?.addEventListener("click", copyTag);
    return;
  }

  if (state.activePostTab === "seo") {
    const a = post.audit || {};
    const checks = a.checks || [];
    panel.innerHTML = `
      <div class="audit-summary">
        <div class="audit-metric">
          <span>SEO 종합 점수</span>
          <strong>${a.seo_score ?? "-"} / 100</strong>
        </div>
        <div class="audit-metric">
          <span>순수 본문 분량</span>
          <strong>${Number(a.char_count_total || 0).toLocaleString("ko-KR")}자</strong>
        </div>
        <div class="audit-metric">
          <span>예상 읽기 시간</span>
          <strong>약 ${a.reading_minutes || "-"}분</strong>
        </div>
        <div class="audit-metric">
          <span>애드센스 슬롯</span>
          <strong>디스플레이 ${a.ads_display_count ?? 0} · 멀티플렉스 ${a.ads_multiplex_count ?? 0}</strong>
        </div>
      </div>

      <ul class="audit-list">
        ${checks
          .map(
            (c) => `
          <li class="audit-row ${c.passed ? "pass" : "fail"}">
            <div>
              <div class="audit-row-title">${escapeHtml(c.label)}</div>
              <div class="audit-row-detail">${escapeHtml(c.detail)}</div>
            </div>
            <span class="${c.passed ? "pill-pass" : "pill-warn"}">${c.passed ? "통과" : "확인 필요"}</span>
          </li>
        `
          )
          .join("")}
      </ul>
    `;
    return;
  }

  if (state.activePostTab === "meta") {
    const allTitles = [
      { label: "대표 SEO 제목", value: post.title },
      ...(post.alt_titles || []).map((t, i) => ({ label: `대안 제목 ${i + 1}`, value: t })),
    ];
    const tags = post.tags || [];
    const sources = post.official_sources || [];

    panel.innerHTML = `
      <div class="meta-block">
        <div class="meta-block-head">
          <h4>추천 제목 (${allTitles.length}종)</h4>
        </div>
        ${allTitles
          .map(
            (t, idx) => `
          <div class="copy-line-item">
            <div>
              <span class="cat-tag" style="margin-right:6px;">${escapeHtml(t.label)}</span>
              <span>${escapeHtml(t.value)}</span>
            </div>
            <button type="button" class="btn-secondary" data-copy-title-idx="${idx}">복사</button>
          </div>
        `
          )
          .join("")}
      </div>

      <div class="meta-block">
        <div class="meta-block-head">
          <h4>추천 태그 (${tags.length}개 · 클릭하면 개별 복사)</h4>
          <button type="button" class="btn-secondary" id="btn-copy-all-tags-tab">쉼표 구분 전체 복사</button>
        </div>
        <div class="tag-cloud">
          ${tags
            .map(
              (tag) =>
                `<button type="button" class="tag-chip-btn" data-copy-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</button>`
            )
            .join("")}
        </div>
      </div>

      <div class="meta-block">
        <div class="meta-block-head">
          <h4>검색 결과 요약문 (메타 설명)</h4>
          <button type="button" class="btn-secondary" id="btn-copy-meta-desc">복사</button>
        </div>
        <p style="margin:0; font-size:14px; color:var(--ink-secondary);">${escapeHtml(post.meta_description || "-")}</p>
      </div>

      <div class="meta-block">
        <div class="meta-block-head">
          <h4>핵심 키워드 및 공식 참고 출처</h4>
        </div>
        <p style="margin:0 0 8px; font-size:13.5px;"><strong>메인 키워드:</strong> ${escapeHtml(post.main_keyword || "-")}</p>
        <p style="margin:0 0 12px; font-size:13.5px; color:var(--ink-muted);"><strong>서브 키워드:</strong> ${escapeHtml((post.sub_keywords || []).join(", "))}</p>
        <ul style="margin:0; padding-left:18px; font-size:13.5px; line-height:1.8;">
          ${sources
            .map(
              (s) =>
                `<li><a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.name)} (${escapeHtml(s.url)})</a></li>`
            )
            .join("")}
        </ul>
      </div>
    `;

    panel.querySelectorAll("[data-copy-title-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = allTitles[Number(btn.dataset.copyTitleIdx)];
        copyText(item.value, `${item.label}을 복사했습니다.`);
      });
    });

    panel.querySelectorAll("[data-copy-tag]").forEach((btn) => {
      btn.addEventListener("click", () => {
        copyText(btn.dataset.copyTag, `태그 '${btn.dataset.copyTag}'를 복사했습니다.`);
      });
    });

    document.getElementById("btn-copy-all-tags-tab").addEventListener("click", () => {
      copyText(post.tags_csv || tags.join(", "), "전체 태그를 복사했습니다.");
    });

    document.getElementById("btn-copy-meta-desc").addEventListener("click", () => {
      copyText(post.meta_description || "", "메타 설명을 복사했습니다.");
    });
  }
}

// ============================================================================
// 자동 실행 기록 뷰
// ============================================================================
function getQuotaTier(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return { cls: "ok", label: "확인" };
  if (n >= 60) return { cls: "ok", label: "여유" };
  if (n >= 30) return { cls: "warn", label: "주의" };
  return { cls: "danger", label: "부족" };
}

function formatResetCountdown(isoStr) {
  if (!isoStr) return "";
  const target = new Date(isoStr).getTime();
  if (!Number.isFinite(target)) return "";
  const diffMs = target - Date.now();
  if (diffMs <= 0) return "초기화 임박";
  const totalMin = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}일 ${hours}시간 후`;
  if (hours > 0) return `${hours}시간 ${mins}분 후`;
  return `${Math.max(1, mins)}분 후`;
}

function renderUsage() {
  const updatedEl = document.getElementById("usage-updated-at");
  const grid = document.getElementById("usage-grid");
  if (!grid) return;

  if (!state.usage || !state.usage.groups?.length) {
    if (updatedEl) updatedEl.textContent = "기록 없음";
    grid.innerHTML = `<div class="empty-state" style="padding:18px;">아직 수집된 agy 쿼터 정보가 없습니다.</div>`;
    return;
  }

  if (updatedEl) {
    updatedEl.textContent = `기준 시각: ${formatKst(state.usage.updated_at)}`;
  }

  grid.innerHTML = state.usage.groups
    .map((g) => {
      const pcts = (g.buckets || [])
        .map((b) => (b.remaining_pct != null ? Math.max(0, Math.min(100, Math.round(b.remaining_pct))) : 100));
      const groupTier = getQuotaTier(pcts.length ? Math.min(...pcts) : 100);
      const bucketsHtml = (g.buckets || [])
        .map((b) => {
          const pct = b.remaining_pct != null ? Math.max(0, Math.min(100, Math.round(b.remaining_pct))) : 0;
          const tier = getQuotaTier(pct);
          const label = b.window === "weekly" ? "주간 남은 쿼터" : b.window === "5h" ? "5시간 남은 쿼터" : b.name;
          const countdown = formatResetCountdown(b.reset_time);
          const resetText = b.reset_time
            ? `초기화: ${formatKst(b.reset_time)}${countdown ? ` (${countdown})` : ""}`
            : "사용 이력 없음 (100% 여유)";
          return `
            <div class="usage-bucket">
              <div class="usage-bucket-row">
                <span class="usage-bucket-label">
                  ${escapeHtml(label)}
                  <span class="quota-pill ${tier.cls}">${tier.label}</span>
                </span>
                <strong class="usage-pct ${tier.cls}">${pct}%</strong>
              </div>
              <div class="usage-bar">
                <div class="usage-bar-fill ${tier.cls}" style="width: ${pct}%;"></div>
              </div>
              <div class="usage-reset">${escapeHtml(resetText)}</div>
            </div>
          `;
        })
        .join("");
      return `
        <div class="usage-card tier-${groupTier.cls}">
          <div class="usage-card-head">
            <div class="usage-card-title">${escapeHtml(g.name)}</div>
            <span class="quota-pill ${groupTier.cls}">${groupTier.label}</span>
          </div>
          ${bucketsHtml}
        </div>
      `;
    })
    .join("");
}

function renderRuns() {
  const updatedEl = document.getElementById("runs-updated-at");
  if (updatedEl) {
    updatedEl.textContent = state.runsUpdatedAt ? `최근 기록: ${formatKst(state.runsUpdatedAt)}` : "기록 없음";
  }

  const publishRuns = getPublishRuns();
  const tbody = document.getElementById("runs-tbody");
  if (!publishRuns.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-cell">아직 기록된 글 생성 실행 이력이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = publishRuns
    .map((r, idx) => {
      const statusLabel = r.status === "success" ? "성공" : r.status === "partial" ? "부분성공" : "실패";
      const blogTag = `${getBlogBadgeHtml(r.blog || "smartinfo-desk")} `;
      const triggerLabel = r.trigger === "cron" ? "자동 Cron" : "수동 실행";
      const rowClass = r.status === "failed" ? "row-failed" : r.status === "partial" ? "row-partial" : "";
      const tu = r.token_usage;
      let tokenHtml = "-";
      if (tu && Number(tu.total_tokens || 0) > 0) {
        const totalTok = Number(tu.total_tokens);
        const genCnt = Math.max(1, Number(r.generated_count || 1));
        const perPost = Math.round(totalTok / genCnt);
        const lvlCls = perPost < 45000 ? "low" : perPost <= 80000 ? "mid" : "high";
        const lvlTxt = perPost < 45000 ? "절약" : perPost <= 80000 ? "적정" : "높음";
        const tTok = Number(r.topic_token_usage?.total_tokens || 0);
        const pTok = Number(r.post_token_usage?.total_tokens || 0);
        const sub =
          tTok > 0 || pTok > 0
            ? `발굴 ${tTok.toLocaleString("ko-KR")} · 작성 ${pTok.toLocaleString("ko-KR")} (편당 ${perPost.toLocaleString("ko-KR")})`
            : [
                `편당 ${perPost.toLocaleString("ko-KR")}`,
                `입력 ${Number(tu.input_tokens || 0).toLocaleString("ko-KR")}`,
                `출력 ${Number(tu.output_tokens || 0).toLocaleString("ko-KR")}`,
              ].join(" · ");
        tokenHtml = `<strong>${totalTok.toLocaleString("ko-KR")}</strong><span class="token-level ${lvlCls}">${lvlTxt}</span><div style="font-size:11.5px;color:var(--ink-muted);margin-top:2px;">${sub}</div>`;
      }
      const modelHtml =
        r.topic_model && r.post_model
          ? `<div style="display:flex;flex-direction:column;gap:3px;"><span class="model-pill">발굴: ${escapeHtml(r.topic_model)}</span><span class="model-pill">작성: ${escapeHtml(r.post_model)}</span></div>`
          : `<span class="model-pill">${escapeHtml(r.model || "agy 기본 모델")}</span>`;
      const msgHtml =
        r.status === "failed" || r.status === "partial"
          ? `<div class="run-err-msg">${escapeHtml(r.message || "-")}</div><button type="button" class="btn-ghost" style="margin-top:6px;padding:4px 8px;font-size:12px;" data-copy-run-idx="${idx}">오류 복사</button>`
          : escapeHtml(r.message || "-");
      return `
        <tr class="${rowClass}">
          <td>${escapeHtml(formatKst(r.finished_at || r.started_at))}</td>
          <td>${blogTag}${escapeHtml(triggerLabel)}</td>
          <td><span class="run-badge ${escapeHtml(r.status)}">${statusLabel}</span></td>
          <td>${r.generated_count ?? 0} / ${r.requested_count ?? 0}편</td>
          <td>${r.avg_chars ? `${Number(r.avg_chars).toLocaleString("ko-KR")}자` : "-"}</td>
          <td>${r.avg_seo_score ? `${r.avg_seo_score}점` : "-"}</td>
          <td>${modelHtml}</td>
          <td>${tokenHtml}</td>
          <td>${r.duration_sec ? `${r.duration_sec}초` : "-"}</td>
          <td>${msgHtml}</td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-copy-run-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = publishRuns[Number(btn.dataset.copyRunIdx)];
      if (!r) return;
      copyText(`[${r.run_id}] (${r.status}) ${r.message || ""}`, "실행 오류 로그를 복사했습니다.");
    });
  });
}

// ============================================================================
// 프롬프트 센터 & 서버 스크립트 뷰
// ============================================================================
async function loadPromptTab() {
  const activeBtn = document.querySelector("#prompt-tabs .subtab.active");
  const filePath = activeBtn?.dataset.file || "prompts/blog-post-prompt.md";
  document.getElementById("prompt-file-path").textContent = filePath;
  const view = document.getElementById("prompt-code-view");
  view.textContent = "파일을 불러오는 중...";
  try {
    view.textContent = await fetchTextFile(filePath);
  } catch (err) {
    view.textContent = `파일을 불러오지 못했습니다: ${err.message}`;
  }
}

async function loadScriptTab() {
  const activeBtn = document.querySelector("#script-tabs .subtab.active");
  const filePath = activeBtn?.dataset.file || "scripts/run-daily.sh";
  document.getElementById("script-file-path").textContent = filePath;
  const view = document.getElementById("script-code-view");
  view.textContent = "파일을 불러오는 중...";
  try {
    view.textContent = await fetchTextFile(filePath);
  } catch (err) {
    view.textContent = `파일을 불러오지 못했습니다: ${err.message}`;
  }
}

// ============================================================================
// 설정 및 운영 점검 뷰
// ============================================================================
async function renderSettingsView() {
  const s = state.settings || {};
  const g = s.generation || {};
  const ad = s.adsense || {};
  const cron = s.cron || {};

  const blogsHtml = getBlogs()
    .map(
      (b) =>
        `<dt>${escapeHtml(b.title)}</dt><dd><a href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.url)}</a> · 일 ${b.posts_per_day}편 · <code>${escapeHtml(b.cron_schedule)}</code></dd>`
    )
    .join("");

  document.getElementById("settings-kv").innerHTML = `
    ${blogsHtml}
    <dt>대시보드 주소</dt><dd>${escapeHtml(s.dashboard?.url || "-")}</dd>
    <dt>최소 분량 기준</dt><dd>${Number(g.min_chars_total || 4000).toLocaleString("ko-KR")}자 이상</dd>
    <dt>주제 발굴 모델</dt><dd><code>${escapeHtml(g.topic_model || g.agy_model || "서버 기본 모델")}</code></dd>
    <dt>글 작성 모델</dt><dd><code>${escapeHtml(g.post_model || g.agy_model || "서버 기본 모델")}</code></dd>
    <dt>서버 임시파일 삭제</dt><dd>${g.cleanup_server_temp !== false ? "푸시 후 즉시 삭제 (서버 미보관)" : "유지"}</dd>
  `;

  document.getElementById("adsense-kv").innerHTML = `
    <dt>게시자 ID</dt><dd><code>${escapeHtml(ad.client || "-")}</code></dd>
    <dt>디스플레이 슬롯</dt><dd><code>${escapeHtml(ad.display_slot || "-")}</code> (본문 ${ad.display_count ?? 2}곳)</dd>
    <dt>광고 단위명</dt><dd>${escapeHtml(ad.display_comment || "-")}</dd>
    <dt>하단 멀티플렉스</dt><dd><code>${escapeHtml(ad.multiplex_slot || "-")}</code> (글 최하단 1곳)</dd>
  `;

  const histCount = document.getElementById("history-count");
  histCount.textContent = `${state.history.length}건`;
  const histTbody = document.getElementById("history-tbody");
  if (!state.history.length) {
    histTbody.innerHTML = `<tr><td colspan="4" class="empty-cell">아직 누적된 주제 이력이 없습니다.</td></tr>`;
  } else {
    histTbody.innerHTML = state.history
      .map(
        (h) => `
      <tr>
        <td>${escapeHtml(h.date)}</td>
        <td><span class="cat-tag">${escapeHtml(h.category || "-")}</span></td>
        <td>${escapeHtml(h.policy_name)}</td>
        <td>${escapeHtml(h.main_keyword)}</td>
      </tr>
    `
      )
      .join("");
  }

  const vaultEl = document.getElementById("vault-status-item");
  if (vaultEl) {
    vaultEl.innerHTML = state.vaultEnabled
      ? `<strong>암호 잠금 상태:</strong> 활성화됨 (PBKDF2 + AES-256-CBC + HMAC-SHA256)`
      : `<strong>암호 잠금 상태:</strong> 미설정 (<code>./scripts/set-password.sh</code> 실행 후 푸시하면 즉시 활성화)`;
  }

  try {
    const [cfgTxt, robotsTxt] = await Promise.all([
      fetchTextFile("config/settings.json"),
      fetchTextFile("robots.txt").catch(() => "(robots.txt 없음)"),
    ]);
    document.getElementById("config-code-view").textContent =
      `// config/settings.json\n${cfgTxt}\n\n# robots.txt\n${robotsTxt}`;
  } catch (err) {
    document.getElementById("config-code-view").textContent = `불러오기 실패: ${err.message}`;
  }
}

// ============================================================================
// 이벤트 바인딩
// ============================================================================
function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
  document.getElementById(`view-${viewName}`)?.classList.add("active");

  document.querySelectorAll("#desktop-nav .nav-item, #mobile-nav .mob-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === viewName);
  });

  if (viewName === "prompts") loadPromptTab();
  if (viewName === "cron") loadScriptTab();
  if (viewName === "settings" && !state.settingsViewLoaded) loadSettingsTab();
  window.scrollTo({ top: 0, behavior: "instant" });
}

function bindEvents() {
  document.querySelectorAll("#desktop-nav .nav-item, #mobile-nav .mob-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  const toggleTheme = () => {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    applyTheme(cur === "dark" ? "light" : "dark");
  };
  document.getElementById("btn-theme-desktop")?.addEventListener("click", toggleTheme);
  document.getElementById("btn-theme-mobile")?.addEventListener("click", toggleTheme);

  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    loadAllData().then(() => showToast("최신 데이터를 다시 불러왔습니다."));
  });
  document.getElementById("btn-refresh-mobile")?.addEventListener("click", () => {
    loadAllData().then(() => showToast("최신 데이터를 다시 불러왔습니다."));
  });

  document.getElementById("btn-mobile-back")?.addEventListener("click", () => {
    document.getElementById("posts-layout")?.classList.remove("mobile-detail-open");
  });

  let searchTimer = null;
  document.getElementById("search-input")?.addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const val = e.target.value;
    searchTimer = setTimeout(() => {
      state.filterQuery = val;
      renderPostList();
    }, 120);
  });

  document.getElementById("month-filter")?.addEventListener("change", (e) => {
    state.filterMonth = e.target.value;
    renderPostList();
    const filtered = getFilteredPosts();
    if (filtered.length > 0 && !filtered.some((p) => p.id === state.selectedPostId)) {
      selectPost(filtered[0].id, false);
    }
  });

  document.getElementById("category-filter")?.addEventListener("change", (e) => {
    state.filterCategory = e.target.value;
    renderPostList();
  });

  document.querySelectorAll(".segmented .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyStatusFilter(btn.dataset.status);
    });
  });

  // 상단 KPI 카드 클릭 네비게이션
  document.getElementById("kpi-total")?.addEventListener("click", () => applyStatusFilter("all"));
  document.getElementById("kpi-pending")?.addEventListener("click", () => applyStatusFilter("pending"));
  document.getElementById("kpi-published")?.addEventListener("click", () => applyStatusFilter("published"));
  document.getElementById("kpi-last-run")?.addEventListener("click", () => switchView("runs"));

  // 키보드 단축키 (데스크톱 검토 속도 향상: / 검색, ↑↓ 또는 j/k 글 이동)
  document.addEventListener("keydown", (e) => {
    const tag = (e.target?.tagName || "").toLowerCase();
    const isTyping = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
    if (e.key === "Escape" && e.target?.id === "search-input") {
      e.target.value = "";
      state.filterQuery = "";
      renderPostList();
      e.target.blur();
      return;
    }
    if (isTyping || state.activeView !== "posts") return;
    if (e.key === "/") {
      e.preventDefault();
      document.getElementById("search-input")?.focus();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowUp" || e.key === "k") {
      const filtered = getFilteredPosts();
      if (!filtered.length) return;
      e.preventDefault();
      const idx = filtered.findIndex((p) => p.id === state.selectedPostId);
      const dir = e.key === "ArrowDown" || e.key === "j" ? 1 : -1;
      const nextIdx = idx === -1 ? 0 : Math.max(0, Math.min(filtered.length - 1, idx + dir));
      const nextPost = filtered[nextIdx];
      if (nextPost && nextPost.id !== state.selectedPostId) {
        selectPost(nextPost.id, false);
        document
          .querySelector(`.post-item[data-post-id="${CSS.escape(nextPost.id)}"]`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
  });

  document.querySelectorAll("#prompt-tabs .subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#prompt-tabs .subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      loadPromptTab();
    });
  });

  document.getElementById("btn-copy-prompt")?.addEventListener("click", () => {
    copyText(document.getElementById("prompt-code-view").textContent, "프롬프트 원문을 복사했습니다.");
  });

  document.querySelectorAll("#script-tabs .subtab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#script-tabs .subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      loadScriptTab();
    });
  });

  document.getElementById("btn-copy-script")?.addEventListener("click", () => {
    copyText(document.getElementById("script-code-view").textContent, "스크립트 원문을 복사했습니다.");
  });

  document.querySelectorAll("[data-copy-prev]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pre = btn.previousElementSibling;
      if (pre) copyText(pre.textContent.trim(), "명령어를 복사했습니다.");
    });
  });

  document.getElementById("btn-copy-config")?.addEventListener("click", async () => {
    try {
      const raw = await fetchTextFile("config/settings.json");
      copyText(raw, "설정 JSON을 복사했습니다.");
    } catch {
      showToast("설정을 복사하지 못했습니다.");
    }
  });

  document.getElementById("btn-export-state")?.addEventListener("click", () => {
    const payload = { published: state.publishedMap, skipped: state.skippedMap };
    copyText(JSON.stringify(payload), "발행 완료·제외 상태 백업 데이터를 복사했습니다.");
  });

  document.getElementById("btn-import-state")?.addEventListener("click", () => {
    const raw = window.prompt("다른 기기에서 복사한 발행 상태 백업 문자열(JSON)을 붙여넣어 주세요.");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || Array.isArray(parsed) || parsed === null) {
        throw new Error("형식 오류");
      }
      if (parsed.published || parsed.skipped) {
        state.publishedMap = { ...state.publishedMap, ...(parsed.published || {}) };
        state.skippedMap = { ...state.skippedMap, ...(parsed.skipped || {}) };
      } else {
        state.publishedMap = { ...state.publishedMap, ...parsed };
      }
      savePublishedMap();
      saveSkippedMap();
      renderStats();
      renderPostList();
      if (state.selectedPostId && state.postCache.has(state.selectedPostId)) {
        renderPostDetail(state.postCache.get(state.selectedPostId));
      }
      showToast("발행 완료·제외 상태를 병합해 불러왔습니다.");
    } catch {
      showToast("올바른 JSON 형식이 아닙니다. 다시 확인해 주세요.");
    }
  });
}

function lockDashboard() {
  state.vaultPassword = null;
  state.vaultBaseKey = null;
  state.vaultBaseKeyPw = null;
  localStorage.removeItem(VAULT_LOCAL_KEY);
  sessionStorage.removeItem(VAULT_SESSION_KEY);
  document.getElementById("lock-password").value = "";
  document.getElementById("lock-error").hidden = true;
  document.getElementById("lock-screen").hidden = false;
  showToast("대시보드를 잠갔습니다.");
}

async function initVaultAndBoot() {
  const lockScreen = document.getElementById("lock-screen");
  const lockForm = document.getElementById("lock-form");
  const lockInput = document.getElementById("lock-password");
  const lockRemember = document.getElementById("lock-remember");
  const lockError = document.getElementById("lock-error");
  const lockSubmit = document.getElementById("lock-submit");

  document.getElementById("btn-lock-desktop")?.addEventListener("click", lockDashboard);
  document.getElementById("btn-lock-mobile")?.addEventListener("click", lockDashboard);

  // data/vault.json 존재 여부로 암호 잠금 모드 판별
  let vaultEnvelope = null;
  try {
    const res = await fetch(`data/vault.json?t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) {
      const parsed = await res.json();
      if (isEncryptedEnvelope(parsed)) {
        vaultEnvelope = parsed;
      }
    }
  } catch {
    vaultEnvelope = null;
  }

  if (!vaultEnvelope) {
    state.vaultEnabled = false;
    lockScreen.hidden = true;
    await loadAllData();
    return;
  }

  state.vaultEnabled = true;
  document.getElementById("btn-lock-desktop").hidden = false;
  document.getElementById("btn-lock-mobile").hidden = false;

  // 저장된 비밀번호가 있으면 자동 잠금 해제 시도
  const savedPw = sessionStorage.getItem(VAULT_SESSION_KEY) || localStorage.getItem(VAULT_LOCAL_KEY);
  if (savedPw) {
    try {
      const check = await decryptEnvelope(vaultEnvelope, savedPw);
      if (check?.ok === true) {
        state.vaultPassword = savedPw;
        lockScreen.hidden = true;
        await loadAllData();
        return;
      }
    } catch {
      localStorage.removeItem(VAULT_LOCAL_KEY);
      sessionStorage.removeItem(VAULT_SESSION_KEY);
    }
  }

  lockScreen.hidden = false;
  lockInput.focus();

  lockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pw = lockInput.value;
    lockError.hidden = true;
    lockSubmit.disabled = true;
    lockSubmit.textContent = "확인 중...";
    try {
      const check = await decryptEnvelope(vaultEnvelope, pw);
      if (check?.ok !== true) throw new Error("비밀번호가 올바르지 않습니다.");
      state.vaultPassword = pw;
      if (lockRemember.checked) {
        localStorage.setItem(VAULT_LOCAL_KEY, pw);
      } else {
        sessionStorage.setItem(VAULT_SESSION_KEY, pw);
      }
      lockScreen.hidden = true;
      await loadAllData();
      showToast("잠금이 해제되었습니다.");
    } catch {
      lockError.textContent = "비밀번호가 올바르지 않습니다. 다시 입력해 주세요.";
      lockError.hidden = false;
      lockInput.select();
    } finally {
      lockSubmit.disabled = false;
      lockSubmit.textContent = "잠금 해제";
    }
  });
}

initTheme();
bindEvents();
initVaultAndBoot();
