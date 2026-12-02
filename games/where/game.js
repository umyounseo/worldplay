// 어디게? (위치 맞히기): 혼자 하기 + 같이 하기(N명 방)
// 사진: Mapillary (MapillaryJS 뷰어), 지도: Leaflet + OpenStreetMap
// 같이 하기는 geo.sql의 함수로 진행하고, 거리·점수는 서버가 계산해요. 정답 좌표는 라운드가 끝나야 공개돼요.
import { supabase, onUser, errorMessage } from "../../assets/auth.js";
import { mountChat } from "../../assets/room-chat.js";
import { hasToken, token, pickLocations, distance, pointsFor, fmtDist } from "./geo.js";

/* global L, mapillary */
const $ = (id) => document.getElementById(id);
const errMsg = (e) => (e?.code === "P0001" ? e.message : e?.message && !e.code ? e.message : errorMessage(e));
const fmt = (n) => Math.round(n).toLocaleString("ko-KR");
const fmtTime = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const ROUNDS = 5;
const REVEAL_MS = 10000;
const COLORS = ["#2f6fe0", "#d93025", "#3a9d5d", "#d4a72c", "#8a5cff", "#e8710a", "#00a3a3", "#c2185b"];

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove("show"), 2400);
}

function show(view) {
  const changed = $(view).hidden; // 이미 보이는 화면이면 스크롤 그대로 (채팅 치다가 위로 튀지 않게)
  for (const v of ["home", "room", "play"]) $(v).hidden = v !== view;
  document.body.classList.toggle("playing", view === "play");
  if (view === "play") {
    requestAnimationFrame(() => {
      guessMap?.invalidateSize();
      viewer?.resize();
    });
  } else if (changed) {
    window.scrollTo(0, 0);
  }
}

// ======================================================================
// 지도 (Leaflet)
// ======================================================================
let guessMap = null, guessMarker = null, guessLatLng = null;
let resultMap = null, resultLayer = null;
const tiles = () => L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 18, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
});
const pinIcon = (color, label = "") => L.divIcon({
  className: "pin", html: `<span style="--c:${color}">${label}</span>`, iconSize: [24, 24], iconAnchor: [12, 24],
});
const flagIcon = () => L.divIcon({ className: "flag", html: "<span>🏁</span>", iconSize: [28, 28], iconAnchor: [6, 26] });

function initMaps() {
  guessMap = L.map("guessMap", { worldCopyJump: true, minZoom: 1 }).setView([20, 0], 1);
  tiles().addTo(guessMap);
  guessMap.on("click", (e) => setGuess(e.latlng));
  resultMap = L.map("resultMap", { worldCopyJump: true, minZoom: 1 }).setView([20, 0], 2);
  tiles().addTo(resultMap);
  resultLayer = L.layerGroup().addTo(resultMap);

  // 지도 칸 크기가 바뀌면(커지기·작아지기·창 크기) 지도를 다시 맞춤. 안 하면 빈 칸이 생기고 클릭 위치가 어긋남
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) (e.target.id === "guessMap" ? guessMap : resultMap).invalidateSize();
  });
  ro.observe($("guessMap"));
  ro.observe($("resultMap"));

  // 마우스를 올리면 크게, 📌로 크게 고정
  const box = $("guessBox");
  box.addEventListener("mouseenter", () => box.classList.add("big"));
  box.addEventListener("mouseleave", () => { if (!pinned) box.classList.remove("big"); });
  $("pinBtn").onclick = () => {
    pinned = !pinned;
    $("pinBtn").classList.toggle("on", pinned);
    $("pinBtn").title = pinned ? "고정 풀기" : "지도를 크게 고정";
    box.classList.toggle("big", pinned || box.matches(":hover"));
  };
}
let pinned = false;

function setGuess(latlng) {
  if (!canGuess()) return;
  guessLatLng = latlng.wrap();
  if (!guessMarker) guessMarker = L.marker(guessLatLng, { icon: pinIcon("#2f6fe0") }).addTo(guessMap);
  else guessMarker.setLatLng(guessLatLng);
  $("guessBtn").disabled = false;
  $("guessBtn").textContent = "여기로 찍기";
}
function resetGuess() {
  guessLatLng = null;
  if (guessMarker) { guessMarker.remove(); guessMarker = null; }
  guessMap.setView([20, 0], 1);
  $("guessBtn").disabled = true;
  $("guessBtn").textContent = "지도에 핀을 찍으세요";
  $("guessBox").classList.remove("locked");
}

