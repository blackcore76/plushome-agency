import { app } from "./firebase-app.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-functions.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const functions = getFunctions(app, "asia-northeast3");
const callCreateProject = httpsCallable(functions, "createProject");
const callListProjects = httpsCallable(functions, "listProjects");
const callGetProject = httpsCallable(functions, "getProject");
const callUpdateProject = httpsCallable(functions, "updateProject");
const callDeleteProject = httpsCallable(functions, "deleteProject");
const auth = getAuth(app);

let isSignedIn = false;
onAuthStateChanged(auth, (user) => {
  const changed = isSignedIn !== !!user;
  isSignedIn = !!user;
  const btnNew = document.getElementById("btn-new-project");
  if (btnNew) btnNew.hidden = !isSignedIn;
  // 로그인 상태가 바뀌면 다시 읽는다(관리자는 숨김 항목과 수정 버튼이 필요하다).
  if (!changed) return;
  if (!viewDetail.hidden && currentDetailId) openDetail(currentDetailId);
  else if (!viewList.hidden) loadList(currentPage);
});

const PAGE_SIZE = 10;
const MAX_IMAGES = 20;
const MAX_LINKS = 4;
const PLATFORMS = ["PWA", "웹", "Android", "iOS", "macOS", "Windows", "기타"];
const STATUS_BADGE = { "운영중": "answered", "개발중": "pending", "종료": "ended" };
const LISTING_LABEL = { lab: "다른 프로젝트", hidden: "숨김" };

const viewList = document.getElementById("view-list");
const viewDetail = document.getElementById("view-detail");
const viewWrite = document.getElementById("view-write");
const projectGrid = document.getElementById("project-grid");
const listTotal = document.getElementById("list-total");
const pagination = document.getElementById("pagination");
const formProject = document.getElementById("form-project");
const formError = document.getElementById("form-error");
const btnSubmit = document.getElementById("btn-submit");
const fileInput = document.getElementById("file-input");
const shotList = document.getElementById("shot-list");
const detailBody = document.getElementById("detail-body");
const toast = document.getElementById("toast");
const confirmModal = document.getElementById("confirm-modal");
const confirmMessage = document.getElementById("confirm-message");
const iconInput = document.getElementById("icon-input");
const iconPreview = document.getElementById("icon-preview");
const linkRows = document.getElementById("link-rows");
const platformChecks = document.getElementById("platform-checks");

platformChecks.innerHTML = PLATFORMS.map((p) =>
  `<label class="check-chip"><input type="checkbox" name="platforms" value="${p}" /><span>${p}</span></label>`
).join("");

let currentPage = 1;
let currentDetailId = null;
let listRequest = 0;
let detailRequest = 0;
// 등록·수정 폼의 스크린샷 목록(최종 순서). 기존 이미지는 { key, url }, 새 이미지는 { data, contentType, url }.
let shotItems = [];
let editingProjectId = null;
let editingProject = null;
let selectedIcon = null;

let toastTimer = null;
function showToast(message, duration = 2600) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, duration);
}

function showConfirm(message) {
  return new Promise((resolve) => {
    confirmMessage.textContent = message;
    confirmModal.hidden = false;
    const cancelBtn = document.getElementById("confirm-cancel");
    const okBtn = document.getElementById("confirm-ok");
    const cleanup = (result) => {
      confirmModal.hidden = true;
      cancelBtn.removeEventListener("click", onCancel);
      okBtn.removeEventListener("click", onOk);
      resolve(result);
    };
    const onCancel = () => cleanup(false);
    const onOk = () => cleanup(true);
    cancelBtn.addEventListener("click", onCancel);
    okBtn.addEventListener("click", onOk);
  });
}

function showView(view) {
  viewList.hidden = view !== "list";
  viewDetail.hidden = view !== "detail";
  viewWrite.hidden = view !== "write";
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str == null ? "" : String(str);
  return div.innerHTML;
}

