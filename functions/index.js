const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions } = require("firebase-functions/v2");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const bcrypt = require("bcryptjs");
const { randomUUID, randomBytes, createHmac } = require("crypto");

admin.initializeApp();
setGlobalOptions({ region: "asia-northeast3" });

const db = admin.firestore();
const bucket = admin.storage().bucket();

const MAX_TITLE = 100;
const MAX_NAME = 40;
const MAX_CONTACT = 100;
const MAX_CONTENT = 2000;
const MAX_LINKS = 3;
const MAX_LINK_LEN = 300;
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_FAILED_ATTEMPTS = 10;
const MAX_ANSWER = 2000;
const ADMIN_UID = "5LM5VFGcQRU46C2XUWJmVma3Uco2";

function assertString(value, field, maxLen) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpsError("invalid-argument", `${field}이(가) 비어 있습니다.`);
  }
  if (value.length > maxLen) {
    throw new HttpsError("invalid-argument", `${field}이(가) 너무 깁니다.`);
  }
  return value.trim();
}

function maskName(name) {
  if (name.length <= 1) return name;
  if (name.length === 2) return `${name[0]}*`;
  return `${name[0]}${"*".repeat(name.length - 2)}${name[name.length - 1]}`;
}

function assertAdmin(request) {
  if (!request.auth || request.auth.uid !== ADMIN_UID) {
    throw new HttpsError("permission-denied", "관리자만 가능합니다.");
  }
}

function buildImageUrls(images) {
  return (images || []).map(
    (img) => `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(img.path)}?alt=media&token=${img.token}`
  );
}

function buildDetail(d, isAdmin) {
  return {
    title: d.title,
    authorName: d.authorName,
    contact: d.contact,
    content: d.content,
    links: d.links || [],
    imageUrls: buildImageUrls(d.images),
    notice: !!d.notice,
    status: d.status || "pending",
    answer: d.answer || "",
    createdAtMillis: d.createdAt ? d.createdAt.toMillis() : null,
    isAdmin,
  };
}

// ---- 문의 스팸 방어 ----
const RATE_LIMIT_MAX = 3; // 같은 접속 주소에서
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1시간에 3건까지
const MIN_FILL_MS = 3000; // 폼을 연 뒤 3초 안에 제출하면 봇으로 본다
const MAX_CONTENT_URLS = 2;
const URL_PATTERN = /(https?:\/\/|www\.)\S+/gi;

let rateSecretCache = null;

// 접속 주소는 저장하지 않고, 서버만 아는 비밀값과 날짜로 되돌릴 수 없게 바꾼 값만 쓴다.
async function getRateSecret() {
  if (rateSecretCache) return rateSecretCache;
  const ref = db.collection("config").doc("rateLimit");
  rateSecretCache = await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (snap.exists && snap.data().secret) return snap.data().secret;
    const secret = randomBytes(32).toString("hex");
    t.set(ref, { secret });
    return secret;
  });
  return rateSecretCache;
}

function clientIp(request) {
  const raw = request.rawRequest;
  if (!raw) return "";
  const forwarded = raw.headers && raw.headers["x-forwarded-for"];
  const first = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "";
  return first || raw.ip || "";
}

async function checkInquiryRateLimit(request) {
  const ip = clientIp(request);
  if (!ip) return;
  const secret = await getRateSecret();
  const day = new Date().toISOString().slice(0, 10);
  const key = createHmac("sha256", secret).update(`${day}|${ip}`).digest("hex");
  const ref = db.collection("inquiryRate").doc(key);
  const now = Date.now();
  await db.runTransaction(async (t) => {
    const snap = await t.get(ref);
    const recent = (snap.exists ? snap.data().times || [] : []).filter((ms) => now - ms < RATE_LIMIT_WINDOW_MS);
    if (recent.length >= RATE_LIMIT_MAX) {
      throw new HttpsError("resource-exhausted", "문의는 1시간에 3건까지 남길 수 있습니다. 잠시 후 다시 시도해 주세요.");
    }
    recent.push(now);
    t.set(ref, { times: recent, updatedAt: admin.firestore.Timestamp.fromMillis(now) });
  });
}

