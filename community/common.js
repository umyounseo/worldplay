// 커뮤니티 페이지 공통 도우미
import { supabase } from "../assets/auth.js";

// 게시판 목록은 DB(boards)에서 불러옴 — 관리자가 추가/삭제 가능
let boardsCache = null;
export async function loadBoards() {
  if (boardsCache) return boardsCache;
  const { data, error } = await supabase.from("boards_public").select("id, name, description, sort, post_count").order("sort").order("id");
  if (error) throw error;
  boardsCache = data;
  return data;
}
export const boardName = (boards, id) => (boards.find((b) => b.id === id) || { name: "알 수 없음" }).name;

// 로그인한 뒤에 호출해야 정확함
export async function amAdmin() {
  const { data } = await supabase.rpc("is_admin");
  return data === true;
}

export function timeAgo(iso) {
  const d = new Date(iso), s = (Date.now() - d) / 1000;
  if (s < 60) return "방금";
  if (s < 3600) return Math.floor(s / 60) + "분 전";
  if (s < 86400) return Math.floor(s / 3600) + "시간 전";
  if (s < 86400 * 7) return Math.floor(s / 86400) + "일 전";
  return d.toLocaleDateString("ko-KR", { year: "numeric", month: "short", day: "numeric" });
}

export function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text; // 사용자 글은 항상 textContent로 (HTML 주입 방지)
  return e;
}

// 공감(하트) / 댓글(말풍선) 아이콘 + 숫자
const ICONS = {
  like: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.5-4.6-7.5-10.1A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 7.5 2.8c0 5.5-7.5 10.1-7.5 10.1z"/></svg>',
  comment: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 5.5h15v10h-8.5l-4.5 3.5v-3.5h-2z"/></svg>',
};
export function stat(kind, n, cls = "") {
  const s = el("span", "stat " + kind + " " + cls);
  s.innerHTML = ICONS[kind];
  s.append(el("b", null, String(n)));
  return s;
}

export function dbError(err) {
  const m = err?.message || "";
  if (/schema cache|does not exist|Could not find the function/i.test(m)) return "커뮤니티 설정(SQL)이 아직 안 됐어요.";
  if (/Failed to fetch/i.test(m)) return "서버에 연결할 수 없어요.";
  if (/permission denied/i.test(m)) return "로그인이 필요해요.";
  return m || "문제가 생겼어요.";
}

export function loginLink() {
  return "../login.html?next=" + encodeURIComponent(location.href);
}