// 설명에서는 짝이 맞는 <b>, <strong>만 굵게 표시한다. 그 밖의 태그는 글자 그대로 보인다.
function descriptionHtml(text) {
  return escapeHtml(text).replace(/&lt;(b|strong)&gt;([\s\S]*?)&lt;\/\1&gt;/gi, "<strong>$2</strong>");
}

function errorMessage(err, fallback) {
  return (err && err.message) ? err.message : fallback;
}

function statusBadgeHtml(status) {
  return `<span class="badge ${STATUS_BADGE[status] || "pending"}">${escapeHtml(status)}</span>`;
}

function appIconHtml(iconUrl, title, sizeClass = "") {
  if (iconUrl) return `<div class="app-icon ${sizeClass}"><img src="${escapeHtml(iconUrl)}" alt="${escapeHtml((title || "앱") + " 아이콘")}" /></div>`;
  const initial = (title || "?").trim().charAt(0).toUpperCase();
  return `<div class="app-icon app-icon-fallback ${sizeClass}"><span>${escapeHtml(initial)}</span></div>`;
}

// 관리자 화면에서 다운로드가 아닌 항목을 구분해 보여준다.
function listingBadgeHtml(listing) {
  return LISTING_LABEL[listing] ? `<span class="badge listing-${listing}">${LISTING_LABEL[listing]}</span>` : "";
}

function chipsHtml(d) {
  const chips = [];
  if (d.category) chips.push(d.category);
  chips.push(...(d.platforms || []));
  return chips.map((c) => `<span class="chip">${escapeHtml(c)}</span>`).join("");
}

function safeUrl(url) {
  return /^https?:\/\//i.test(url || "") ? url : "#";
}

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

// 대표 이미지(첫 장)가 메인·라이트박스에서 크게 보이므로 가로 1280px까지 유지한다.
const SHOT_MAX_WIDTH = 1280;

function compressImage(file, maxW = SHOT_MAX_WIDTH, square = false) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("이미지를 읽을 수 없습니다."));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error("이미지를 처리할 수 없습니다."));
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        // JPEG는 투명을 지원하지 않아 투명 PNG가 검게 나오므로 흰 배경을 먼저 깐다.
        const fillWhite = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); };
        if (square) {
          // 아이콘은 가운데를 정사각형으로 잘라 maxW 크기로 맞춘다.
          const side = Math.min(img.width, img.height);
          const size = Math.min(side, maxW);
          canvas.width = size;
          canvas.height = size;
          fillWhite();
          ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
          resolve(canvas.toDataURL("image/jpeg", 0.9));
          return;
        }
        let { width, height } = img;
        if (width > maxW) {
          height = Math.round(height * (maxW / width));
          width = maxW;
        }
        canvas.width = width;
        canvas.height = height;
        fillWhite();
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function skeletonCardsHtml() {
  return Array.from({ length: 2 }, () => `
    <div class="project-card skeleton-card">
      <div class="project-card-thumb"><div class="skeleton-bar" style="width:100%;height:100%;border-radius:0"></div></div>
      <div class="project-card-info">
        <div class="skeleton-bar" style="width:70%;margin-bottom:10px"></div>
        <div class="skeleton-bar" style="width:45%"></div>
      </div>
    </div>
  `).join("");
}

// 함수가 잠들어 있으면 첫 응답이 2~3초 걸려서, 마지막 목록을 저장해 두었다가 먼저 보여준다.
const LIST_CACHE_PREFIX = "app-list:";

