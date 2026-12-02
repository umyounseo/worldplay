// 오목: 공개방 / 비밀방 / 닉네임 초대 / 실시간 대전
// 수 검증과 승패 판정은 서버(omok.sql의 함수)가 하고, 화면은 Supabase Realtime으로 맞춰요.
import { supabase, onUser, errorMessage } from "../../assets/auth.js";

const N = 15;
const STARS = new Set([3 * N + 3, 3 * N + 11, 7 * N + 7, 11 * N + 3, 11 * N + 11]);
const $ = (id) => document.getElementById(id);

let me = null;
let room = null;
let names = {};
let online = new Set();
let roomCh = null;
let pingTimer = null;
let lobbyTimer = null;
let busy = false;

const errMsg = (e) => (e?.code === "P0001" ? e.message : errorMessage(e));

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2400);
}

// ---------- 시작 / 화면 전환 ----------
onUser((user) => {
  if (!user || me) return;
  me = user;
  buildBoard();
  route();
});
window.addEventListener("popstate", route);
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !me) return;
  if (room) refetch();
  else if (!$("lobby").hidden) loadLobby();
});

function route() {
  const q = new URLSearchParams(location.search);
  if (q.get("room")) openRoom(q.get("room"));
  else showLobby();
}
function goRoom(id, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", `${location.pathname}?room=${id}`);
  route();
}
function goLobby(replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", location.pathname);
  route();
}

// ---------- 로비 ----------
function showLobby() {
  closeRoom();
  $("roomView").hidden = true;
  $("lobby").hidden = false;
  loadLobby();
  clearInterval(lobbyTimer);
  lobbyTimer = setInterval(() => { if (!document.hidden) loadLobby(); }, 5000);
}

async function loadLobby() {
  const [open, mine] = await Promise.all([
    supabase.rpc("omok_open_rooms"),
    supabase.from("omok_rooms").select("id, is_public, status, host_id, guest_id")
      .in("status", ["waiting", "playing"]).order("updated_at", { ascending: false }).limit(10),
  ]);
  if (open.error) {
    $("openList").innerHTML = "";
    $("openEmpty").textContent = errMsg(open.error);
    return;
  }
  $("openEmpty").textContent = "지금 열린 방이 없어요.";
  $("openList").replaceChildren(...open.data.map((r) =>
    roomItem(`${r.is_secret ? "🔒 " : ""}${r.host}님의 방`, r.is_secret ? "비밀방 · 비밀번호 필요" : "공개방", "입장",
      () => (r.is_secret ? askPassword(r) : joinPublic(r.id)))));

  const rows = mine.data || [];
  await fetchNames(rows.flatMap((r) => [r.host_id, r.guest_id]));
  $("mineBox").hidden = !rows.length;
  $("mineList").replaceChildren(...rows.map((r) => {
    const other = r.host_id === me.id ? r.guest_id : r.host_id;
    const title = r.status === "waiting" ? "상대 기다리는 중" : `vs ${nameOf(other)}`;
    return roomItem(title, `${r.is_public ? "공개방" : "🔒 비밀방"} · ${r.status === "waiting" ? "대기 중" : "게임 중"}`, "이어하기", () => goRoom(r.id));
  }));
}

function roomItem(title, meta, label, onClick) {
  const li = document.createElement("li");
  const info = document.createElement("div");
  info.className = "meta";
  const b = document.createElement("b");
  b.textContent = title;
  const s = document.createElement("span");
  s.textContent = meta;
  info.append(b, s);
  const btn = document.createElement("button");
  btn.className = "btn primary";
  btn.textContent = label;
  btn.onclick = onClick;
  li.append(info, btn);
  return li;
}

// 방 만들기: 공개방 / 비밀방
const isSecret = () => document.querySelector("input[name=kind]:checked").value === "secret";
document.querySelectorAll("input[name=kind]").forEach((el) => el.addEventListener("change", () => {
  $("pwInput").hidden = !isSecret();
  $("kindHint").textContent = isSecret()
    ? "비밀번호를 아는 사람과 초대받은 친구만 들어올 수 있어요."
    : "누구나 목록에서 바로 들어올 수 있어요.";
  if (isSecret()) $("pwInput").focus();
}));

