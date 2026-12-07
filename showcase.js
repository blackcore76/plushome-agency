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
    ? `<img src="${escapeHtml(item.thumbnailUrl)}" alt="" loading="lazy" />`
    : `<span class="showcase-media-empty">${initial}</span>`;
  const icon = item.iconUrl
    ? `<span class="showcase-icon"><img src="${escapeHtml(item.iconUrl)}" alt="" /></span>`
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
  // 종료된 앱은 메인에서 뺀다.
  const items = (allItems || []).filter((i) => i.status !== "종료").slice(0, MAX_ITEMS);
  if (items.length === 0) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  grid.classList.toggle("single", items.length === 1);
  grid.innerHTML = items.map(cardHtml).join("");
}

async function loadShowcase() {
  let cached = null;
  try {
    cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
  } catch (e) {}
  if (cached) render(cached);
  try {
    const res = await callListProjects({ page: 1, pageSize: 20 });
    render(res.data.items);
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(res.data.items || []));
    } catch (e) {}
  } catch (err) {
    if (!cached) section.hidden = true;
  }
}

loadShowcase();