function readListCache(page) {
  try {
    const raw = localStorage.getItem(LIST_CACHE_PREFIX + page);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function writeListCache(page, data) {
  // 관리자 목록에는 숨김·다른 프로젝트 항목이 섞여 있어 저장하지 않는다.
  if (isSignedIn) return;
  try {
    localStorage.setItem(LIST_CACHE_PREFIX + page, JSON.stringify({ items: data.items, total: data.total }));
  } catch (e) {}
}

function renderList(page, items, total) {
  listTotal.textContent = `총 ${total}건`;
  if (items.length === 0) {
    projectGrid.innerHTML = '<div class="board-empty">등록된 프로젝트가 없습니다.</div>';
  } else {
    projectGrid.innerHTML = "";
    for (const item of items) {
      const card = document.createElement("div");
      card.className = "project-card";
      const thumbHtml = item.thumbnailUrl
        ? `<img src="${escapeHtml(item.thumbnailUrl)}" alt="${escapeHtml((item.title || "앱") + " 대표 이미지")}" loading="lazy" />`
        : `<span class="thumb-empty">준비 중</span>`;
      card.innerHTML = `
        <div class="project-card-thumb${item.thumbnailUrl ? "" : " empty"}">${thumbHtml}</div>
        <div class="project-card-info">
          ${appIconHtml(item.iconUrl, item.title)}
          <div class="project-card-text">
            <h3>${escapeHtml(item.title)}</h3>
            ${item.tagline ? `<p class="project-card-tagline">${escapeHtml(item.tagline)}</p>` : ""}
            <div class="project-card-meta">${listingBadgeHtml(item.listing)}${statusBadgeHtml(item.status)}${chipsHtml(item)}</div>
            <span class="project-card-go">자세히 보기 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>
          </div>
        </div>
      `;
      card.addEventListener("click", () => openDetail(item.id));
      projectGrid.appendChild(card);
    }
  }
  renderPagination(page, total);
}

// 방문자는 공개 사본에서 바로 읽는다. 관리자이거나 사본이 없으면 null.
async function readPublicProjects() {
  if (isSignedIn || !window.PublicData) return null;
  const data = await window.PublicData.get("projects");
  return isSignedIn ? null : data;
}

async function loadList(page) {
  currentPage = page;
  const request = ++listRequest;
  const cached = readListCache(page);
  if (cached) {
    renderList(page, cached.items, cached.total);
  } else {
    projectGrid.innerHTML = skeletonCardsHtml();
    pagination.innerHTML = "";
  }
  try {
    const shared = await readPublicProjects();
    let data = shared && { items: shared.apps.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), total: shared.apps.length };
    if (!data) data = (await callListProjects({ page, pageSize: PAGE_SIZE })).data;
    if (request !== listRequest) return;
    renderList(page, data.items, data.total);
    writeListCache(page, data);
  } catch (err) {
    if (cached || request !== listRequest) return;
    projectGrid.innerHTML = `<div class="board-empty">${escapeHtml(errorMessage(err, "목록을 불러오지 못했습니다."))}</div>`;
  }
}

function renderPagination(page, total) {
  const totalPages = Math.max(Math.ceil(total / PAGE_SIZE), 1);
  pagination.innerHTML = "";
  if (totalPages <= 1) return;

  const addBtn = (label, targetPage, opts = {}) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    if (opts.active) btn.classList.add("active");
    if (opts.disabled) btn.disabled = true;
    btn.addEventListener("click", () => loadList(targetPage));
    pagination.appendChild(btn);
  };

  addBtn("‹", Math.max(page - 1, 1), { disabled: page === 1 });
  const windowSize = 2;
  const start = Math.max(1, page - windowSize);
  const end = Math.min(totalPages, page + windowSize);
  if (start > 1) {
    addBtn("1", 1);
    if (start > 2) pagination.appendChild(document.createTextNode("…"));
  }
  for (let p = start; p <= end; p++) {
    addBtn(String(p), p, { active: p === page });
  }
  if (end < totalPages) {
    if (end < totalPages - 1) pagination.appendChild(document.createTextNode("…"));
    addBtn(String(totalPages), totalPages);
  }
  addBtn("›", Math.min(page + 1, totalPages), { disabled: page === totalPages });
}

// 상세는 ?app=<id> 주소로 바로 열 수 있다(메인 쇼케이스 카드, 공유 링크).
function setAppParam(id) {
  const url = new URL(location.href);
  if (id) url.searchParams.set("app", id); else url.searchParams.delete("app");
  history.replaceState(null, "", url);
}