$("createForm").onsubmit = async (e) => {
  e.preventDefault();
  const secret = isSecret();
  const pw = $("pwInput").value;
  if (secret && (pw.length < 4 || pw.length > 20)) return toast("비밀번호는 4~20자로 정해 주세요");
  const btn = $("createBtn");
  btn.disabled = true;
  const { data, error } = await supabase.rpc("omok_create", { p_public: !secret, p_password: secret ? pw : null });
  btn.disabled = false;
  if (error) return toast(errMsg(error));
  $("pwInput").value = "";
  goRoom(data.id);
};

// 입장. 서버는 {id} 또는 {error}를 돌려줌. 실패하면 오류 문장을, 성공하면 null을 돌려줌
async function joinRoom(id, password = null) {
  const { data, error } = await supabase.rpc("omok_join", { p_room: id, p_password: password });
  if (error) return errMsg(error);
  if (data?.error) return data.error;
  goRoom(data.id);
  return null;
}

async function joinPublic(id) {
  const err = await joinRoom(id);
  if (err) {
    toast(err);
    loadLobby();
  }
}

// 비밀방: 비밀번호 입력 창
let pwRoom = null;
function askPassword(r) {
  pwRoom = r;
  $("pwDlgHost").textContent = `${r.host}님의 방이에요. 비밀번호를 입력하세요.`;
  $("joinPwInput").value = "";
  $("pwErr").textContent = "";
  $("pwDlg").showModal();
  $("joinPwInput").focus();
}
$("pwForm").onsubmit = async (e) => {
  e.preventDefault();
  $("pwOk").disabled = true;
  const err = await joinRoom(pwRoom.id, $("joinPwInput").value);
  $("pwOk").disabled = false;
  if (err) {
    $("pwErr").textContent = err;
    $("joinPwInput").select();
    return;
  }
  $("pwDlg").close();
};
$("pwCancel").onclick = () => $("pwDlg").close();

// ---------- 게임방 ----------
async function openRoom(id) {
  clearInterval(lobbyTimer);
  $("lobby").hidden = true;
  $("roomView").hidden = false;
  if (room?.id !== id) {
    closeRoom();
    renderRoom();
  }
  const { data, error } = await supabase.from("omok_rooms").select("*").eq("id", id).maybeSingle();
  if (error || !data) {
    toast(error ? errMsg(error) : "방이 없어졌어요");
    return goLobby(true);
  }
  await applyRoom(data);
  if (!roomCh) subscribe(id);
}

async function refetch() {
  if (!room) return;
  const { data } = await supabase.from("omok_rooms").select("*").eq("id", room.id).maybeSingle();
  if (data) applyRoom(data);
}

function subscribe(id) {
  const ch = supabase.channel(`omok:${id}`, { config: { presence: { key: me.id } } });
  ch.on("postgres_changes", { event: "UPDATE", schema: "public", table: "omok_rooms", filter: `id=eq.${id}` },
      (p) => applyRoom(p.new))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "omok_invites", filter: `from_id=eq.${me.id}` },
      (p) => { if (p.new.room_id === id && p.new.status === "declined") toast(`${p.new.to_nick}님이 초대를 거절했어요`); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "omok_messages", filter: `room_id=eq.${id}` },
      (p) => addMessage(p.new, true))
    .on("presence", { event: "sync" }, () => {
      online = new Set(Object.keys(ch.presenceState()));
      renderPlayers();
    })
    .subscribe(async (status) => {
      if (status !== "SUBSCRIBED") return;
      await ch.track({ at: Date.now() });
      refetch(); // 구독 전에 놓친 변경이 있을 수 있음
      loadChat(id);
    });
  roomCh = ch;
  ping();
  pingTimer = setInterval(ping, 30000);
}

function ping() {
  if (room && room.status === "waiting" && room.host_id === me.id) supabase.rpc("omok_ping", { p_room: room.id });
}

