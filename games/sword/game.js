(() => {
  // ---------- 규칙 ----------
  // 강화: 골드를 내고 확률에 따라 성공(+1) 또는 실패(검이 부서짐)
  // 부서지면: 방지권으로 되살리기(단계가 높을수록 많이 듦) 또는 조각 줍기 (높은 단계면 가끔 별의 결정도)
  // 판매: 지금 검을 팔아 골드를 벌고 +0 검부터 다시
  // 조합소: 조각·결정으로 방지권이나 높은 단계 검 만들기
  // 모드: 일반 / 하드(확률 낮음, 방지권 더 듦, 대신 비싸게 팔림). 모드마다 따로 저장·초기화
  const MAX = 20;
  const NAMES = [
    "녹슨 단검", "낡은 철검", "수련용 장검", "병사의 검", "무사의 검",
    "강철 장검", "푸른 날의 검", "서리검", "폭풍의 검", "기사의 대검",
    "황금 사자검", "태양의 검", "불꽃 군주검", "용비늘 검", "용의 송곳니",
    "진홍의 마검", "그림자 군주검", "성운의 검", "별을 벤 검", "천공의 검",
    "세계를 가르는 검",
  ];
  // L단계 → L+1단계 성공 확률(%)
  const RATE = [100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50, 45, 40, 35, 30, 25, 20, 15, 10, 5];
  const MODES = {
    normal: { name: "일반", rate: (l) => RATE[l], ticketPlus: 0, priceMul: 1 },
    hard:   { name: "하드", rate: (l) => Math.max(2, Math.round(RATE[l] * 0.8)), ticketPlus: 1, priceMul: 1.6 },
  };
  const START_GOLD = 1000;
  const RESCUE_GOLD = 300;

  const round10 = (n) => Math.round(n / 10) * 10;
  const costOf = (l) => round10(50 * Math.pow(1.45, l));
  const priceOf = (l, mode) => (l === 0 ? 0 : round10(100 * Math.pow(1.8, l) * MODES[mode].priceMul));
  const ticketsOf = (l, mode) => 1 + Math.floor(l / 4) + MODES[mode].ticketPlus;
  const SHARDS_PER_TICKET = 8;

  // 조합소 레시피
  const RECIPES = [
    { id: "t1",  label: "방지권 1장", give: { tickets: 1 }, need: { shards: SHARDS_PER_TICKET } },
    { id: "t5",  label: "방지권 5장", give: { tickets: 5 }, need: { shards: 36 } },
    { id: "s5",  label: "+5 검",  give: { level: 5 },  need: { shards: 30 } },
    { id: "s8",  label: "+8 검",  give: { level: 8 },  need: { shards: 80 } },
    { id: "s12", label: "+12 검", give: { level: 12 }, need: { shards: 200, crystals: 2 } },
    { id: "s15", label: "+15 검", give: { level: 15 }, need: { shards: 450, crystals: 5 } },
  ];

  // ---------- 저장 ----------
  const KEY = "wp-sword-save";
  const freshMode = () => ({
    gold: START_GOLD, level: 0, tickets: 0, shards: 0, crystals: 0, broken: null, best: 0,
    reached: [true], stats: { tries: 0, success: 0, destroyed: 0, revived: 0, sold: 0, earned: 0, rescues: 0 },
  });
  const fresh = () => ({ v: 1, mode: "normal", modes: { normal: freshMode(), hard: freshMode() } });
  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s && s.v === 1) {
        const f = fresh();
        for (const m of Object.keys(f.modes)) f.modes[m] = Object.assign(freshMode(), s.modes?.[m] || {});
        f.mode = MODES[s.mode] ? s.mode : "normal";
        return f;
      }
    } catch {}
    return fresh();
  }
  let S = load();
  let cloudTimer = null;
  function save() {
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
    if (busy) return;
    S = load();
    document.querySelector(`input[name=mode][value=${S.mode}]`).checked = true;
    render();
  });

  const M = () => S.modes[S.mode];

  // ---------- 검 그림 (단계마다 길이·색·빛이 달라짐) ----------
  function palette(l) {
    if (l === 0) return { hi: "#c9b59c", lo: "#7a6552", guard: "#6b5a49", grip: "#4a3b2e", glow: null };
    if (l <= 4) return { hi: "#eef1f3", lo: "#8d969c", guard: "#8a7458", grip: "#4b3a2a", glow: null };
    if (l <= 9) return { hi: "#eef6ff", lo: "#5f8fc4", guard: "#c9a227", grip: "#2f3f5c", glow: l >= 7 ? "#7fb8ff" : null };
    if (l <= 14) return { hi: "#fff6d0", lo: "#d4a017", guard: "#a87808", grip: "#5c1d12", glow: "#ffd75e" };
    if (l <= 17) return { hi: "#ffd6e6", lo: "#b0125b", guard: "#3d0d28", grip: "#1d0712", glow: "#ff4d8d" };
    return { hi: "#d9f7ff", lo: "#8a5cff", guard: "#241645", grip: "#120b26", glow: "#b388ff", prism: true };
  }

  function swordSvg(l) {
    const p = palette(l);
    const len = 150 + l * 5;          // 날 길이
    const w = 13 + l * 0.55;          // 날 너비
    const guardY = 250;
    const tipY = guardY - len;
    const cx = 100;
    const gw = 34 + l * 1.6;          // 가드 너비
    const id = `g${l}${Math.random().toString(36).slice(2, 6)}`;
    const bladeFill = p.prism ? `url(#${id}p)` : `url(#${id}b)`;
    const gem = l >= 15 ? `<circle cx="${cx}" cy="${guardY}" r="${5 + (l - 15)}" fill="${p.glow}" stroke="#fff" stroke-width="1.5"/>` : "";
    const wings = l >= 10
      ? `<path d="M${cx - gw} ${guardY} q -10 -14 -4 -24 q 6 12 ${gw - 6} 18 z M${cx + gw} ${guardY} q 10 -14 4 -24 q -6 12 -${gw - 6} 18 z" fill="${p.guard}"/>`
      : "";
    return `
<svg viewBox="0 0 200 330" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="${id}b" x1="0" x2="1">
      <stop offset="0" stop-color="${p.lo}"/><stop offset=".5" stop-color="${p.hi}"/><stop offset="1" stop-color="${p.lo}"/>
    </linearGradient>
    <linearGradient id="${id}p" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#a0f0ff"/><stop offset=".35" stop-color="#c8a0ff"/>
      <stop offset=".7" stop-color="#ffb0e0"/><stop offset="1" stop-color="#9ad8ff"/>
    </linearGradient>
    ${p.glow ? `<filter id="${id}f" x="-50%" y="-20%" width="200%" height="140%"><feGaussianBlur stdDeviation="${4 + l * 0.3}"/></filter>` : ""}
  </defs>
  ${p.glow ? `<path d="M${cx - w / 2} ${guardY} L${cx - w / 2} ${tipY + 22} L${cx} ${tipY} L${cx + w / 2} ${tipY + 22} L${cx + w / 2} ${guardY} Z" fill="${p.glow}" opacity=".75" filter="url(#${id}f)"/>` : ""}
  <path d="M${cx - w / 2} ${guardY} L${cx - w / 2} ${tipY + 22} L${cx} ${tipY} L${cx + w / 2} ${tipY + 22} L${cx + w / 2} ${guardY} Z" fill="${bladeFill}" stroke="${p.lo}" stroke-width="1"/>
  <line x1="${cx}" y1="${guardY - 6}" x2="${cx}" y2="${tipY + 26}" stroke="${p.lo}" stroke-width="1.6" opacity=".55"/>
  ${l === 0 ? `<g fill="#8a5a33" opacity=".55"><circle cx="${cx - 3}" cy="${guardY - 40}" r="3"/><circle cx="${cx + 4}" cy="${guardY - 85}" r="2.5"/><circle cx="${cx - 2}" cy="${guardY - 120}" r="2"/></g>` : ""}
  ${wings}
  <rect x="${cx - gw}" y="${guardY - 5}" width="${gw * 2}" height="10" rx="5" fill="${p.guard}"/>
  <rect x="${cx - 6}" y="${guardY + 5}" width="12" height="52" rx="4" fill="${p.grip}"/>
  <g stroke="${p.guard}" stroke-width="2" opacity=".6">
    <line x1="${cx - 6}" y1="${guardY + 16}" x2="${cx + 6}" y2="${guardY + 22}"/>
    <line x1="${cx - 6}" y1="${guardY + 30}" x2="${cx + 6}" y2="${guardY + 36}"/>
    <line x1="${cx - 6}" y1="${guardY + 44}" x2="${cx + 6}" y2="${guardY + 50}"/>
  </g>
  <circle cx="${cx}" cy="${guardY + 63}" r="${8 + l * 0.2}" fill="${p.guard}"/>
  ${gem}
</svg>`;
  }

  // ---------- 화면 ----------
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => n.toLocaleString("ko-KR");
  let busy = false;

  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove("show"), 2000);
  }

  function renderSword() {
    const m = M();
    const wrap = $("sword");
    wrap.className = "sword" + (palette(m.level).prism ? " prism" : "");
    if (m.broken) {
      // 두 동강 난 검
      const svg = swordSvg(m.broken.level);
      wrap.innerHTML = `<div class="half top">${svg}</div><div class="half bottom">${svg}</div>`;
      wrap.classList.add("is-broken");
    } else {
      wrap.innerHTML = swordSvg(m.level);
    }
  }

  function render() {
    const m = M();
    const mode = S.mode;
    $("gold").textContent = fmt(m.gold);
    $("tickets").textContent = fmt(m.tickets);
    $("shards").textContent = fmt(m.shards);
    $("crystals").textContent = fmt(m.crystals);

    const shown = m.broken ? m.broken.level : m.level;
    $("lvl").textContent = `+${shown}`;
    $("lvl").className = "lvl t" + tier(shown);
    $("swordName").textContent = NAMES[shown];
    renderSword();

    const maxed = m.level >= MAX;
    $("pRate").textContent = maxed ? "최고 단계" : `${MODES[mode].rate(m.level)}%`;
    $("pCost").textContent = maxed ? "-" : `${fmt(costOf(m.level))} G`;
    $("pSell").textContent = `${fmt(priceOf(m.level, mode))} G`;

    $("broken").hidden = !m.broken;
    $("info").classList.toggle("dim", !!m.broken);
    $("enhanceBtn").disabled = busy || !!m.broken || maxed || m.gold < costOf(m.level);
    $("enhanceBtn").textContent = maxed ? "최고 단계!" : m.gold < costOf(m.level) ? "골드가 부족해요" : "강화하기";
    $("sellBtn").disabled = busy || !!m.broken || m.level === 0;
    $("rescueBtn").hidden = !(m.level === 0 && !m.broken && m.gold < costOf(0));
    if (m.broken) {
      const need = ticketsOf(m.broken.level, mode);
      $("brokenMsg").textContent = `+${m.broken.level} ${NAMES[m.broken.level]}이(가) 부서졌어요!`;
      $("reviveBtn").textContent = `🛡️ 방지권 ${need}장으로 되살리기`;
      $("reviveBtn").disabled = busy || m.tickets < need;
      $("pickBtn").textContent = "🔩 조각 줍기";
      $("pickBtn").disabled = busy;
    }
    renderShop();
    renderBook();
    renderStats();
  }

  const tier = (l) => (l === 0 ? 0 : l <= 4 ? 1 : l <= 9 ? 2 : l <= 14 ? 3 : l <= 17 ? 4 : 5);

  function renderShop() {
    const m = M();
    $("recipes").replaceChildren(...RECIPES.map((r) => {
      const li = document.createElement("li");
      const left = document.createElement("div");
      const b = document.createElement("b");
      b.textContent = r.label + (r.give.level ? ` · ${NAMES[r.give.level]}` : "");
      const need = document.createElement("span");
      need.textContent = Object.entries(r.need).map(([k, v]) => `${k === "shards" ? "🔩" : "💎"} ${fmt(v)}`).join("  ");
      left.append(b, need);
      const btn = document.createElement("button");
      btn.className = "btn";
      btn.textContent = "만들기";
      const enough = Object.entries(r.need).every(([k, v]) => m[k] >= v);
      const worse = r.give.level !== undefined && (m.broken || m.level >= r.give.level);
      btn.disabled = busy || !enough || worse;
      if (worse && enough) btn.title = m.broken ? "부서진 검을 먼저 정리하세요" : "지금 검이 더 좋아요";
      btn.onclick = () => craft(r);
      li.append(left, btn);
      return li;
    }));
  }

  function renderBook() {
    const m = M();
    const got = m.reached.filter(Boolean).length;
    $("bookHint").textContent = `${MODES[S.mode].name} 모드에서 만든 검 ${got} / ${MAX + 1}`;
    $("book").replaceChildren(...NAMES.map((n, l) => {
      const li = document.createElement("li");
      const known = !!m.reached[l];
      li.className = known ? "known t" + tier(l) : "unknown";
      const mini = document.createElement("div");
      mini.className = "mini";
      if (known) mini.innerHTML = swordSvg(l);
      const cap = document.createElement("span");
      cap.textContent = known ? `+${l} ${n}` : `+${l} ???`;
      li.append(mini, cap);
      return li;
    }));
  }

  function renderStats() {
    const m = M();
    const s = m.stats;
    const rows = [
      ["최고 단계", `+${m.best}`], ["강화 시도", fmt(s.tries)], ["성공", fmt(s.success)],
      ["파괴", fmt(s.destroyed)], ["되살림", fmt(s.revived)], ["판매", fmt(s.sold)],
      ["판매 수익", `${fmt(s.earned)} G`], ["지원금", `${fmt(s.rescues)}번`],
    ];
    $("statsGrid").replaceChildren(...rows.map(([k, v]) => {
      const d = document.createElement("div");
      const strong = document.createElement("strong");
      strong.textContent = v;
      const span = document.createElement("span");
      span.textContent = k;
      d.append(strong, span);
      return d;
    }));
  }

  function showResult(text, cls) {
    const r = $("result");
    r.textContent = text;
    r.className = "result show " + cls;
    clearTimeout(showResult.t);
    showResult.t = setTimeout(() => r.classList.remove("show"), 1800);
  }

  function burst(color) {
    const box = $("sparks");
    box.replaceChildren();
    for (let i = 0; i < 14; i++) {
      const s = document.createElement("i");
      const a = (Math.PI * 2 * i) / 14 + Math.random() * 0.4;
      const d = 60 + Math.random() * 70;
      s.style.setProperty("--x", `${Math.cos(a) * d}px`);
      s.style.setProperty("--y", `${Math.sin(a) * d}px`);
      s.style.background = color;
      box.appendChild(s);
    }
  }

  // ---------- 행동 ----------
  function reach(l) {
    const m = M();
    m.best = Math.max(m.best, l);
    if (!m.reached[l]) {
      m.reached[l] = true;
      if (l > 0) setTimeout(() => toast(`📖 도감에 새 검: +${l} ${NAMES[l]}`), 900);
    }
  }

  function enhance() {
    const m = M();
    if (busy || m.broken || m.level >= MAX) return;
    const cost = costOf(m.level);
    if (m.gold < cost) return;
    busy = true;
    m.gold -= cost;
    m.stats.tries += 1;
    render();
    const wrap = $("swordWrap");
    wrap.classList.remove("ok", "fail");
    void wrap.offsetWidth;
    wrap.classList.add("strike");
    burst("#ffd36b");
    setTimeout(() => {
      wrap.classList.remove("strike");
      const ok = Math.random() * 100 < MODES[S.mode].rate(m.level);
      if (ok) {
        m.level += 1;
        m.stats.success += 1;
        reach(m.level);
        wrap.classList.add("ok");
        burst(palette(m.level).glow || "#ffffff");
        showResult(m.level >= MAX ? `🏆 +${m.level} 최고 단계 달성!` : `+${m.level} 강화 성공!`, "good");
      } else {
        m.broken = { level: m.level };
        m.stats.destroyed += 1;
        wrap.classList.add("fail");
        burst("#9aa0a6");
        showResult("강화 실패… 검이 부서졌어요", "bad");
      }
      busy = false;
      save();
      render();
    }, 650);
  }

  function revive() {
    const m = M();
    if (busy || !m.broken) return;
    const need = ticketsOf(m.broken.level, S.mode);
    if (m.tickets < need) return;
    m.tickets -= need;
    m.level = m.broken.level;
    m.broken = null;
    m.stats.revived += 1;
    $("swordWrap").classList.remove("fail");
    showResult(`🛡️ +${m.level} 검을 되살렸어요`, "good");
    save();
    render();
  }

  function pick() {
    const m = M();
    if (busy || !m.broken) return;
    const l = m.broken.level;
    const shards = Math.max(1, l + Math.floor(Math.random() * (Math.floor(l / 2) + 1)));
    const crystal = l >= 10 && Math.random() < (l - 8) * 0.05;
    m.shards += shards;
    if (crystal) m.crystals += 1;
    m.broken = null;
    m.level = 0;
    $("swordWrap").classList.remove("fail");
    showResult(`🔩 조각 ${shards}개${crystal ? " · 💎 별의 결정 1개" : ""}를 주웠어요`, crystal ? "good" : "");
    save();
    render();
  }

  function sell() {
    const m = M();
    if (busy || m.broken || m.level === 0) return;
    const price = priceOf(m.level, S.mode);
    if (m.level >= 10 && !confirm(`+${m.level} ${NAMES[m.level]}을(를) ${fmt(price)} G에 팔까요?`)) return;
    m.gold += price;
    m.stats.sold += 1;
    m.stats.earned += price;
    m.level = 0;
    showResult(`💰 ${fmt(price)} G에 팔았어요`, "good");
    save();
    render();
  }

  function rescue() {
    const m = M();
    if (!(m.level === 0 && !m.broken && m.gold < costOf(0))) return;
    m.gold += RESCUE_GOLD;
    m.stats.rescues += 1;
    showResult(`💸 지원금 ${RESCUE_GOLD} G를 받았어요`, "");
    save();
    render();
  }

  function craft(r) {
    const m = M();
    if (busy) return;
    if (!Object.entries(r.need).every(([k, v]) => m[k] >= v)) return;
    if (r.give.level !== undefined) {
      if (m.broken || m.level >= r.give.level) return;
      if (m.level > 0 && !confirm(`지금 들고 있는 +${m.level} 검은 사라져요. +${r.give.level} 검을 만들까요?`)) return;
    }
    for (const [k, v] of Object.entries(r.need)) m[k] -= v;
    if (r.give.tickets) m.tickets += r.give.tickets;
    if (r.give.level !== undefined) {
      m.level = r.give.level;
      reach(m.level);
      burst(palette(m.level).glow || "#ffffff");
    }
    showResult(`⚒️ ${r.label} 완성!`, "good");
    save();
    render();
  }

  $("enhanceBtn").onclick = enhance;
  $("sellBtn").onclick = sell;
  $("reviveBtn").onclick = revive;
  $("pickBtn").onclick = pick;
  $("rescueBtn").onclick = rescue;

  // 스페이스/엔터로 강화
  document.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, button, select")) return;
    if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); enhance(); }
  });

  document.querySelectorAll("input[name=mode]").forEach((el) => el.addEventListener("change", () => {
    if (busy) return;
    S.mode = el.value;
    $("swordWrap").classList.remove("ok", "fail");
    save();
    render();
  }));

  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t));
    for (const id of ["shop", "book", "stats"]) $(`tab-${id}`).hidden = id !== t.dataset.tab;
  }));

  $("resetBtn").onclick = () => {
    if (!confirm(`${MODES[S.mode].name} 모드를 처음부터 다시 할까요? 이 모드의 골드·검·도감·기록이 모두 지워져요.`)) return;
    S.modes[S.mode] = freshMode();
    $("swordWrap").classList.remove("ok", "fail");
    save();
    render();
    toast(`${MODES[S.mode].name} 모드를 초기화했어요`);
  };

  document.querySelector(`input[name=mode][value=${S.mode}]`).checked = true;
  render();
})();