// ---- 공개 목록 사본 ----
// 방문자가 함수를 깨우지 않고 바로 읽도록, 누구나 보는 목록만 public/{이름} 문서에 만들어 둔다.
// 문의 내용·연락처·비밀번호, 숨김 앱은 넣지 않는다. 읽기 규칙은 firestore.rules 참고.
const PUBLIC_PAGE_SIZE = 15; // board.js의 PAGE_SIZE와 같아야 한다.
// 목록 순서나 형식이 바뀌면 이름을 올려 예전 사본을 읽지 않게 한다.
const PUBLIC_INQUIRIES = "inquiries-v2";
const PUBLIC_MAX_BYTES = 900 * 1024; // Firestore 문서 한도(1MiB)보다 작게

async function writePublicDoc(name, data) {
  await db.collection("public").doc(name).set({ json: JSON.stringify(data) });
}

function toInquiryListItem(doc) {
  const d = doc.data();
  return {
    id: doc.id,
    title: d.title,
    authorName: d.notice ? d.authorName : maskName(d.authorName || ""),
    notice: !!d.notice,
    status: d.status || "pending",
    createdAtMillis: d.createdAt ? d.createdAt.toMillis() : null,
  };
}

// 공지를 맨 위에 두고 각각 최신순으로 나눈 목록. 예전 글에는 notice 값이 없어 정렬 쿼리 대신
// 목록에 필요한 항목만 읽어 직접 나눈다(1년 지난 문의는 지워지므로 수가 크게 늘지 않는다).
async function listInquiryPage(page, pageSize) {
  const snap = await db.collection("inquiries")
    .orderBy("createdAt", "desc")
    .select("title", "authorName", "status", "createdAt", "notice")
    .get();
  const items = snap.docs.map(toInquiryListItem);
  const sorted = [...items.filter((i) => i.notice), ...items.filter((i) => !i.notice)];
  return { items: sorted.slice((page - 1) * pageSize, page * pageSize), total: sorted.length };
}

async function publishInquiries() {
  await writePublicDoc(PUBLIC_INQUIRIES, await listInquiryPage(1, PUBLIC_PAGE_SIZE));
  // 예전 이름의 사본은 갱신되지 않으므로, 지운 글의 제목이 남지 않게 삭제한다.
  await db.collection("public").doc("inquiries").delete();
}

async function publishProjects() {
  const snap = await db.collection("projects").orderBy("createdAt", "desc").get();
  const apps = [];
  const lab = [];
  const details = {};
  for (const doc of snap.docs) {
    const listing = normalizeListing(doc.data().listing);
    if (listing === "hidden") continue;
    (listing === "lab" ? lab : apps).push(toProjectListItem(doc));
    details[doc.id] = toProjectDetail(doc.data());
  }
  const data = { apps, lab, details };
  // 앱이 아주 많아지면 상세는 빼고 목록만 둔다(상세는 함수로 읽는다).
  if (Buffer.byteLength(JSON.stringify(data)) > PUBLIC_MAX_BYTES) data.details = {};
  await writePublicDoc("projects", data);
}

// 사본 갱신이 실패해도 등록·삭제 자체는 성공으로 둔다(다음 변경이나 새벽 작업 때 다시 만든다).
async function refreshPublic(publish) {
  try {
    await publish();
  } catch (e) {
    logger.warn("공개 목록 사본 갱신 실패", e);
  }
}

// 사본이 아직 없으면(처음 배포 등) 함수가 호출된 김에 만든다.
async function ensurePublic(name, publish) {
  await refreshPublic(async () => {
    const doc = await db.collection("public").doc(name).get();
    if (!doc.exists) await publish();
  });
}