function closeRoom() {
  if (roomCh) supabase.removeChannel(roomCh);
  roomCh = null;
  clearInterval(pingTimer);
  room = null;
  online = new Set();
  messages = [];
  $("chatList").replaceChildren();
  $("chatInput").value = "";
}

async function applyRoom(r) {
  if (!r || (room && r.id !== room.id)) return;
  if (room && r.version < room.version) return; // 늦게 도착한 옛날 상태
  const prev = room;
  room = r;
  await fetchNames([r.host_id, r.guest_id]);
  if (room !== r) return;

  if (prev) {
    const oppName = nameOf(opponentId());
    if (prev.status === "waiting" && r.status === "playing") toast(`${oppName}님이 들어왔어요`);
    if (prev.status !== "done" && r.status === "done" && r.end_reason === "leave" && r.closed_by !== me.id) toast(`${oppName}님이 나갔어요`);
    if (!prev.rematch_by && r.rematch_by && r.rematch_by !== me.id) toast(`${oppName}님이 다시하기를 원해요`);
    if (prev.status === "done" && r.status === "playing") toast("새 판을 시작해요. 흑/백이 바뀌었어요");
    if (!prev.closed_by && r.closed_by && r.closed_by !== me.id && r.end_reason !== "leave") toast(`${oppName}님이 방을 나갔어요`);
  }
  renderRoom();
  if (!prev || prev.guest_id !== r.guest_id) renderChat(); // 상대 닉네임이 새로 생김
}

const myColor = () => (!room ? null : room.black_id === me.id ? "b" : "w");
const opponentId = () => (!room ? null : room.host_id === me.id ? room.guest_id : room.host_id);
const whiteId = () => (!room ? null : room.black_id === room.host_id ? room.guest_id : room.host_id);

// ---------- 그리기 ----------
let cells = [];
function buildBoard() {
  const board = $("board");
  cells = [];
  for (let i = 0; i < N * N; i++) {
    const r = Math.floor(i / N), c = i % N;
    const el = document.createElement("button");
    el.className = "cell";
    if (c === 0) el.classList.add("c0");
    if (c === N - 1) el.classList.add("c14");
    if (r === 0) el.classList.add("r0");
    if (r === N - 1) el.classList.add("r14");
    if (STARS.has(i)) el.classList.add("star");
    el.setAttribute("aria-label", `${r + 1}행 ${c + 1}열`);
    el.innerHTML = '<span class="stone"></span>';
    el.onclick = () => place(i);
    board.appendChild(el);
    cells.push(el);
  }
}

function renderRoom() {
  const r = room;
  const board = $("board");
  const mine = myColor();
  const myTurn = r && r.status === "playing" && r.turn === mine;
  const winLine = r && r.status === "done" && r.end_reason === "five" ? fiveLine(r.board, r.last_move) : new Set();

  board.className = `board me-${mine || "b"}` + (myTurn && !busy ? " my-turn" : "");
  // 내가 흑이고 내 차례면 금수 자리에 ✕ 표시
  const showBans = myTurn && mine === "b";
  cells.forEach((el, i) => {
    const v = r ? r.board[i] : ".";
    const ban = showBans && v === "." ? forbiddenMove(r.board, i) : null;
    el.classList.toggle("b", v === "b");
    el.classList.toggle("w", v === "w");
    el.classList.toggle("can", v === "." && !ban);
    el.classList.toggle("ban", !!ban);
    el.title = ban ? `금수 (${ban})` : "";
    el.classList.toggle("last", !!r && r.last_move === i);
    el.classList.toggle("line", winLine.has(i));
  });

  $("roomKind").textContent = !r ? "" : r.is_public ? "공개방" : "🔒 비밀방";
  $("waitCover").hidden = !(r && r.status === "waiting");
  if (r) $("waitHint").textContent = r.is_public
    ? "열린 방 목록에서 누구나 들어올 수 있어요."
    : "비밀번호를 아는 사람만 들어올 수 있어요. 초대한 친구는 비밀번호 없이 들어와요.";
  $("resignBtn").hidden = !(r && r.status === "playing");

  const rb = $("rematchBtn");
  rb.hidden = !(r && r.status === "done");
  if (r && r.status === "done") {
    const gone = !!r.closed_by;
    rb.disabled = gone || r.rematch_by === me.id;
    rb.textContent = gone ? "상대가 나갔어요"
      : r.rematch_by === me.id ? "상대를 기다리는 중…"
      : r.rematch_by ? "다시하기 수락" : "다시하기";
  }

  const st = $("status");
  st.className = "status";
  if (!r) st.textContent = "불러오는 중…";
  else if (r.status === "waiting") st.textContent = "";
  else if (r.status === "playing") st.textContent = myTurn ? "내 차례예요" : "상대 차례예요";
  else if (r.winner === "draw") st.textContent = "무승부";
  else {
    const won = r.winner === mine;
    const why = { five: "오목 완성", resign: won ? "상대 기권" : "기권", leave: won ? "상대가 나감" : "나감" }[r.end_reason] || "";
    st.textContent = `${won ? "승리!" : "패배"}${why ? ` · ${why}` : ""}`;
    st.classList.add(won ? "win" : "lose");
  }
  renderPlayers();
}

