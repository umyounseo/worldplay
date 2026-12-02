// 위키 스피드런: 혼자 하기 + 같이 하기(N명 방)
// 혼자 하기 기록은 localStorage → 계정(game_stats) 동기화 (auth.js의 STATS_KEYS)
// 같이 하기는 wiki.sql의 함수로 방/진행을 관리하고, Supabase Realtime으로 서로의 진행을 실시간으로 봐요.
import { supabase, onUser, errorMessage } from "../../assets/auth.js";
import { mountChat } from "../../assets/room-chat.js";
import { LEVELS, pickProblem, summaryOf, fetchPage, cleanHtml, fmtTime, wikiUrl } from "./wiki.js";

const $ = (id) => document.getElementById(id);
const errMsg = (e) => (e?.code === "P0001" ? e.message : errorMessage(e));

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2400);
}

function show(view) {
  const changed = $(view).hidden; // 이미 보이는 화면이면 스크롤 그대로 (채팅 치다가 위로 튀지 않게)
  for (const v of ["home", "room", "play"]) $(v).hidden = v !== view;
  if (changed) window.scrollTo(0, 0);
}

// ---------- 시작 / 화면 전환 ----------
let me = null;
onUser((user) => {
  if (!user || me) return;
  me = user;
  route();
});
window.addEventListener("popstate", route);
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !me) return;
  if (room) refreshRoom();
  else if (!$("home").hidden) loadLobby();
});

function route() {
  const id = new URLSearchParams(location.search).get("room");
  if (id) openRoom(id);
  else {
    closeRoom();
    showHome();
  }
}
function goRoom(id, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", `${location.pathname}?room=${id}`);
  route();
}
function goHome(replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", location.pathname);
  route();
}

// ======================================================================
// 혼자 하기
// ======================================================================
const KEY = "wp-wiki-stats";
const fresh = () => ({ v: 1, played: 0, cleared: 0, best: {}, recent: [], current: null });
let S = loadStats();
let cloudTimer = null;
function loadStats() {
  try { return Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return fresh(); }
}
function saveStats() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {}
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(pushCloud, 1500);
}
function pushCloud() {
  clearTimeout(cloudTimer);
  cloudTimer = null;
  window.dispatchEvent(new CustomEvent("wp-stats-saved", { detail: { key: KEY, value: S } }));
}
window.addEventListener("pagehide", () => { if (cloudTimer) pushCloud(); });
window.addEventListener("wp-stats-synced", () => {
  if (run) return; // 플레이 중이면 지금 판을 지킴
  S = loadStats();
  renderHome();
});

let problem = null;   // 미리보기 중인 문제 { from, to, level, summary }
let picking = false;
let lobbyTimer = null;

const soloLevel = () => document.querySelector("input[name=level]:checked").value;
function renderLevelHint() { $("levelHint").textContent = LEVELS[soloLevel()].hint; }
document.querySelectorAll("input[name=level]").forEach((el) => el.addEventListener("change", () => {
  renderLevelHint();
  if (problem && problem.level !== soloLevel()) { problem = null; $("problem").hidden = true; }
}));

function showHome() {
  stopRun();
  show("home");
  renderLevelHint();
  renderHome();
  loadLobby();
  clearInterval(lobbyTimer);
  lobbyTimer = setInterval(() => { if (!document.hidden && !$("home").hidden) loadLobby(); }, 5000);
}

function renderHome() {
  $("stPlayed").textContent = S.played;
  $("stCleared").textContent = S.cleared;
  const bests = Object.values(S.best);
  $("stBestClicks").textContent = bests.length ? Math.min(...bests.map((b) => b.clicks)) : "-";
  $("stBestTime").textContent = bests.length ? fmtTime(Math.min(...bests.map((b) => b.ms))) : "-";
  $("recent").replaceChildren(...S.recent.map((r) => {
    const li = document.createElement("li");
    const route = document.createElement("span");
    route.className = "route";
    route.textContent = `${r.from} → ${r.to}`;
    const res = document.createElement("span");
    res.className = "res" + (r.ok ? "" : " fail");
    res.textContent = r.ok ? `${LEVELS[r.level]?.name || ""} · ${r.clicks}클릭 · ${fmtTime(r.ms)}` : `${LEVELS[r.level]?.name || ""} · 포기`;
    li.append(route, res);
    return li;
  }));
  const cur = S.current;
  $("resumeBtn").hidden = !cur;
  if (cur) $("resumeBtn").textContent = `이어하기 (${cur.to}까지 · ${cur.clicks}클릭)`;
}