// 공지는 관리자만 쓰고, 비밀번호 없이 누구나 읽는다. 작성자 정보와 스팸 검사는 필요 없다.
exports.submitInquiry = onCall(async (request) => {
  const data = request.data || {};
  const notice = data.notice === true;
  if (notice) assertAdmin(request);

  if (typeof data.website === "string" && data.website.trim() !== "") {
    return { id: "ok" };
  }
  // 폼을 연 뒤 너무 빨리 제출하면 봇으로 보고, 저장하지 않은 채 성공처럼 응답한다.
  const fillMs = Number(data.fillMs);
  if (!notice && Number.isFinite(fillMs) && fillMs < MIN_FILL_MS) {
    return { id: "ok" };
  }

  const title = assertString(data.title, "제목", MAX_TITLE);
  const authorName = notice ? "PlusHome" : assertString(data.authorName, "이름", MAX_NAME);
  const contact = notice ? "" : assertString(data.contact, "연락처", MAX_CONTACT);
  const content = assertString(data.content, notice ? "내용" : "문의 내용", MAX_CONTENT);
  if (!notice && /(https?:\/\/|www\.)/i.test(title)) {
    throw new HttpsError("invalid-argument", "제목에는 링크를 넣을 수 없습니다.");
  }
  if (!notice && (content.match(URL_PATTERN) || []).length > MAX_CONTENT_URLS) {
    throw new HttpsError("invalid-argument", `본문에는 링크를 ${MAX_CONTENT_URLS}개까지 넣을 수 있습니다. 참고 링크 칸을 이용해 주세요.`);
  }

  const password = data.password;
  if (!notice && (typeof password !== "string" || password.length < 4 || password.length > 30)) {
    throw new HttpsError("invalid-argument", "비밀번호는 4~30자로 입력해주세요.");
  }

  const links = Array.isArray(data.links) ? data.links.filter((l) => typeof l === "string" && l.trim() !== "") : [];
  if (links.length > MAX_LINKS) {
    throw new HttpsError("invalid-argument", `링크는 최대 ${MAX_LINKS}개까지 가능합니다.`);
  }
  for (const link of links) {
    if (link.length > MAX_LINK_LEN || !/^https?:\/\//i.test(link)) {
      throw new HttpsError("invalid-argument", "링크는 http(s)로 시작하는 유효한 주소여야 합니다.");
    }
  }

  const images = Array.isArray(data.images) ? data.images : [];
  if (images.length > MAX_IMAGES) {
    throw new HttpsError("invalid-argument", `스크린샷은 최대 ${MAX_IMAGES}장까지 가능합니다.`);
  }
  const decodedImages = [];
  for (const img of images) {
    if (!img || typeof img.data !== "string" || !ALLOWED_IMAGE_TYPES.includes(img.contentType)) {
      throw new HttpsError("invalid-argument", "이미지 형식이 올바르지 않습니다.");
    }
    const buffer = Buffer.from(img.data, "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new HttpsError("invalid-argument", "이미지 용량은 3MB를 넘을 수 없습니다.");
    }
    decodedImages.push({ buffer, contentType: img.contentType });
  }

  if (!notice) await checkInquiryRateLimit(request);

  const passwordHash = notice ? "" : await bcrypt.hash(password, 10);
  const docRef = db.collection("inquiries").doc();

  const storedImages = [];
  for (let i = 0; i < decodedImages.length; i++) {
    const ext = decodedImages[i].contentType.split("/")[1];
    const path = `inquiries/${docRef.id}/${i}.${ext}`;
    const token = randomUUID();
    await bucket.file(path).save(decodedImages[i].buffer, {
      contentType: decodedImages[i].contentType,
      resumable: false,
      metadata: { metadata: { firebaseStorageDownloadTokens: token } },
    });
    storedImages.push({ path, token });
  }

  await docRef.set({
    title,
    authorName,
    contact,
    passwordHash,
    content,
    links,
    images: storedImages,
    notice,
    status: "pending",
    answer: "",
    failedAttempts: 0,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await refreshPublic(publishInquiries);

  return { id: docRef.id };
});

exports.listInquiries = onCall(async (request) => {
  const data = request.data || {};
  const pageSize = Math.min(Math.max(Number(data.pageSize) || 15, 1), 50);
  const page = Math.max(Number(data.page) || 1, 1);

  const result = await listInquiryPage(page, pageSize);
  await ensurePublic(PUBLIC_INQUIRIES, publishInquiries);

  return { ...result, page, pageSize };
});

exports.verifyInquiryPassword = onCall(async (request) => {
  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  const password = typeof data.password === "string" ? data.password : "";
  if (!id) {
    throw new HttpsError("invalid-argument", "잘못된 요청입니다.");
  }

  const docRef = db.collection("inquiries").doc(id);
  const doc = await docRef.get();
  if (!doc.exists) {
    throw new HttpsError("not-found", "존재하지 않는 문의입니다.");
  }
  const d = doc.data();
  const isAdmin = !!(request.auth && request.auth.uid === ADMIN_UID);

  if (d.notice) return buildDetail(d, isAdmin);
  if (!password) {
    throw new HttpsError("invalid-argument", "잘못된 요청입니다.");
  }

  if ((d.failedAttempts || 0) >= MAX_FAILED_ATTEMPTS) {
    throw new HttpsError("resource-exhausted", "비밀번호 시도 횟수를 초과했습니다.");
  }

  const match = await bcrypt.compare(password, d.passwordHash);
  if (!match) {
    await docRef.update({ failedAttempts: admin.firestore.FieldValue.increment(1) });
    throw new HttpsError("permission-denied", "비밀번호가 일치하지 않습니다.");
  }

  if (d.failedAttempts) {
    await docRef.update({ failedAttempts: 0 });
  }

  return buildDetail(d, isAdmin);
});

exports.adminGetInquiry = onCall(async (request) => {
  assertAdmin(request);

  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) {
    throw new HttpsError("invalid-argument", "잘못된 요청입니다.");
  }

  const doc = await db.collection("inquiries").doc(id).get();
  if (!doc.exists) {
    throw new HttpsError("not-found", "존재하지 않는 문의입니다.");
  }

  return buildDetail(doc.data(), true);
});

exports.deleteInquiry = onCall(async (request) => {
  assertAdmin(request);

  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) {
    throw new HttpsError("invalid-argument", "잘못된 요청입니다.");
  }

  const docRef = db.collection("inquiries").doc(id);
  const doc = await docRef.get();
  if (!doc.exists) {
    throw new HttpsError("not-found", "존재하지 않는 문의입니다.");
  }

  await deleteInquiryDoc(doc);
  await refreshPublic(publishInquiries);

  return { ok: true };
});

