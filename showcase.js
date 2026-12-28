import { app } from "./firebase-app.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";

// 메인 "지금 쓸 수 있는 앱": 다운로드 페이지에 등록된 앱을 자동으로 보여준다.
const MAX_ITEMS = 6;
const section = document.getElementById("showcase");
const grid = document.getElementById("showcase-grid");
const callListProjects = httpsCallable(getFunctions(app, "asia-northeast3"), "listProjects");

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str == null ? "" : String(str);
  return div.innerHTML;
}

function cardHtml(item) {
  const initial = escapeHtml((item.title || "?").trim().charAt(0).toUpperCase());
  const media = item.thumbnailUrl
    ? `<img src="${escapeHtml(item.thumbnailUrl)}" alt="${escapeHtml(item.title)} 대표 이미지" loading="lazy" />`
    : `<span class="showcase-media-empty">${initial}</span>`;
  const icon = item.iconUrl
    ? `<span class="showcase-icon"><img src="${escapeHtml(item.iconUrl)}" alt="${escapeHtml(item.title)} 아이콘" /></span>`
    : `<span class="showcase-icon is-fallback">${initial}</span>`;
  const tags = [item.category, ...(item.platforms || [])].filter(Boolean)
    .map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join("");
  return `
    <a class="showcase-card" href="apps.html?app=${encodeURIComponent(item.id)}">
      <div class="showcase-media">${media}</div>
      <div class="showcase-info">
        ${icon}
        <div class="showcase-text">
          <h3>${escapeHtml(item.title)}</h3>
          ${item.tagline ? `<p>${escapeHtml(item.tagline)}</p>` : ""}
          <div class="showcase-tags"><span class="chip is-status">${escapeHtml(item.status)}</span>${tags}</div>
        </div>
        <span class="showcase-go" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>
      </div>
    </a>`;
}

// 함수가 잠들어 있으면 첫 응답이 2~3초 걸려서, 마지막 목록을 저장해 두었다가 먼저 보여준다.
const CACHE_KEY = "showcase-items";

function render(allItems) {
  // 다운로드에 공개한 앱만 보여주고, 종료된 앱은 뺀다(관리자로 로그인해도 같은 화면).
  const items = (allItems || [])
    .filter((i) => (i.listing || "apps") === "apps" && i.status !== "종료")
    .slice(0, MAX_ITEMS);
  if (items.length === 0) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  grid.classList.toggle("single", items.length === 1);
  grid.innerHTML = items.map(cardHtml).join("");
}

function readCache(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null");
  } catch (e) {
    return null;
  }
}

function writeCache(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {}
}

// ---- 다른 프로젝트 (공개 위치 = lab) ----
const labSection = document.getElementById("lab");
const labItems = document.getElementById("lab-items");
const LAB_CACHE_KEY = "lab-items";

function renderLab(items) {
  if (!items || items.length === 0) {
    labSection.hidden = true;
    return;
  }
  labItems.innerHTML = items.map((item) => {
    const external = !!item.primaryUrl;
    const href = external ? item.primaryUrl : `apps.html?app=${encodeURIComponent(item.id)}`;
    const text = item.tagline ? `${item.title} — ${item.tagline}` : item.title;
    return `<a class="trust-item" href="${escapeHtml(href)}"${external ? ' target="_blank" rel="noopener"' : ""}><span class="dot"></span>${escapeHtml(text)}</a>`;
  }).join("");
  labSection.hidden = false;
}

// 두 영역은 같은 공개 사본을 쓰고, 사본이 없을 때만 함수를 부른다.
const publicProjects = window.PublicData ? window.PublicData.get("projects") : Promise.resolve(null);

async function load(cacheKey, publicKey, params, show, hide) {
  const cached = readCache(cacheKey);
  if (cached) show(cached);
  try {
    const shared = await publicProjects;
    const items = shared ? shared[publicKey] : (await callListProjects(params)).data.items || [];
    show(items);
    writeCache(cacheKey, items);
  } catch (err) {
    if (!cached) hide();
  }
}

load(CACHE_KEY, "apps", { page: 1, pageSize: 20 }, render, () => { section.hidden = true; });
load(LAB_CACHE_KEY, "lab", { listing: "lab", page: 1, pageSize: 20 }, renderLab, () => { labSection.hidden = true; });