async function openDetail(id) {
  currentDetailId = id;
  const request = ++detailRequest;
  setAppParam(id);
  showView("detail");
  detailBody.innerHTML = '<div class="board-empty">불러오는 중…</div>';
  try {
    const shared = await readPublicProjects();
    let data = shared && shared.details[id];
    if (!data) data = (await callGetProject({ id })).data;
    if (request !== detailRequest) return;
    renderDetail(id, data);
  } catch (err) {
    if (request !== detailRequest) return;
    detailBody.innerHTML = `<div class="board-empty">${escapeHtml(errorMessage(err, "불러오지 못했습니다."))}</div>`;
  }
}

function renderDetail(id, d) {
  const links = d.links || [];
  const linksHtml = links.length
    ? `<div class="app-actions">${links.map((l, i) => `
        <a class="btn ${i === 0 ? "btn-primary" : "btn-ghost"}" href="${escapeHtml(safeUrl(l.url))}" target="_blank" rel="noopener">${escapeHtml(l.label)}</a>
      `).join("")}</div>`
    : "";

  const facts = [
    d.version && ["버전", d.version],
    d.updatedDate && ["최근 업데이트", d.updatedDate],
    d.startDate && ["시작일", d.startDate],
    ["스크린샷", `${(d.images || []).length}장`],
  ].filter(Boolean);
  const factsHtml = `<dl class="app-facts">${facts.map(([k, v]) => `
      <div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>
    `).join("")}</dl>`;

  const shotsHtml = (d.images || []).length
    ? `<div class="app-shots">${d.images.map((img, i) => `
        <figure class="app-shot">
          <a href="${escapeHtml(img.url)}" target="_blank" rel="noopener" data-shot-index="${i}"><img src="${escapeHtml(img.url)}" loading="lazy" alt="${escapeHtml(img.caption || `${d.title || "앱"} 스크린샷 ${i + 1}`)}" /></a>
          ${img.caption ? `<figcaption>${escapeHtml(img.caption)}</figcaption>` : ""}
        </figure>
      `).join("")}</div>`
    : '<div class="board-empty">등록된 스크린샷이 없습니다.</div>';

  const adminHtml = d.isAdmin
    ? `<div class="detail-admin-actions">
        <button type="button" class="btn btn-danger" id="btn-delete-project">프로젝트 삭제</button>
        <button type="button" class="btn btn-primary" id="btn-edit-project">수정</button>
      </div>`
    : "";

  detailBody.innerHTML = `
    <div class="app-head">
      ${appIconHtml(d.iconUrl, d.title, "app-icon-lg")}
      <div class="app-head-text">
        <h3>${escapeHtml(d.title)}</h3>
        ${d.tagline ? `<p class="app-tagline">${escapeHtml(d.tagline)}</p>` : ""}
        <div class="project-card-meta">${listingBadgeHtml(d.listing)}${statusBadgeHtml(d.status)}${chipsHtml(d)}</div>
      </div>
    </div>
    ${linksHtml}
    ${factsHtml}
    <section class="app-section">
      <h4>스크린샷</h4>
      ${shotsHtml}
    </section>
    ${d.description ? `<section class="app-section"><h4>소개</h4><p class="app-description">${descriptionHtml(d.description)}</p></section>` : ""}
    ${adminHtml}
  `;

  detailBody.querySelectorAll("[data-shot-index]").forEach((link) => {
    link.addEventListener("click", (e) => {
      // Ctrl/Cmd/Shift 클릭은 기존처럼 새 탭으로 연다.
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      openLightbox(d.images, Number(link.dataset.shotIndex), link);
    });
  });

  const editBtn = document.getElementById("btn-edit-project");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      editingProjectId = id;
      editingProject = d;
      openWriteForm(d);
    });
  }

  const deleteBtn = document.getElementById("btn-delete-project");
  if (deleteBtn) {
    deleteBtn.addEventListener("click", async () => {
      const ok = await showConfirm("이 프로젝트를 삭제하시겠습니까? 모든 스크린샷이 영구 삭제됩니다.");
      if (!ok) return;
      deleteBtn.disabled = true;
      try {
        await callDeleteProject({ id });
        setAppParam(null);
        showView("list");
        loadList(1);
        showToast("삭제되었습니다.");
      } catch (err) {
        showToast(errorMessage(err, "삭제 중 오류가 발생했습니다."));
        deleteBtn.disabled = false;
      }
    });
  }
}

