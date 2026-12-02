// WorldPlay 로그인 공통 모듈 (Supabase, 아이디/비밀번호)
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.100.0/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./supabase-config.js";

export const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const LOGIN_URL = new URL("../login.html", import.meta.url);

// Supabase는 이메일이 필요해서, 아이디를 내부용 이메일로 바꿔 사용합니다. (실제 메일은 보내지 않음)
const ID_DOMAIN = "users.worldplay.local";
export const ID_RULE = /^[a-z0-9_]{3,20}$/;
const toEmail = (id) => `${id.toLowerCase()}@${ID_DOMAIN}`;

export const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

// ---------- 로그인 동작 ----------
export async function login(id, pw) {
  const { error } = await supabase.auth.signInWithPassword({ email: toEmail(id), password: pw });
  if (error) throw error;
}
export async function signup(id, pw, nickname) {
  if (!(await nicknameAvailable(nickname))) throw { code: "nickname_taken" };
  const { data, error } = await supabase.auth.signUp({
    email: toEmail(id), password: pw, options: { data: { username: id.toLowerCase(), nickname } },
  });
  if (error) throw error;
  if (!data.session) throw { code: "email_confirm_on" };
}
export const logout = () => supabase.auth.signOut();
export const usernameOf = (user) => user?.user_metadata?.username || user?.email?.split("@")[0] || "";

// ---------- 닉네임 / 계정 ----------
export const NICK_RULE = /^[가-힣a-zA-Z0-9_]{2,12}$/;

export async function nicknameAvailable(nick) {
  const { data, error } = await supabase.rpc("nickname_available", { nick });
  if (error) throw error;
  return data === true;
}
export async function getNickname(user) {
  const { data } = await supabase.from("profiles").select("nickname").eq("id", user.id).maybeSingle();
  return data?.nickname || usernameOf(user);
}
export async function updateNickname(user, nickname) {
  if (!(await nicknameAvailable(nickname))) throw { code: "nickname_taken" };
  const { error } = await supabase.from("profiles").update({ nickname }).eq("id", user.id);
  if (error) throw error;
  window.dispatchEvent(new Event("wp-profile-changed"));
}
export async function deleteAccount() {
  const { error } = await supabase.rpc("delete_my_account");
  if (error) throw error;
  try { STATS_KEYS.forEach((k) => localStorage.removeItem(k)); } catch {}
  await supabase.auth.signOut({ scope: "local" });
}

export function onUser(cb) {
  if (!supabase) return cb(null);
  // 콜백을 다음 틱으로 미뤄야 함: Supabase 인증 콜백 안에서 바로 DB 조회를 하면 멈춰버림(교착)
  supabase.auth.getSession().then(({ data }) => setTimeout(() => cb(data.session?.user ?? null), 0));
  supabase.auth.onAuthStateChange((_event, session) => setTimeout(() => cb(session?.user ?? null), 0));
}

export function errorMessage(err) {
  const code = err?.code || "";
  const msg = err?.message || "";
  if (code === "nickname_taken" || code === "23505" || /Database error saving new user/i.test(msg)) return "이미 사용 중인 닉네임이에요.";
  if (code === "23514") return "닉네임은 2~12자여야 해요.";
  if (code === "PGRST202" || code === "42883") return "Supabase에 SQL 설정이 아직 안 됐어요. (supabase.sql 실행)";
  if (code === "email_confirm_on") return "Supabase에서 'Confirm email'을 꺼 주세요. (README 참고)";
  if (code === "invalid_credentials" || /Invalid login credentials/i.test(msg)) return "아이디 또는 비밀번호가 틀렸어요.";
  if (code === "user_already_exists" || /already registered/i.test(msg)) return "이미 사용 중인 아이디예요.";
  if (code === "weak_password" || /Password should be/i.test(msg)) return "비밀번호는 6자 이상이어야 해요.";
  if (code === "email_address_invalid" || /invalid/i.test(msg) && /email/i.test(msg)) return "사용할 수 없는 아이디예요.";
  if (code === "over_request_rate_limit" || /rate limit/i.test(msg)) return "시도가 너무 많아요. 잠시 후 다시 해 주세요.";
  if (/Failed to fetch/i.test(msg)) return "Supabase에 연결할 수 없어요. 설정값을 확인해 주세요.";
  return "문제가 생겼어요. (" + (code || msg || "unknown") + ")";
}

// ---------- 헤더 표시 ----------
function renderHeader(user) {
  const slot = document.getElementById("authSlot");
  if (!slot) return;
  slot.innerHTML = "";
  if (!user) {
    const a = document.createElement("a");
    a.className = "btn";
    a.textContent = "로그인";
    const url = new URL(LOGIN_URL);
    url.searchParams.set("next", location.href);
    a.href = url.href;
    slot.appendChild(a);
    return;
  }
  const name = document.createElement("a");
  name.className = "user-name";
  name.href = ACCOUNT_URL.href;
  name.title = "내 계정";
  name.textContent = usernameOf(user);
  getNickname(user).then((n) => { name.textContent = n; }).catch(() => {});
  const out = document.createElement("button");
  out.className = "btn";
  out.textContent = "로그아웃";
  out.onclick = () => logout();
  slot.append(name, out);
}
const ACCOUNT_URL = new URL("../account.html", import.meta.url);
window.addEventListener("wp-profile-changed", () => renderHeader(currentUser));

