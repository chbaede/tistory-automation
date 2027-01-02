// 스마트인포 데스크 — 티스토리 복지 정책 자동화 대시보드 (정적 GitHub Pages)

const STORAGE_KEY = "sid_published_posts_v1";
const SKIPPED_STORAGE_KEY = "sid_skipped_posts_v1";
const CHANNEL_STORAGE_KEY = "sid_channel_done_v1";
const URL_STORAGE_KEY = "sid_published_urls_v1";
const GH_PAT_STORAGE_KEY = "sid_gh_pat_v1";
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
  postsManifest: null,
  loadedPostMonths: new Set(),
  postsByMonth: new Map(),
  postsIndex: [],
  postsById: new Map(),
  runsManifest: null,
  loadedRunMonths: new Set(),
  runsByMonth: new Map(),
  runs: [],
  runsUpdatedAt: "",
  runsRendered: false,
  usage: null,
  analytics: null,
  analyticsRendered: false,
  analyticsFilterBlog: "all",
  analyticsDays: 30,
  adsenseChartMetric: "earnings",
  gscChartMetric: "clicks",
  history: [],
  historyLoaded: false,
  historyFilterMonth: "",
  settingsViewLoaded: false,
  selectedPostId: null,
  postCache: new Map(),
  activeView: "posts",
  activePostTab: "preview",
  filterBlog: "all",
  filterRegion: "all",
  filterQuery: "",
  filterMonth: "all",
  filterCategory: "all",
  filterStatus: "pending",
  runsFilterMonth: "latest",
  runsFilterBlog: "all",
  runsFilterStatus: "all",
  publishedMap: loadPublishedMap(),
  skippedMap: loadSkippedMap(),
  channelMap: loadChannelMap(),
  publishedUrlMap: loadPublishedUrlMap(),
  ghPat: loadGhPat(),
  insightMap: loadInsightMap(),
  textFileCache: new Map(),
};

function loadPublishedUrlMap() {
  try {
    return JSON.parse(localStorage.getItem(URL_STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function savePublishedUrlMap() {
  try {
    localStorage.setItem(URL_STORAGE_KEY, JSON.stringify(state.publishedUrlMap));
  } catch {
    // 무시
  }
}

function getPostPublishedUrl(postId) {
  if (Object.prototype.hasOwnProperty.call(state.publishedUrlMap, postId)) {
    return state.publishedUrlMap[postId] || "";
  }
  const entry = state.postsById.get(postId);
  return entry?.published_url || "";
}

function setPostPublishedUrl(postId, url) {
  const clean = String(url || "").trim();
  state.publishedUrlMap[postId] = clean;
  savePublishedUrlMap();
  updateSyncUi();
}

function loadGhPat() {
  try {
    return localStorage.getItem(GH_PAT_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function saveGhPat(pat) {
  state.ghPat = String(pat || "").trim();
  try {
    if (state.ghPat) localStorage.setItem(GH_PAT_STORAGE_KEY, state.ghPat);
    else localStorage.removeItem(GH_PAT_STORAGE_KEY);
  } catch {
    // 무시
  }
  updateSyncUi();
}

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
  const entry = state.postsById.get(postId);
  const st = entry?.status;
  if (st === "published" || st === "skipped") return st;
  return null;
}

function pruneSyncedLocalState() {
  let pubChanged = false;
  let skipChanged = false;
  let urlChanged = false;
  state.postsIndex.forEach((p) => {
    const dbSt = p.status || "pending";
    const id = p.id;
    if (dbSt === "published" && state.publishedMap[id] && state.publishedMap[id] !== "__pending__") {
      delete state.publishedMap[id];
      pubChanged = true;
    } else if (dbSt === "pending" && state.publishedMap[id] === "__pending__") {
      delete state.publishedMap[id];
      pubChanged = true;
    }
    if (dbSt === "skipped" && state.skippedMap[id]) {
      delete state.skippedMap[id];
      skipChanged = true;
    }
    if (
      Object.prototype.hasOwnProperty.call(state.publishedUrlMap, id) &&
      (state.publishedUrlMap[id] || "") === (p.published_url || "")
    ) {
      delete state.publishedUrlMap[id];
      urlChanged = true;
    }
  });
  if (pubChanged) savePublishedMap();
  if (skipChanged) saveSkippedMap();
  if (urlChanged) savePublishedUrlMap();
}

function getPostStatus(postId) {
  // 1순위: 데이터베이스(posts-index.json)에 저장된 상태
  const dbStatus = getDbPostStatus(postId);
  if (dbStatus) {
    // GitHub PAT 연동 상태에서 사용자가 명시적으로 상태를 바꾼 경우 로컬 변경을 반영
    if (state.ghPat) {
      if (state.publishedMap[postId] === "__pending__") return "pending";
      if (isSkipped(postId) && dbStatus !== "skipped") return "skipped";
      if (isPublished(postId) && dbStatus !== "published") return "published";
    }
    return dbStatus;
  }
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
  const cls = meta.id === "mbition" ? "auto" : meta.lang === "en" ? "en" : "ko";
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
  return Boolean(state.publishedMap[postId] && state.publishedMap[postId] !== "__pending__");
}

function togglePublished(postId) {
  const dbSt = getDbPostStatus(postId);
  if (dbSt && !state.ghPat) {
    showToast("이 글은 DB 확정 상태입니다. 설정에서 GitHub PAT를 연동하면 DB 상태도 변경할 수 있습니다.");
    return;
  }
  const cur = getPostStatus(postId);
  if (cur === "published") {
    if (dbSt) state.publishedMap[postId] = "__pending__";
    else delete state.publishedMap[postId];
    delete state.skippedMap[postId];
    saveSkippedMap();
    showToast("발행 대기 상태로 변경했습니다.");
  } else {
    state.publishedMap[postId] = new Date().toISOString();
    delete state.skippedMap[postId];
    saveSkippedMap();
    showToast("발행 완료로 표시했습니다.");
  }
  savePublishedMap();
  updateSyncUi();
  renderStats();
  renderPostList();
  if (state.selectedPostId === postId && state.postCache.has(postId)) {
    renderPostDetail(state.postCache.get(postId));
  }
}

function toggleSkipped(postId) {
  const dbSt = getDbPostStatus(postId);
  if (dbSt && !state.ghPat) {
    showToast("이 글은 DB 확정 상태입니다. 설정에서 GitHub PAT를 연동하면 DB 상태도 변경할 수 있습니다.");
    return;
  }
  const cur = getPostStatus(postId);
  if (cur === "skipped") {
    delete state.skippedMap[postId];
    if (dbSt) state.publishedMap[postId] = "__pending__";
    showToast("발행 제외를 해제해 대기 상태로 돌렸습니다.");
  } else {
    state.skippedMap[postId] = new Date().toISOString();
    delete state.publishedMap[postId];
    showToast("발행 제외로 표시했습니다.");
  }
  savePublishedMap();
  saveSkippedMap();
  updateSyncUi();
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
    if (triggerBtn.closest(".copy-action-stack, .copy-action-bar")) {
      triggerBtn.classList.add("copied-done");
    }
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

function bytesToB64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function encryptEnvelope(obj, password) {
  const iterations = 200000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const plaintext = new TextEncoder().encode(JSON.stringify(obj));

  const keyMaterial = await getPbkdf2BaseKey(password);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    512
  );
  const derived = new Uint8Array(bits);
  const encKeyRaw = derived.slice(0, 32);
  const macKeyRaw = derived.slice(32, 64);

  const aesKey = await crypto.subtle.importKey("raw", encKeyRaw, "AES-CBC", false, ["encrypt"]);
  const ctBuf = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, aesKey, plaintext);
  const ciphertext = new Uint8Array(ctBuf);

  const macKey = await crypto.subtle.importKey(
    "raw",
    macKeyRaw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const macInput = concatBytes(VAULT_DOMAIN_SEP, salt, iv, ciphertext);
  const macBuf = await crypto.subtle.sign("HMAC", macKey, macInput);

  return {
    v: 1,
    alg: VAULT_ALG,
    iter: iterations,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    mac: bytesToB64(new Uint8Array(macBuf)),
    ct: bytesToB64(ciphertext),
  };
}

function getGithubRepoInfo() {
  const url = state.settings?.dashboard?.repo_url || "https://github.com/chbaede/tistory-automation";
  const m = url.match(/github\.com[/:]([^/]+)\/([^/.]+)/i);
  return {
    owner: m ? m[1] : "chbaede",
    repo: m ? m[2] : "tistory-automation",
    branch: state.settings?.dashboard?.branch || "main",
  };
}

function getUnsyncedChangeCount() {
  let dirty = 0;
  state.postsIndex.forEach((p) => {
    const dbSt = p.status || "pending";
    const curSt = getPostStatus(p.id);
    if (curSt !== dbSt) dirty += 1;
    if (Object.prototype.hasOwnProperty.call(state.publishedUrlMap, p.id)) {
      if ((state.publishedUrlMap[p.id] || "") !== (p.published_url || "")) dirty += 1;
    }
  });
  return dirty;
}

function updateSyncUi(customMsg = null, statusCls = "") {
  const topBtn = document.getElementById("btn-sync-github-top");
  const statusEl = document.getElementById("gh-sync-status");
  const dirty = getUnsyncedChangeCount();

  if (topBtn) {
    if (state.ghPat) {
      topBtn.hidden = false;
      topBtn.classList.toggle("has-dirty", dirty > 0);
      topBtn.textContent = dirty > 0 ? `DB 동기화 (${dirty})` : "DB 동기화";
    } else {
      topBtn.hidden = true;
    }
  }

  if (statusEl) {
    statusEl.classList.remove("ok", "err");
    if (customMsg) {
      statusEl.textContent = customMsg;
      if (statusCls) statusEl.classList.add(statusCls);
    } else if (state.ghPat) {
      statusEl.textContent =
        dirty > 0
          ? `GitHub PAT 연결됨 · 미동기화 변경 ${dirty}건 (상단 또는 아래 버튼으로 DB 커밋 가능)`
          : "GitHub PAT 연결됨 · 모든 발행 상태·URL이 DB와 동기화되어 있습니다.";
      statusEl.classList.add("ok");
    } else {
      statusEl.textContent =
        dirty > 0
          ? `연동 전 (현재 브라우저에만 미동기화 변경 ${dirty}건 저장 중)`
          : "연동 전 (로컬 브라우저에만 저장 중)";
    }
  }
}

async function testGithubPat(pat) {
  const token = String(pat || "").trim();
  if (!token) throw new Error("토큰을 입력해 주세요.");
  const { owner, repo } = getGithubRepoInfo();
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.message || `GitHub API 오류 (${res.status})`);
  }
  const info = await res.json();
  if (info.permissions && info.permissions.push === false) {
    throw new Error("읽기 전용 토큰입니다. Contents: Read and write 권한을 부여해 주세요.");
  }
  return info;
}

async function fetchGithubJsonFile(owner, repo, branch, filePath, headers) {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;
  const getRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}&t=${Date.now()}`, {
    headers,
    cache: "no-store",
  });
  if (!getRes.ok) {
    const e = await getRes.json().catch(() => ({}));
    throw new Error(e.message || `${filePath} 조회 실패 (${getRes.status})`);
  }
  const fileMeta = await getRes.json();
  const rawJsonStr = new TextDecoder("utf-8").decode(b64ToBytes(String(fileMeta.content || "").replace(/\n/g, "")));
  let parsed = JSON.parse(rawJsonStr);
  const wasEncrypted = isEncryptedEnvelope(parsed);
  if (wasEncrypted) {
    if (!state.vaultPassword) throw new Error("암호 금고가 잠겨 있습니다.");
    parsed = await decryptEnvelope(parsed, state.vaultPassword);
  }
  return { fileMeta, parsed, wasEncrypted };
}

async function commitMultipleFilesToGithub(owner, repo, branch, files, message, headers) {
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };
  const refRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}?t=${Date.now()}`,
    { headers, cache: "no-store" }
  );
  if (!refRes.ok) throw new Error(`브랜치 ref 조회 실패 (${refRes.status})`);
  const baseCommitSha = (await refRes.json()).object.sha;

  const commitRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/commits/${baseCommitSha}`,
    { headers, cache: "no-store" }
  );
  if (!commitRes.ok) throw new Error(`기준 커밋 조회 실패 (${commitRes.status})`);
  const baseTreeSha = (await commitRes.json()).tree.sha;

  const treeEntries = [];
  for (const f of files) {
    const blobRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/blobs`, {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ content: f.content, encoding: "utf-8" }),
    });
    if (!blobRes.ok) throw new Error(`Blob 생성 실패 (${f.path}, ${blobRes.status})`);
    const blobData = await blobRes.json();
    treeEntries.push({ path: f.path, mode: "100644", type: "blob", sha: blobData.sha });
  }

  const treeRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/trees`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries }),
  });
  if (!treeRes.ok) throw new Error(`Tree 생성 실패 (${treeRes.status})`);
  const newTreeSha = (await treeRes.json()).sha;

  const newCommitRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/git/commits`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ message, tree: newTreeSha, parents: [baseCommitSha] }),
  });
  if (!newCommitRes.ok) throw new Error(`커밋 생성 실패 (${newCommitRes.status})`);
  const newCommitSha = (await newCommitRes.json()).sha;

  const patchRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
    {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ sha: newCommitSha }),
    }
  );
  if (!patchRes.ok) throw new Error(`브랜치 업데이트 실패 (${patchRes.status})`);
  return newCommitSha;
}

function summarizeMonthPostsLocal(ym, posts) {
  let published = 0;
  let pending = 0;
  let skipped = 0;
  const byBlog = {};
  (posts || []).forEach((p) => {
    const st = p.status || "pending";
    if (st === "published") published += 1;
    else if (st === "skipped") skipped += 1;
    else pending += 1;
    const bid = getPostBlogId(p);
    byBlog[bid] = (byBlog[bid] || 0) + 1;
  });
  return {
    month: ym,
    file: `data/months/${ym}.json`,
    count: (posts || []).length,
    published,
    pending,
    skipped,
    by_blog: byBlog,
  };
}