exports.postAnswer = onCall(async (request) => {
  assertAdmin(request);

  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) {
    throw new HttpsError("invalid-argument", "잘못된 요청입니다.");
  }
  const answer = assertString(data.answer, "답변", MAX_ANSWER);

  const docRef = db.collection("inquiries").doc(id);
  const doc = await docRef.get();
  if (!doc.exists) {
    throw new HttpsError("not-found", "존재하지 않는 문의입니다.");
  }

  await docRef.update({ answer, status: "answered" });
  await refreshPublic(publishInquiries);
  return { ok: true };
});

// ---- 문의 보유 기간 관리 ----
// 개인정보처리방침 제4조: 문의는 작성일로부터 1년간 보관한 뒤 파기한다.
const INQUIRY_RETENTION_DAYS = 365;

async function deleteInquiryDoc(doc) {
  const d = doc.data();
  await Promise.all((d.images || []).map((img) => bucket.file(img.path).delete({ ignoreNotFound: true })));
  await doc.ref.delete();
}

exports.purgeOldInquiries = onSchedule(
  { schedule: "every day 04:00", timeZone: "Asia/Seoul" },
  async () => {
    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - INQUIRY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    // 공지는 문의(개인정보)가 아니므로 남긴다.
    const snap = await db.collection("inquiries").where("createdAt", "<", cutoff).get();
    const expired = snap.docs.filter((doc) => !doc.data().notice);
    for (const doc of expired) await deleteInquiryDoc(doc);
    const deleted = expired.length;
    logger.info(`보유 기간(${INQUIRY_RETENTION_DAYS}일)이 지난 문의 ${deleted}건 삭제`);

    // 연속 작성 제한용 기록은 하루가 지나면 지운다.
    const rateCutoff = admin.firestore.Timestamp.fromMillis(Date.now() - 24 * 60 * 60 * 1000);
    const rateSnap = await db.collection("inquiryRate").where("updatedAt", "<", rateCutoff).limit(500).get();
    await Promise.all(rateSnap.docs.map((doc) => doc.ref.delete()));

    await refreshPublic(publishInquiries);
    await refreshPublic(publishProjects);
  }
);

// ---- Project showcase ----
const MAX_PROJECT_TITLE = 100;
const MAX_PROJECT_TAGLINE = 80;
const MAX_PROJECT_DESCRIPTION = 3000;
const MAX_PROJECT_VERSION = 20;
const MAX_PROJECT_CAPTION = 200;
const MAX_PROJECT_IMAGES = 20;
const MAX_PROJECT_LINKS = 4;
const MAX_PROJECT_LINK_LABEL = 20;
const PROJECT_STATUSES = ["운영중", "개발중", "종료"];
const PROJECT_CATEGORIES = ["개인", "업무"];
const PROJECT_PLATFORMS = ["PWA", "웹", "Android", "iOS", "macOS", "Windows", "기타"];
// 공개 위치: apps(다운로드·메인 쇼케이스), lab(메인 "다른 프로젝트"), hidden(관리자만)
const PROJECT_LISTINGS = ["apps", "lab", "hidden"];

