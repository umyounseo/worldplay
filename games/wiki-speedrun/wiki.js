// 위키백과(한국어) API: 랜덤 문제 고르기, 문서 본문 받기, 본문 정리
export const WIKI = "https://ko.wikipedia.org";
const API = `${WIKI}/w/api.php`;

export const LEVELS = {
  easy:   { name: "쉬움",   min: 40000, hint: "목표가 아주 유명한 문서예요." },
  normal: { name: "보통",   min: 15000, hint: "목표가 꽤 알려진 문서예요." },
  hard:   { name: "어려움", min: 5000,  hint: "목표가 낯선 문서일 수 있어요." },
};
// 링크로 가면 안 되는 이름공간 (파일, 분류, 틀 등)
const SKIP_NS = /^(파일|그림|분류|틀|위키백과|도움말|포털|특수|토론|사용자|미디어위키|모듈|초안|위키프로젝트|file|image|category|template|wikipedia|help|portal|special|talk|user|mediawiki|module|draft)(\s*토론)?\s*:/i;
// 문제로 쓰기 싫은 문서 (연도·날짜·목록)
const BORING = /^(기원전\s*)?\d+(년|세기|년대)$|^\d+월 \d+일$|목록|^\d+$/;

export const fmtTime = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const wikiUrl = (title) => `${WIKI}/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

async function api(params) {
  const url = `${API}?${new URLSearchParams({ format: "json", formatversion: "2", origin: "*", ...params })}`;
  let res;
  try { res = await fetch(url); } catch { throw new Error("위키백과에 연결할 수 없어요. 인터넷 연결을 확인해 주세요."); }
  if (res.status === 429) throw new Error("위키백과 요청이 너무 많아요. 잠시 후 다시 해 주세요.");
  if (!res.ok) throw new Error(`위키백과 응답 오류 (${res.status})`);
  let d;
  try { d = await res.json(); } catch { throw new Error("위키백과 요청이 너무 많아요. 잠시 후 다시 해 주세요."); }
  if (d.error) throw new Error(d.error.code === "missingtitle" ? "없는 문서예요" : d.error.info || "위키백과 오류");
  return d;
}

async function randomPages() {
  const d = await api({ action: "query", generator: "random", grnnamespace: "0", grnlimit: "50", prop: "info|pageprops", ppprop: "disambiguation" });
  return d.query?.pages || [];
}

// 랜덤 문제: 목표는 난이도별 길이 이상인 문서, 출발은 3천 바이트 이상 (동음이의어·연도·날짜·목록 제외)
export async function pickProblem(level) {
  const min = LEVELS[level].min;
  let from = null, to = null;
  for (let tries = 0; tries < 8 && !(from && to); tries++) {
    for (const p of await randomPages()) {
      if (p.pageprops && "disambiguation" in p.pageprops) continue;
      if (BORING.test(p.title)) continue;
      if (!to && p.length >= min) to = p.title;
      else if (!from && p.length >= 3000 && p.title !== to) from = p.title;
    }
  }
  if (!from || !to) throw new Error("문제를 고르지 못했어요. 다시 시도해 주세요.");
  return { from, to };
}

export async function summaryOf(title) {
  try {
    const res = await fetch(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`);
    if (!res.ok) return null;
    const d = await res.json();
    return { extract: d.extract || "", thumb: d.thumbnail?.source || null };
  } catch { return null; }
}

// 문서 본문 (넘겨주기는 따라가서 최종 제목을 돌려줌)
export async function fetchPage(title) {
  const d = await api({ action: "parse", page: title, redirects: "1", prop: "text", disableeditsection: "1", disabletoc: "1" });
  return { title: d.parse.title, html: d.parse.text };
}

// 위키 링크 주소 → 문서 제목 (갈 수 없는 링크면 null)
function wikiTarget(href) {
  if (!href || !href.startsWith("/wiki/")) return null;
  let t;
  try { t = decodeURIComponent(href.slice(6).split("#")[0]); } catch { return null; }
  t = t.replace(/_/g, " ").trim();
  if (!t || SKIP_NS.test(t)) return null;
  return t;
}

// 받아온 본문을 안전하게 정리: 스크립트·스타일·폼 제거, 위키 링크만 살리고 나머지 링크는 끔
export function cleanHtml(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  root.querySelectorAll("script, style, link, meta, iframe, object, embed, form, input, button, textarea, select, .mw-editsection, .mw-empty-elt, .noprint.portal")
    .forEach((el) => el.remove());
  root.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || (a.name === "style" && /position\s*:\s*fixed/i.test(a.value))) el.removeAttribute(a.name);
    }
  });
  root.querySelectorAll("a").forEach((a) => {
    const href = a.getAttribute("href") || "";
    const t = wikiTarget(href);
    if (t) {
      a.dataset.wiki = t;
      a.setAttribute("href", "#");
      a.className = "wl";
      a.removeAttribute("title");
    } else if (href.startsWith("#")) {
      a.dataset.anchor = href.slice(1);
    } else {
      a.removeAttribute("href");
      a.className = "dead";
    }
    a.removeAttribute("target");
  });
  return root;
}