// ---- 스크린샷 크게 보기 (라이트박스) ----
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxCaption = document.getElementById("lightbox-caption");
const lightboxCount = document.getElementById("lightbox-count");
const lightboxPrev = document.getElementById("lightbox-prev");
const lightboxNext = document.getElementById("lightbox-next");
let lightboxImages = [];
let lightboxIndex = 0;
let lightboxReturnFocus = null;
let touchStartX = null;

function showLightboxImage(index) {
  const total = lightboxImages.length;
  lightboxIndex = (index + total) % total;
  const img = lightboxImages[lightboxIndex];
  lightboxImg.src = img.url;
  lightboxImg.alt = img.caption || `스크린샷 ${lightboxIndex + 1}`;
  lightboxCaption.textContent = img.caption || "";
  lightboxCaption.hidden = !img.caption;
  lightboxCount.textContent = `${lightboxIndex + 1} / ${total}`;
}

function openLightbox(images, index, returnFocusEl) {
  lightboxImages = images;
  lightboxReturnFocus = returnFocusEl;
  const multiple = images.length > 1;
  lightboxPrev.hidden = !multiple;
  lightboxNext.hidden = !multiple;
  lightboxCount.hidden = !multiple;
  showLightboxImage(index);
  // 스크롤만 잠그고 위치는 그대로 두어, 닫으면 보던 자리로 돌아온다.
  const scrollbar = window.innerWidth - document.documentElement.clientWidth;
  document.body.style.overflow = "hidden";
  if (scrollbar > 0) document.body.style.paddingRight = `${scrollbar}px`;
  lightbox.hidden = false;
  document.getElementById("lightbox-close").focus({ preventScroll: true });
}

function closeLightbox() {
  if (lightbox.hidden) return;
  lightbox.hidden = true;
  lightboxImg.removeAttribute("src");
  document.body.style.overflow = "";
  document.body.style.paddingRight = "";
  if (lightboxReturnFocus) lightboxReturnFocus.focus({ preventScroll: true });
}

document.getElementById("lightbox-close").addEventListener("click", closeLightbox);
lightboxPrev.addEventListener("click", () => showLightboxImage(lightboxIndex - 1));
lightboxNext.addEventListener("click", () => showLightboxImage(lightboxIndex + 1));
lightbox.addEventListener("click", (e) => {
  // 이미지와 버튼 밖(어두운 배경)을 누르면 닫는다.
  if (e.target === lightbox || e.target.classList.contains("lightbox-figure")) closeLightbox();
});
document.addEventListener("keydown", (e) => {
  if (lightbox.hidden) return;
  if (e.key === "Escape") closeLightbox();
  else if (e.key === "ArrowLeft" && lightboxImages.length > 1) showLightboxImage(lightboxIndex - 1);
  else if (e.key === "ArrowRight" && lightboxImages.length > 1) showLightboxImage(lightboxIndex + 1);
});
lightbox.addEventListener("touchstart", (e) => { touchStartX = e.touches[0].clientX; }, { passive: true });
lightbox.addEventListener("touchend", (e) => {
  if (touchStartX === null || lightboxImages.length < 2) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) > 50) showLightboxImage(lightboxIndex + (dx < 0 ? 1 : -1));
});