function normalizeListing(listing) {
  return PROJECT_LISTINGS.includes(listing) ? listing : "apps";
}

function isAdminRequest(request) {
  return !!(request.auth && request.auth.uid === ADMIN_UID);
}

function buildProjectImageUrl(img) {
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(img.path)}?alt=media&token=${img.token}`;
}

// 이전 형식(진행중/완료)으로 저장된 프로젝트도 새 상태값으로 보여준다.
function normalizeProjectStatus(status) {
  if (PROJECT_STATUSES.includes(status)) return status;
  if (status === "완료") return "운영중";
  return "개발중";
}

function optionalString(value, maxLen) {
  return typeof value === "string" ? value.trim().slice(0, maxLen) : "";
}

function parseProjectLinks(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_PROJECT_LINKS) {
    throw new HttpsError("invalid-argument", `링크는 최대 ${MAX_PROJECT_LINKS}개까지 가능합니다.`);
  }
  const links = [];
  for (const link of value) {
    const url = optionalString(link && link.url, MAX_LINK_LEN);
    if (!url) continue;
    if (!/^https?:\/\//i.test(url)) {
      throw new HttpsError("invalid-argument", "링크는 http:// 또는 https:// 로 시작해야 합니다.");
    }
    links.push({ label: optionalString(link.label, MAX_PROJECT_LINK_LABEL) || "열기", url });
  }
  return links;
}

function parseProjectFields(data) {
  return {
    title: assertString(data.title, "제목", MAX_PROJECT_TITLE),
    tagline: optionalString(data.tagline, MAX_PROJECT_TAGLINE),
    description: optionalString(data.description, MAX_PROJECT_DESCRIPTION),
    category: PROJECT_CATEGORIES.includes(data.category) ? data.category : "개인",
    platforms: Array.isArray(data.platforms)
      ? PROJECT_PLATFORMS.filter((p) => data.platforms.includes(p))
      : [],
    status: normalizeProjectStatus(data.status),
    version: optionalString(data.version, MAX_PROJECT_VERSION),
    startDate: optionalString(data.startDate, 10),
    updatedDate: optionalString(data.updatedDate, 10),
    links: parseProjectLinks(data.links),
    listing: normalizeListing(data.listing),
  };
}

function decodeProjectImage(img) {
  if (!img || typeof img.data !== "string" || !ALLOWED_IMAGE_TYPES.includes(img.contentType)) {
    throw new HttpsError("invalid-argument", "이미지 형식이 올바르지 않습니다.");
  }
  const buffer = Buffer.from(img.data, "base64");
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new HttpsError("invalid-argument", "이미지 용량은 3MB를 넘을 수 없습니다.");
  }
  return buffer;
}

async function saveProjectFile(path, buffer, contentType) {
  const token = randomUUID();
  await bucket.file(path).save(buffer, {
    contentType,
    resumable: false,
    metadata: { metadata: { firebaseStorageDownloadTokens: token } },
  });
  return { path, token };
}

// 파일 이름은 순서와 무관한 고유 ID로 만들어, 순서를 바꾸거나 지워도 겹치지 않게 한다.
async function uploadProjectImages(docId, images) {
  const stored = [];
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const buffer = decodeProjectImage(img);
    const ext = img.contentType.split("/")[1];
    const saved = await saveProjectFile(`projects/${docId}/${randomUUID()}.${ext}`, buffer, img.contentType);
    stored.push({
      ...saved,
      caption: typeof img.caption === "string" ? img.caption.slice(0, MAX_PROJECT_CAPTION) : "",
      date: typeof img.date === "string" ? img.date.slice(0, 10) : "",
    });
  }
  return stored;
}

async function uploadProjectIcon(docId, icon) {
  const buffer = decodeProjectImage(icon);
  const ext = icon.contentType.split("/")[1];
  return saveProjectFile(`projects/${docId}/icon.${ext}`, buffer, icon.contentType);
}

function toProjectListItem(doc) {
  const d = doc.data();
  const thumb = d.images && d.images.length > 0 ? d.images[0] : null;
  return {
    id: doc.id,
    title: d.title,
    tagline: d.tagline || "",
    category: d.category || "",
    platforms: d.platforms || [],
    status: normalizeProjectStatus(d.status),
    listing: normalizeListing(d.listing),
    primaryUrl: (d.links && d.links[0] && d.links[0].url) || "",
    iconUrl: d.icon ? buildProjectImageUrl(d.icon) : "",
    thumbnailUrl: thumb ? buildProjectImageUrl(thumb) : "",
    imageCount: (d.images || []).length,
  };
}

function toProjectDetail(d) {
  return {
    title: d.title,
    tagline: d.tagline || "",
    description: d.description || "",
    listing: normalizeListing(d.listing),
    category: d.category || "",
    platforms: d.platforms || [],
    status: normalizeProjectStatus(d.status),
    version: d.version || "",
    startDate: d.startDate || "",
    // 이전 형식의 완료일(endDate)은 최근 업데이트로 보여준다.
    updatedDate: d.updatedDate || d.endDate || "",
    links: d.links || [],
    iconUrl: d.icon ? buildProjectImageUrl(d.icon) : "",
    images: (d.images || []).map((img) => ({
      key: img.path,
      url: buildProjectImageUrl(img),
      caption: img.caption || "",
      date: img.date || "",
    })),
  };
}

exports.createProject = onCall(async (request) => {
  assertAdmin(request);
  const data = request.data || {};
  const fields = parseProjectFields(data);

  const images = Array.isArray(data.images) ? data.images : [];
  if (images.length > MAX_PROJECT_IMAGES) {
    throw new HttpsError("invalid-argument", `이미지는 최대 ${MAX_PROJECT_IMAGES}장까지 가능합니다.`);
  }

  const docRef = db.collection("projects").doc();
  const storedImages = await uploadProjectImages(docRef.id, images);
  const icon = data.icon ? await uploadProjectIcon(docRef.id, data.icon) : null;

  await docRef.set({
    ...fields,
    icon,
    images: storedImages,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await refreshPublic(publishProjects);

  return { id: docRef.id };
});

exports.listProjects = onCall(async (request) => {
  const data = request.data || {};
  const pageSize = Math.min(Math.max(Number(data.pageSize) || 10, 1), 50);
  const page = Math.max(Number(data.page) || 1, 1);
  // listing: "apps"(기본) | "lab". 관리자가 apps 목록을 볼 때는 관리할 수 있게 모든 항목을 함께 준다.
  const listing = data.listing === "lab" ? "lab" : "apps";
  const admin = isAdminRequest(request);

  // 앱 수가 적어 전체를 읽어 걸러낸 뒤 페이지를 나눈다(수백 개를 넘으면 색인 쿼리로 바꿀 것).
  const snap = await db.collection("projects").orderBy("createdAt", "desc").get();
  const matched = snap.docs.filter((doc) => {
    const l = normalizeListing(doc.data().listing);
    if (listing === "lab") return l === "lab";
    return admin || l === "apps";
  });

  const items = matched.slice((page - 1) * pageSize, page * pageSize).map(toProjectListItem);
  await ensurePublic("projects", publishProjects);

  return { items, total: matched.length, page, pageSize };
});

exports.getProject = onCall(async (request) => {
  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) throw new HttpsError("invalid-argument", "잘못된 요청입니다.");

  const doc = await db.collection("projects").doc(id).get();
  if (!doc.exists) throw new HttpsError("not-found", "존재하지 않는 프로젝트입니다.");

  const d = doc.data();
  // 숨김 항목은 관리자만 볼 수 있다.
  if (normalizeListing(d.listing) === "hidden" && !isAdminRequest(request)) {
    throw new HttpsError("not-found", "존재하지 않는 프로젝트입니다.");
  }
  return { ...toProjectDetail(d), isAdmin: isAdminRequest(request) };
});

exports.updateProject = onCall(async (request) => {
  assertAdmin(request);
  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) throw new HttpsError("invalid-argument", "잘못된 요청입니다.");

  const docRef = db.collection("projects").doc(id);
  const doc = await docRef.get();
  if (!doc.exists) throw new HttpsError("not-found", "존재하지 않는 프로젝트입니다.");

  const d = doc.data();
  const updates = parseProjectFields(data);
  // 이전 형식의 완료일은 수정 폼에서 최근 업데이트로 옮겨 저장되므로 지운다.
  if ("endDate" in d) updates.endDate = admin.firestore.FieldValue.delete();

  const newImages = Array.isArray(data.newImages) ? data.newImages : [];
  const existing = d.images || [];
  let removedImages = [];

  if (Array.isArray(data.imageOrder)) {
    // imageOrder: 최종 순서. { key: 기존 이미지 path } 또는 { newIndex: newImages의 순번 }, 각각 caption 포함.
    // 목록에 없는 기존 이미지는 삭제한다.
    const order = data.imageOrder;
    if (order.length > MAX_PROJECT_IMAGES) {
      throw new HttpsError("invalid-argument", `이미지는 최대 ${MAX_PROJECT_IMAGES}장까지 가능합니다.`);
    }
    const byPath = new Map(existing.map((img) => [img.path, img]));
    const usedKeys = new Set();
    const usedNew = new Set();
    for (const entry of order) {
      if (entry && typeof entry.key === "string") {
        if (!byPath.has(entry.key) || usedKeys.has(entry.key)) {
          throw new HttpsError("invalid-argument", "스크린샷 순서 정보가 올바르지 않습니다.");
        }
        usedKeys.add(entry.key);
      } else if (entry && Number.isInteger(entry.newIndex)) {
        if (entry.newIndex < 0 || entry.newIndex >= newImages.length || usedNew.has(entry.newIndex)) {
          throw new HttpsError("invalid-argument", "스크린샷 순서 정보가 올바르지 않습니다.");
        }
        usedNew.add(entry.newIndex);
      } else {
        throw new HttpsError("invalid-argument", "스크린샷 순서 정보가 올바르지 않습니다.");
      }
    }
    if (usedNew.size !== newImages.length) {
      throw new HttpsError("invalid-argument", "스크린샷 순서 정보가 올바르지 않습니다.");
    }
    const stored = await uploadProjectImages(id, newImages);
    updates.images = order.map((entry) => {
      const base = typeof entry.key === "string" ? byPath.get(entry.key) : stored[entry.newIndex];
      const caption = typeof entry.caption === "string" ? entry.caption.slice(0, MAX_PROJECT_CAPTION) : base.caption;
      return { ...base, caption };
    });
    removedImages = existing.filter((img) => !usedKeys.has(img.path));
  } else {
    // 순서 정보 없이 오면 예전처럼 뒤에 붙인다.
    if (existing.length + newImages.length > MAX_PROJECT_IMAGES) {
      throw new HttpsError("invalid-argument", `이미지는 최대 ${MAX_PROJECT_IMAGES}장까지 가능합니다.`);
    }
    if (newImages.length > 0) {
      const stored = await uploadProjectImages(id, newImages);
      updates.images = [...existing, ...stored];
    }
  }

  if (data.icon) {
    updates.icon = await uploadProjectIcon(id, data.icon);
    if (d.icon && d.icon.path !== updates.icon.path) {
      await bucket.file(d.icon.path).delete({ ignoreNotFound: true });
    }
  }

  await docRef.update(updates);
  // 문서를 먼저 바꾼 뒤 빠진 파일을 지운다(지우다 실패해도 화면은 정상).
  await Promise.all(removedImages.map((img) => bucket.file(img.path).delete({ ignoreNotFound: true })));
  await refreshPublic(publishProjects);

  return { ok: true };
});

exports.deleteProject = onCall(async (request) => {
  assertAdmin(request);
  const data = request.data || {};
  const id = typeof data.id === "string" ? data.id : "";
  if (!id) throw new HttpsError("invalid-argument", "잘못된 요청입니다.");

  const docRef = db.collection("projects").doc(id);
  const doc = await docRef.get();
  if (!doc.exists) throw new HttpsError("not-found", "존재하지 않는 프로젝트입니다.");

  const d = doc.data();
  const files = [...(d.images || []), ...(d.icon ? [d.icon] : [])];
  await Promise.all(files.map((f) => bucket.file(f.path).delete({ ignoreNotFound: true })));
  await docRef.delete();
  await refreshPublic(publishProjects);

  return { ok: true };
});
