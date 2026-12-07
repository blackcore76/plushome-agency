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

// 로그아웃 상태: 눈에 덜 띄는 "+" / 로그인 상태: "● 관리자" 배지로 바꿔 한눈에 알 수 있게 한다.
function renderAdminButton(user) {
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

if (btn) {
  btn.addEventListener("click", async () => {
    if (auth.currentUser) {
      if (confirm("관리자 로그아웃할까요?")) await signOut(auth);
      return;
    }
    try {
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
      console.error(err);
    }
  });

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
