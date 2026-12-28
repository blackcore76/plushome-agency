// 공개 목록 사본(Firestore public/{이름})을 함수 없이 바로 읽는다.
// 읽지 못하면 null을 돌려주고, 각 화면은 기존처럼 함수를 호출한다.
window.PublicData = (function () {
  const BASE = "https://firestore.googleapis.com/v1/projects/plushome-agency/databases/(default)/documents/public/";
  const KEY = "AIzaSyAfRO9dpUTn26lp7Xn31NBHWLX_qNoO8LE";
  const TIMEOUT_MS = 4000;
  const early = {};

  function load(name) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    return fetch(`${BASE}${name}?key=${KEY}`, { signal: controller.signal, cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((doc) => (doc ? JSON.parse(doc.fields.json.stringValue) : null))
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }

  // <head>에서 data-prefetch로 지정한 사본은 화면 코드가 준비되기 전에 미리 요청한다.
  const prefetch = document.currentScript && document.currentScript.dataset.prefetch;
  if (prefetch) early[prefetch] = load(prefetch);

  return {
    // 미리 요청해 둔 것은 한 번만 쓰고, 그다음부터는 새로 읽는다(등록·삭제 직후 반영).
    get(name) {
      const promise = early[name] || load(name);
      delete early[name];
      return promise;
    },
  };
})();