async function newProblem() {
  if (picking) return;
  picking = true;
  $("newBtn").disabled = $("rerollBtn").disabled = true;
  $("pickMsg").textContent = "문제 고르는 중…";
  try {
    const lv = soloLevel();
    const p = await pickProblem(lv);
    const summary = await summaryOf(p.to);
    problem = { ...p, level: lv, summary };
    $("pFrom").textContent = p.from;
    $("pTo").textContent = p.to;
    renderSummary($("pSummary"), summary);
    $("problem").hidden = false;
    $("pickMsg").textContent = "";
  } catch (e) {
    $("pickMsg").textContent = e.message || "문제를 고르지 못했어요.";
  } finally {
    picking = false;
    $("newBtn").disabled = $("rerollBtn").disabled = false;
  }
}

function renderSummary(el, s) {
  el.replaceChildren();
  if (!s) return;
  if (s.thumb) {
    const img = document.createElement("img");
    img.src = s.thumb;
    img.alt = "";
    el.appendChild(img);
  }
  const p = document.createElement("p");
  p.textContent = s.extract || "설명이 없는 문서예요.";
  el.appendChild(p);
}

$("newBtn").onclick = () => {
  if (S.current && !confirm("하던 판이 있어요. 새 문제를 받으면 그 판은 포기로 기록돼요. 계속할까요?")) return;
  if (S.current) recordSoloGiveUp(S.current);
  renderHome();
  newProblem();
};
$("rerollBtn").onclick = newProblem;
$("goBtn").onclick = () => problem && startSolo(problem);
$("resumeBtn").onclick = () => {
  if (!S.current) return;
  run = { ...S.current, mode: "solo" };
  enterPlay();
  openPage(run.path[run.path.length - 1] || run.from, false);
};

function startSolo(p) {
  if (S.current) recordSoloGiveUp(S.current);
  run = { mode: "solo", level: p.level, from: p.from, to: p.to, summary: p.summary || null, path: [], clicks: 0, startedAt: Date.now() };
  S.played += 1;
  S.current = soloSnapshot();
  saveStats();
  problem = null;
  $("problem").hidden = true;
  enterPlay();
  openPage(p.from, true);
}
const soloSnapshot = () => ({ level: run.level, from: run.from, to: run.to, summary: run.summary, path: run.path, clicks: run.clicks, startedAt: run.startedAt });

function recordSoloGiveUp(g) {
  S.recent = [{ from: g.from, to: g.to, level: g.level, ok: false, clicks: g.clicks, ms: Date.now() - g.startedAt }, ...S.recent].slice(0, 8);
  S.current = null;
  saveStats();
}

let lastResult = null;
function finishSolo(ok) {
  const g = run;
  const ms = Date.now() - g.startedAt;
  stopTimer();
  $("timer").textContent = fmtTime(ms);
  if (ok) {
    S.cleared += 1;
    const b = S.best[g.level];
    S.best[g.level] = { clicks: Math.min(b?.clicks ?? Infinity, g.clicks), ms: Math.min(b?.ms ?? Infinity, ms) };
    S.recent = [{ from: g.from, to: g.to, level: g.level, ok: true, clicks: g.clicks, ms }, ...S.recent].slice(0, 8);
    S.current = null;
    saveStats();
  } else {
    recordSoloGiveUp(g);
  }
  lastResult = { ok, from: g.from, to: g.to, level: g.level, summary: g.summary, clicks: g.clicks, ms, path: [...g.path] };
  run = null;

  $("resTitle").textContent = ok ? "🎉 도착!" : "포기했어요";
  $("resMsg").textContent = ok
    ? `${g.clicks}번 클릭 · ${fmtTime(ms)} 만에 '${g.to}'에 도착했어요.`
    : `목표는 '${g.to}'였어요. 지나온 길:`;
  renderCrumbs($("resPath"), lastResult.path);
  $("shareBtn").hidden = !ok;
  $("resultDlg").showModal();
}