function renderPlayers() {
  const r = room;
  const set = (el, id, isTurn) => {
    el.querySelector(".pname").textContent = id ? nameOf(id) : r?.status === "waiting" ? "기다리는 중…" : "—";
    el.classList.toggle("me", !!id && id === me?.id);
    el.classList.toggle("turn", !!isTurn);
    el.querySelector(".online").classList.toggle("on", !!id && online.has(id));
  };
  const playing = r?.status === "playing";
  set($("pBlack"), r?.black_id, playing && r.turn === "b");
  set($("pWhite"), r ? whiteId() : null, playing && r.turn === "w");
}

// 이긴 줄 찾기 (강조 표시용)
function fiveLine(board, idx) {
  if (idx == null) return new Set();
  const c = board[idx], r0 = Math.floor(idx / N), c0 = idx % N;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [idx];
    for (const s of [1, -1]) {
      for (let k = 1; ; k++) {
        const r = r0 + dr * k * s, cc = c0 + dc * k * s;
        if (r < 0 || r >= N || cc < 0 || cc >= N || board[r * N + cc] !== c) break;
        line.push(r * N + cc);
      }
    }
    if (line.length >= 5) return new Set(line);
  }
  return new Set();
}

// ---------- 렌주룰 흑 금수 (omok.sql 의 _omok_* 함수와 같은 규칙. 바꿀 때는 둘 다 바꿔야 해요) ----------
// 3-3, 4-4, 장목(6목 이상)은 금수. 정확히 다섯이 되면 금수보다 승리가 우선. 서버도 똑같이 막아요.
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
const cellAt = (b, r, c) => (r < 0 || r >= N || c < 0 || c >= N ? "#" : b[r * N + c]);
const putB = (b, r, c) => b.slice(0, r * N + c) + "b" + b.slice(r * N + c + 1);
function runOf(b, r, c, dr, dc, col) {
  let n = 0, p = 0;
  while (cellAt(b, r + dr * (p + 1), c + dc * (p + 1)) === col) p++;
  while (cellAt(b, r - dr * (n + 1), c - dc * (n + 1)) === col) n++;
  return [n, p];
}
function foursDir(b, r, c, dr, dc) {
  const pts = [];
  for (let k = -4; k <= 4; k++) {
    if (!k || cellAt(b, r + dr * k, c + dc * k) !== ".") continue;
    const [n, p] = runOf(putB(b, r + dr * k, c + dc * k), r, c, dr, dc, "b");
    if (n + p + 1 === 5 && k >= -n && k <= p) pts.push(k);
  }
  return pts.length === 2 && Math.abs(pts[0] - pts[1]) === 5 ? 1 : pts.length;
}
function openThreeDir(b, r, c, dr, dc, depth) {
  for (let k = -4; k <= 4; k++) {
    const rr = r + dr * k, cc = c + dc * k;
    if (!k || cellAt(b, rr, cc) !== ".") continue;
    const b2 = putB(b, rr, cc);
    const [n, p] = runOf(b2, r, c, dr, dc, "b");
    if (n + p + 1 !== 4 || k < -n || k > p) continue;
    if (cellAt(b2, r - dr * (n + 1), c - dc * (n + 1)) !== "." || cellAt(b2, r + dr * (p + 1), c + dc * (p + 1)) !== "."
      || cellAt(b2, r - dr * (n + 2), c - dc * (n + 2)) === "b" || cellAt(b2, r + dr * (p + 2), c + dc * (p + 2)) === "b") continue;
    if (!forbiddenAt(b2, rr, cc, depth + 1)) return true;
  }
  return false;
}
// (r,c)에 흑이 놓인 판 b에서 금수 이유('3-3' | '4-4' | '장목') 또는 null
function forbiddenAt(b, r, c, depth = 0) {
  let long = false;
  for (const [dr, dc] of DIRS) {
    const [n, p] = runOf(b, r, c, dr, dc, "b");
    if (n + p + 1 === 5) return null;
    if (n + p + 1 >= 6) long = true;
  }
  if (long) return "장목";
  const fours = DIRS.map(([dr, dc]) => foursDir(b, r, c, dr, dc));
  if (fours.reduce((a, x) => a + x, 0) >= 2) return "4-4";
  if (depth >= 3) return null;
  let threes = 0;
  for (let d = 0; d < 4; d++) {
    if (fours[d] === 0 && openThreeDir(b, r, c, DIRS[d][0], DIRS[d][1], depth) && ++threes >= 2) return "3-3";
  }
  return null;
}
// 빈 자리 idx에 흑을 두면 금수인지
const forbiddenMove = (board, idx) =>
  board[idx] !== "." ? null : forbiddenAt(putB(board, Math.floor(idx / N), idx % N), Math.floor(idx / N), idx % N);