async function syncToGithubDb() {
  if (!state.ghPat) {
    showToast("먼저 [설정 · 운영 점검]에서 GitHub PAT를 저장해 주세요.");
    switchView("settings");
    return;
  }
  const { owner, repo, branch } = getGithubRepoInfo();
  const headers = {
    Authorization: `Bearer ${state.ghPat}`,
    Accept: "application/vnd.github+json",
  };

  // 월별 샤드 DB 모드 (schema_version >= 2)
  if (state.postsManifest?.months?.length) {
    updateSyncUi("변경된 월별 DB 샤드 확인 중...");
    try {
      const dirtyMonths = new Set();
      state.postsIndex.forEach((p) => {
        const dbSt = p.status || "pending";
        const curSt = getPostStatus(p.id);
        const urlDirty =
          Object.prototype.hasOwnProperty.call(state.publishedUrlMap, p.id) &&
          (state.publishedUrlMap[p.id] || "") !== (p.published_url || "");
        if (curSt !== dbSt || urlDirty) {
          const ym = getPostMonth(p);
          if (ym) dirtyMonths.add(ym);
        }
      });

      if (dirtyMonths.size === 0) {
        updateSyncUi("변경된 항목이 없어 이미 GitHub DB와 최신 상태입니다.", "ok");
        showToast("이미 GitHub DB와 최신 상태입니다.");
        return;
      }

      const monthList = [...dirtyMonths].sort();
      updateSyncUi(`GitHub 최신 월별 샤드(${monthList.join(", ")}) 병합 중...`);

      const manifestRes = await fetchGithubJsonFile(owner, repo, branch, "data/posts-manifest.json", headers);
      const remoteManifest = manifestRes.parsed;
      const shouldEncrypt = manifestRes.wasEncrypted || state.vaultEnabled;
      const nowIso = new Date().toISOString();

      let changedCount = 0;
      const filesToCommit = [];
      const updatedMonthData = new Map();

      for (const ym of monthList) {
        const shardPath = `data/months/${ym}.json`;
        const shardRes = await fetchGithubJsonFile(owner, repo, branch, shardPath, headers);
        const shardObj = shardRes.parsed;
        let monthChanged = 0;
        (shardObj.posts || []).forEach((item) => {
          const desiredStatus = getPostStatus(item.id);
          if ((item.status || "pending") !== desiredStatus) {
            item.status = desiredStatus;
            monthChanged += 1;
          }
          if (Object.prototype.hasOwnProperty.call(state.publishedUrlMap, item.id)) {
            const desiredUrl = state.publishedUrlMap[item.id] || "";
            if ((item.published_url || "") !== desiredUrl) {
              item.published_url = desiredUrl;
              monthChanged += 1;
            }
          }
        });
        if (monthChanged > 0) {
          changedCount += monthChanged;
          shardObj.updated_at = nowIso;
          shardObj.total_posts = (shardObj.posts || []).length;
          updatedMonthData.set(ym, shardObj.posts || []);
          const encShard = shouldEncrypt ? await encryptEnvelope(shardObj, state.vaultPassword) : shardObj;
          filesToCommit.push({
            path: shardPath,
            content: JSON.stringify(encShard, null, 2) + "\n",
          });
        }
      }

      if (changedCount === 0) {
        updateSyncUi("변경된 항목이 없어 이미 GitHub DB와 최신 상태입니다.", "ok");
        showToast("이미 GitHub DB와 최신 상태입니다.");
        return;
      }

      // 매니페스트 합계 재계산 (변경된 월만 갱신, 나머지 월은 원격 값 유지)
      const nextMonths = (remoteManifest.months || []).map((m) =>
        updatedMonthData.has(m.month) ? summarizeMonthPostsLocal(m.month, updatedMonthData.get(m.month)) : m
      );
      const nextByBlog = {};
      let totAll = 0;
      let totPub = 0;
      let totPen = 0;
      let totSkip = 0;
      nextMonths.forEach((m) => {
        totAll += Number(m.count || 0);
        totPub += Number(m.published || 0);
        totPen += Number(m.pending || 0);
        totSkip += Number(m.skipped || 0);
        Object.entries(m.by_blog || {}).forEach(([bid, cnt]) => {
          nextByBlog[bid] = (nextByBlog[bid] || 0) + Number(cnt || 0);
        });
      });
      remoteManifest.updated_at = nowIso;
      remoteManifest.total_posts = totAll;
      remoteManifest.status_counts = { published: totPub, pending: totPen, skipped: totSkip };
      remoteManifest.by_blog = nextByBlog;
      remoteManifest.months = nextMonths;

      const encManifest = shouldEncrypt ? await encryptEnvelope(remoteManifest, state.vaultPassword) : remoteManifest;
      filesToCommit.push({
        path: "data/posts-manifest.json",
        content: JSON.stringify(encManifest, null, 2) + "\n",
      });

      await commitMultipleFilesToGithub(
        owner,
        repo,
        branch,
        filesToCommit,
        `chore(dashboard): 월별 DB 동기화 (${monthList.join(", ")} · ${changedCount}건)`,
        headers
      );

      // 메모리 DB 갱신 및 로컬 오버라이드 정리
      updatedMonthData.forEach((posts, ym) => {
        state.postsByMonth.set(ym, posts);
        state.loadedPostMonths.add(ym);
      });
      state.postsManifest = remoteManifest;
      rebuildPostsIndexFromMonths();
      state.publishedMap = {};
      state.skippedMap = {};
      state.publishedUrlMap = {};
      savePublishedMap();
      saveSkippedMap();
      savePublishedUrlMap();

      populateMonthFilter();
      renderStats();
      renderPostList();
      if (state.selectedPostId && state.postCache.has(state.selectedPostId)) {
        renderPostDetail(state.postCache.get(state.selectedPostId));
      }
      updateSyncUi(`GitHub 월별 DB 동기화 완료 (${monthList.join(", ")} · ${changedCount}건 · 1커밋)`, "ok");
      showToast(`GitHub 월별 DB에 ${changedCount}건을 영구 저장했습니다!`);
    } catch (err) {
      updateSyncUi(`동기화 실패: ${err.message}`, "err");
      showToast(`GitHub 동기화 실패: ${err.message}`);
    }
    return;
  }

  // 레거시 단일 파일(data/posts-index.json) 폴백
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/contents/data/posts-index.json`;
  updateSyncUi("GitHub에서 최신 posts-index.json 확인 및 병합 중...");
  try {
    const { fileMeta, parsed, wasEncrypted } = await fetchGithubJsonFile(
      owner,
      repo,
      branch,
      "data/posts-index.json",
      headers
    );

    let changedCount = 0;
    (parsed.posts || []).forEach((item) => {
      const desiredStatus = getPostStatus(item.id);
      if ((item.status || "pending") !== desiredStatus) {
        item.status = desiredStatus;
        changedCount += 1;
      }
      if (Object.prototype.hasOwnProperty.call(state.publishedUrlMap, item.id)) {
        const desiredUrl = state.publishedUrlMap[item.id] || "";
        if ((item.published_url || "") !== desiredUrl) {
          item.published_url = desiredUrl;
          changedCount += 1;
        }
      }
    });

    if (changedCount === 0) {
      updateSyncUi("변경된 항목이 없어 이미 GitHub DB와 최신 상태입니다.", "ok");
      showToast("이미 GitHub DB와 최신 상태입니다.");
      return;
    }

    parsed.updated_at = new Date().toISOString();
    const outPayload = wasEncrypted || state.vaultEnabled
      ? await encryptEnvelope(parsed, state.vaultPassword)
      : parsed;
    const outText = JSON.stringify(outPayload, null, 2) + "\n";
    const outB64 = bytesToB64(new TextEncoder().encode(outText));

    const putRes = await fetch(apiUrl, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: `chore(dashboard): 대시보드 발행 상태·URL DB 동기화 (${changedCount}건)`,
        content: outB64,
        sha: fileMeta.sha,
        branch,
      }),
    });
    if (!putRes.ok) {
      const e = await putRes.json().catch(() => ({}));
      throw new Error(e.message || `GitHub 커밋 실패 (${putRes.status})`);
    }

    state.postsIndex = parsed.posts || state.postsIndex;
    state.postsById = new Map(state.postsIndex.map((p) => [p.id, p]));
    state.publishedMap = {};
    state.skippedMap = {};
    state.publishedUrlMap = {};
    savePublishedMap();
    saveSkippedMap();
    savePublishedUrlMap();

    renderStats();
    renderPostList();
    if (state.selectedPostId && state.postCache.has(state.selectedPostId)) {
      renderPostDetail(state.postCache.get(state.selectedPostId));
    }
    updateSyncUi(`GitHub DB 동기화 완료 (${changedCount}건 커밋됨 · 모든 기기 반영)`, "ok");
    showToast(`GitHub DB에 ${changedCount}건을 영구 저장했습니다!`);
  } catch (err) {
    updateSyncUi(`동기화 실패: ${err.message}`, "err");
    showToast(`GitHub 동기화 실패: ${err.message}`);
  }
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
// 월별 샤드 지연 로딩 & 병합 헬퍼
// ============================================================================
function rebuildPostsIndexFromMonths() {
  const byId = new Map();
  state.postsByMonth.forEach((list) => {
    (list || []).forEach((p) => {
      if (p?.id) byId.set(p.id, p);
    });
  });
  const merged = [...byId.values()].sort((a, b) => {
    const d = String(b.date || "").localeCompare(String(a.date || ""));
    if (d !== 0) return d;
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });
  state.postsIndex = merged;
  state.postsById = byId;
}

function rebuildRunsFromMonths() {
  const byId = new Map();
  state.runsByMonth.forEach((list) => {
    (list || []).forEach((r, i) => {
      const key = r?.run_id || `${r?.finished_at || r?.started_at || ""}-${i}`;
      byId.set(key, r);
    });
  });
  state.runs = [...byId.values()].sort((a, b) =>
    String(b.finished_at || b.started_at || "").localeCompare(String(a.finished_at || a.started_at || ""))
  );
}

async function ensurePostMonthLoaded(ym) {
  if (!state.postsManifest?.months?.length || !ym || ym === "all") return false;
  if (state.loadedPostMonths.has(ym)) return false;
  const entry = state.postsManifest.months.find((m) => m.month === ym);
  if (!entry?.file) return false;
  const shard = await fetchJson(entry.file).catch(() => ({ posts: [] }));
  state.postsByMonth.set(ym, shard.posts || []);
  state.loadedPostMonths.add(ym);
  rebuildPostsIndexFromMonths();
  pruneSyncedLocalState();
  return true;
}

async function ensureAllPostMonthsLoaded() {
  if (!state.postsManifest?.months?.length) return false;
  const missing = state.postsManifest.months.filter((m) => !state.loadedPostMonths.has(m.month));
  if (!missing.length) return false;
  const results = await Promise.all(
    missing.map((m) =>
      fetchJson(m.file)
        .then((d) => ({ ym: m.month, posts: d.posts || [] }))
        .catch(() => ({ ym: m.month, posts: [] }))
    )
  );
  results.forEach(({ ym, posts }) => {
    state.postsByMonth.set(ym, posts);
    state.loadedPostMonths.add(ym);
  });
  rebuildPostsIndexFromMonths();
  pruneSyncedLocalState();
  return true;
}

async function ensureRunMonthLoaded(ym) {
  if (!state.runsManifest?.months?.length || !ym || ym === "all") return false;
  if (state.loadedRunMonths.has(ym)) return false;
  const entry = state.runsManifest.months.find((m) => m.month === ym);
  if (!entry?.file) return false;
  const shard = await fetchJson(entry.file).catch(() => ({ runs: [] }));
  state.runsByMonth.set(ym, shard.runs || []);
  state.loadedRunMonths.add(ym);
  rebuildRunsFromMonths();
  return true;
}

async function ensureAllRunMonthsLoaded() {
  if (!state.runsManifest?.months?.length) return false;
  const missing = state.runsManifest.months.filter((m) => !state.loadedRunMonths.has(m.month));
  if (!missing.length) return false;
  const results = await Promise.all(
    missing.map((m) =>
      fetchJson(m.file)
        .then((d) => ({ ym: m.month, runs: d.runs || [] }))
        .catch(() => ({ ym: m.month, runs: [] }))
    )
  );
  results.forEach(({ ym, runs }) => {
    state.runsByMonth.set(ym, runs);
    state.loadedRunMonths.add(ym);
  });
  rebuildRunsFromMonths();
  return true;
}

async function ensureRecentMonthsForRunCharts() {
  const tasks = [];
  if (state.postsManifest?.months?.length) {
    state.postsManifest.months.slice(0, 2).forEach((m) => {
      if (!state.loadedPostMonths.has(m.month)) tasks.push(ensurePostMonthLoaded(m.month));
    });
  }
  if (state.runsManifest?.months?.length) {
    state.runsManifest.months.slice(0, 2).forEach((m) => {
      if (!state.loadedRunMonths.has(m.month)) tasks.push(ensureRunMonthLoaded(m.month));
    });
  }
  if (tasks.length) await Promise.all(tasks);
}

function getGlobalPostStats() {
  if (!state.postsManifest?.months?.length) {
    const byBlog = {};
    let published = 0;
    let skipped = 0;
    let pending = 0;
    state.postsIndex.forEach((p) => {
      const st = getPostStatus(p.id);
      if (st === "published") published += 1;
      else if (st === "skipped") skipped += 1;
      else pending += 1;
      const bid = getPostBlogId(p);
      byBlog[bid] = (byBlog[bid] || 0) + 1;
    });
    return { total: state.postsIndex.length, published, pending, skipped, byBlog };
  }

  let total = 0;
  let published = 0;
  let pending = 0;
  let skipped = 0;
  const byBlog = {};
  state.postsManifest.months.forEach((m) => {
    if (state.loadedPostMonths.has(m.month)) {
      const posts = state.postsByMonth.get(m.month) || [];
      total += posts.length;
      posts.forEach((p) => {
        const st = getPostStatus(p.id);
        if (st === "published") published += 1;
        else if (st === "skipped") skipped += 1;
        else pending += 1;
        const bid = getPostBlogId(p);
        byBlog[bid] = (byBlog[bid] || 0) + 1;
      });
    } else {
      total += Number(m.count || 0);
      published += Number(m.published || 0);
      pending += Number(m.pending || 0);
      skipped += Number(m.skipped || 0);
      Object.entries(m.by_blog || {}).forEach(([bid, cnt]) => {
        byBlog[bid] = (byBlog[bid] || 0) + Number(cnt || 0);
      });
    }
  });
  return { total, published, pending, skipped, byBlog };
}

// ============================================================================
// 초기 데이터 로드
// ============================================================================
async function loadAllData() {
  state.textFileCache.clear();
  state.postCache.clear();
  state.postsManifest = null;
  state.loadedPostMonths = new Set();
  state.postsByMonth = new Map();
  state.runsManifest = null;
  state.loadedRunMonths = new Set();
  state.runsByMonth = new Map();
  state.historyLoaded = false;
  state.settingsViewLoaded = false;
  state.runsRendered = false;
  state.analyticsRendered = false;

  try {
    // 1단계: 메타데이터(월별 매니페스트 · 설정 · 쿼터 · 통계) 우선 병렬 로드
    const [settings, postsManifest, runsManifest, usageData, analyticsData] = await Promise.all([
      fetchJson("config/settings.json").catch(() => ({})),
      fetchJson("data/posts-manifest.json").catch(() => null),
      fetchJson("data/runs-manifest.json").catch(() => null),
      fetchJson("data/usage.json").catch(() => null),
      fetchJson("data/analytics.json").catch(() => null),
    ]);

    state.settings = settings;
    state.usage = usageData;
    state.analytics = analyticsData;

    // 2단계: 최신 월별 샤드(+ 발행 대기 글이 있는 월)만 지연 로드 (초기 복호화량 최소화)
    const shardJobs = [];

    if (postsManifest?.months?.length) {
      state.postsManifest = postsManifest;
      const initialPostMonths = new Set();
      initialPostMonths.add(postsManifest.months[0].month);
      postsManifest.months.forEach((m) => {
        if (Number(m.pending || 0) > 0) initialPostMonths.add(m.month);
      });
      if (state.filterMonth && state.filterMonth !== "all") {
        initialPostMonths.add(state.filterMonth);
      }
      if (state.filterStatus !== "pending" && state.filterMonth === "all") {
        postsManifest.months.forEach((m) => initialPostMonths.add(m.month));
      }
      [...initialPostMonths].forEach((ym) => {
        const entry = postsManifest.months.find((m) => m.month === ym);
        if (!entry?.file) return;
        shardJobs.push(
          fetchJson(entry.file)
            .then((d) => {
              state.postsByMonth.set(ym, d.posts || []);
              state.loadedPostMonths.add(ym);
            })
            .catch(() => {
              state.postsByMonth.set(ym, []);
              state.loadedPostMonths.add(ym);
            })
        );
      });
    } else {
      shardJobs.push(
        fetchJson("data/posts-index.json")
          .then((d) => {
            state.postsIndex = d.posts || [];
            state.postsById = new Map(state.postsIndex.map((p) => [p.id, p]));
          })
          .catch(() => {
            state.postsIndex = [];
            state.postsById = new Map();
          })
      );
    }

    if (runsManifest?.months?.length) {
      state.runsManifest = runsManifest;
      state.runsUpdatedAt = runsManifest.updated_at || "";
      const latestRunMonth = runsManifest.months[0];
      shardJobs.push(
        fetchJson(latestRunMonth.file)
          .then((d) => {
            state.runsByMonth.set(latestRunMonth.month, d.runs || []);
            state.loadedRunMonths.add(latestRunMonth.month);
          })
          .catch(() => {
            state.runsByMonth.set(latestRunMonth.month, []);
            state.loadedRunMonths.add(latestRunMonth.month);
          })
      );
    } else {
      shardJobs.push(
        fetchJson("data/runs.json")
          .then((d) => {
            state.runs = d.runs || [];
            state.runsUpdatedAt = d.updated_at || "";
          })
          .catch(() => {
            state.runs = [];
            state.runsUpdatedAt = "";
          })
      );
    }

    await Promise.all(shardJobs);

    if (state.postsManifest) rebuildPostsIndexFromMonths();
    if (state.runsManifest) rebuildRunsFromMonths();

    pruneSyncedLocalState();
    applySettingsLinks();
    populateMonthFilter();
    populateCategoryFilter();
    renderStats();
    renderPostList();
    updateSyncUi();

    if (state.activeView === "runs") {
      await ensureRecentMonthsForRunCharts();
      renderUsage();
      renderRuns();
      state.runsRendered = true;
    }
    if (state.activeView === "analytics") {
      renderAnalyticsView();
      state.analyticsRendered = true;
    }

    const globalStats = getGlobalPostStats();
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
    } else if (globalStats.total > 0) {
      state.selectedPostId = null;
      const doneCnt = globalStats.published;
      document.getElementById("post-detail-content").innerHTML = `
        <div class="detail-empty">
          <p style="margin-bottom:14px;">현재 필터 조건(<strong>${state.filterStatus === "pending" ? "발행 대기" : "선택 필터"}</strong>)에 해당하는 글이 없습니다.</p>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            ${doneCnt > 0 ? `<button type="button" class="btn-primary" id="btn-empty-show-done">발행 완료 글 보기 (${doneCnt}편)</button>` : ""}
            <button type="button" class="btn-secondary" id="btn-empty-show-all">전체 글 보기 (${globalStats.total}편)</button>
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
  const blogCls = (b) => (b.id === "mbition" ? "auto" : b.lang === "en" ? "en" : "ko");

  const writeList = document.getElementById("sidebar-write-list");
  if (writeList) {
    writeList.innerHTML = blogs
      .map(
        (b) =>
          `<a class="ext-btn ${blogCls(b)}" href="${escapeHtml(b.new_post_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(b.title)} 글쓰기</a>`
      )
      .join("");
  }

  const blogLinks = document.getElementById("sidebar-blog-links");
  if (blogLinks) {
    blogLinks.innerHTML = [
      ...blogs.map(
        (b) =>
          `<a class="sidebar-link-chip" href="${escapeHtml(b.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(b.title)} 바로가기"><span class="slink-dot ${blogCls(b)}"></span><span class="slink-label">${escapeHtml(b.title)}</span><span class="slink-arrow" aria-hidden="true">↗</span></a>`
      ),
      `<a class="sidebar-link-chip" id="link-github-repo" href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer" title="GitHub 저장소 열기"><span class="slink-dot gh"></span><span class="slink-label">GitHub</span><span class="slink-arrow" aria-hidden="true">↗</span></a>`,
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
  const stats = getGlobalPostStats();

  const tabs = [
    { id: "all", label: "전체", count: stats.total },
    ...blogs.map((b) => ({
      id: b.id,
      label: b.title,
      count: Number(stats.byBlog[b.id] || 0),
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
    btn.addEventListener("click", async () => {
      state.filterBlog = btn.dataset.blog;
      state.filterRegion = "all";
      if (state.filterMonth === "all" && (state.filterBlog !== "all" || state.filterStatus !== "pending")) {
        await ensureAllPostMonthsLoaded();
      }
      renderBlogFilterTabs();
      renderRegionFilterBar();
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
  renderRegionFilterBar();
}

function getPostRegion(post) {
  const raw = String(post?.region || "").trim().toUpperCase();
  const text = `${post?.id || ""} ${post?.title || ""} ${post?.policy_name || ""}`.toLowerCase();
  if (raw === "KR" || raw === "KO" || /\b(?:south korea|korea|korean|hyundai|kia|genesis|pleos|motie|lg energy|sk on|samsung sdi)\b/i.test(text)) {
    return "KR";
  }
  if (raw === "CN" || /\b(?:china|chinese|byd|xpeng|leapmotor|nio|xiaomi|li auto|miit)\b/i.test(text)) {
    return "CN";
  }
  if (raw === "DE" || /\b(?:germany|german|deutschland|mindestlohn|minijob)\b/i.test(text)) {
    return "DE";
  }
  if (raw === "US" || raw === "UK" || raw === "EU") return raw;
  return "EU";
}

function renderRegionFilterBar() {
  const bar = document.getElementById("region-filter-bar");
  if (!bar) return;
  const activeBlog = getBlogs().find((b) => b.id === state.filterBlog);
  const blogRegions = activeBlog?.regions;
  if (!Array.isArray(blogRegions) || !blogRegions.length) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const blogPosts = state.postsIndex.filter((p) => getPostBlogId(p) === activeBlog.id);
  const regionLabelMap = {
    US: "🇺🇸 US",
    UK: "🇬🇧 UK",
    EU: "🇪🇺 EU",
    DE: "🇩🇪 DE",
    CN: "🇨🇳 CN",
    KR: "🇰🇷 KR",
  };
  const cnt = { all: blogPosts.length };
  blogRegions.forEach((r) => {
    cnt[r] = 0;
  });
  blogPosts.forEach((p) => {
    const r = getPostRegion(p);
    if (cnt[r] != null) cnt[r] += 1;
  });
  const items = [
    { id: "all", label: "전체 국가" },
    ...blogRegions.map((r) => ({ id: r, label: regionLabelMap[r] || r })),
  ];
  bar.innerHTML = items
    .map(
      (it) => `
      <button type="button" class="region-chip ${state.filterRegion === it.id ? "active" : ""}" data-region="${it.id}">
        ${it.label} <span class="chip-cnt">${cnt[it.id] ?? 0}</span>
      </button>
    `
    )
    .join("");
  bar.querySelectorAll(".region-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterRegion = btn.dataset.region;
      renderRegionFilterBar();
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

  if (state.postsManifest?.months?.length) {
    state.postsManifest.months.forEach((m) => {
      let c = 0;
      if (state.loadedPostMonths.has(m.month)) {
        const posts = state.postsByMonth.get(m.month) || [];
        c =
          state.filterBlog === "all"
            ? posts.length
            : posts.filter((p) => getPostBlogId(p) === state.filterBlog).length;
      } else {
        c =
          state.filterBlog === "all"
            ? Number(m.count || 0)
            : Number(m.by_blog?.[state.filterBlog] || 0);
      }
      if (c > 0) {
        counts.set(m.month, c);
        totalForBlog += c;
      }
    });
  } else {
    state.postsIndex.forEach((p) => {
      const bid = getPostBlogId(p);
      if (state.filterBlog !== "all" && bid !== state.filterBlog) return;
      totalForBlog += 1;
      const ym = getPostMonth(p);
      if (ym) counts.set(ym, (counts.get(ym) || 0) + 1);
    });
  }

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

function getNextScheduledRuns() {
  const tz = state.settings?.cron?.timezone || "Europe/Berlin";
  const now = new Date();
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  );
  const nowMin = Number(parts.hour || 0) * 60 + Number(parts.minute || 0);

  return getBlogs()
    .map((b) => {
      const m = String(b.cron_schedule || "").trim().match(/^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/);
      if (!m) return null;
      const cronMin = Number(m[1]);
      const cronHour = Number(m[2]);
      const targetMin = cronHour * 60 + cronMin;
      const isToday = targetMin > nowMin;
      const diffMin = isToday ? targetMin - nowMin : 1440 - nowMin + targetMin;
      const hh = Math.floor(diffMin / 60);
      const mm = diffMin % 60;
      const countdown = hh > 0 ? `${hh}시간 ${mm}분 후` : `${Math.max(1, mm)}분 후`;
      const timeStr = `${String(cronHour).padStart(2, "0")}:${String(cronMin).padStart(2, "0")}`;
      return {
        blogId: b.id,
        title: b.title,
        postsPerDay: b.posts_per_day || 3,
        timeStr,
        dayLabel: isToday ? "오늘" : "내일",
        diffMin,
        countdown,
        tz,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.diffMin - b.diffMin);
}

function renderNextRunsStrip() {
  const el = document.getElementById("next-runs-strip");
  if (!el) return;
  const upcoming = getNextScheduledRuns();
  if (!upcoming.length) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.innerHTML = upcoming
    .map(
      (u) => `
      <div class="next-run-chip">
        <span class="next-run-dot"></span>
        <strong>${escapeHtml(u.title)}</strong>
        <span>${u.dayLabel} ${u.timeStr} (독일 시간)</span>
        <span class="next-run-meta">${u.postsPerDay}편 예정 · ${escapeHtml(u.countdown)}</span>
      </div>
    `
    )
    .join("");
}

function renderStats() {
  state.analyticsRendered = false;
  const stats = getGlobalPostStats();
  const total = stats.total;
  const publishedCount = stats.published;
  const skippedCount = stats.skipped;
  const pendingCount = stats.pending;

  document.getElementById("stat-total").textContent = `${total}편`;
  document.getElementById("stat-pending").textContent = `${pendingCount}편`;
  document.getElementById("stat-published").textContent = skippedCount > 0 ? `${publishedCount}편 (제외 ${skippedCount})` : `${publishedCount}편`;

  renderBlogFilterTabs();

  const badge = document.getElementById("badge-pending");
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.style.display = pendingCount > 0 ? "inline-flex" : "none";
  }

  // 상단 수익/방문자 KPI: 실제 설정된 데이터가 있을 때만 표시
  const revCell = document.getElementById("kpi-revenue");
  const revLbl = document.getElementById("stat-revenue-label");
  const revVal = document.getElementById("stat-revenue");
  if (revCell && revLbl && revVal) {
    const ad = state.analytics?.adsense;
    const ga = state.analytics?.ga4;
    if (ad?.configured && ad?.status === "ok" && ad.totals_30d) {
      const cur = ad.currency || "USD";
      revLbl.textContent = "30일 예상 수익";
      revVal.textContent = `${Number(ad.totals_30d.earnings || 0).toLocaleString("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
      revCell.hidden = false;
    } else if (ga?.configured && ga?.status === "ok" && ga.totals_30d) {
      revLbl.textContent = "30일 순방문자";
      revVal.textContent = `${Number(ga.totals_30d.users || 0).toLocaleString("ko-KR")}명`;
      revCell.hidden = false;
    } else {
      revCell.hidden = true;
    }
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
  const upcomingRuns = getNextScheduledRuns();
  const nextRun = upcomingRuns[0] || null;
  const lastRunEl = document.getElementById("stat-last-run");
  lastRunEl.classList.remove("danger", "warn", "success");
  const nextLineHtml = nextRun
    ? `<div class="stat-next-run">다음: ${nextRun.dayLabel} ${nextRun.timeStr} ${escapeHtml(nextRun.title)} (${escapeHtml(nextRun.countdown)})</div>`
    : "";
  if (publishRuns.length > 0) {
    const r = publishRuns[0];
    const statusKo = r.status === "success" ? "성공" : r.status === "partial" ? "부분성공" : "실패";
    lastRunEl.innerHTML = `<div>${escapeHtml(formatKst(r.finished_at))} (${statusKo} · ${r.generated_count}편)</div>${nextLineHtml}`;
    if (r.status === "failed") lastRunEl.classList.add("danger");
    else if (r.status === "partial") lastRunEl.classList.add("warn");
  } else {
    lastRunEl.innerHTML = `<div>실행 이력 없음</div>${nextLineHtml}`;
  }
  renderNextRunsStrip();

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
    if (state.filterBlog !== "all" && state.filterRegion !== "all" && getPostRegion(p) !== state.filterRegion) return false;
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
  const counts = { all: 0, pending: 0, published: 0, skipped: 0 };
  const canUseManifest =
    Boolean(state.postsManifest?.months?.length) &&
    state.filterBlog === "all" &&
    state.filterRegion === "all" &&
    state.filterCategory === "all" &&
    !state.filterQuery.trim();

  if (canUseManifest && state.filterMonth === "all") {
    const gs = getGlobalPostStats();
    counts.all = gs.total;
    counts.pending = gs.pending;
    counts.published = gs.published;
    counts.skipped = gs.skipped;
  } else {
    const base = getBaseFilteredPosts();
    counts.all = base.length;
    base.forEach((p) => {
      const st = getPostStatus(p.id);
      if (counts[st] != null) counts[st] += 1;
    });
  }

  const labels = { all: "전체", pending: "대기", published: "완료", skipped: "제외" };
  document.querySelectorAll("#view-posts .segmented .seg-btn").forEach((btn) => {
    const st = btn.dataset.status;
    if (labels[st]) {
      btn.innerHTML = `${labels[st]} <span class="seg-cnt">${counts[st] ?? 0}</span>`;
    }
  });
}

async function applyStatusFilter(status, resetOthers = false) {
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
  document.querySelectorAll("#view-posts .segmented .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.status === status);
  });

  if (state.postsManifest?.months?.length) {
    const needLoad =
      state.filterMonth === "all"
        ? status !== "pending" && state.postsManifest.months.some((m) => !state.loadedPostMonths.has(m.month))
        : !state.loadedPostMonths.has(state.filterMonth);
    if (needLoad) {
      const listEl = document.getElementById("post-list");
      if (listEl) listEl.innerHTML = `<div class="empty-state">월별 글 목록을 불러오는 중입니다...</div>`;
      if (state.filterMonth === "all") await ensureAllPostMonthsLoaded();
      else await ensurePostMonthLoaded(state.filterMonth);
      populateMonthFilter();
      populateCategoryFilter();
      renderStats();
    }
  }

  renderPostList();
  const filtered = getFilteredPosts();
  if (filtered.length > 0 && !filtered.some((p) => p.id === state.selectedPostId)) {
    selectPost(filtered[0].id, false);
  }
}

async function fetchAndCachePost(postId) {
  if (state.postCache.has(postId)) return state.postCache.get(postId);
  const idxEntry = state.postsById.get(postId);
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
      const liveUrl = getPostPublishedUrl(p.id);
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
            ${liveUrl ? `<a class="live-link-pill" href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">원글 ↗</a>` : ""}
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

function buildRelatedInternalLinksHtml(post) {
  const bid = getPostBlogId(post);
  const myTags = new Set((post.tags || []).map((t) => String(t).toLowerCase()));
  const candidates = state.postsIndex
    .filter((p) => p.id !== post.id && getPostBlogId(p) === bid && getPostPublishedUrl(p.id))
    .map((p) => {
      let score = 0;
      if (p.category && p.category === post.category) score += 3;
      (p.tags || []).forEach((t) => {
        if (myTags.has(String(t).toLowerCase())) score += 1;
      });
      return { post: p, url: getPostPublishedUrl(p.id), score };
    })
    .sort((a, b) => b.score - a.score || String(b.post.date).localeCompare(String(a.post.date)))
    .slice(0, 5);

  const savedUrl = getPostPublishedUrl(post.id);
  const isEn = getBlogMeta(post).lang === "en";
  const singleLinkSnippet = savedUrl
    ? `<a href="${savedUrl}" target="_blank" rel="noopener noreferrer" style="color: #1d4ed8; font-weight: 600;">${post.title}</a>`
    : "";

  return {
    candidates,
    savedUrl,
    singleLinkSnippet,
    boxHtml: `
      <div class="published-url-bar">
        <div class="published-url-row">
          <input type="url" id="input-published-url" class="text-input" value="${escapeHtml(savedUrl)}" placeholder="실제 발행된 티스토리 URL 메모 (예: ${escapeHtml(getBlogMeta(post).url)}123)" aria-label="발행된 티스토리 URL" />
          <button type="button" class="btn-secondary" id="btn-save-pub-url">URL 저장</button>
          ${savedUrl ? `<a class="btn-ghost" href="${escapeHtml(savedUrl)}" target="_blank" rel="noopener noreferrer">원글 열기 ↗</a>` : ""}
          ${savedUrl ? `<button type="button" class="btn-secondary" id="btn-copy-self-link">내부링크 HTML 복사</button>` : ""}
        </div>
        ${
          candidates.length > 0
            ? `
          <div class="internal-links-box">
            <div class="internal-links-head">
              <span>🔗 같은 블로그 발행 완료 글 내부링크 추천 (${candidates.length}편)</span>
              <button type="button" class="btn-secondary" id="btn-copy-related-box">${isEn ? "관련글 박스 HTML 복사" : "관련글 박스 HTML 복사"}</button>
            </div>
            <div class="internal-links-list">
              ${candidates
                .map(
                  (c, idx) => `
                <div class="internal-link-item">
                  <a href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.post.title)}</a>
                  <button type="button" class="btn-copy-mini" data-copy-rel-idx="${idx}">링크 복사</button>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
        `
            : `<div style="font-size:12px;color:var(--ink-muted);">💡 발행한 티스토리 글 주소를 저장해 두면, 다음 새 글 작성 시 SEO 내부링크 HTML을 원클릭으로 붙여넣을 수 있습니다.</div>`
        }
      </div>
    `,
  };
}

function buildShortsCommandBundle(post) {
  const sh = post?.youtube_shorts;
  if (!sh || !Array.isArray(sh.cards) || sh.cards.length === 0) return null;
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
  return { sh, slug, jsonFile, pureJsonStr, writeFileCmd, runCmd, oneShotCmd };
}

function renderPostDetail(post) {
  const status = getPostStatus(post.id);
  const done = status === "published";
  const skipped = status === "skipped";
  const audit = post.audit || {};
  const blogMeta = getBlogMeta(post);
  const isEn = blogMeta.lang === "en";
  const allowShorts = Boolean(blogMeta.enable_shorts ?? blogMeta.id === "global-policy");
  const allowThreads = Boolean(blogMeta.enable_threads ?? blogMeta.id === "global-policy");
  const showMultiChannel = allowShorts || allowThreads;
  const writeUrl = blogMeta.new_post_url;
  updateMobileWriteLink();

  const mobStatus = document.getElementById("mobile-detail-status");
  if (mobStatus) {
    mobStatus.innerHTML = getStatusBadgeHtml(status);
  }

  const validTabs = [
    "preview",
    ...(isEn ? ["ko_summary", "both"] : []),
    "html",
    ...(allowShorts ? ["shorts"] : []),
    ...(allowThreads ? ["threads"] : []),
    "seo",
    "meta",
  ];
  if (!validTabs.includes(state.activePostTab)) {
    state.activePostTab = "preview";
  }

  const lengthInfo = isEn
    ? `${Number(audit.word_count || 0).toLocaleString("ko-KR")} words (${Number(audit.char_count_total || 0).toLocaleString("ko-KR")}자)`
    : `본문 ${Number(audit.char_count_total || 0).toLocaleString("ko-KR")}자 (공백 제외 ${Number(audit.char_count_no_space || 0).toLocaleString("ko-KR")}자)`;

  const savedInsight = isEn ? state.insightMap[post.id] || "" : "";

  const hasShorts = allowShorts && Boolean(post.youtube_shorts && post.youtube_shorts.cards?.length);
  const hasThreads = allowThreads && Boolean(post.threads_post && post.threads_post.body);
  const chBlogDone = done || isChannelDone(post.id, "blog");
  const chShortsDone = isChannelDone(post.id, "shorts");
  const chThreadsDone = isChannelDone(post.id, "threads");

  const actionAreaHtml = showMultiChannel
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
          <button type="button" class="btn-primary" id="act-yt-oneshot" ${hasShorts ? "" : "disabled"}>JSON+MP4 커맨드 복사</button>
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

  const urlWidget = buildRelatedInternalLinksHtml(post);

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
        ${urlWidget.savedUrl ? `<a class="live-link-pill" href="${escapeHtml(urlWidget.savedUrl)}" target="_blank" rel="noopener noreferrer">발행된 글 보기 ↗</a>` : ""}
      </div>

      <h2 class="workbench-title">${escapeHtml(post.title)}</h2>

      ${actionAreaHtml}
      ${urlWidget.boxHtml}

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
      ${allowShorts ? `<button type="button" class="subtab ${state.activePostTab === "shorts" ? "active" : ""}" data-tab="shorts">YouTube Shorts</button>` : ""}
      ${allowThreads ? `<button type="button" class="subtab ${state.activePostTab === "threads" ? "active" : ""}" data-tab="threads">Threads</button>` : ""}
      <button type="button" class="subtab ${state.activePostTab === "seo" ? "active" : ""}" data-tab="seo">SEO · 품질 점검</button>
      <button type="button" class="subtab ${state.activePostTab === "meta" ? "active" : ""}" data-tab="meta">제목 · 태그 · 출처</button>
    </div>

    <div class="workbench-body" id="post-tab-panel"></div>
  `;

  document.getElementById("btn-save-pub-url")?.addEventListener("click", () => {
    const val = document.getElementById("input-published-url")?.value.trim() || "";
    if (val && !/^https?:\/\//i.test(val)) {
      showToast("http:// 또는 https://로 시작하는 전체 URL을 입력해 주세요.");
      return;
    }
    setPostPublishedUrl(post.id, val);
    showToast(val ? "티스토리 발행 URL을 저장했습니다." : "발행 URL 메모를 삭제했습니다.");
    renderPostDetail(post);
  });

  document.getElementById("btn-copy-self-link")?.addEventListener("click", (e) => {
    copyText(urlWidget.singleLinkSnippet, "이 글의 내부링크 HTML을 복사했습니다.", e.currentTarget);
  });

  document.getElementById("btn-copy-related-box")?.addEventListener("click", (e) => {
    const heading = isEn ? "🔗 Related Official Policy Guides" : "🔗 함께 확인하면 좋은 관련 복지 정책";
    const lis = urlWidget.candidates
      .map(
        (c) =>
          `  <li style="margin-bottom: 6px;"><a href="${escapeHtml(c.url)}" target="_blank" rel="noopener noreferrer" style="color: #1d4ed8; font-weight: 600;">${escapeHtml(c.post.title)}</a></li>`
      )
      .join("\n");
    const boxSnippet = `<div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px 20px; margin: 22px 0;">\n  <p style="margin: 0 0 10px; font-weight: 700; color: #0f172a;">${heading}</p>\n  <ul style="margin: 0; padding-left: 20px;">\n${lis}\n  </ul>\n</div>`;
    copyText(boxSnippet, `관련 글 ${urlWidget.candidates.length}편 내부링크 박스 HTML을 복사했습니다.`, e.currentTarget);
  });

  contentEl.querySelectorAll("[data-copy-rel-idx]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const c = urlWidget.candidates[Number(btn.dataset.copyRelIdx)];
      if (!c) return;
      const aTag = `<a href="${c.url}" target="_blank" rel="noopener noreferrer" style="color: #1d4ed8; font-weight: 600;">${c.post.title}</a>`;
      copyText(aTag, "내부링크 HTML을 복사했습니다.", e.currentTarget);
    });
  });

  let insightTimer = null;
  document.getElementById("en-insight-input")?.addEventListener("input", (e) => {
    const val = e.target.value;
    saveInsight(post.id, val);
    clearTimeout(insightTimer);
    insightTimer = setTimeout(() => {
      if (["preview", "both", "html"].includes(state.activePostTab)) {
        renderPostTabPanel(post);
      }
    }, 180);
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

  if (showMultiChannel) {
    const sh = post.youtube_shorts || {};
    const th = post.threads_post || {};
    const shBundle = buildShortsCommandBundle(post);
    document.getElementById("chk-ch-blog")?.addEventListener("click", () => toggleChannelDone(post.id, "blog"));
    document.getElementById("chk-ch-shorts")?.addEventListener("click", () => toggleChannelDone(post.id, "shorts"));
    document.getElementById("chk-ch-threads")?.addEventListener("click", () => toggleChannelDone(post.id, "threads"));
    document.getElementById("act-yt-oneshot")?.addEventListener("click", (e) => {
      if (!shBundle) return;
      copyText(
        shBundle.oneShotCmd,
        `MacBook 터미널 붙여넣기용 전체 커맨드(${shBundle.jsonFile} 생성 + MP4 실행)를 복사했습니다.`,
        e.currentTarget
      );
    });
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
    const bundle = buildShortsCommandBundle(post);
    if (!bundle) {
      panel.innerHTML = `<div class="detail-empty"><p>이 글에는 아직 YouTube Shorts JSON 데이터가 없습니다. 새로 생성되는 Global Policy 글부터 자동 생성됩니다.</p></div>`;
      return;
    }
    const { sh, jsonFile, pureJsonStr, writeFileCmd, runCmd, oneShotCmd } = bundle;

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
            <div style="display:flex;gap:6px;flex-shrink:0;">
              ${idx > 0 ? `<button type="button" class="btn-ghost" data-use-title-idx="${idx}" title="상단 대표 제목과 '1. 제목 복사'에 이 제목을 적용">이 제목 적용</button>` : ""}
              <button type="button" class="btn-secondary" data-copy-title-idx="${idx}">복사</button>
            </div>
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
      btn.addEventListener("click", (e) => {
        const item = allTitles[Number(btn.dataset.copyTitleIdx)];
        copyText(item.value, `${item.label}을 복사했습니다.`, e.currentTarget);
      });
    });

    panel.querySelectorAll("[data-use-title-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const altIdx = Number(btn.dataset.useTitleIdx) - 1;
        const chosen = post.alt_titles?.[altIdx];
        if (!chosen) return;
        const prevMain = post.title;
        post.title = chosen;
        post.alt_titles[altIdx] = prevMain;
        showToast("선택한 대안 제목을 대표 제목으로 적용했습니다. 이제 '1. 제목 복사'가 이 제목을 복사합니다.");
        renderPostDetail(post);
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
// 실행 기록 뷰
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

function renderRunsAnalytics(publishRuns) {
  const pill = document.getElementById("analytics-summary-pill");
  const kpiRow = document.getElementById("analytics-kpi-row");
  const dailyEl = document.getElementById("chart-daily-posts");
  const tokenEl = document.getElementById("chart-run-tokens");
  if (!kpiRow || !dailyEl || !tokenEl) return;

  // 최근 14일 날짜 키 생성 (독일/로컬 기준)
  const days = [];
  const today = new Date();
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    days.push({ key, label: key.slice(5), ko: 0, en: 0, mb: 0 });
  }
  const dayMap = new Map(days.map((d) => [d.key, d]));
  state.postsIndex.forEach((p) => {
    const bucket = dayMap.get(String(p.date || "").slice(0, 10));
    if (!bucket) return;
    const bMeta = getBlogMeta(p);
    if (bMeta.id === "mbition") bucket.mb += 1;
    else if (bMeta.lang === "en") bucket.en += 1;
    else bucket.ko += 1;
  });

  const total14Ko = days.reduce((s, d) => s + d.ko, 0);
  const total14En = days.reduce((s, d) => s + d.en, 0);
  const total14Mb = days.reduce((s, d) => s + d.mb, 0);
  const total14 = total14Ko + total14En + total14Mb;

  const successRuns = publishRuns.filter((r) => r.status === "success").length;
  const successRate = publishRuns.length ? Math.round((successRuns / publishRuns.length) * 100) : 0;
  const tokenRuns = publishRuns.filter((r) => Number(r.token_usage?.total_tokens || 0) > 0);
  const avgPerPostTok = tokenRuns.length
    ? Math.round(
        tokenRuns.reduce((s, r) => s + Number(r.token_usage.total_tokens) / Math.max(1, Number(r.generated_count || 1)), 0) /
          tokenRuns.length
      )
    : 0;
  const avgSeo = state.postsIndex.length
    ? Math.round(state.postsIndex.reduce((s, p) => s + Number(p.seo_score || 0), 0) / state.postsIndex.length)
    : 0;

  if (pill) pill.textContent = `최근 14일 ${total14}편 생성`;
  kpiRow.innerHTML = `
    <div class="analytics-kpi">
      <span>최근 14일 생성</span>
      <strong>${total14}편</strong>
      <small>SI ${total14Ko} · MB ${total14Mb} · GP ${total14En}</small>
    </div>
    <div class="analytics-kpi">
      <span>편당 평균 토큰</span>
      <strong>${avgPerPostTok ? avgPerPostTok.toLocaleString("ko-KR") : "-"}</strong>
      <small>실행 ${tokenRuns.length}회 평균</small>
    </div>
    <div class="analytics-kpi">
      <span>평균 SEO</span>
      <strong>${avgSeo}점</strong>
      <small>${state.postsManifest && state.loadedPostMonths.size < state.postsManifest.months.length ? `최근 로드 ${state.postsIndex.length}편 기준` : `전체 ${state.postsIndex.length}편 기준`}</small>
    </div>
    <div class="analytics-kpi">
      <span>실행 성공률</span>
      <strong>${successRate}%</strong>
      <small>${successRuns} / ${publishRuns.length}회 성공</small>
    </div>
  `;

  // 1) 14일 일별 생성 편수 스택 막대 SVG
  const w1 = 640;
  const h1 = 215;
  const padL1 = 42;
  const padR1 = 16;
  const padT1 = 24;
  const padB1 = 30;
  const plotW1 = w1 - padL1 - padR1;
  const plotH1 = h1 - padB1 - padT1;
  const rawMaxDay = Math.max(4, ...days.map((d) => d.ko + d.en + d.mb));
  const maxDay = Math.ceil(rawMaxDay / 2) * 2;
  const step1 = plotW1 / days.length;
  const barW1 = Math.min(28, Math.max(12, step1 - 10));
  const grid1 = [0, maxDay / 2, maxDay]
    .map((gv) => {
      const gy = padT1 + plotH1 - (gv / maxDay) * plotH1;
      return `
        <line x1="${padL1}" y1="${gy.toFixed(1)}" x2="${w1 - padR1}" y2="${gy.toFixed(1)}" class="chart-grid-line ${gv === 0 ? "base" : ""}" />
        <text x="${padL1 - 7}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${gv}편</text>
      `;
    })
    .join("");
  const ticks1 = buildRegularTicks(days.length);
  const bars1 = days
    .map((d, i) => {
      const cx = padL1 + i * step1 + step1 / 2;
      const x = cx - barW1 / 2;
      const tot = d.ko + d.en + d.mb;
      const hEn = (d.en / maxDay) * plotH1;
      const hMb = (d.mb / maxDay) * plotH1;
      const hKo = (d.ko / maxDay) * plotH1;
      const yEn = padT1 + plotH1 - hEn;
      const yMb = yEn - hMb;
      const yKo = yMb - hKo;
      const showLbl = ticks1.has(i);
      const tip = `${d.key} · 총 ${tot}편 (SmartInfo ${d.ko} · Mbition ${d.mb} · Global Policy ${d.en})`;
      return `
        <g class="chart-bar-g" tabindex="0" data-tip="${escapeHtml(tip)}">
          <title>${escapeHtml(tip)}</title>
          <rect x="${(cx - step1 / 2 + 1).toFixed(1)}" y="${padT1}" width="${Math.max(4, step1 - 2).toFixed(1)}" height="${plotH1}" rx="4" class="chart-hit-bg" />
          <rect x="${x.toFixed(1)}" y="${padT1}" width="${barW1.toFixed(1)}" height="${plotH1}" rx="4" class="chart-track" />
          ${hEn > 0 ? `<rect x="${x.toFixed(1)}" y="${yEn.toFixed(1)}" width="${barW1.toFixed(1)}" height="${hEn.toFixed(1)}" rx="3" fill="#10b981" />` : ""}
          ${hMb > 0 ? `<rect x="${x.toFixed(1)}" y="${yMb.toFixed(1)}" width="${barW1.toFixed(1)}" height="${hMb.toFixed(1)}" rx="3" fill="#8b5cf6" />` : ""}
          ${hKo > 0 ? `<rect x="${x.toFixed(1)}" y="${yKo.toFixed(1)}" width="${barW1.toFixed(1)}" height="${hKo.toFixed(1)}" rx="3" fill="#2563eb" />` : ""}
          ${tot > 0 ? `<text x="${cx.toFixed(1)}" y="${Math.max(14, yKo - 5).toFixed(1)}" text-anchor="middle" class="chart-val-text">${tot}</text>` : ""}
          ${showLbl ? `<text x="${cx.toFixed(1)}" y="${h1 - 9}" text-anchor="middle" class="chart-axis-text">${d.label.replace("-", "/")}</text>` : ""}
        </g>
      `;
    })
    .join("");
  dailyEl.innerHTML = `
    <svg viewBox="0 0 ${w1} ${h1}" role="img" aria-label="최근 14일 일별 글 생성 편수">${grid1}${bars1}</svg>
    <div class="chart-readout">막대에 마우스를 올리거나 탭하면 일별 세부 편수가 표시됩니다.</div>
  `;
  bindChartHoverReadout(dailyEl);

  // 2) 최근 실행별 토큰 추이 SVG (오래된 순 -> 최신 순)
  const recentTok = tokenRuns.slice(0, 12).reverse();
  if (!recentTok.length) {
    tokenEl.innerHTML = `<div class="empty-state" style="padding:26px;">토큰 기록이 쌓이면 추이가 표시됩니다.</div>`;
    return;
  }
  const padL2 = 46;
  const padB2 = 38;
  const plotW2 = w1 - padL2 - padR1;
  const plotH2 = h1 - padB2 - padT1;
  const rawMaxTok = Math.max(100000, ...recentTok.map((r) => Number(r.token_usage?.total_tokens || 0)));
  const maxTok = Math.ceil(rawMaxTok / 50000) * 50000;
  const step2 = plotW2 / recentTok.length;
  const barW2 = Math.min(30, Math.max(14, step2 - 12));
  const grid2 = [0, maxTok / 2, maxTok]
    .map((gv) => {
      const gy = padT1 + plotH2 - (gv / maxTok) * plotH2;
      const gLbl = gv === 0 ? "0" : `${Math.round(gv / 1000)}k`;
      return `
        <line x1="${padL2}" y1="${gy.toFixed(1)}" x2="${w1 - padR1}" y2="${gy.toFixed(1)}" class="chart-grid-line ${gv === 0 ? "base" : ""}" />
        <text x="${padL2 - 7}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${gLbl}</text>
      `;
    })
    .join("");
  const bars2 = recentTok
    .map((r, i) => {
      const cx = padL2 + i * step2 + step2 / 2;
      const x = cx - barW2 / 2;
      const tot = Number(r.token_usage?.total_tokens || 0);
      const tTok = Number(r.topic_token_usage?.total_tokens || 0);
      const pTok = Number(r.post_token_usage?.total_tokens || 0);
      const splitOk = tTok > 0 || pTok > 0;
      const hPost = ((splitOk ? pTok : tot) / maxTok) * plotH2;
      const hTopic = ((splitOk ? tTok : 0) / maxTok) * plotH2;
      const yPost = padT1 + plotH2 - hPost;
      const yTopic = yPost - hTopic;
      const kLbl = `${Math.round(tot / 1000)}k`;
      const shortDate = formatShortDateBerlin(r.finished_at || r.started_at);
      const bMeta = getBlogMeta(r.blog || "smartinfo-desk");
      const blogShort = bMeta.id === "mbition" ? "MB" : bMeta.lang === "en" ? "GP" : "SI";
      const tip = `${shortDate} (${bMeta.title}) · 총 ${tot.toLocaleString("ko-KR")} 토큰${splitOk ? ` (발굴 ${tTok.toLocaleString("ko-KR")} · 작성 ${pTok.toLocaleString("ko-KR")})` : ""}`;
      return `
        <g class="chart-bar-g" tabindex="0" data-tip="${escapeHtml(tip)}">
          <title>${escapeHtml(tip)}</title>
          <rect x="${(cx - step2 / 2 + 1).toFixed(1)}" y="${padT1}" width="${Math.max(4, step2 - 2).toFixed(1)}" height="${plotH2}" rx="4" class="chart-hit-bg" />
          <rect x="${x.toFixed(1)}" y="${padT1}" width="${barW2.toFixed(1)}" height="${plotH2}" rx="4" class="chart-track" />
          ${hPost > 0 ? `<rect x="${x.toFixed(1)}" y="${yPost.toFixed(1)}" width="${barW2.toFixed(1)}" height="${hPost.toFixed(1)}" rx="3" fill="#3b82f6" />` : ""}
          ${hTopic > 0 ? `<rect x="${x.toFixed(1)}" y="${yTopic.toFixed(1)}" width="${barW2.toFixed(1)}" height="${hTopic.toFixed(1)}" rx="3" fill="#f59e0b" />` : ""}
          <text x="${cx.toFixed(1)}" y="${Math.max(14, yTopic - 5).toFixed(1)}" text-anchor="middle" class="chart-val-text">${kLbl}</text>
          <text x="${cx.toFixed(1)}" y="${h1 - 20}" text-anchor="middle" class="chart-axis-text strong">${blogShort}</text>
          <text x="${cx.toFixed(1)}" y="${h1 - 7}" text-anchor="middle" class="chart-axis-text sub">${shortDate}</text>
        </g>
      `;
    })
    .join("");
  tokenEl.innerHTML = `
    <svg viewBox="0 0 ${w1} ${h1}" role="img" aria-label="최근 실행별 토큰 사용량 추이">${grid2}${bars2}</svg>
    <div class="chart-readout">막대에 마우스를 올리거나 탭하면 실행별 발굴·작성 토큰이 표시됩니다.</div>
  `;
  bindChartHoverReadout(tokenEl);
}

function getRunMonthBerlin(run) {
  const iso = run?.finished_at || run?.started_at;
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 7);
  const tz = state.settings?.cron?.timezone || "Europe/Berlin";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit" })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return parts.year && parts.month ? `${parts.year}-${parts.month}` : String(iso).slice(0, 7);
}

function populateRunsFilters(publishRuns) {
  const monthSel = document.getElementById("runs-month-filter");
  const blogSel = document.getElementById("runs-blog-filter");
  if (monthSel) {
    const counts = new Map();
    let totalAll = 0;
    if (state.runsManifest?.months?.length) {
      state.runsManifest.months.forEach((m) => {
        let c = 0;
        if (state.loadedRunMonths.has(m.month)) {
          c = (state.runsByMonth.get(m.month) || []).filter((r) => {
            const msg = String(r.message || "");
            if (msg.includes("푸시 및 암호화 연동 테스트")) return false;
            return Number(r.generated_count || 0) > 0 || r.status === "failed" || r.status === "partial";
          }).length;
        } else {
          c = Number(m.publish_count ?? m.count ?? 0);
        }
        if (c > 0) {
          counts.set(m.month, c);
          totalAll += c;
        }
      });
    } else {
      publishRuns.forEach((r) => {
        const ym = getRunMonthBerlin(r);
        if (ym) {
          counts.set(ym, (counts.get(ym) || 0) + 1);
          totalAll += 1;
        }
      });
    }
    const months = [...counts.keys()].sort((a, b) => b.localeCompare(a));
    if (state.runsFilterMonth === "latest") {
      state.runsFilterMonth = months[0] || "all";
    } else if (state.runsFilterMonth !== "all" && !months.includes(state.runsFilterMonth)) {
      state.runsFilterMonth = months[0] || "all";
    }
    monthSel.innerHTML = `<option value="all">전체 월 (${totalAll}회)</option>`;
    months.forEach((ym) => {
      const [y, m] = ym.split("-");
      const opt = document.createElement("option");
      opt.value = ym;
      opt.textContent = `${y}년 ${Number(m)}월 (${counts.get(ym)}회)`;
      monthSel.appendChild(opt);
    });
    monthSel.value = state.runsFilterMonth;
  }

  if (blogSel) {
    const blogs = getBlogs();
    blogSel.innerHTML = `<option value="all">전체 블로그</option>`;
    blogs.forEach((b) => {
      const opt = document.createElement("option");
      opt.value = b.id;
      opt.textContent = b.title;
      blogSel.appendChild(opt);
    });
    blogSel.value = state.runsFilterBlog;
  }
}

function renderRuns() {
  const updatedEl = document.getElementById("runs-updated-at");
  if (updatedEl) {
    updatedEl.textContent = state.runsUpdatedAt ? `최근 기록: ${formatKst(state.runsUpdatedAt)}` : "기록 없음";
  }

  const publishRuns = getPublishRuns();
  populateRunsFilters(publishRuns);
  renderRunsAnalytics(publishRuns);

  const filteredRuns = publishRuns.filter((r) => {
    if (state.runsFilterMonth !== "all" && getRunMonthBerlin(r) !== state.runsFilterMonth) return false;
    const bid = LEGACY_BLOG_ALIAS[r.blog] || r.blog || "smartinfo-desk";
    if (state.runsFilterBlog !== "all" && bid !== state.runsFilterBlog) return false;
    if (state.runsFilterStatus === "success" && r.status !== "success") return false;
    if (state.runsFilterStatus === "issue" && r.status === "success") return false;
    return true;
  });

  const summaryEl = document.getElementById("runs-period-summary");
  if (summaryEl) {
    const sumPosts = filteredRuns.reduce((s, r) => s + Number(r.generated_count || 0), 0);
    const sumTok = filteredRuns.reduce((s, r) => s + Number(r.token_usage?.total_tokens || 0), 0);
    const okCnt = filteredRuns.filter((r) => r.status === "success").length;
    const okRate = filteredRuns.length ? Math.round((okCnt / filteredRuns.length) * 100) : 0;
    summaryEl.textContent = `표시 ${filteredRuns.length}회 · 생성 ${sumPosts}편 · 누적 ${sumTok.toLocaleString("ko-KR")} 토큰 · 성공률 ${okRate}%`;
  }

  const tbody = document.getElementById("runs-tbody");
  if (!filteredRuns.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-cell">선택한 조건에 해당하는 실행 이력이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = filteredRuns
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
      const firstPostId = Array.isArray(r.post_ids) && r.post_ids.length ? r.post_ids[0] : "";
      const genHtml = firstPostId
        ? `<button type="button" class="run-jump-btn" data-jump-post="${escapeHtml(firstPostId)}" title="이 실행에서 생성된 글 열기">${r.generated_count ?? 0} / ${r.requested_count ?? 0}편 ↗</button>`
        : `${r.generated_count ?? 0} / ${r.requested_count ?? 0}편`;
      const msgHtml =
        r.status === "failed" || r.status === "partial"
          ? `<div class="run-err-msg">${escapeHtml(r.message || "-")}</div><button type="button" class="btn-ghost" style="margin-top:6px;padding:4px 8px;font-size:12px;" data-copy-run-idx="${idx}">오류 복사</button>`
          : escapeHtml(r.message || "-");
      return `
        <tr class="${rowClass}">
          <td style="white-space:nowrap;">${escapeHtml(formatKst(r.finished_at || r.started_at))}</td>
          <td>${blogTag}${escapeHtml(triggerLabel)}</td>
          <td><span class="run-badge ${escapeHtml(r.status)}">${statusLabel}</span></td>
          <td style="white-space:nowrap;">${genHtml}</td>
          <td style="white-space:nowrap;">${r.avg_chars ? `${Number(r.avg_chars).toLocaleString("ko-KR")}자` : "-"}</td>
          <td style="white-space:nowrap;">${r.avg_seo_score ? `${r.avg_seo_score}점` : "-"}</td>
          <td>${modelHtml}</td>
          <td>${tokenHtml}</td>
          <td style="white-space:nowrap;">${r.duration_sec ? `${r.duration_sec}초` : "-"}</td>
          <td>${msgHtml}</td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll("[data-copy-run-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const r = filteredRuns[Number(btn.dataset.copyRunIdx)];
      if (!r) return;
      copyText(`[${r.run_id}] (${r.status}) ${r.message || ""}`, "실행 오류 로그를 복사했습니다.");
    });
  });

  tbody.querySelectorAll("[data-jump-post]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const pid = btn.dataset.jumpPost;
      if (!pid) return;
      const ym = /^\d{4}-\d{2}/.test(pid) ? pid.slice(0, 7) : "";
      if (ym) await ensurePostMonthLoaded(ym);
      await applyStatusFilter("all", true);
      selectPost(pid, true);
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

  renderHistoryTable();

  const vaultEl = document.getElementById("vault-status-item");
  if (vaultEl) {
    vaultEl.innerHTML = state.vaultEnabled
      ? `<strong>암호 잠금 상태:</strong> 활성화됨 (PBKDF2 + AES-256-CBC + HMAC-SHA256)`
      : `<strong>암호 잠금 상태:</strong> 미설정 (<code>./scripts/set-password.sh</code> 실행 후 푸시하면 즉시 활성화)`;
  }

  await renderSettingsConfigView();
}

function renderHistoryTable() {
  const histCount = document.getElementById("history-count");
  const histTbody = document.getElementById("history-tbody");
  const monthSel = document.getElementById("history-month-filter");
  const counts = new Map();
  state.history.forEach((h) => {
    const ym = String(h.date || "").slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) counts.set(ym, (counts.get(ym) || 0) + 1);
  });
  const months = [...counts.keys()].sort((a, b) => b.localeCompare(a));
  if (!state.historyFilterMonth || (state.historyFilterMonth !== "all" && !months.includes(state.historyFilterMonth))) {
    state.historyFilterMonth = months[0] || "all";
  }
  if (monthSel) {
    monthSel.innerHTML =
      `<option value="all">전체 월 (${state.history.length}건)</option>` +
      months
        .map((ym) => {
          const [y, m] = ym.split("-");
          return `<option value="${ym}">${y}년 ${Number(m)}월 (${counts.get(ym)}건)</option>`;
        })
        .join("");
    monthSel.value = state.historyFilterMonth;
  }

  const rows =
    state.historyFilterMonth === "all"
      ? state.history
      : state.history.filter((h) => String(h.date || "").startsWith(state.historyFilterMonth));
  histCount.textContent = `${rows.length} / ${state.history.length}건`;

  if (!rows.length) {
    histTbody.innerHTML = `<tr><td colspan="4" class="empty-cell">아직 누적된 주제 이력이 없습니다.</td></tr>`;
  } else {
    histTbody.innerHTML = rows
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
}

async function renderSettingsConfigView() {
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
// 수익 · 트래픽 · SEO 통합 분석 (설정된 소스만 표시)
// ============================================================================
function buildRegularTicks(n) {
  // 우측 최신 날짜(n-1)부터 정확히 일정한 간격(1일 / 2일 / 5일)으로 눈금 배치
  const ticks = new Set();
  if (n <= 0) return ticks;
  const step = n <= 8 ? 1 : n <= 15 ? 2 : 5;
  for (let i = n - 1; i >= 0; i -= step) {
    ticks.add(i);
  }
  return ticks;
}

function formatShortDateBerlin(isoStr) {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr).slice(5, 10).replace("-", "/");
  const tz = state.settings?.cron?.timezone || "Europe/Berlin";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, month: "2-digit", day: "2-digit" })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return parts.month && parts.day ? `${parts.month}/${parts.day}` : String(isoStr).slice(5, 10).replace("-", "/");
}

function padDailySeries(rows, days, emptyDefaults) {
  // 누락된 날짜를 0으로 채워 연속적인 달력 날짜(정확히 days일)로 정규화
  const map = new Map();
  let maxDateStr = "";
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    const k = String(r?.date || "").slice(0, 10);
    if (!k) return;
    map.set(k, r);
    if (k > maxDateStr) maxDateStr = k;
  });
  if (!maxDateStr) return [];
  const endD = new Date(`${maxDateStr}T00:00:00Z`);
  if (Number.isNaN(endD.getTime())) return (Array.isArray(rows) ? rows : []).slice(-days);
  const out = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const cur = new Date(endD.getTime() - i * 86400000);
    const key = cur.toISOString().slice(0, 10);
    out.push(map.get(key) || { date: key, ...emptyDefaults });
  }
  return out;
}

function bindChartHoverReadout(container) {
  if (!container) return;
  const readout = container.querySelector(".chart-readout");
  if (!readout) return;
  const defaultTxt = readout.textContent;
  container.querySelectorAll(".chart-bar-g").forEach((g) => {
    const show = () => {
      const tip = g.getAttribute("data-tip");
      if (tip) {
        readout.textContent = tip;
        readout.classList.add("active");
      }
    };
    g.addEventListener("mouseenter", show);
    g.addEventListener("focus", show);
    g.addEventListener("click", show);
  });
  container.addEventListener("mouseleave", () => {
    readout.textContent = defaultTxt;
    readout.classList.remove("active");
  });
}

function niceAxisMax(rawMax, isCurrency = false) {
  if (!rawMax || rawMax <= 0) return isCurrency ? 0.1 : 4;
  if (isCurrency) {
    const step = rawMax <= 0.1 ? 0.02 : rawMax <= 0.5 ? 0.05 : rawMax <= 2 ? 0.2 : rawMax <= 10 ? 1 : 5;
    return Math.ceil(rawMax / step) * step;
  }
  const exp = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const norm = rawMax / exp;
  const mult = norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return Math.max(2, Math.ceil((mult * exp) / 2) * 2);
}

function formatMoneyCompact(v) {
  const n = Number(v || 0);
  if (n === 0) return "0";
  if (n < 10) return n.toFixed(2);
  return n.toFixed(1);
}

function renderSimpleBarSvg(rows, valueKey, color, labelFormatter, titleFormatter, opts = {}) {
  if (!rows || !rows.length) {
    return `<div class="empty-state" style="padding:26px;">표시할 일별 데이터가 없습니다.</div>`;
  }
  const isCurrency = Boolean(opts.isCurrency);
  const yAxisFmt = opts.yAxisFormatter || labelFormatter;
  const w = 640;
  const h = 215;
  const padL = isCurrency ? 50 : 44;
  const padR = 18;
  const padT = 24;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padB - padT;

  const vals = rows.map((r) => Number(r[valueKey] || 0));
  const rawMax = Math.max(0, ...vals);
  const yMax = niceAxisMax(rawMax, isCurrency);
  const peakIdx = rawMax > 0 ? vals.indexOf(rawMax) : -1;

  const step = plotW / rows.length;
  const barW = Math.min(28, Math.max(6, step - (rows.length > 20 ? 5 : 10)));

  const gridLines = [0, yMax / 2, yMax]
    .map((gv) => {
      const gy = padT + plotH - (gv / yMax) * plotH;
      const gTxt = gv === 0 ? "0" : yAxisFmt(gv);
      return `
        <line x1="${padL}" y1="${gy.toFixed(1)}" x2="${w - padR}" y2="${gy.toFixed(1)}" class="chart-grid-line ${gv === 0 ? "base" : ""}" />
        <text x="${padL - 7}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" class="chart-axis-text">${escapeHtml(gTxt)}</text>
      `;
    })
    .join("");

  // X축 날짜 라벨: 우측 최신일부터 정확히 일정한 간격(1일·2일·5일)으로 배치
  const shownTicks = buildRegularTicks(rows.length);

  const bars = rows
    .map((r, i) => {
      const v = Number(r[valueKey] || 0);
      const cx = padL + i * step + step / 2;
      const x = cx - barW / 2;
      const rawBh = (v / yMax) * plotH;
      const bh = v > 0 ? Math.max(4, rawBh) : 0;
      const y = padT + plotH - bh;
      const dLbl = String(r.date || "").slice(5).replace("-", "/");
      const showVal = v > 0 && (rows.length <= 14 || i === peakIdx);
      const tip = titleFormatter(r);
      return `
        <g class="chart-bar-g" tabindex="0" data-tip="${escapeHtml(tip)}">
          <title>${escapeHtml(tip)}</title>
          <rect x="${(cx - step / 2 + 0.5).toFixed(1)}" y="${padT}" width="${Math.max(4, step - 1).toFixed(1)}" height="${plotH}" rx="3" class="chart-hit-bg" />
          <rect x="${x.toFixed(1)}" y="${padT}" width="${barW.toFixed(1)}" height="${plotH}" rx="3" class="chart-track" />
          ${bh > 0 ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="3" fill="${color}" />` : ""}
          ${showVal ? `<text x="${cx.toFixed(1)}" y="${Math.max(14, y - 5).toFixed(1)}" text-anchor="middle" class="chart-val-text">${escapeHtml(labelFormatter(v))}</text>` : ""}
          ${shownTicks.has(i) ? `<text x="${cx.toFixed(1)}" y="${h - 9}" text-anchor="middle" class="chart-axis-text">${escapeHtml(dLbl)}</text>` : ""}
        </g>
      `;
    })
    .join("");

  const latestTip = rows.length ? titleFormatter(rows[rows.length - 1]) : "";
  return `
    <svg viewBox="0 0 ${w} ${h}" role="img">${gridLines}${bars}</svg>
    <div class="chart-readout">최근: ${escapeHtml(latestTip)} · (막대 호버/탭 시 일별 상세 표시)</div>
  `;
}

function formatDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}분 ${r}초` : `${r}초`;
}

function renderAnalyticsView() {
  const data = state.analytics;
  const updatedEl = document.getElementById("analytics-updated-at");
  const pillsEl = document.getElementById("analytics-source-pills");
  const filterBar = document.getElementById("analytics-filter-bar");
  const insightsPanel = document.getElementById("analytics-insights-panel");
  const adsPanel = document.getElementById("analytics-adsense-panel");
  const gaPanel = document.getElementById("analytics-ga4-panel");
  const gscPanel = document.getElementById("analytics-gsc-panel");
  const setupContainer = document.getElementById("analytics-setup-container");
  if (!updatedEl || !setupContainer) return;

  const ad = data?.adsense;
  const ga = data?.ga4;
  const gsc = data?.gsc;
  const adOn = Boolean(ad?.configured && ad?.status === "ok");
  const gaOn = Boolean(ga?.configured && ga?.status === "ok");
  const gscOn = Boolean(gsc?.configured && gsc?.status === "ok");
  const anyOn = adOn || gaOn || gscOn;

  const activeLabels = [];
  if (adOn) activeLabels.push(`<span class="source-pill ok">AdSense 연동됨</span>`);
  if (gaOn) activeLabels.push(`<span class="source-pill ok">GA4 연동됨</span>`);
  if (gscOn) activeLabels.push(`<span class="source-pill ok">Search Console 연동됨</span>`);
  if (ad?.configured && ad?.status === "error") activeLabels.push(`<span class="source-pill err">AdSense 오류</span>`);
  if (ga?.configured && ga?.status === "error") activeLabels.push(`<span class="source-pill err">GA4 오류</span>`);
  if (gsc?.configured && gsc?.status === "error") activeLabels.push(`<span class="source-pill err">Search Console 오류</span>`);

  if (pillsEl) pillsEl.innerHTML = activeLabels.join("");
  updatedEl.textContent = data?.updated_at && anyOn
    ? `최종 수집: ${formatKst(data.updated_at)}`
    : "연동된 소스 없음";

  if (filterBar) filterBar.hidden = !anyOn;
  if (adsPanel) adsPanel.hidden = !adOn;
  if (gaPanel) gaPanel.hidden = !gaOn;
  if (gscPanel) gscPanel.hidden = !gscOn;

  // 블로그 필터 탭 렌더링 (설정된 소스가 있을 때만)
  if (anyOn) {
    const blogTabsEl = document.getElementById("analytics-blog-tabs");
    if (blogTabsEl) {
      const blogs = getBlogs();
      const tabs = [{ id: "all", label: "전체 블로그" }, ...blogs.map((b) => ({ id: b.id, label: b.title }))];
      blogTabsEl.innerHTML = tabs
        .map(
          (t) => `<button type="button" class="blog-tab ${state.analyticsFilterBlog === t.id ? "active" : ""}" data-ablog="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`
        )
        .join("");
      blogTabsEl.querySelectorAll(".blog-tab").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.analyticsFilterBlog = btn.dataset.ablog;
          renderAnalyticsView();
        });
      });
    }
  }

  const days = state.analyticsDays || 30;
  const selBlog = state.analyticsFilterBlog || "all";
  const sliceDays = (arr) => (Array.isArray(arr) ? arr.slice(-days) : []);

  // 발행 글 편수 집계 (편당 수익·효율 분석용 — 월별 매니페스트 합계 기준)
  const pubCountByBlog = { ...getGlobalPostStats().byBlog };

  // 1) AdSense 렌더링 (설정된 경우에만)
  if (adOn) {
    const cur = ad.currency || "USD";
    const dailySrc = selBlog === "all" ? ad.daily : ad.by_blog?.[selBlog]?.daily || [];
    const rows = padDailySeries(dailySrc, days, { earnings: 0, page_views: 0, impressions: 0, clicks: 0, rpm: 0, ctr: 0, cpc: 0 });
    const earn = rows.reduce((s, r) => s + Number(r.earnings || 0), 0);
    const pvs = rows.reduce((s, r) => s + Number(r.page_views || 0), 0);
    const imps = rows.reduce((s, r) => s + Number(r.impressions || 0), 0);
    const clks = rows.reduce((s, r) => s + Number(r.clicks || 0), 0);
    const rpm = pvs > 0 ? (earn / pvs) * 1000 : 0;
    const ctr = imps > 0 ? (clks / imps) * 100 : 0;
    const cpc = clks > 0 ? earn / clks : 0;

    document.getElementById("adsense-meta-pill").textContent = `최근 ${days}일 · ${cur}`;
    document.getElementById("adsense-kpi-row").innerHTML = `
      <div class="analytics-kpi"><span>예상 수익</span><strong>${earn.toFixed(2)} ${escapeHtml(cur)}</strong><small>일평균 ${(earn / Math.max(1, rows.length)).toFixed(2)} ${escapeHtml(cur)}</small></div>
      <div class="analytics-kpi"><span>페이지 RPM</span><strong>${rpm.toFixed(2)} ${escapeHtml(cur)}</strong><small>페이지뷰 ${pvs.toLocaleString("ko-KR")}</small></div>
      <div class="analytics-kpi"><span>광고 클릭 · CTR</span><strong>${clks.toLocaleString("ko-KR")}회</strong><small>CTR ${ctr.toFixed(2)}% · 노출 ${imps.toLocaleString("ko-KR")}</small></div>
      <div class="analytics-kpi"><span>클릭당 단가 (CPC)</span><strong>${cpc.toFixed(3)} ${escapeHtml(cur)}</strong><small>${selBlog === "all" ? "전체 도메인 합산" : escapeHtml(getBlogMeta(selBlog).title)}</small></div>
    `;
    const adChartEl = document.getElementById("chart-adsense-daily");
    const adTitleEl = document.getElementById("adsense-chart-title");
    const curSym = cur === "USD" ? "$" : cur === "EUR" ? "€" : "";
    if (state.adsenseChartMetric === "page_views") {
      if (adTitleEl) adTitleEl.textContent = "일별 페이지뷰 (PV) 추이";
      adChartEl.innerHTML = renderSimpleBarSvg(
        rows,
        "page_views",
        "#2563eb",
        (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v))),
        (r) => `${r.date} · PV ${Number(r.page_views || 0).toLocaleString("ko-KR")} · 수익 ${curSym}${Number(r.earnings || 0).toFixed(2)} ${cur} · 클릭 ${r.clicks} · RPM ${curSym}${Number(r.rpm || 0).toFixed(2)}`
      );
    } else {
      if (adTitleEl) adTitleEl.textContent = "일별 예상 수익 추이";
      adChartEl.innerHTML = renderSimpleBarSvg(
        rows,
        "earnings",
        "#10b981",
        (v) => `${curSym}${formatMoneyCompact(v)}`,
        (r) => `${r.date} · ${curSym}${Number(r.earnings || 0).toFixed(2)} ${cur} (PV ${r.page_views} · 클릭 ${r.clicks} · RPM ${curSym}${Number(r.rpm || 0).toFixed(2)})`,
        { isCurrency: true }
      );
    }
    bindChartHoverReadout(adChartEl);

    const tbody = document.getElementById("adsense-blog-tbody");
    let managedEarn = 0;
    let managedPv = 0;
    let managedImp = 0;
    let managedClk = 0;
    const blogRows = getBlogs()
      .map((b) => {
        const bRows = sliceDays(ad.by_blog?.[b.id]?.daily || []);
        const be = bRows.reduce((s, r) => s + Number(r.earnings || 0), 0);
        const bpv = bRows.reduce((s, r) => s + Number(r.page_views || 0), 0);
        const bimp = bRows.reduce((s, r) => s + Number(r.impressions || 0), 0);
        const bclk = bRows.reduce((s, r) => s + Number(r.clicks || 0), 0);
        managedEarn += be;
        managedPv += bpv;
        managedImp += bimp;
        managedClk += bclk;
        const brpm = bpv > 0 ? (be / bpv) * 1000 : 0;
        const bctr = bimp > 0 ? (bclk / bimp) * 100 : 0;
        const cnt = pubCountByBlog[b.id] || 0;
        const perPost = cnt > 0 ? be / cnt : 0;
        return `
          <tr>
            <td>${getBlogBadgeHtml(b.id)}</td>
            <td><strong>${curSym}${be.toFixed(2)}</strong></td>
            <td>${bpv.toLocaleString("ko-KR")}</td>
            <td>${curSym}${brpm.toFixed(2)}</td>
            <td>${bctr.toFixed(2)}%</td>
            <td>${cnt > 0 ? `${curSym}${perPost.toFixed(2)} <small style="opacity:.65">(${cnt}편)</small>` : "-"}</td>
          </tr>
        `;
      })
      .join("");
    const allRows = sliceDays(ad.daily || []);
    const allEarn = allRows.reduce((s, r) => s + Number(r.earnings || 0), 0);
    const allPv = allRows.reduce((s, r) => s + Number(r.page_views || 0), 0);
    const allImp = allRows.reduce((s, r) => s + Number(r.impressions || 0), 0);
    const allClk = allRows.reduce((s, r) => s + Number(r.clicks || 0), 0);
    const otherEarn = Math.max(0, allEarn - managedEarn);
    const otherPv = Math.max(0, allPv - managedPv);
    const otherImp = Math.max(0, allImp - managedImp);
    const otherClk = Math.max(0, allClk - managedClk);
    const otherRpm = otherPv > 0 ? (otherEarn / otherPv) * 1000 : 0;
    const otherCtr = otherImp > 0 ? (otherClk / otherImp) * 100 : 0;
    const otherRow = otherPv > 0 || otherEarn >= 0.01
      ? `<tr class="table-sub-row">
          <td><span class="muted-tag">계정 내 기타 도메인</span></td>
          <td>${curSym}${otherEarn.toFixed(2)}</td>
          <td>${otherPv.toLocaleString("ko-KR")}</td>
          <td>${curSym}${otherRpm.toFixed(2)}</td>
          <td>${otherCtr.toFixed(2)}%</td>
          <td>-</td>
        </tr>`
      : "";
    tbody.innerHTML = (blogRows + otherRow) || `<tr><td colspan="6" class="empty-cell">도메인별 수익 데이터가 없습니다.</td></tr>`;
  }

  // 2) GA4 렌더링 (설정된 경우에만)
  if (gaOn) {
    const dailySrc = selBlog === "all" ? ga.daily : ga.by_blog?.[selBlog]?.daily || [];
    const rows = padDailySeries(dailySrc, days, { users: 0, sessions: 0, page_views: 0, avg_duration_sec: 0, engaged_sessions: 0 });
    const users = rows.reduce((s, r) => s + Number(r.users || 0), 0);
    const sess = rows.reduce((s, r) => s + Number(r.sessions || 0), 0);
    const pvs = rows.reduce((s, r) => s + Number(r.page_views || 0), 0);
    const eng = rows.reduce((s, r) => s + Number(r.engaged_sessions || 0), 0);
    const wDur = rows.reduce((s, r) => s + Number(r.avg_duration_sec || 0) * Math.max(1, Number(r.sessions || 0)), 0);
    const avgDur = sess > 0 ? wDur / sess : 0;
    const engRate = sess > 0 ? (eng / sess) * 100 : 0;

    const gaZero = users === 0 && sess === 0;
    document.getElementById("ga4-meta-pill").textContent = gaZero
      ? `연동 정상 · 신규 속성 데이터 수집 대기 (24~48h)`
      : `최근 ${days}일 · ${Object.keys(ga.by_blog || {}).length}개 속성 연동`;
    document.getElementById("ga4-kpi-row").innerHTML = `
      <div class="analytics-kpi"><span>순방문자 (활성 사용자)</span><strong>${users.toLocaleString("ko-KR")}명</strong><small>일평균 ${Math.round(users / Math.max(1, rows.length)).toLocaleString("ko-KR")}명</small></div>
      <div class="analytics-kpi"><span>세션 · 페이지뷰</span><strong>${pvs.toLocaleString("ko-KR")}</strong><small>세션 ${sess.toLocaleString("ko-KR")} (세션당 ${(pvs / Math.max(1, sess)).toFixed(2)}p)</small></div>
      <div class="analytics-kpi"><span>평균 체류시간</span><strong>${formatDurationSec(avgDur)}</strong><small>참여율 ${engRate.toFixed(1)}%</small></div>
      <div class="analytics-kpi"><span>연동 블로그</span><strong>${Object.keys(ga.by_blog || {}).length}개</strong><small>미연동 블로그 자동 제외</small></div>
    `;
    const gaChartEl = document.getElementById("chart-ga4-daily");
    gaChartEl.innerHTML = renderSimpleBarSvg(
      rows,
      "users",
      "#2563eb",
      (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v))),
      (r) => `${r.date} · 순방문자 ${r.users}명 · 세션 ${r.sessions} · PV ${r.page_views}`
    );
    bindChartHoverReadout(gaChartEl);

    const channels = selBlog === "all" ? ga.channels || [] : ga.by_blog?.[selBlog]?.channels || [];
    const chTotal = channels.reduce((s, c) => s + Number(c.sessions || 0), 0);
    document.getElementById("ga4-channels-wrap").innerHTML = channels.length
      ? channels
          .slice(0, 6)
          .map((c) => {
            const pct = chTotal > 0 ? Math.round((c.sessions / chTotal) * 100) : 0;
            return `
              <div class="channel-bar-row">
                <div class="channel-bar-head"><span>${escapeHtml(c.channel)}</span><strong>${pct}% (${Number(c.sessions || 0).toLocaleString("ko-KR")})</strong></div>
                <div class="channel-bar-track"><div class="channel-bar-fill" style="width:${pct}%"></div></div>
              </div>
            `;
          })
          .join("")
      : `<div class="empty-state" style="padding:20px;">유입 채널 데이터가 없습니다.</div>`;

    const pages = selBlog === "all" ? ga.top_pages || [] : ga.by_blog?.[selBlog]?.top_pages || [];
    document.getElementById("ga4-pages-tbody").innerHTML = pages.length
      ? pages
          .slice(0, 10)
          .map(
            (pg) => `
            <tr>
              <td>${getBlogBadgeHtml(pg.blog)}</td>
              <td><div class="page-title-cell">${escapeHtml(pg.title || pg.path)}</div><small class="mono-muted">${escapeHtml(pg.path)}</small></td>
              <td><strong>${Number(pg.page_views || 0).toLocaleString("ko-KR")}</strong></td>
              <td>${Number(pg.users || 0).toLocaleString("ko-KR")}</td>
              <td>${formatDurationSec(pg.avg_duration_sec)}</td>
            </tr>
          `
          )
          .join("")
      : `<tr><td colspan="5" class="empty-cell">인기 글 데이터가 없습니다.</td></tr>`;
  }

  // 3) Search Console 렌더링 (설정된 경우에만)
  if (gscOn) {
    const dailySrc = selBlog === "all" ? gsc.daily : gsc.by_blog?.[selBlog]?.daily || [];
    const rows = padDailySeries(dailySrc, days, { clicks: 0, impressions: 0, ctr: 0, position: 0 });
    const clks = rows.reduce((s, r) => s + Number(r.clicks || 0), 0);
    const imps = rows.reduce((s, r) => s + Number(r.impressions || 0), 0);
    const ctr = imps > 0 ? (clks / imps) * 100 : 0;
    const wPos = rows.reduce((s, r) => s + Number(r.position || 0) * Math.max(1, Number(r.impressions || 0)), 0);
    const avgPos = imps > 0 ? wPos / imps : 0;

    document.getElementById("gsc-meta-pill").textContent = `최근 ${days}일 · ${Object.keys(gsc.by_blog || {}).length}개 사이트 연동`;
    document.getElementById("gsc-kpi-row").innerHTML = `
      <div class="analytics-kpi"><span>구글 검색 클릭</span><strong>${clks.toLocaleString("ko-KR")}회</strong><small>일평균 ${Math.round(clks / Math.max(1, rows.length)).toLocaleString("ko-KR")}회</small></div>
      <div class="analytics-kpi"><span>구글 검색 노출</span><strong>${imps.toLocaleString("ko-KR")}회</strong><small>검색 가시성 지표</small></div>
      <div class="analytics-kpi"><span>평균 클릭률 (CTR)</span><strong>${ctr.toFixed(2)}%</strong><small>제목·메타 설명 매력도</small></div>
      <div class="analytics-kpi"><span>평균 게재순위</span><strong>${avgPos > 0 ? `${avgPos.toFixed(1)}위` : "-"}</strong><small>낮을수록 상위 노출</small></div>
    `;
    const gscChartEl = document.getElementById("chart-gsc-daily");
    const gscTitleEl = document.getElementById("gsc-chart-title");
    if (state.gscChartMetric === "impressions") {
      if (gscTitleEl) gscTitleEl.textContent = "일별 구글 검색 노출 추이";
      gscChartEl.innerHTML = renderSimpleBarSvg(
        rows,
        "impressions",
        "#0ea5e9",
        (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v))),
        (r) => `${r.date} · 노출 ${Number(r.impressions || 0).toLocaleString("ko-KR")}회 · 클릭 ${r.clicks}회 · CTR ${r.ctr}% · 평균 ${r.position}위`
      );
    } else {
      if (gscTitleEl) gscTitleEl.textContent = "일별 구글 검색 클릭 추이";
      gscChartEl.innerHTML = renderSimpleBarSvg(
        rows,
        "clicks",
        "#8b5cf6",
        (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v))),
        (r) => `${r.date} · 클릭 ${r.clicks}회 · 노출 ${r.impressions}회 · CTR ${r.ctr}% · 평균 ${r.position}위`
      );
    }
    bindChartHoverReadout(gscChartEl);

    const opps = selBlog === "all" ? gsc.opportunities || [] : gsc.by_blog?.[selBlog]?.opportunities || [];
    document.getElementById("gsc-opps-tbody").innerHTML = opps.length
      ? opps
          .slice(0, 8)
          .map(
            (q) => `
            <tr>
              <td>${getBlogBadgeHtml(q.blog)}</td>
              <td><strong>${escapeHtml(q.query)}</strong></td>
              <td>${Number(q.impressions || 0).toLocaleString("ko-KR")}</td>
              <td>${Number(q.clicks || 0).toLocaleString("ko-KR")}</td>
              <td>${Number(q.ctr || 0).toFixed(1)}%</td>
              <td><span class="pos-pill">${Number(q.position || 0).toFixed(1)}위</span></td>
            </tr>
          `
          )
          .join("")
      : `<tr><td colspan="6" class="empty-cell">5~20위 개선 기회 키워드가 아직 없습니다.</td></tr>`;

    const queries = selBlog === "all" ? gsc.top_queries || [] : gsc.by_blog?.[selBlog]?.top_queries || [];
    document.getElementById("gsc-queries-tbody").innerHTML = queries.length
      ? queries
          .slice(0, 12)
          .map(
            (q) => `
            <tr>
              <td>${getBlogBadgeHtml(q.blog)}</td>
              <td>${escapeHtml(q.query)}</td>
              <td><strong>${Number(q.clicks || 0).toLocaleString("ko-KR")}</strong></td>
              <td>${Number(q.impressions || 0).toLocaleString("ko-KR")}</td>
              <td>${Number(q.ctr || 0).toFixed(1)}%</td>
              <td>${Number(q.position || 0).toFixed(1)}위</td>
            </tr>
          `
          )
          .join("")
      : `<tr><td colspan="6" class="empty-cell">상위 검색어 데이터가 없습니다.</td></tr>`;
  }

  // 4) 데이터 기반 자동 분석 인사이트 패널 (설정된 소스가 있을 때만 표시)
  const serverInsights = Array.isArray(data?.insights) ? data.insights : [];
  if (insightsPanel) {
    if (anyOn && serverInsights.length > 0) {
      insightsPanel.hidden = false;
      document.getElementById("analytics-insights-count").textContent = `${serverInsights.length}건`;
      document.getElementById("analytics-insights-list").innerHTML = serverInsights
        .map((ins) => {
          const srcLabel = { adsense: "AdSense", ga4: "GA4", gsc: "Search Console", cross: "교차 분석" }[ins.source] || ins.source;
          return `
            <article class="insight-card level-${escapeHtml(ins.level || "info")}">
              <div class="insight-card-head">
                <span class="insight-src">${escapeHtml(srcLabel)}</span>
                <strong>${escapeHtml(ins.title)}</strong>
              </div>
              <div class="insight-metric">${escapeHtml(ins.metric || "")}</div>
              <p class="insight-action">${escapeHtml(ins.action || "")}</p>
            </article>
          `;
        })
        .join("");
    } else {
      insightsPanel.hidden = true;
    }
  }

  // 5) 오류 진단 배너 + 미연동 소스 설정 가이드
  const errItems = [];
  [
    ["AdSense", ad],
    ["GA4", ga],
    ["Search Console", gsc],
  ].forEach(([name, blk]) => {
    if (blk?.configured && blk?.status === "error") {
      const msg = blk.error || (Array.isArray(blk.errors) ? blk.errors.join(" / ") : "수집 오류");
      errItems.push(`<li><strong>${name}:</strong> ${escapeHtml(String(msg).slice(0, 260))}</li>`);
    }
  });
  const errBannerHtml = errItems.length
    ? `<div class="panel" style="margin-bottom:14px; border-left:4px solid #ef4444;"><h3 style="margin:0 0 8px; color:#dc2626;">연동 오류 진단 (${errItems.length}건)</h3><ul style="margin:0; padding-left:18px; font-size:13px; line-height:1.6;">${errItems.join("")}</ul></div>`
    : "";

  const missing = [];
  if (!adOn) missing.push("Google AdSense");
  if (!gaOn) missing.push("Google Analytics 4 (GA4)");
  if (!gscOn) missing.push("Google Search Console");

  if (!missing.length) {
    setupContainer.innerHTML = errBannerHtml;
    return;
  }

  const setupBodyHtml = `
    <p class="helper-note" style="margin-bottom:12px;">
      미연동 항목(<strong>${missing.join(" · ")}</strong>)은 화면에 표시되지 않습니다. 아래 3단계로 <strong>원하는 항목만</strong> 서버 <code>~/.tistory-automation.env</code>에 추가하면 해당 섹션과 자동 분석이 즉시 활성화됩니다.
    </p>
    <div class="guide-grid">
      <article class="panel guide-step">
        <div class="step-num">1단계</div>
        <h3>Google Cloud OAuth 클라이언트 생성 (1회)</h3>
        <p>Google Cloud Console에서 프로젝트 1개를 만들고 <strong>AdSense Management API · Google Analytics Data API · Google Search Console API</strong> 중 원하는 API를 활성화한 뒤 <strong>OAuth 2.0 클라이언트 ID(데스크톱 앱)</strong>를 발급합니다.</p>
        <div class="cmd-box">
          <pre>cat &lt;&lt;'EOF' &gt;&gt; ~/.tistory-automation.env
export GOOGLE_CLIENT_ID="여기에_클라이언트_ID"
export GOOGLE_CLIENT_SECRET="여기에_클라이언트_시크릿"
EOF</pre>
          <button type="button" class="btn-copy-mini" data-copy-prev>복사</button>
        </div>
      </article>
      <article class="panel guide-step">
        <div class="step-num">2단계</div>
        <h3>Refresh Token 1회 발급 &amp; 원하는 소스만 등록</h3>
        <p><code>fetch_analytics.py</code>로 동의 URL을 받아 1회 승인하고, 사용할 GA4 속성 ID·Search Console 사이트만 선택적으로 추가합니다. (AdSense는 자동 인식)</p>
        <div class="cmd-box">
          <pre># 1) 동의 URL 출력 후 브라우저 승인 -> code 복사
source ~/.tistory-automation.env
python3 scripts/fetch_analytics.py auth-url
python3 scripts/fetch_analytics.py exchange-code --code "복사한_CODE"

# 2) 발급된 Refresh Token + 원하는 소스만 추가 (안 쓸 항목은 생략)
export GOOGLE_REFRESH_TOKEN="발급받은_토큰"
# GA4 사용 시 (티스토리 플러그인 GA4 속성 ID 숫자)
export GA4_PROPERTY_SMARTINFO_DESK="123456789"
export GA4_PROPERTY_MBITION="234567890"
export GA4_PROPERTY_GLOBAL_POLICY="345678901"
# Search Console 사용 시 (등록된 전체 블로그 자동 수집)
export GOOGLE_GSC_ENABLED="true"</pre>
          <button type="button" class="btn-copy-mini" data-copy-prev>복사</button>
        </div>
      </article>
      <article class="panel guide-step">
        <div class="step-num">3단계</div>
        <h3>최신 실행기 반영 (글 생성 시 1커밋 동시 갱신)</h3>
        <p>별도 통계 Cron 없이, 자동 Cron·수동 글 생성 시 <code>run-daily.sh</code>가 수익·트래픽·SEO 통계와 사용 토큰을 한 번의 커밋에 함께 갱신합니다.</p>
        <div class="cmd-box">
          <pre>curl -fsSL https://raw.githubusercontent.com/chbaede/tistory-automation/main/scripts/run-daily.sh -o ~/tistory-automation-runner/run-daily.sh
chmod +x ~/tistory-automation-runner/*.sh
# (선택) 통계만 1회 즉시 갱신
~/tistory-automation-runner/install-cron.sh --test --analytics</pre>
          <button type="button" class="btn-copy-mini" data-copy-prev>복사</button>
        </div>
      </article>
    </div>
  `;

  if (anyOn) {
    setupContainer.innerHTML = `${errBannerHtml}
      <details class="panel setup-details">
        <summary>미연동 데이터 소스 추가 연결하기 (${missing.join(" · ")})</summary>
        <div style="margin-top:14px;">${setupBodyHtml}</div>
      </details>
    `;
  } else {
    setupContainer.innerHTML = `${errBannerHtml}
      <div class="panel">
        <div class="panel-inline-head">
          <h3>Google AdSense · GA4 · Search Console 연동 안내</h3>
          <span class="meta-pill">미연동 상태</span>
        </div>
        ${setupBodyHtml}
      </div>
    `;
  }

  setupContainer.querySelectorAll("[data-copy-prev]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pre = btn.previousElementSibling;
      if (pre) copyText(pre.textContent || "", "명령어를 복사했습니다.");
    });
  });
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

  if (viewName === "runs" && !state.runsRendered) {
    ensureRecentMonthsForRunCharts().then(() => {
      renderUsage();
      renderRuns();
      state.runsRendered = true;
    });
  }
  if (viewName === "analytics" && !state.analyticsRendered) {
    renderAnalyticsView();
    state.analyticsRendered = true;
  }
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
    searchTimer = setTimeout(async () => {
      state.filterQuery = val;
      if (val.trim()) await ensureAllPostMonthsLoaded();
      renderPostList();
    }, 120);
  });

  document.getElementById("month-filter")?.addEventListener("change", async (e) => {
    state.filterMonth = e.target.value;
    if (state.filterMonth === "all") {
      if (state.filterStatus !== "pending") await ensureAllPostMonthsLoaded();
    } else {
      await ensurePostMonthLoaded(state.filterMonth);
    }
    populateCategoryFilter();
    renderPostList();
    const filtered = getFilteredPosts();
    if (filtered.length > 0 && !filtered.some((p) => p.id === state.selectedPostId)) {
      selectPost(filtered[0].id, false);
    }
  });

  document.getElementById("runs-month-filter")?.addEventListener("change", async (e) => {
    state.runsFilterMonth = e.target.value;
    if (state.runsFilterMonth === "all") {
      await ensureAllRunMonthsLoaded();
    } else {
      await ensureRunMonthLoaded(state.runsFilterMonth);
    }
    renderRuns();
  });

  document.getElementById("history-month-filter")?.addEventListener("change", (e) => {
    state.historyFilterMonth = e.target.value;
    renderHistoryTable();
  });

  document.getElementById("runs-blog-filter")?.addEventListener("change", (e) => {
    state.runsFilterBlog = e.target.value;
    renderRuns();
  });

  document.getElementById("runs-status-filter")?.addEventListener("change", (e) => {
    state.runsFilterStatus = e.target.value;
    renderRuns();
  });

  document.getElementById("category-filter")?.addEventListener("change", (e) => {
    state.filterCategory = e.target.value;
    renderPostList();
  });

  document.querySelectorAll("#view-posts .segmented .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyStatusFilter(btn.dataset.status);
    });
  });

  // 상단 KPI 카드 클릭 네비게이션
  document.getElementById("kpi-total")?.addEventListener("click", () => applyStatusFilter("all"));
  document.getElementById("kpi-pending")?.addEventListener("click", () => applyStatusFilter("pending"));
  document.getElementById("kpi-published")?.addEventListener("click", () => applyStatusFilter("published"));
  document.getElementById("kpi-last-run")?.addEventListener("click", () => switchView("runs"));
  document.getElementById("kpi-revenue")?.addEventListener("click", () => switchView("analytics"));

  // 수익·트래픽 분석 기간 버튼
  document.querySelectorAll("#analytics-period-seg .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.analyticsDays = Number(btn.dataset.days || 30);
      document.querySelectorAll("#analytics-period-seg .seg-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderAnalyticsView();
    });
  });

  // AdSense / Search Console 그래프 지표 전환 토글
  document.querySelectorAll("#adsense-metric-toggle .mini-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.adsenseChartMetric = btn.dataset.metric || "earnings";
      document.querySelectorAll("#adsense-metric-toggle .mini-toggle-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderAnalyticsView();
    });
  });
  document.querySelectorAll("#gsc-metric-toggle .mini-toggle-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.gscChartMetric = btn.dataset.metric || "clicks";
      document.querySelectorAll("#gsc-metric-toggle .mini-toggle-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      renderAnalyticsView();
    });
  });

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

  const patInput = document.getElementById("gh-pat-input");
  if (patInput && state.ghPat && !patInput.value) {
    patInput.value = state.ghPat;
  }
  updateSyncUi();

  document.getElementById("btn-sync-github-top")?.addEventListener("click", syncToGithubDb);
  document.getElementById("btn-sync-gh-now")?.addEventListener("click", syncToGithubDb);

  document.getElementById("btn-save-gh-pat")?.addEventListener("click", async () => {
    const val = document.getElementById("gh-pat-input")?.value.trim() || "";
    updateSyncUi("GitHub 저장소 연결 확인 중...");
    try {
      const info = await testGithubPat(val);
      saveGhPat(val);
      updateSyncUi(`연결 성공: ${info.full_name} (쓰기 권한 확인됨)`, "ok");
      showToast("GitHub PAT를 저장하고 쓰기 권한을 확인했습니다.");
    } catch (err) {
      updateSyncUi(`연결 실패: ${err.message}`, "err");
      showToast(`GitHub 연결 실패: ${err.message}`);
    }
  });

  document.getElementById("btn-clear-gh-pat")?.addEventListener("click", () => {
    saveGhPat("");
    const inp = document.getElementById("gh-pat-input");
    if (inp) inp.value = "";
    showToast("저장된 GitHub PAT를 브라우저에서 삭제했습니다.");
  });

  document.getElementById("btn-export-state")?.addEventListener("click", () => {
    const payload = {
      published: state.publishedMap,
      skipped: state.skippedMap,
      urls: state.publishedUrlMap,
      channels: state.channelMap,
    };
    copyText(JSON.stringify(payload), "발행 상태·URL·채널 체크 백업 데이터를 복사했습니다.");
  });

  document.getElementById("btn-import-state")?.addEventListener("click", () => {
    const raw = window.prompt("다른 기기에서 복사한 발행 상태 백업 문자열(JSON)을 붙여넣어 주세요.");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || Array.isArray(parsed) || parsed === null) {
        throw new Error("형식 오류");
      }
      if (parsed.published || parsed.skipped || parsed.urls || parsed.channels) {
        state.publishedMap = { ...state.publishedMap, ...(parsed.published || {}) };
        state.skippedMap = { ...state.skippedMap, ...(parsed.skipped || {}) };
        state.publishedUrlMap = { ...state.publishedUrlMap, ...(parsed.urls || {}) };
        state.channelMap = { ...state.channelMap, ...(parsed.channels || {}) };
      } else {
        state.publishedMap = { ...state.publishedMap, ...parsed };
      }
      savePublishedMap();
      saveSkippedMap();
      savePublishedUrlMap();
      saveChannelMap();
      updateSyncUi();
      renderStats();
      renderPostList();
      if (state.selectedPostId && state.postCache.has(state.selectedPostId)) {
        renderPostDetail(state.postCache.get(state.selectedPostId));
      }
      showToast("발행 상태·URL·채널 체크를 병합해 불러왔습니다.");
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