$("shareBtn").onclick = async () => {
  if (!lastResult) return;
  const r = lastResult;
  const text = `WorldPlay 위키 스피드런 🏃 (${LEVELS[r.level].name})\n${r.from} → ${r.to}\n${r.clicks}클릭 · ${fmtTime(r.ms)}\n${r.path.join(" → ")}`;
  try {
    await navigator.clipboard.writeText(text);
    toast("결과를 복사했어요");
  } catch {
    prompt("결과를 복사하세요", text);
  }
};
$("retryBtn").onclick = () => {
  if (!lastResult) return;
  $("resultDlg").close();
  startSolo({ from: lastResult.from, to: lastResult.to, level: lastResult.level, summary: lastResult.summary });
};
$("nextBtn").onclick = () => {
  $("resultDlg").close();
  showHome();
  newProblem();
};
$("resultDlg").addEventListener("cancel", () => setTimeout(showHome, 0));

// ======================================================================
// 플레이 (혼자/같이 공용)
// ======================================================================
// run: { mode: "solo"|"multi", from, to, level, summary, path, clicks, startedAt(내 시계 기준 ms), roomId?, round?, done? }
let run = null;
let loadingPage = false;
let timerId = null;
let countdownId = null;
let loadSeq = 0;

function stopTimer() { clearInterval(timerId); timerId = null; }
function stopRun() {
  stopTimer();
  clearInterval(countdownId);
  $("countdown").hidden = true;
  loadSeq++;
  run = null;
}

function enterPlay() {
  $("goalBtn").textContent = run.to;
  $("clicks").textContent = run.clicks;
  $("race").hidden = run.mode !== "multi";
  if (run.mode === "multi") renderRace();
  renderCrumbs();
  show("play");
  stopTimer();
  const tick = () => { if (run && !run.done) $("timer").textContent = fmtTime(Date.now() - run.startedAt); };
  tick();
  timerId = setInterval(tick, 250);
}

function renderCrumbs(el = $("crumbs"), path = run?.path || []) {
  el.replaceChildren(...path.map((t) => {
    const li = document.createElement("li");
    li.textContent = t;
    return li;
  }));
}

// push: 새로 지나온 문서로 경로에 추가할지 (뒤로 가기·이어하기면 false)
async function openPage(title, push) {
  const seq = ++loadSeq;
  const myRun = run;
  loadingPage = true;
  $("loading").hidden = false;
  $("content").classList.add("dim");
  $("backBtn").disabled = true;
  try {
    const page = await fetchPage(title);
    if (seq !== loadSeq || run !== myRun || !run) return;
    if (push || !run.path.length) run.path.push(page.title);
    else run.path[run.path.length - 1] = page.title;

    $("articleTitle").textContent = page.title;
    $("sourceLink").href = wikiUrl(page.title);
    $("content").replaceChildren(cleanHtml(page.html));
    renderCrumbs();
    window.scrollTo(0, 0);

    if (run.mode === "solo") {
      S.current = soloSnapshot();
      saveStats();
      if (page.title === run.to) finishSolo(true);
    } else {
      reportProgress(myRun, page.title);
    }
  } catch (e) {
    if (seq !== loadSeq) return;
    toast(e.message || "문서를 불러오지 못했어요");
    // 실패한 이동은 클릭으로 치지 않음
    if (push && run) { run.clicks = Math.max(0, run.clicks - 1); $("clicks").textContent = run.clicks; }
  } finally {
    if (seq === loadSeq) {
      loadingPage = false;
      $("loading").hidden = true;
      $("content").classList.remove("dim");
      $("backBtn").disabled = !run || run.path.length < 2;
    }
  }
}