// ---------- 행동 ----------
async function place(i) {
  if (!room || busy || room.status !== "playing" || room.turn !== myColor() || room.board[i] !== ".") return;
  const ban = myColor() === "b" && forbiddenMove(room.board, i);
  if (ban) return toast(`금수예요 (${ban})`);
  busy = true;
  // 바로 보이게 먼저 그려두고, 서버 결과로 다시 맞춤
  cells[i].classList.add(myColor());
  $("board").classList.remove("my-turn");
  const { data, error } = await supabase.rpc("omok_move", { p_room: room.id, p_idx: i });
  busy = false;
  if (error) {
    toast(errMsg(error));
    cells[i].classList.remove(myColor());
    return refetch();
  }
  applyRoom(data);
}

$("resignBtn").onclick = async () => {
  if (!confirm("기권할까요?")) return;
  const { data, error } = await supabase.rpc("omok_resign", { p_room: room.id });
  if (error) return toast(errMsg(error));
  applyRoom(data);
};

$("rematchBtn").onclick = async () => {
  const { data, error } = await supabase.rpc("omok_rematch", { p_room: room.id });
  if (error) return toast(errMsg(error));
  applyRoom(data);
};

$("leaveBtn").onclick = async () => {
  if (!room) return goLobby();
  if (room.status === "playing" && !confirm("지금 나가면 기권패가 돼요. 나갈까요?")) return;
  const { error } = await supabase.rpc("omok_leave", { p_room: room.id });
  if (error) return toast(errMsg(error));
  goLobby();
};

$("inviteForm").onsubmit = async (e) => {
  e.preventDefault();
  const nick = $("inviteInput").value.trim();
  if (!nick) return;
  const { error } = await supabase.rpc("omok_invite", { p_room: room.id, p_nick: nick });
  if (error) return toast(errMsg(error));
  $("inviteInput").value = "";
  toast(`${nick}님에게 초대를 보냈어요`);
};