// 결과 지도: 정답 깃발 + 핀들 + 점선
function drawResult(answers, guesses) {
  resultLayer.clearLayers();
  const pts = [];
  for (const a of answers) {
    L.marker([a.lat, a.lng], { icon: flagIcon(), zIndexOffset: 1000 }).addTo(resultLayer);
    pts.push([a.lat, a.lng]);
  }
  for (const g of guesses) {
    if (g.lat == null) continue;
    const m = L.marker([g.lat, g.lng], { icon: pinIcon(g.color, g.label || "") }).addTo(resultLayer);
    if (g.nick) m.bindTooltip(`${g.nick} · ${fmtDist(g.dist)}`, { direction: "top", offset: [0, -22] });
    const a = g.answer || answers[0];
    L.polyline([[g.lat, g.lng], [a.lat, a.lng]], { color: g.color, weight: 2, dashArray: "6 6", opacity: .8 }).addTo(resultLayer);
    pts.push([g.lat, g.lng]);
  }
  $("result").hidden = false;
  requestAnimationFrame(() => {
    resultMap.invalidateSize();
    if (pts.length > 1) resultMap.fitBounds(pts, { padding: [40, 40], maxZoom: 12 });
    else if (pts.length) resultMap.setView(pts[0], 6);
  });
}

// ======================================================================
// 사진 (MapillaryJS)
// ======================================================================
let viewer = null;
async function showImage(id) {
  $("viewerLoading").hidden = false;
  try {
    if (!viewer) {
      viewer = new mapillary.Viewer({ accessToken: token(), container: "viewer", imageId: id, component: { cover: false } });
      await new Promise((resolve) => {
        const done = () => { viewer.off("image", done); resolve(); };
        viewer.on("image", done);
        setTimeout(resolve, 8000);
      });
    } else {
      await viewer.moveTo(id);
    }
  } catch {
    toast("사진을 불러오지 못했어요. 그래도 지도에 찍을 수 있어요");
  } finally {
    $("viewerLoading").hidden = true;
  }
}
window.addEventListener("resize", () => viewer?.resize());

$("mapToggle").onclick = () => {
  $("guessBox").classList.toggle("open");
  requestAnimationFrame(() => guessMap.invalidateSize());
};

