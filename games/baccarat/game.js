(() => {
  // ---------- 설정 ----------
  const DECKS = 8;
  const RESHUFFLE_AT = 52;          // 남은 카드가 이보다 적으면 새 슈
  const START_CHIPS = 10000;
  const REFILL = 5000;
  const CHIP_VALUES = [100, 500, 1000, 5000, 10000];
  const CHIP_COLORS = { 100: "#8e8e93", 500: "#2f6fe0", 1000: "#3a9d5d", 5000: "#d93025", 10000: "#1d1d1f" };
  const SPOTS = ["player", "banker", "tie", "ppair", "bpair"];
  const KEY = "wp-baccarat-save";

  // ---------- 저장 ----------
  const fresh = () => ({ v: 1, chips: START_CHIPS, hands: 0, net: 0, best: START_CHIPS, road: [], lastBets: null });
  function load() {
    try { return Object.assign(fresh(), JSON.parse(localStorage.getItem(KEY)) || {}); } catch { return fresh(); }
  }
  let S = load();
  let cloudTimer = null;
  function save() {
    S.shoe = shoe.map(encode);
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
  // 계정에서 불러온 저장값으로 교체 (화면에 올려둔 베팅은 저장 전이므로 그냥 비움)
  window.addEventListener("wp-stats-synced", () => {
    if (dealing) return;
    S = load();
    loadShoe();
    bets = { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 };
    render();
  });

  // ---------- 카드 ----------
  const SUITS = ["♠", "♥", "♦", "♣"];
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const pointOf = (c) => (c.r === "A" ? 1 : ["10", "J", "Q", "K"].includes(c.r) ? 0 : Number(c.r));
  const total = (hand) => hand.reduce((s, c) => s + pointOf(c), 0) % 10;

  // 슈(카드 묶음)도 저장해서, 새로고침해도 같은 슈·같은 출목표가 이어지게 함
  // 카드는 숫자 하나로 저장: 무늬 * 13 + 랭크
  const encode = (c) => SUITS.indexOf(c.s) * 13 + RANKS.indexOf(c.r);
  const decode = (n) => ({ s: SUITS[Math.floor(n / 13)], r: RANKS[n % 13] });

  let shoe = [];
  function newShoe() {
    shoe = [];
    for (let d = 0; d < DECKS; d++) for (const s of SUITS) for (const r of RANKS) shoe.push({ r, s });
    for (let i = shoe.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
    }
    // 실제 카지노처럼 새 슈가 시작되면 출목표도 새로 시작
    S.road = [];
    S.shoeNo = (S.shoeNo || 0) + 1;
  }
  function loadShoe() {
    if (Array.isArray(S.shoe) && S.shoe.length >= RESHUFFLE_AT) shoe = S.shoe.map(decode);
    else newShoe();
  }
  loadShoe();

  // 바카라 표준 드로우 규칙으로 한 판 진행 (딜 순서대로 카드 목록 반환)
  function playRound() {
    const draw = () => shoe.pop();
    const P = [draw()], B = [draw()];
    P.push(draw()); B.push(draw());
    const seq = [["p", P[0]], ["b", B[0]], ["p", P[1]], ["b", B[1]]];

    const natural = total(P) >= 8 || total(B) >= 8;
    if (!natural) {
      let p3 = null;
      if (total(P) <= 5) { p3 = draw(); P.push(p3); seq.push(["p", p3]); }
      const bt = total(B);
      let bankerDraws;
      if (p3 === null) bankerDraws = bt <= 5;
      else {
        const v = pointOf(p3);
        bankerDraws =
          bt <= 2 ? true :
          bt === 3 ? v !== 8 :
          bt === 4 ? v >= 2 && v <= 7 :
          bt === 5 ? v >= 4 && v <= 7 :
          bt === 6 ? v === 6 || v === 7 : false;
      }
      if (bankerDraws) { const c = draw(); B.push(c); seq.push(["b", c]); }
    }
    const pt = total(P), bt = total(B);
    return {
      P, B, seq, pt, bt, natural,
      winner: pt > bt ? "p" : bt > pt ? "b" : "t",
      ppair: P[0].r === P[1].r,
      bpair: B[0].r === B[1].r,
    };
  }

  // 각 베팅에서 돌려받는 금액(원금 포함)
  function payout(bets, res) {
    const out = {};
    out.player = res.winner === "p" ? bets.player * 2 : res.winner === "t" ? bets.player : 0;
    out.banker = res.winner === "b" ? bets.banker + Math.floor(bets.banker * 0.95) : res.winner === "t" ? bets.banker : 0;
    out.tie = res.winner === "t" ? bets.tie * 9 : 0;
    out.ppair = res.ppair ? bets.ppair * 12 : 0;
    out.bpair = res.bpair ? bets.bpair * 12 : 0;
    return out;
  }

  // ---------- 화면 ----------
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString("ko-KR");
  let bets = { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 };
  let chipSel = 1000;
  let dealing = false;
  const betSum = () => SPOTS.reduce((s, k) => s + bets[k], 0);

  function buildChips() {
    const row = $("chipRow");
    CHIP_VALUES.forEach((v) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.dataset.v = v;
      b.style.background = CHIP_COLORS[v];
      b.textContent = v >= 1000 ? v / 1000 + "K" : v;
      b.onclick = () => { chipSel = v; render(); };
      row.appendChild(b);
    });
  }

  function cardEl(c, third, faceDown) {
    const el = document.createElement("div");
    el.className = "card" + (c.s === "♥" || c.s === "♦" ? " red" : "") + (third ? " third" : "") + (faceDown ? " back" : "");
    el.innerHTML = `<span class="r">${c.r}</span><span class="s">${c.s}</span>`;
    return el;
  }

  // 카드 뒤집기: 절반 돌았을 때 앞면으로 바꿔서 실제로 뒤집히는 것처럼
  async function flip(el, ms) {
    el.style.animationDuration = ms + "ms";
    el.classList.add("dealt", "flipping"); // dealt: 오픈 후 등장 애니메이션이 다시 재생되지 않게
    await wait(ms / 2);
    el.classList.remove("back");
    await wait(ms / 2);
    el.classList.remove("flipping");
    el.style.animationDuration = "";
  }

  function setHint(text) {
    const h = $("hint");
    h.textContent = text;
    h.classList.toggle("show", !!text);
  }

  // ---------- 출목표 그리기 ----------
  function cell(col, row, cls, text) {
    const d = document.createElement("span");
    d.className = "mk " + cls;
    d.style.gridColumn = col + 1;
    d.style.gridRow = row + 1;
    if (text) d.textContent = text;
    return d;
  }
  // 칸 수가 화면보다 적어도 빈 격자가 보이도록 최소 열 수를 채움
  function fillBoard(board, items, minCols) {
    board.replaceChildren(...items);
    const maxCol = items.reduce((m, it) => Math.max(m, Number(it.style.gridColumn)), 0);
    board.style.gridTemplateColumns = `repeat(${Math.max(minCols, maxCol + 2)}, var(--cell))`;
    board.scrollLeft = board.scrollWidth;
  }
  // 출목표(대로): 같은 쪽이 이어지면 아래로, 바뀌면 옆 줄. 타이는 초록 사선
  function renderRoads() {
    const results = S.road.map(Road.norm);
    const { cols, leadTies } = Road.bigRoadColumns(results);
    const big = Road.place(cols).map(({ col, row, item }, idx) => {
      const d = cell(col, row, "ring " + item.w);
      const ties = item.ties + (idx === 0 ? leadTies : 0);
      if (ties) d.insertAdjacentHTML("beforeend", `<i class="tie-slash"></i>${ties > 1 ? `<i class="tie-n">${ties}</i>` : ""}`);
      return d;
    });
    if (!cols.length && leadTies) {
      // 아직 뱅커/플레이어가 안 나왔는데 타이만 나온 경우: 첫 칸에 타이 표시만
      const d = cell(0, 0, "ring empty");
      d.innerHTML = '<i class="tie-slash"></i>' + (leadTies > 1 ? `<i class="tie-n">${leadTies}</i>` : "");
      big.push(d);
    }
    fillBoard($("bigRoad"), big, 20);

    $("cntB").textContent = results.filter((r) => r.w === "b").length;
    $("cntP").textContent = results.filter((r) => r.w === "p").length;
    $("cntT").textContent = results.filter((r) => r.w === "t").length;
    $("shoeNo").textContent = `· ${results.length}판`;
  }

  function render() {
    $("chips").textContent = fmt(S.chips);
    SPOTS.forEach((k) => {
      $("amt-" + k).textContent = bets[k] ? fmt(bets[k]) : "";
      document.querySelector(`[data-spot="${k}"]`).classList.toggle("has", bets[k] > 0);
      document.querySelector(`[data-spot="${k}"]`).disabled = dealing;
    });
    document.querySelectorAll(".chip").forEach((c) => {
      c.classList.toggle("sel", Number(c.dataset.v) === chipSel);
      c.disabled = dealing;
    });
    $("dealBtn").disabled = dealing || betSum() === 0;
    $("clearBtn").disabled = dealing || betSum() === 0;
    const lb = S.lastBets;
    $("rebetBtn").disabled = dealing || !lb || SPOTS.reduce((s, k) => s + (lb[k] || 0), 0) > S.chips + betSum();
    $("refillBtn").hidden = dealing || S.chips + betSum() >= CHIP_VALUES[0];
    $("shoeInfo").textContent = `남은 카드 ${shoe.length}장`;

    renderRoads();

    $("rHands").textContent = fmt(S.hands);
    $("rNet").textContent = (S.net > 0 ? "+" : "") + fmt(S.net);
    $("rNet").className = S.net > 0 ? "plus" : S.net < 0 ? "minus" : "";
    $("rBest").textContent = fmt(S.best);
  }

  function bumpChips() {
    const el = $("chips").parentElement;
    el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump");
  }

  // ---------- 베팅 ----------
  function placeBet(spot) {
    if (dealing) return;
    if ($("pCards").children.length) resetTable(); // 지난 판 카드가 남아 있으면 정리
    if (S.chips < chipSel) return flash("칩이 부족해요");
    bets[spot] += chipSel;
    S.chips -= chipSel;
    render();
  }

  function clearBets(silent) {
    SPOTS.forEach((k) => { S.chips += bets[k]; bets[k] = 0; });
    if (!silent) render();
  }

  function rebet() {
    if (dealing || !S.lastBets) return;
    clearBets(true);
    const need = SPOTS.reduce((s, k) => s + (S.lastBets[k] || 0), 0);
    if (need > S.chips) return flash("칩이 부족해요");
    SPOTS.forEach((k) => { bets[k] = S.lastBets[k] || 0; S.chips -= bets[k]; });
    render();
  }

  function flash(text, cls = "t") {
    const b = $("banner");
    b.textContent = text;
    b.className = "banner show " + cls;
    clearTimeout(flash.t);
    flash.t = setTimeout(() => (b.className = "banner"), 1500);
  }

  function resetTable() {
    $("pCards").innerHTML = "";
    $("bCards").innerHTML = "";
    $("pTotal").textContent = "–";
    $("bTotal").textContent = "–";
    document.querySelectorAll(".hand").forEach((h) => h.classList.remove("win"));
    document.querySelectorAll(".spot").forEach((s) => s.classList.remove("won"));
    $("banner").className = "banner";
  }

  // ---------- 딜 ----------
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function deal() {
    if (dealing || betSum() === 0) return;
    dealing = true;
    if (shoe.length < RESHUFFLE_AT) { newShoe(); flash("새 슈로 섞었어요"); await wait(900); }
    resetTable();
    const placed = { ...bets };
    S.lastBets = { ...bets };
    // 베팅 금액은 이미 칩에서 빠져 있음 → 판이 끝날 때까지 저장해 두지 않으면 새로고침 시 사라지므로 미리 저장
    save();
    render();

    const res = playRound();
    const shown = { p: [], b: [] };
    const totalEl = { p: $("pTotal"), b: $("bTotal") };
    const els = [];

    // 1) 플레이어 → 뱅커 → 플레이어 → 뱅커 순서로 한 장씩: 놓고 → 오픈 → 다음 장
    for (let i = 0; i < 4; i++) {
      const [side, c] = res.seq[i];
      setHint(side === "p" ? "플레이어" : "뱅커");
      const e = cardEl(c, false, true);
      $(side === "p" ? "pCards" : "bCards").appendChild(e);
      els.push(e);
      await wait(500);
      await flip(e, i >= 2 ? 850 : 600);
      shown[side].push(c);
      totalEl[side].textContent = total(shown[side]);
      await wait(i >= 2 ? 550 : 350);
    }
    if (res.natural) { setHint("내추럴!"); await wait(900); }

    // 3) 세 번째 카드: 안내 → 뒤집힌 채 놓기 → 천천히 오픈
    for (let i = 4; i < res.seq.length; i++) {
      const [side, c] = res.seq[i];
      setHint(side === "p" ? "플레이어 한 장 더…" : "뱅커 한 장 더…");
      await wait(700);
      const e = cardEl(c, true, true);
      $(side === "p" ? "pCards" : "bCards").appendChild(e);
      await wait(900);
      await flip(e, 1300);
      shown[side].push(c);
      totalEl[side].textContent = total(shown[side]);
      await wait(800);
    }
    setHint("");
    await wait(400);

    const out = payout(placed, res);
    const back = SPOTS.reduce((s, k) => s + out[k], 0);
    const staked = SPOTS.reduce((s, k) => s + placed[k], 0);
    S.chips += back;
    S.net += back - staked;
    S.hands++;
    S.best = Math.max(S.best, S.chips);
    S.road.push({ w: res.winner, pp: res.ppair, bp: res.bpair });

    if (res.winner !== "t") document.querySelector(res.winner === "p" ? ".hand.player" : ".hand.banker").classList.add("win");
    SPOTS.forEach((k) => {
      if (out[k] > placed[k] || (k === "tie" && out[k] > 0)) document.querySelector(`[data-spot="${k}"]`).classList.add("won");
    });

    const who = res.winner === "p" ? "플레이어 승" : res.winner === "b" ? "뱅커 승" : "타이";
    const diff = back - staked;
    const b = $("banner");
    b.textContent = `${who}${res.natural ? " (내추럴)" : ""} · ${diff > 0 ? "+" + fmt(diff) : diff < 0 ? "-" + fmt(-diff) : "±0"}`;
    b.className = "banner show " + res.winner;
    if (back > 0) bumpChips();

    bets = { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 };
    dealing = false;
    save();
    render();
  }

  function refill() {
    if (S.chips + betSum() >= CHIP_VALUES[0]) return;
    S.chips += REFILL;
    bumpChips();
    save();
    render();
  }

  function resetAll() {
    if (dealing || !confirm("칩과 기록을 모두 지우고 처음부터 시작할까요?")) return;
    S = fresh();
    bets = { player: 0, banker: 0, tie: 0, ppair: 0, bpair: 0 };
    newShoe();
    resetTable();
    save();
    pushCloud();
    render();
  }

  // ---------- 이벤트 ----------
  document.querySelectorAll(".spot").forEach((el) => (el.onclick = () => placeBet(el.dataset.spot)));
  $("dealBtn").onclick = deal;
  $("clearBtn").onclick = () => clearBets();
  $("rebetBtn").onclick = rebet;
  $("refillBtn").onclick = refill;
  $("resetBtn").onclick = resetAll;
  document.addEventListener("keydown", (e) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.target.closest("summary")) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); deal(); }
  });

  buildChips();
  render();
})();