$("content").addEventListener("click", (e) => {
  const a = e.target.closest("a");
  if (!a) return;
  e.preventDefault();
  if (a.dataset.wiki) {
    if (!run || run.done || loadingPage) return;
    run.clicks += 1;
    $("clicks").textContent = run.clicks;
    openPage(a.dataset.wiki, true);
  } else if (a.dataset.anchor) {
    // 각주 등 같은 문서 안 이동 (클릭으로 안 셈)
    const target = $("content").querySelector(`[id="${CSS.escape(a.dataset.anchor)}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("flash");
      setTimeout(() => target.classList.remove("flash"), 1200);
    }
  }
});

$("backBtn").onclick = () => {
  if (!run || run.done || loadingPage || run.path.length < 2) return;
  run.clicks += 1;
  $("clicks").textContent = run.clicks;
  run.path.pop();
  openPage(run.path[run.path.length - 1], false);
};

$("giveUpBtn").onclick = async () => {
  if (!run || run.done || !confirm("포기할까요?")) return;
  if (run.mode === "solo") return finishSolo(false);
  const myRun = run;
  const { error } = await supabase.rpc("wiki_giveup", { p_room: myRun.roomId });
  if (error) return toast(errMsg(error));
  multiRunOver(myRun, "포기했어요. 다른 사람들을 기다려요");
};

$("goalBtn").onclick = async () => {
  if (!run) return;
  $("goalTitle").textContent = `목표: ${run.to}`;
  if (!run.summary) run.summary = await summaryOf(run.to);
  renderSummary($("goalSummary"), run.summary);
  $("goalDlg").showModal();
};

// ======================================================================
// 같이 하기 — 로비
// ======================================================================
const isSecretKind = () => document.querySelector("input[name=kind]:checked").value === "secret";
document.querySelectorAll("input[name=kind]").forEach((el) => el.addEventListener("change", () => {
  $("pwInput").hidden = !isSecretKind();
  if (isSecretKind()) $("pwInput").focus();
}));

async function loadLobby() {
  const [open, mine] = await Promise.all([
    supabase.rpc("wiki_open_rooms"),
    supabase.from("wiki_players").select("room_id").eq("user_id", me.id).limit(1),
  ]);
  const myRoom = mine.data?.[0]?.room_id;
  $("myRoomBtn").hidden = !myRoom;
  $("myRoomBtn").onclick = () => myRoom && goRoom(myRoom);
  if (open.error) {
    $("openList").replaceChildren();
    $("openEmpty").textContent = errMsg(open.error);
    return;
  }
  $("openEmpty").textContent = "지금 열린 방이 없어요.";
  $("openList").replaceChildren(...open.data.map((r) => {
    const li = document.createElement("li");
    const info = document.createElement("div");
    info.className = "meta";
    const b = document.createElement("b");
    b.textContent = `${r.is_secret ? "🔒 " : ""}${r.host}님의 방`;
    const s = document.createElement("span");
    s.textContent = `${r.players}/${r.max_players}명 · ${r.status === "done" ? "판 끝남 (다음 판 대기)" : "대기 중"}`;
    info.append(b, s);
    const btn = document.createElement("button");
    btn.className = "btn primary";
    btn.textContent = "입장";
    btn.onclick = () => (r.is_secret ? askPassword(r) : joinRoom(r.id).then((err) => err && (toast(err), loadLobby())));
    li.append(info, btn);
    return li;
  }));
}

$("createForm").onsubmit = async (e) => {
  e.preventDefault();
  const secret = isSecretKind();
  const pw = $("pwInput").value;
  if (secret && (pw.length < 4 || pw.length > 20)) return toast("비밀번호는 4~20자로 정해 주세요");
  $("createBtn").disabled = true;
  const { data, error } = await supabase.rpc("wiki_create", { p_public: !secret, p_password: secret ? pw : null, p_max: Number($("maxSel").value) });
  $("createBtn").disabled = false;
  if (error) return toast(errMsg(error));
  $("pwInput").value = "";
  goRoom(data.id);
};

// 성공하면 null, 실패하면 오류 문장
async function joinRoom(id, password = null) {
  const { data, error } = await supabase.rpc("wiki_join", { p_room: id, p_password: password });
  if (error) return errMsg(error);
  if (data?.error) return data.error;
  goRoom(data.id);
  return null;
}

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

// ======================================================================
// 같이 하기 — 방
// ======================================================================
let room = null;
let players = [];
let paths = {};
let online = new Set();
let roomCh = null;
let pingTimer = null;
let clockOffset = 0;   // 서버 시각 - 내 시계 (ms)

async function syncClock() {
  const t0 = Date.now();
  const { data } = await supabase.rpc("wiki_now");
  const t1 = Date.now();
  if (data) clockOffset = Date.parse(data) - (t0 + t1) / 2;
}
const serverToLocal = (iso) => Date.parse(iso) - clockOffset;

async function openRoom(id) {
  clearInterval(lobbyTimer);
  if (room?.id !== id) closeRoom();
  const { data: r, error } = await supabase.from("wiki_rooms").select("*").eq("id", id).maybeSingle();
  if (error || !r) {
    toast(error ? errMsg(error) : "방을 찾을 수 없어요");
    return goHome(true);
  }
  await syncClock();
  room = r;
  await loadPlayers();
  if (room.status === "done") await loadPaths();
  if (!roomCh) subscribe(id);
  if (!chat) chat = mountChat({ supabase, me, table: "wiki_messages", rpc: "wiki_chat", roomId: id, root: $("chatPanel") });
  decideView(null);
}

async function refreshRoom() {
  if (!room) return;
  const { data } = await supabase.from("wiki_rooms").select("*").eq("id", room.id).maybeSingle();
  if (data) applyRoom(data);
  else {
    toast("방에서 나왔어요");
    goHome(true);
  }
}

async function loadPlayers() {
  if (!room) return;
  const { data } = await supabase.from("wiki_players").select("*").eq("room_id", room.id).order("joined_at");
  if (data) players = data;
}
async function loadPaths() {
  if (!room) return;
  const { data } = await supabase.from("wiki_paths").select("user_id, path").eq("room_id", room.id);
  paths = Object.fromEntries((data || []).map((p) => [p.user_id, p.path]));
}

function subscribe(id) {
  const ch = supabase.channel(`wiki:${id}`, { config: { presence: { key: me.id } } });
  ch.on("postgres_changes", { event: "UPDATE", schema: "public", table: "wiki_rooms", filter: `id=eq.${id}` },
      (p) => applyRoom(p.new))
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "wiki_players", filter: `room_id=eq.${id}` },
      async () => { await loadPlayers(); renderAll(); })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "wiki_players", filter: `room_id=eq.${id}` },
      (p) => onPlayerUpdate(p.new))
    .on("presence", { event: "sync" }, () => {
      online = new Set(Object.keys(ch.presenceState()));
      renderAll();
    })
    .subscribe(async (status) => {
      if (status !== "SUBSCRIBED") return;
      await ch.track({ at: Date.now() });
      refreshRoom(); // 구독 전에 놓친 변경이 있을 수 있음
    });
  roomCh = ch;
  // 방에 있다는 신호 (await 해야 실제로 요청이 나가요)
  pingTimer = setInterval(async () => { if (room) await supabase.rpc("wiki_ping", { p_room: room.id }); }, 30000);
}

let chat = null;   // 방 채팅 (assets/room-chat.js)
function closeRoom() {
  if (roomCh) supabase.removeChannel(roomCh);
  chat?.destroy();
  chat = null;
  roomCh = null;
  clearInterval(pingTimer);
  if (run?.mode === "multi") stopRun();
  room = null;
  players = [];
  paths = {};
  online = new Set();
}

async function applyRoom(r) {
  if (!room || r.id !== room.id || r.version < room.version) return;
  const prev = room;
  room = r;
  await loadPlayers();
  if (room !== r) return;
  if (r.status === "done" && prev.status !== "done") await loadPaths();
  decideView(prev);
}

function onPlayerUpdate(p) {
  const i = players.findIndex((x) => x.user_id === p.user_id);
  if (i < 0) return;
  const before = players[i];
  players[i] = p;
  if (before.status === "playing" && p.status === "finished" && p.user_id !== me.id) {
    toast(`🏁 ${p.nick}님이 도착했어요 (${fmtTime(p.finished_ms)})`);
  }
  renderAll();
}

const myRow = () => players.find((p) => p.user_id === me.id);
const isHost = () => room && room.host_id === me.id;

// 방 상태에 맞춰 화면 고르기
function decideView(prev) {
  if (!room) return;
  const mine = myRow();
  if (!mine) {
    toast("방에서 나왔어요");
    return goHome(true);
  }
  if (prev && prev.status === "playing" && room.status === "done" && run?.mode === "multi" && !run.done) {
    toast("판이 끝났어요");
  }
  if (room.status === "playing" && mine.status === "playing") {
    if (run?.mode === "multi" && run.round === room.round) { renderAll(); return; }
    // 새로 열었거나(새로고침) 같은 판이면 이어 달리기, 새 판이면 처음부터
    return startMultiRun(!prev || prev.round === room.round);
  }
  if (run?.mode === "multi") stopRun();
  show("room");
  renderAll();
}

// 새 판 시작 (또는 새로고침 후 이어 달리기)
async function startMultiRun(resume) {
  stopRun();
  run = {
    mode: "multi", roomId: room.id, round: room.round, from: room.from_title, to: room.to_title, level: room.level,
    summary: null, path: [], clicks: 0, startedAt: serverToLocal(room.started_at), done: false,
  };
  const myRun = run;
  const mine = myRow();
  if (mine && resume) {
    // 이어 달리기: 내 경로와 클릭 수 복원
    const { data } = await supabase.from("wiki_paths").select("path").eq("room_id", room.id).eq("user_id", me.id).maybeSingle();
    if (run !== myRun) return;
    run.path = data?.path || [];
    run.clicks = mine.clicks;
  }
  $("content").replaceChildren();
  $("articleTitle").textContent = "";
  enterPlay();
  const go = () => openPage(run.path[run.path.length - 1] || run.from, !run.path.length);
  if (Date.now() >= run.startedAt) return go();
  // 카운트다운
  const cd = $("countdown");
  cd.hidden = false;
  $("articleTitle").textContent = `${run.from} → ${run.to}`;
  const step = () => {
    if (run !== myRun) { clearInterval(countdownId); cd.hidden = true; return; }
    const left = run.startedAt - Date.now();
    if (left <= 0) {
      clearInterval(countdownId);
      cd.hidden = true;
      go();
      return;
    }
    cd.textContent = Math.ceil(left / 1000);
  };
  step();
  clearInterval(countdownId);
  countdownId = setInterval(step, 100);
}

async function reportProgress(myRun, title) {
  const { data, error } = await supabase.rpc("wiki_progress", { p_room: myRun.roomId, p_title: title, p_clicks: myRun.clicks });
  if (run !== myRun) return;
  if (error) return toast(errMsg(error));
  const i = players.findIndex((x) => x.user_id === me.id);
  if (i >= 0) players[i] = data;
  if (data.status === "finished") {
    const rank = players.filter((p) => p.status === "finished").length;
    multiRunOver(myRun, `🎉 도착! ${rank}등 · ${fmtTime(data.finished_ms)} · ${data.clicks}클릭`);
  } else {
    renderRace();
  }
}

// 내 달리기가 끝남 (도착/포기): 방 화면에서 다른 사람들을 지켜봄
function multiRunOver(myRun, msg) {
  if (run !== myRun) return;
  run.done = true;
  stopTimer();
  toast(msg);
  run = null;
  show("room");
  renderAll();
}

function renderAll() {
  if (!room) return;
  if (!$("room").hidden) renderRoom();
  if (!$("play").hidden && run?.mode === "multi") renderRace();
}

const statusText = (p) => ({
  waiting: "대기 중",
  playing: `달리는 중 · ${p.clicks}클릭`,
  finished: `도착 ${fmtTime(p.finished_ms)} · ${p.clicks}클릭`,
  gaveup: `포기 · ${p.clicks}클릭`,
}[p.status] || "");

// 순위: 도착(시간 → 클릭) > 달리는 중(클릭 많은 순) > 포기 > 대기
function ranked() {
  const order = { finished: 0, playing: 1, gaveup: 2, waiting: 3 };
  return [...players].sort((a, b) =>
    order[a.status] - order[b.status]
    || (a.status === "finished" ? a.finished_ms - b.finished_ms || a.clicks - b.clicks : 0)
    || (a.status === "playing" ? b.clicks - a.clicks : 0)
    || Date.parse(a.joined_at) - Date.parse(b.joined_at));
}

function renderRoom() {
  const r = room;
  const playing = r.status === "playing";
  $("roomKind").textContent = r.is_public ? "공개방" : "🔒 비밀방";
  $("roomCount").textContent = `${players.length}/${r.max_players}명`;
  $("roomTitle").textContent = r.status === "waiting" ? "대기실" : playing ? `${r.round}판 진행 중` : `${r.round}판 결과`;
  $("roomSub").textContent = r.status === "waiting"
    ? (isHost() ? "2명 이상 모이면 시작할 수 있어요." : "방장이 시작하기를 기다리는 중이에요.")
    : playing ? "먼저 도착한 사람이 이겨요." : (isHost() ? "다음 판을 시작할 수 있어요." : "방장이 다음 판을 시작하기를 기다리는 중이에요.");

  $("hostPanel").hidden = !isHost();
  $("hostPanel").querySelector(".seg").hidden = playing;
  $("startBtn").hidden = playing;
  $("startBtn").textContent = r.status === "done" ? "다음 판 시작" : "게임 시작";
  $("startBtn").disabled = players.length < 2 || startingRound;
  $("endBtn").hidden = !playing;

  $("problemBox").hidden = r.round === 0;
  $("rFrom").textContent = r.from_title || "";
  $("rTo").textContent = r.to_title || "";
  $("rejoinBtn").hidden = !(playing && myRow()?.status === "playing");

  $("playersTitle").textContent = r.round === 0 || r.status === "waiting" ? "참가자" : playing ? "실시간 순위" : "순위";
  let rank = 0;
  $("players").replaceChildren(...ranked().map((p) => {
    const li = document.createElement("li");
    if (p.status === "finished") li.classList.add("done");
    const head = document.createElement("div");
    head.className = "p-head";
    const no = document.createElement("span");
    no.className = "p-rank";
    no.textContent = p.status === "finished" ? `${++rank}` : "";
    const name = document.createElement("span");
    name.className = "p-name";
    name.textContent = `${p.nick}${p.user_id === r.host_id ? " 👑" : ""}${p.user_id === me.id ? " (나)" : ""}`;
    const dot = document.createElement("i");
    dot.className = "online" + (online.has(p.user_id) ? " on" : "");
    dot.title = online.has(p.user_id) ? "접속 중" : "접속 안 함";
    const st = document.createElement("span");
    st.className = "p-status";
    st.textContent = r.round === 0 ? "" : statusText(p);
    head.append(no, name, dot, st);
    li.appendChild(head);
    if (r.status === "done" && paths[p.user_id]?.length) {
      const path = document.createElement("ol");
      path.className = "crumbs p-path";
      renderCrumbs(path, paths[p.user_id]);
      li.appendChild(path);
    }
    return li;
  }));
}

// 플레이 화면 위쪽의 다른 사람 진행 상황 (경로는 판이 끝나야 공개)
function renderRace() {
  $("race").replaceChildren(...ranked().filter((p) => p.status !== "waiting").map((p) => {
    const chip = document.createElement("span");
    chip.className = "race-chip " + p.status + (p.user_id === me.id ? " me" : "");
    chip.textContent = `${p.status === "finished" ? "🏁 " : p.status === "gaveup" ? "🏳️ " : ""}${p.nick} · ${
      p.status === "finished" ? fmtTime(p.finished_ms) : `${p.clicks}클릭`}`;
    return chip;
  }));
}

let startingRound = false;
$("startBtn").onclick = async () => {
  if (!isHost() || startingRound) return;
  const lv = document.querySelector("input[name=rlevel]:checked").value;
  startingRound = true;
  $("startBtn").disabled = true;
  $("hostMsg").textContent = "문제 고르는 중…";
  try {
    const p = await pickProblem(lv);
    const { data, error } = await supabase.rpc("wiki_start", { p_room: room.id, p_from: p.from, p_to: p.to, p_level: lv });
    if (error) throw new Error(errMsg(error));
    $("hostMsg").textContent = "";
    applyRoom(data);
  } catch (e) {
    $("hostMsg").textContent = e.message || "시작하지 못했어요";
  } finally {
    startingRound = false;
    if (room) renderAll();
  }
};

$("endBtn").onclick = async () => {
  if (!confirm("판을 끝낼까요? 아직 도착하지 못한 사람은 포기로 기록돼요.")) return;
  const { error } = await supabase.rpc("wiki_end", { p_room: room.id });
  if (error) toast(errMsg(error));
};

$("rejoinBtn").onclick = () => decideView(null);

$("leaveBtn").onclick = async () => {
  if (!room) return goHome();
  const racing = room.status === "playing" && myRow()?.status === "playing";
  if (racing && !confirm("게임 중이에요. 나가면 이번 판은 포기돼요. 나갈까요?")) return;
  const { error } = await supabase.rpc("wiki_leave", { p_room: room.id });
  if (error) return toast(errMsg(error));
  goHome();
};