// ======================================================================
// 시작 / 화면 전환
// ======================================================================
let me = null;
onUser((user) => {
  if (!user || me) return;
  me = user;
  initMaps();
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
const KEY = "wp-geo-stats";
const freshStats = () => ({ v: 1, played: 0, best: 0, total: 0, closest: null, recent: [] });
let S = loadStats();
let cloudTimer = null;
function loadStats() {
  try { return Object.assign(freshStats(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return freshStats(); }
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
window.addEventListener("wp-stats-synced", () => { S = loadStats(); if (!$("home").hidden) renderHome(); });

let lobbyTimer = null;
function showHome() {
  stopSolo();
  show("home");
  $("noToken").hidden = hasToken();
  renderHome();
  loadLobby();
  clearInterval(lobbyTimer);
  lobbyTimer = setInterval(() => { if (!document.hidden && !$("home").hidden) loadLobby(); }, 5000);
}

function renderHome() {
  $("stPlayed").textContent = S.played;
  $("stBest").textContent = S.played ? fmt(S.best) : "-";
  $("stAvg").textContent = S.played ? fmt(S.total / S.played) : "-";
  $("stClose").textContent = S.closest == null ? "-" : fmtDist(S.closest);
  $("recent").replaceChildren(...S.recent.map((r) => {
    const li = document.createElement("li");
    const a = document.createElement("span");
    a.textContent = new Date(r.at).toLocaleDateString("ko-KR", { month: "short", day: "numeric" }) + (r.limit ? ` · ${r.limit / 60}분 제한` : "");
    const b = document.createElement("b");
    b.textContent = `${fmt(r.score)}점`;
    li.append(a, b);
    return li;
  }));
}

let solo = null;   // { locs, idx, results: [{ guess, dist, points }], limit, deadline, submitted, timer }

$("soloBtn").onclick = async () => {
  if (!hasToken()) return toast("Mapillary 토큰을 먼저 넣어 주세요");
  const btn = $("soloBtn");
  btn.disabled = true;
  $("soloMsg").textContent = "장소 찾는 중…";
  try {
    const locs = await pickLocations(ROUNDS, (k, n) => { $("soloMsg").textContent = `장소 찾는 중… ${k} / ${n}`; });
    solo = { locs, idx: 0, results: [], limit: Number(document.querySelector("input[name=limit]:checked").value), submitted: false };
    $("soloMsg").textContent = "";
    mode = "solo";
    $("race").hidden = true;
    show("play");
    soloRound();
  } catch (e) {
    $("soloMsg").textContent = e.message || "장소를 찾지 못했어요";
  } finally {
    btn.disabled = false;
  }
};

function stopSolo() {
  if (solo) clearInterval(solo.timer);
  solo = null;
  if (mode === "solo") mode = null;
}

async function soloRound() {
  const s = solo;
  s.submitted = false;
  $("result").hidden = true;
  $("waiting").hidden = true;
  resetGuess();
  $("hudRound").textContent = `${s.idx + 1} / ${ROUNDS}`;
  $("hudScore").textContent = `${fmt(s.results.reduce((a, r) => a + r.points, 0))}점`;
  $("hudTimer").hidden = !s.limit;
  clearInterval(s.timer);
  await showImage(s.locs[s.idx].image_id);
  if (solo !== s) return;
  if (s.limit) {
    s.deadline = Date.now() + s.limit * 1000;
    const tick = () => {
      const left = s.deadline - Date.now();
      $("hudTimer").textContent = fmtTime(left);
      $("hudTimer").classList.toggle("low", left < 10000);
      if (left <= 0 && !s.submitted) soloSubmit(guessLatLng);
    };
    tick();
    s.timer = setInterval(tick, 250);
  }
}

function soloSubmit(ll) {
  const s = solo;
  if (!s || s.submitted) return;
  s.submitted = true;
  clearInterval(s.timer);
  const loc = s.locs[s.idx];
  const dist = ll ? distance(loc.lat, loc.lng, ll.lat, ll.lng) : null;
  const points = pointsFor(dist);
  s.results.push({ guess: ll ? { lat: ll.lat, lng: ll.lng } : null, dist, points });
  $("hudScore").textContent = `${fmt(s.results.reduce((a, r) => a + r.points, 0))}점`;

  $("rDist").textContent = ll ? `${fmtDist(dist)} 떨어졌어요` : "시간이 끝났어요";
  $("rPoints").textContent = `${fmt(points)}점`;
  $("rBar").style.width = `${(points / 5000) * 100}%`;
  $("rList").replaceChildren();
  $("rAuto").textContent = "";
  $("nextBtn").hidden = false;
  $("nextBtn").textContent = s.idx + 1 < ROUNDS ? "다음 라운드" : "최종 결과";
  drawResult([loc], ll ? [{ lat: ll.lat, lng: ll.lng, color: "#2f6fe0", dist }] : []);
}

function soloFinish() {
  const s = solo;
  const total = s.results.reduce((a, r) => a + r.points, 0);
  S.played += 1;
  S.total += total;
  S.best = Math.max(S.best, total);
  const dists = s.results.map((r) => r.dist).filter((d) => d != null);
  if (dists.length) S.closest = Math.min(S.closest ?? Infinity, ...dists);
  S.recent = [{ score: total, at: Date.now(), limit: s.limit }, ...S.recent].slice(0, 8);
  saveStats();

  $("rDist").textContent = `총점 ${fmt(total)} / ${fmt(ROUNDS * 5000)}`;
  $("rPoints").textContent = total >= S.best && S.played > 1 ? "🏆 최고 기록!" : "";
  $("rBar").style.width = `${(total / (ROUNDS * 5000)) * 100}%`;
  $("rList").replaceChildren(...s.results.map((r, i) => {
    const li = document.createElement("li");
    li.innerHTML = `<span class="who">${i + 1}라운드</span><span>${r.guess ? fmtDist(r.dist) : "시간 초과"}</span><b>${fmt(r.points)}점</b>`;
    return li;
  }));
  $("nextBtn").textContent = "처음 화면으로";
  s.finished = true;
  drawResult(s.locs, s.results.map((r, i) => r.guess && { ...r.guess, color: "#2f6fe0", label: String(i + 1), dist: r.dist, answer: s.locs[i] }).filter(Boolean));
}

$("guessBtn").onclick = () => {
  if (!guessLatLng) return;
  if (mode === "solo") soloSubmit(guessLatLng);
  else if (mode === "multi") multiGuess();
};

$("nextBtn").onclick = () => {
  if (mode === "solo" && solo) {
    if (solo.finished) return showHome();
    if (solo.idx + 1 < ROUNDS) { solo.idx += 1; soloRound(); }
    else soloFinish();
  } else if (mode === "multi" && room && isHost() && cur) {
    $("nextBtn").disabled = true;
    advance(cur).finally(() => { $("nextBtn").disabled = false; });
  }
};

$("quitBtn").onclick = async () => {
  if (mode === "solo") {
    if (!solo?.finished && !confirm("그만할까요? 이번 판은 기록되지 않아요.")) return;
    showHome();
  } else if (mode === "multi" && room) {
    if (!confirm("방에서 나갈까요?")) return;
    await supabase.rpc("geo_leave", { p_room: room.id });
    goHome();
  }
};

function canGuess() {
  if (mode === "solo") return !!solo && !solo.submitted;
  if (mode === "multi") {
    if (!room || !cur || cur.guessed || room.status !== "playing") return false;
    const now = Date.now();
    return now >= serverToLocal(room.r_starts_at) && now < serverToLocal(room.r_ends_at);
  }
  return false;
}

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
    supabase.rpc("geo_open_rooms"),
    supabase.from("geo_players").select("room_id").eq("user_id", me.id).limit(1),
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
  const { data, error } = await supabase.rpc("geo_create", { p_public: !secret, p_password: secret ? pw : null, p_max: Number($("maxSel").value) });
  $("createBtn").disabled = false;
  if (error) return toast(errMsg(error));
  $("pwInput").value = "";
  goRoom(data.id);
};

async function joinRoom(id, password = null) {
  const { data, error } = await supabase.rpc("geo_join", { p_room: id, p_password: password });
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
let mode = null;      // "solo" | "multi" | null
let room = null;
let players = [];
let online = new Set();
let roomCh = null;
let pingTimer = null;
let tickTimer = null;
let clockOffset = 0;  // 서버 시각 - 내 시계
let cur = null;       // 지금 라운드 { game, idx, loading, loaded, guessed, revealed, advanced }

async function syncClock() {
  const t0 = Date.now();
  const { data } = await supabase.rpc("geo_now");
  const t1 = Date.now();
  if (data) clockOffset = Date.parse(data) - (t0 + t1) / 2;
}
const serverToLocal = (iso) => Date.parse(iso) - clockOffset;

async function openRoom(id) {
  clearInterval(lobbyTimer);
  stopSolo();
  if (room?.id !== id) closeRoom();
  const { data: r, error } = await supabase.from("geo_rooms").select("*").eq("id", id).maybeSingle();
  if (error || !r) {
    toast(error ? errMsg(error) : "방을 찾을 수 없어요");
    return goHome(true);
  }
  await syncClock();
  room = r;
  await loadPlayers();
  if (!roomCh) subscribe(id);
  if (!chat) chat = mountChat({ supabase, me, table: "geo_messages", rpc: "geo_chat", roomId: id, root: $("chatPanel") });
  decideView(null);
}

async function refreshRoom() {
  if (!room) return;
  const { data } = await supabase.from("geo_rooms").select("*").eq("id", room.id).maybeSingle();
  if (data) applyRoom(data);
  else {
    toast("방에서 나왔어요");
    goHome(true);
  }
}

async function loadPlayers() {
  if (!room) return;
  const { data } = await supabase.from("geo_players").select("*").eq("room_id", room.id).order("joined_at");
  if (data) players = data;
}

function subscribe(id) {
  const ch = supabase.channel(`geo:${id}`, { config: { presence: { key: me.id } } });
  ch.on("postgres_changes", { event: "UPDATE", schema: "public", table: "geo_rooms", filter: `id=eq.${id}` },
      (p) => applyRoom(p.new))
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "geo_players", filter: `room_id=eq.${id}` },
      async () => { await loadPlayers(); renderAll(); })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "geo_players", filter: `room_id=eq.${id}` },
      (p) => {
        const i = players.findIndex((x) => x.user_id === p.new.user_id);
        if (i >= 0) players[i] = p.new;
        renderAll();
      })
    .on("presence", { event: "sync" }, () => {
      online = new Set(Object.keys(ch.presenceState()));
      renderAll();
    })
    .subscribe(async (status) => {
      if (status !== "SUBSCRIBED") return;
      await ch.track({ at: Date.now() });
      refreshRoom();
    });
  roomCh = ch;
  // 방에 있다는 신호 (await 해야 실제로 요청이 나가요)
  pingTimer = setInterval(async () => { if (room) await supabase.rpc("geo_ping", { p_room: room.id }); }, 30000);
}

let chat = null;   // 방 채팅 (assets/room-chat.js)
function closeRoom() {
  if (roomCh) supabase.removeChannel(roomCh);
  chat?.destroy();
  chat = null;
  roomCh = null;
  clearInterval(pingTimer);
  clearInterval(tickTimer);
  tickTimer = null;
  if (mode === "multi") mode = null;
  room = null;
  players = [];
  online = new Set();
  cur = null;
}

async function applyRoom(r) {
  if (!room || r.id !== room.id || r.version < room.version) return;
  const prev = room;
  room = r;
  await loadPlayers();
  if (room !== r) return;
  decideView(prev);
}

const myRow = () => players.find((p) => p.user_id === me.id);
const isHost = () => room && room.host_id === me.id;

function decideView(prev) {
  if (!room) return;
  if (!myRow()) {
    toast("방에서 나왔어요");
    return goHome(true);
  }
  if (room.status === "playing") {
    if (prev && prev.game !== room.game) cur = null;
    if (mode !== "multi") {
      mode = "multi";
      $("race").hidden = false;
      $("result").hidden = true;
      show("play");
    }
    if (!tickTimer) tickTimer = setInterval(tick, 250);
    tick();
    renderAll();
    return;
  }
  // 대기 중 / 판 끝
  clearInterval(tickTimer);
  tickTimer = null;
  if (prev?.status === "playing" && room.status === "done") toast("🏁 판이 끝났어요!");
  mode = null;
  cur = null;
  $("countdown").hidden = true;
  show("room");
  renderAll();
}

// 0.25초마다: 카운트다운 → 사진 불러오기 → 마감되면 결과 공개 → 10초 뒤 다음 라운드
function tick() {
  if (!room || room.status !== "playing" || mode !== "multi") return;
  const now = Date.now();
  const st = serverToLocal(room.r_starts_at);
  const en = serverToLocal(room.r_ends_at);

  if (!cur || cur.game !== room.game || cur.idx !== room.r_index) {
    cur = { game: room.game, idx: room.r_index, loading: false, loaded: false, guessed: (myRow()?.guessed_r ?? -1) >= room.r_index, revealed: false, revealing: false, advanced: false };
    $("result").hidden = true;
    $("waiting").hidden = true;
    resetGuess();
    $("hudRound").textContent = `${room.r_index + 1} / ${room.rounds}`;
  }
  $("hudScore").textContent = `${fmt(myRow()?.score || 0)}점`;

  if (now < st) {
    $("countdown").hidden = false;
    $("countdown").textContent = Math.ceil((st - now) / 1000);
    $("hudTimer").hidden = true;
    return;
  }
  $("countdown").hidden = true;

  if (!cur.loaded && !cur.loading) loadCurrent(cur);

  if (now < en) {
    $("hudTimer").hidden = false;
    $("hudTimer").textContent = fmtTime(en - now);
    $("hudTimer").classList.toggle("low", en - now < 10000);
    if (cur.guessed) {
      const done = players.filter((p) => p.guessed_r >= room.r_index).length;
      $("waiting").hidden = false;
      $("waiting").textContent = `다른 사람을 기다리는 중… (${done} / ${players.length})`;
    }
    return;
  }

  // 마감됨
  $("hudTimer").hidden = true;
  $("waiting").hidden = true;
  if (!cur.revealed && !cur.revealing) reveal(cur);
  if (cur.revealed) {
    const left = en + REVEAL_MS - now;
    const last = room.r_index + 1 >= room.rounds;
    $("rAuto").textContent = left > 0 ? `${Math.ceil(left / 1000)}초 뒤 ${last ? "최종 결과" : "다음 라운드"}` : "";
    // 10초가 지나면 다음 라운드 요청. 내 시계가 서버보다 조금 빨라 무시될 수 있어서, 넘어갈 때까지 1.5초마다 다시 보냄
    if (left <= 0 && !cur.advancing && now - (cur.advancedAt || 0) > 1500) advance(cur);
  }
}

// 다음 라운드로 넘기기 요청 + 실시간 알림을 놓쳤을 때를 대비해 방 상태 다시 읽기
// (supabase.rpc는 await 해야 실제로 요청이 나가요)
async function advance(c) {
  c.advancing = true;
  c.advancedAt = Date.now();
  try {
    const { error } = await supabase.rpc("geo_advance", { p_room: room.id, p_idx: c.idx });
    if (error) toast(errMsg(error));
    if (cur === c) await refreshRoom();
  } finally {
    c.advancing = false;
  }
}

async function loadCurrent(c) {
  c.loading = true;
  const { data, error } = await supabase.rpc("geo_current", { p_room: room.id });
  if (cur !== c) return;
  c.loading = false;
  if (error) return toast(errMsg(error));
  if (!data?.ready || data.idx !== c.idx) return; // 다음 틱에 다시
  c.loaded = true;
  await showImage(data.image_id);
}

async function multiGuess() {
  const c = cur;
  if (!c || c.guessed || !guessLatLng) return;
  c.guessed = true;
  $("guessBox").classList.add("locked");
  $("guessBtn").disabled = true;
  $("guessBtn").textContent = "찍었어요!";
  const { error } = await supabase.rpc("geo_guess", { p_room: room.id, p_idx: c.idx, p_lat: guessLatLng.lat, p_lng: guessLatLng.lng });
  if (error) {
    toast(errMsg(error));
    if (cur === c && /이미 찍었어요/.test(error.message || "") === false) {
      c.guessed = false;
      $("guessBox").classList.remove("locked");
      $("guessBtn").disabled = false;
      $("guessBtn").textContent = "여기로 찍기";
    }
  }
}

async function reveal(c) {
  c.revealing = true;
  const { data, error } = await supabase.rpc("geo_reveal", { p_room: room.id, p_idx: c.idx });
  if (cur !== c) return;
  c.revealing = false;
  if (error) return; // 서버 시각과 조금 어긋났으면 다음 틱에 다시
  c.revealed = true;
  const colorOf = (uid) => COLORS[Math.max(0, players.findIndex((p) => p.user_id === uid)) % COLORS.length];
  const mine = data.guesses.find((g) => g.user_id === me.id);
  $("rDist").textContent = mine ? `${fmtDist(mine.dist_m)} 떨어졌어요` : "이번 라운드는 못 찍었어요";
  $("rPoints").textContent = `${fmt(mine?.points || 0)}점`;
  $("rBar").style.width = `${((mine?.points || 0) / 5000) * 100}%`;
  $("rList").replaceChildren(...data.guesses.map((g) => {
    const li = document.createElement("li");
    const who = document.createElement("span");
    who.className = "who";
    who.style.setProperty("--c", colorOf(g.user_id));
    who.textContent = g.nick + (g.user_id === me.id ? " (나)" : "");
    const d = document.createElement("span");
    d.textContent = fmtDist(g.dist_m);
    const p = document.createElement("b");
    p.textContent = `${fmt(g.points)}점`;
    li.append(who, d, p);
    return li;
  }));
  const last = room.r_index + 1 >= room.rounds;
  $("nextBtn").hidden = !isHost();
  $("nextBtn").textContent = last ? "최종 결과 보기" : "바로 다음 라운드";
  drawResult([{ lat: data.lat, lng: data.lng }],
    data.guesses.map((g) => ({ lat: g.lat, lng: g.lng, color: colorOf(g.user_id), nick: g.nick, dist: g.dist_m })));
}

function renderAll() {
  if (!room) return;
  if (!$("room").hidden) renderRoom();
  if (mode === "multi") renderRace();
}

const ranked = () => [...players].sort((a, b) => b.score - a.score || Date.parse(a.joined_at) - Date.parse(b.joined_at));

function renderRoom() {
  const r = room;
  const playing = r.status === "playing";
  $("roomKind").textContent = r.is_public ? "공개방" : "🔒 비밀방";
  $("roomCount").textContent = `${players.length}/${r.max_players}명`;
  $("roomTitle").textContent = r.status === "waiting" ? "대기실" : playing ? `${r.game}판 진행 중` : `${r.game}판 결과`;
  $("roomSub").textContent = r.status === "waiting"
    ? (isHost() ? "2명 이상 모이면 시작할 수 있어요." : "방장이 시작하기를 기다리는 중이에요.")
    : playing ? "" : (isHost() ? "다음 판을 시작할 수 있어요." : "방장이 다음 판을 시작하기를 기다리는 중이에요.");
  $("hostPanel").hidden = !isHost();
  $("limitWrap").hidden = playing;
  $("startBtn").hidden = playing;
  $("startBtn").textContent = r.status === "done" ? "다음 판 시작" : "게임 시작";
  $("startBtn").disabled = players.length < 2 || starting || !hasToken();
  $("endBtn").hidden = !playing;
  $("playersTitle").textContent = r.game === 0 || r.status === "waiting" ? "참가자" : "순위";
  let rank = 0;
  $("players").replaceChildren(...(r.game === 0 || r.status === "waiting" ? players : ranked()).map((p) => {
    const li = document.createElement("li");
    const head = document.createElement("div");
    head.className = "p-head";
    const no = document.createElement("span");
    no.className = "p-rank";
    no.textContent = r.status === "done" ? `${++rank}` : "";
    const name = document.createElement("span");
    name.className = "p-name";
    name.textContent = `${p.nick}${p.user_id === r.host_id ? " 👑" : ""}${p.user_id === me.id ? " (나)" : ""}`;
    const dot = document.createElement("i");
    dot.className = "online" + (online.has(p.user_id) ? " on" : "");
    const st = document.createElement("span");
    st.className = "p-status";
    st.textContent = r.game === 0 || r.status === "waiting" ? "" : `${fmt(p.score)}점`;
    head.append(no, name, dot, st);
    li.appendChild(head);
    return li;
  }));
}

function renderRace() {
  $("race").replaceChildren(...ranked().map((p) => {
    const chip = document.createElement("span");
    const done = room && p.guessed_r >= room.r_index;
    chip.className = "race-chip" + (p.user_id === me.id ? " me" : "") + (done ? " done" : "");
    chip.textContent = `${done ? "📍 " : ""}${p.nick} ${fmt(p.score)}`;
    return chip;
  }));
}

let starting = false;
$("startBtn").onclick = async () => {
  if (!isHost() || starting) return;
  if (!hasToken()) return toast("Mapillary 토큰을 먼저 넣어 주세요");
  starting = true;
  renderAll();
  $("hostMsg").textContent = "장소 찾는 중…";
  try {
    const locs = await pickLocations(ROUNDS, (k, n) => { $("hostMsg").textContent = `장소 찾는 중… ${k} / ${n}`; });
    const { data, error } = await supabase.rpc("geo_start", { p_room: room.id, p_locs: locs, p_time_limit: Number($("limitSel").value) });
    if (error) throw error;
    $("hostMsg").textContent = "";
    applyRoom(data);
  } catch (e) {
    $("hostMsg").textContent = errMsg(e) || "시작하지 못했어요";
  } finally {
    starting = false;
    if (room) renderAll();
  }
};

$("endBtn").onclick = async () => {
  if (!confirm("판을 끝낼까요? 지금까지 점수로 순위가 정해져요.")) return;
  const { error } = await supabase.rpc("geo_end", { p_room: room.id });
  if (error) toast(errMsg(error));
};

$("leaveBtn").onclick = async () => {
  if (!room) return goHome();
  const { error } = await supabase.rpc("geo_leave", { p_room: room.id });
  if (error) return toast(errMsg(error));
  goHome();
};