// ---------- 방 채팅 ----------
let messages = [];          // id 순서로 정렬, 보내는 중인 내 메시지는 id 대신 tmp
let chatVisible = true;
new IntersectionObserver(([e]) => { chatVisible = e.isIntersecting; }).observe($("chatList"));

async function loadChat(id) {
  const { data, error } = await supabase.from("omok_messages").select("id, room_id, sender_id, body, created_at")
    .eq("room_id", id).order("id", { ascending: false }).limit(100);
  if (error || room?.id !== id) return;
  const pending = messages.filter((m) => m.tmp);
  const byId = new Map(messages.filter((m) => !m.tmp).map((m) => [m.id, m]));
  data.forEach((m) => byId.set(m.id, m));
  messages = [...byId.values()].sort((a, b) => a.id - b.id).concat(pending);
  renderChat(true);
}

function addMessage(m, live = false) {
  if (!room || m.room_id !== room.id || messages.some((x) => x.id === m.id)) return;
  const pending = messages.filter((x) => x.tmp);
  messages = messages.filter((x) => !x.tmp).concat(m).sort((a, b) => a.id - b.id).concat(pending);
  const atBottom = isChatAtBottom();
  renderChat(atBottom || m.sender_id === me.id);
  if (live && m.sender_id !== me.id && (!chatVisible || document.hidden)) {
    toast(`${nameOf(m.sender_id)}: ${m.body.length > 40 ? m.body.slice(0, 40) + "…" : m.body}`);
  }
}

function isChatAtBottom() {
  const el = $("chatList");
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
}

const hhmm = (t) => new Date(t).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });

function renderChat(scroll = false) {
  const list = $("chatList");
  const keepBottom = scroll || isChatAtBottom();
  list.replaceChildren(...messages.map((m, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const mine = m.sender_id === me.id;
    const li = document.createElement("li");
    li.className = (mine ? "mine" : "") + (m.tmp ? " pending" : "") + (prev && prev.sender_id !== m.sender_id ? " gap" : "");
    if (!mine && prev?.sender_id !== m.sender_id) {
      const who = document.createElement("span");
      who.className = "chat-who";
      who.textContent = nameOf(m.sender_id);
      li.appendChild(who);
    }
    const bubble = document.createElement("span");
    bubble.className = "chat-bubble";
    bubble.textContent = m.body;
    li.appendChild(bubble);
    // 같은 사람이 같은 분에 연달아 보낸 메시지는 마지막에만 시간 표시
    const sameNext = next && next.sender_id === m.sender_id && !m.tmp && !next.tmp && hhmm(next.created_at) === hhmm(m.created_at);
    if (!m.tmp && !sameNext) {
      const time = document.createElement("span");
      time.className = "chat-time";
      time.textContent = hhmm(m.created_at);
      li.appendChild(time);
    }
    return li;
  }));
  if (keepBottom) list.scrollTop = list.scrollHeight;
}

$("chatForm").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("chatInput");
  const body = input.value.trim();
  if (!body || !room) return;
  input.value = "";
  const tmp = { tmp: Date.now() + Math.random(), sender_id: me.id, body, room_id: room.id };
  messages.push(tmp);
  renderChat(true);
  const { data, error } = await supabase.rpc("omok_chat", { p_room: tmp.room_id, p_body: body });
  messages = messages.filter((m) => m !== tmp);
  if (error) {
    renderChat();
    toast(errMsg(error));
    if (!input.value) input.value = body; // 못 보낸 내용 돌려놓기
    return;
  }
  if (room?.id === data.room_id && !messages.some((m) => m.id === data.id)) {
    messages = messages.filter((m) => !m.tmp).concat(data).sort((a, b) => a.id - b.id).concat(messages.filter((m) => m.tmp));
  }
  renderChat(true);
};

// ---------- 닉네임 ----------
async function fetchNames(ids) {
  const need = [...new Set(ids.filter((x) => x && !names[x]))];
  if (!need.length) return;
  const { data } = await supabase.from("profiles").select("id, nickname").in("id", need);
  (data || []).forEach((p) => { names[p.id] = p.nickname; });
}
const nameOf = (id) => names[id] || "…";
