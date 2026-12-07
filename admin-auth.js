import { app } from "./firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  deleteUser,
  onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const ADMIN_UID = "5LM5VFGcQRU46C2XUWJmVma3Uco2";

const auth = getAuth(app);
const btn = document.getElementById("admin-trigger");
// 방문자에게는 머리글 버튼을 숨기고, 로그인은 바닥글의 작은 "관리자" 글자로 한다.
const footerBtn = document.getElementById("admin-footer");

// 로그인 상태에서만 머리글에 "● 관리자" 배지를 보여 한눈에 알 수 있게 한다.
function renderAdminButton(user) {
  btn.hidden = !user;
  if (footerBtn) footerBtn.textContent = user ? "관리자 로그아웃" : "관리자";
  btn.classList.toggle("is-signed-in", !!user);
  if (user) {
    btn.innerHTML = '<span class="admin-dot" aria-hidden="true"></span><span class="admin-label">관리자</span>';
    btn.title = `관리자로 로그인됨 (${user.email || user.uid}) · 누르면 로그아웃`;
    btn.setAttribute("aria-label", "관리자로 로그인됨, 누르면 로그아웃");
  } else {
    btn.textContent = "+";
    btn.title = "관리자 로그인";
    btn.setAttribute("aria-label", "관리자 로그인");
  }
}

async function toggleAdmin() {
  if (auth.currentUser) {
    if (confirm("관리자 로그아웃할까요?")) await signOut(auth);
    return;
  }
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (err) {
    console.error(err);
  }
}

if (btn) {
  btn.addEventListener("click", toggleAdmin);
  if (footerBtn) footerBtn.addEventListener("click", toggleAdmin);

  onAuthStateChanged(auth, async (user) => {
    if (user && user.uid !== ADMIN_UID) {
      try {
        await deleteUser(user);
      } catch (err) {
        await signOut(auth);
      }
      alert("관리자 계정이 아니어서 로그인할 수 없습니다.");
      return;
    }
    renderAdminButton(user);
  });
}