function openWriteForm(existingData) {
  formProject.reset();
  fileInput.value = "";
  formError.hidden = true;
  shotItems = existingData
    ? (existingData.images || []).map((img) => ({ key: img.key, url: img.url, caption: img.caption || "" }))
    : [];
  renderShotList();

  selectedIcon = null;
  iconInput.value = "";
  setIconPreview(existingData ? existingData.iconUrl : "");
  renderLinkRows(existingData ? existingData.links : []);

  if (existingData) {
    formProject.title.value = existingData.title;
    formProject.tagline.value = existingData.tagline || "";
    formProject.description.value = existingData.description || "";
    formProject.category.value = existingData.category || "개인";
    formProject.status.value = existingData.status;
    formProject.listing.value = existingData.listing || "apps";
    formProject.version.value = existingData.version || "";
    formProject.startDate.value = existingData.startDate || "";
    formProject.updatedDate.value = existingData.updatedDate || "";
    formProject.querySelectorAll('input[name="platforms"]').forEach((cb) => {
      cb.checked = (existingData.platforms || []).includes(cb.value);
    });
    btnSubmit.textContent = "수정";
  } else {
    editingProjectId = null;
    editingProject = null;
    formProject.updatedDate.value = todayStr();
    btnSubmit.textContent = "등록";
  }

  showView("write");
}

function setIconPreview(url) {
  iconPreview.innerHTML = url ? `<img src="${escapeHtml(url)}" alt="" />` : "<span>+</span>";
}

function renderLinkRows(links) {
  linkRows.innerHTML = "";
  for (let i = 0; i < MAX_LINKS; i++) {
    const link = (links || [])[i] || { label: "", url: "" };
    const row = document.createElement("div");
    row.className = "link-row";
    row.innerHTML = `
      <input type="text" class="link-label" list="link-label-options" maxlength="20" placeholder="버튼 이름" />
      <input type="url" class="link-url" maxlength="300" placeholder="https://" />
    `;
    row.querySelector(".link-label").value = link.label;
    row.querySelector(".link-url").value = link.url;
    linkRows.appendChild(row);
  }
}

function collectLinks() {
  return Array.from(linkRows.querySelectorAll(".link-row"))
    .map((row) => ({
      label: row.querySelector(".link-label").value.trim(),
      url: row.querySelector(".link-url").value.trim(),
    }))
    .filter((l) => l.url);
}

iconInput.addEventListener("change", async () => {
  const file = iconInput.files && iconInput.files[0];
  if (!file) return;
  try {
    const dataUrl = await compressImage(file, 256, true);
    selectedIcon = { data: dataUrl.split(",")[1], contentType: "image/jpeg" };
    setIconPreview(dataUrl);
  } catch (err) {
    formError.textContent = errorMessage(err, "아이콘 처리 중 오류가 발생했습니다.");
    formError.hidden = false;
  }
});

function renderShotList() {
  shotList.innerHTML = "";
  shotItems.forEach((item, i) => {
    const li = document.createElement("li");
    li.className = "shot-item";
    li.innerHTML = `
      <span class="shot-order">${i === 0 ? "대표" : i + 1}</span>
      <img src="${escapeHtml(item.url)}" alt="" />
      <input type="text" class="shot-caption" placeholder="설명 (선택)" maxlength="200" />
      <div class="shot-actions">
        <button type="button" class="shot-btn" data-act="up" aria-label="${i + 1}번 스크린샷 위로" ${i === 0 ? "disabled" : ""}>↑</button>
        <button type="button" class="shot-btn" data-act="down" aria-label="${i + 1}번 스크린샷 아래로" ${i === shotItems.length - 1 ? "disabled" : ""}>↓</button>
        <button type="button" class="shot-btn is-remove" data-act="remove" aria-label="${i + 1}번 스크린샷 빼기">✕</button>
      </div>
    `;
    const caption = li.querySelector(".shot-caption");
    caption.value = item.caption || "";
    caption.addEventListener("input", () => { item.caption = caption.value; });
    li.querySelectorAll(".shot-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.act;
        if (act === "remove") shotItems.splice(i, 1);
        else {
          const to = act === "up" ? i - 1 : i + 1;
          [shotItems[i], shotItems[to]] = [shotItems[to], shotItems[i]];
        }
        renderShotList();
        // 같은 버튼(옮겨 간 자리)에 포커스를 남겨 연달아 옮기기 쉽게 한다.
        const target = act === "remove" ? null : shotList.children[act === "up" ? i - 1 : i + 1];
        const again = target && target.querySelector(`[data-act="${act}"]:not([disabled])`);
        if (again) again.focus();
      });
    });
    shotList.appendChild(li);
  });
}