// ---------- 게임 통계 클라우드 저장 ----------
// 게임은 localStorage에 통계를 저장하고, 로그인 상태면 여기서 Supabase(game_stats 테이블)와 동기화합니다.
const STATS_KEYS = ["wp-word-stats-free", "wp-baccarat-save", "wp-omok-solo", "wp-wiki-stats", "wp-sword-save", "wp-geo-stats"];
let currentUser = null;
let pulledFor = null;

async function pullStats(user) {
  if (pulledFor === user.id) return;
  pulledFor = user.id;
  const { data, error } = await supabase.from("game_stats").select("key, value").eq("user_id", user.id);
  if (error) return console.warn("통계 불러오기 실패", error);
  const remote = Object.fromEntries(data.map((r) => [r.key, r.value]));
  const upload = [];
  for (const k of STATS_KEYS) {
    try {
      if (remote[k]) localStorage.setItem(k, JSON.stringify(remote[k]));
      else if (localStorage.getItem(k)) upload.push({ user_id: user.id, key: k, value: JSON.parse(localStorage.getItem(k)) });
    } catch {}
  }
  if (upload.length) await supabase.from("game_stats").upsert(upload);
  window.dispatchEvent(new Event("wp-stats-synced"));
}

window.addEventListener("wp-stats-saved", async (e) => {
  if (!currentUser) return;
  const { error } = await supabase.from("game_stats").upsert({
    user_id: currentUser.id, key: e.detail.key, value: e.detail.value, updated_at: new Date().toISOString(),
  });
  if (error) console.warn("통계 저장 실패", error);
});

// ---------- 로그인 필수 페이지 ----------
// <html data-require-login> 이 붙은 페이지는 로그인 안 하면 로그인 페이지로 보냄
const REQUIRE_LOGIN = document.documentElement.hasAttribute("data-require-login");
function goLogin() {
  const url = new URL(LOGIN_URL);
  url.searchParams.set("next", location.href);
  location.replace(url.href);
}
if (REQUIRE_LOGIN) {
  // 뒤로 가기로 캐시된 화면이 보일 때(로그아웃 후 등)도 다시 확인
  window.addEventListener("pageshow", async (e) => {
    if (!e.persisted) return;
    const { data } = supabase ? await supabase.auth.getSession() : { data: {} };
    if (!data.session) goLogin();
  });
}

// ---------- 게임 초대 알림 (모든 페이지) ----------
// 오목 방장이 내 닉네임으로 초대하면 화면 오른쪽 아래에 수락/거절 카드가 떠요.
const OMOK_URL = new URL("../games/omok/index.html", import.meta.url);
let inviteCh = null;
let inviteFor = null;
const shownInvites = new Set();

async function watchInvites(user) {
  if (inviteFor === (user?.id ?? null)) return;
  if (inviteCh) supabase.removeChannel(inviteCh);
  inviteCh = null;
  inviteFor = user?.id ?? null;
  document.getElementById("wpInvites")?.remove();
  shownInvites.clear();
  if (!user) return;

  inviteCh = supabase.channel(`invites:${user.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "omok_invites", filter: `to_id=eq.${user.id}` },
      (p) => showInvite(p.new))
    .subscribe();
  // 접속 전에 온 초대 (10분 이내)
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data } = await supabase.from("omok_invites").select("*")
    .eq("to_id", user.id).eq("status", "pending").gte("created_at", since).order("id");
  (data || []).forEach(showInvite);
}

function showInvite(inv) {
  if (inv.status !== "pending" || shownInvites.has(inv.id)) return;
  shownInvites.add(inv.id);
  let box = document.getElementById("wpInvites");
  if (!box) {
    box = document.createElement("div");
    box.id = "wpInvites";
    box.className = "wp-invites";
    document.body.appendChild(box);
  }
  const card = document.createElement("div");
  card.className = "wp-invite";
  const msg = document.createElement("p");
  const who = document.createElement("b");
  who.textContent = inv.from_nick;
  msg.append(who, "님이 오목에 초대했어요");
  const no = document.createElement("button");
  no.className = "btn";
  no.textContent = "거절";
  const yes = document.createElement("button");
  yes.className = "btn primary";
  yes.textContent = "수락";
  const btns = document.createElement("div");
  btns.className = "wp-invite-btns";
  btns.append(no, yes);
  card.append(msg, btns);
  box.appendChild(card);

  const respond = async (accept) => {
    yes.disabled = no.disabled = true;
    const { data, error } = await supabase.rpc("omok_respond_invite", { p_invite: inv.id, p_accept: accept });
    if (error) {
      msg.textContent = error.code === "P0001" ? error.message : errorMessage(error);
      setTimeout(() => card.remove(), 2500);
      return;
    }
    card.remove();
    if (accept && data) location.href = `${OMOK_URL.href}?room=${data}`;
  };
  yes.onclick = () => respond(true);
  no.onclick = () => respond(false);
  // 10분 지나면 자동으로 사라짐
  const left = 10 * 60 * 1000 - (Date.now() - new Date(inv.created_at).getTime());
  setTimeout(() => card.remove(), Math.max(left, 0));
}

onUser((user) => {
  if (REQUIRE_LOGIN) {
    if (!user) return goLogin();
    document.documentElement.classList.add("wp-authed");
  }
  currentUser = user;
  renderHeader(user);
  if (user) pullStats(user);
  else pulledFor = null;
  watchInvites(user);
});