fileInput.addEventListener("change", async () => {
  // 파일 선택 창이 돌려주는 순서는 일정하지 않아서, 파일 이름 순(01, 02 …, 숫자 인식)으로 정렬한다.
  const files = Array.from(fileInput.files || [])
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  fileInput.value = "";
  const room = MAX_IMAGES - shotItems.length;
  if (files.length > room) {
    formError.textContent = `스크린샷은 총 ${MAX_IMAGES}장까지 가능합니다. 앞의 ${Math.max(room, 0)}장만 추가했어요.`;
    formError.hidden = false;
  }
  for (const file of files.slice(0, Math.max(room, 0))) {
    try {
      const dataUrl = await compressImage(file);
      shotItems.push({ data: dataUrl.split(",")[1], contentType: "image/jpeg", url: dataUrl, caption: "" });
    } catch (err) {
      formError.textContent = errorMessage(err, "이미지 처리 중 오류가 발생했습니다.");
      formError.hidden = false;
    }
  }
  renderShotList();
});

formProject.addEventListener("submit", async (e) => {
  e.preventDefault();
  formError.hidden = true;

  const fields = {
    title: formProject.title.value.trim(),
    tagline: formProject.tagline.value.trim(),
    description: formProject.description.value.trim(),
    category: formProject.category.value,
    status: formProject.status.value,
    listing: formProject.listing.value,
    platforms: Array.from(formProject.querySelectorAll('input[name="platforms"]:checked')).map((cb) => cb.value),
    version: formProject.version.value.trim(),
    startDate: formProject.startDate.value,
    updatedDate: formProject.updatedDate.value,
    links: collectLinks(),
  };

  if (!fields.title) {
    formError.textContent = "이름을 입력해주세요.";
    formError.hidden = false;
    return;
  }
  if (fields.links.some((l) => !/^https?:\/\//i.test(l.url))) {
    formError.textContent = "링크는 http:// 또는 https:// 로 시작해야 합니다.";
    formError.hidden = false;
    return;
  }

  btnSubmit.disabled = true;
  const originalText = btnSubmit.textContent;
  btnSubmit.textContent = editingProjectId ? "수정 중…" : "등록 중…";

  try {
    const newShots = shotItems.filter((item) => !item.key);
    const imagePayload = newShots.map((img) => ({
      data: img.data,
      contentType: img.contentType,
      caption: img.caption,
      date: todayStr(),
    }));
    // 최종 순서: 기존 이미지는 key, 새 이미지는 newImages 안의 순번으로 알려 준다.
    const imageOrder = shotItems.map((item) => item.key
      ? { key: item.key, caption: item.caption }
      : { newIndex: newShots.indexOf(item), caption: item.caption });

    if (editingProjectId) {
      await callUpdateProject({
        id: editingProjectId,
        ...fields,
        icon: selectedIcon,
        newImages: imagePayload,
        imageOrder,
      });
      setAppParam(null);
      showView("list");
      loadList(currentPage);
      showToast("수정되었습니다.");
    } else {
      await callCreateProject({
        ...fields,
        icon: selectedIcon,
        images: imagePayload,
      });
      showView("list");
      loadList(1);
      showToast("프로젝트가 등록되었습니다.");
    }
    editingProjectId = null;
    editingProject = null;
  } catch (err) {
    formError.textContent = errorMessage(err, "저장 중 오류가 발생했습니다.");
    formError.hidden = false;
  } finally {
    btnSubmit.disabled = false;
    btnSubmit.textContent = originalText;
  }
});

document.getElementById("btn-back").addEventListener("click", () => {
  setAppParam(null);
  showView("list");
  loadList(currentPage);
});

document.getElementById("btn-new-project").addEventListener("click", () => {
  openWriteForm();
});

document.getElementById("btn-cancel").addEventListener("click", () => {
  if (editingProjectId) {
    openDetail(editingProjectId);
  } else {
    showView("list");
  }
});

const initialAppId = new URLSearchParams(location.search).get("app");
if (initialAppId) openDetail(initialAppId);
else loadList(1);
