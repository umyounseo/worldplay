// 오목 AI (브라우저에서 계산). 각 빈자리에 대해 "내가 두면 생기는 모양"과 "상대가 두면 생기는 모양"을
// 점수로 매겨 고르고, 어려움은 상대의 다음 수까지 한 수 더 내다봐요. 흑이면 렌주 금수는 두지 않아요.
import { N, DIRS, cellAt, forbiddenMove } from "./rules.js";

export const LEVELS = {
  easy:   { name: "쉬움" },
  normal: { name: "보통" },
  hard:   { name: "어려움" },
};

const SCORE = { five: 1e7, open4: 1e6, four: 1e5, open3: 1e4, three: 1e3, open2: 400, two: 60, one: 8, none: 0 };

// (r,c)에 col 돌을 놓았다고 칠 때 한 줄(dr,dc)에 생기는 모양
function shapeOf(b, r, c, dr, dc, col) {
  // 가운데(5번)가 놓을 자리. x: 내 돌, _: 빈칸, o: 상대 돌/벽
  let s = "";
  for (let k = -5; k <= 5; k++) {
    if (k === 0) { s += "x"; continue; }
    const v = cellAt(b, r + dr * k, c + dc * k);
    s += v === col ? "x" : v === "." ? "_" : "o";
  }
  let L = 5, R = 5;
  while (L > 0 && s[L - 1] === "x") L--;
  while (R < 10 && s[R + 1] === "x") R++;
  const run = R - L + 1;
  if (run >= 6) return col === "b" ? "none" : "five"; // 흑 장목은 금수
  if (run === 5) return "five";
  if (run === 4 && s[L - 1] === "_" && s[R + 1] === "_") return "open4";

  let fours = 0, threes = 0, twos = 0;
  for (let st = 1; st <= 5; st++) {            // 가운데를 포함하는 5칸 창
    const w = s.slice(st, st + 5);
    if (w.includes("o")) continue;
    const n = [...w].filter((ch) => ch === "x").length;
    if (n === 4) fours++;
    else if (n === 3) threes++;
    else if (n === 2) twos++;
  }
  if (fours) return fours >= 2 ? "open4" : "four";

  let open3 = false, open2 = false;
  for (let st = 0; st <= 4; st++) {            // 양 끝이 빈 6칸 창: _????_
    const w = s.slice(st, st + 6);
    if (w[0] !== "_" || w[5] !== "_" || w.includes("o") || st + 1 > 5 || st + 4 < 5) continue;
    const n = [...w.slice(1, 5)].filter((ch) => ch === "x").length;
    if (n === 3) open3 = true;
    else if (n === 2) open2 = true;
  }
  if (open3) return "open3";
  if (threes) return "three";
  if (open2) return "open2";
  if (twos) return "two";
  return "one";
}

// idx에 col을 두면 얼마나 좋은지
function moveValue(b, idx, col) {
  const r = Math.floor(idx / N), c = idx % N;
  let sum = 0, fours = 0, open3 = 0;
  for (const [dr, dc] of DIRS) {
    const sh = shapeOf(b, r, c, dr, dc, col);
    if (sh === "five") return SCORE.five;
    sum += SCORE[sh];
    if (sh === "open4" || sh === "four") fours++;
    if (sh === "open3") open3++;
  }
  // 겹치는 위협 보너스 (흑의 4-4, 3-3은 금수라 보너스 없음, 4-3은 허용)
  if (col !== "b" && fours >= 2) sum += 2e6;
  if (fours >= 1 && open3 >= 1) sum += 6e5;
  if (col !== "b" && open3 >= 2) sum += 2e5;
  return sum;
}

function candidates(b) {
  const out = [];
  for (let i = 0; i < N * N; i++) {
    if (b[i] !== ".") continue;
    const r = Math.floor(i / N), c = i % N;
    let near = false;
    for (let dr = -2; dr <= 2 && !near; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const v = cellAt(b, r + dr, c + dc);
        if (v === "b" || v === "w") { near = true; break; }
      }
    }
    if (near) out.push(i);
  }
  return out;
}

const place = (b, i, col) => b.slice(0, i) + col + b.slice(i + 1);
const legal = (b, i, col) => col !== "b" || !forbiddenMove(b, i);

// i에 col을 두면 바로 다섯인지 (돌 개수만 세서 빠르게. 흑은 정확히 5, 백은 5 이상)
function makesFive(b, i, col) {
  const r = Math.floor(i / N), c = i % N;
  for (const [dr, dc] of DIRS) {
    let n = 1;
    for (let k = 1; cellAt(b, r + dr * k, c + dc * k) === col; k++) n++;
    for (let k = 1; cellAt(b, r - dr * k, c - dc * k) === col; k++) n++;
    if (col === "b" ? n === 5 : n >= 5) return true;
  }
  return false;
}
// 한 줄 ±4칸 안에 내 돌이 3개 이상인 방향이 있는지 (4를 만들 수 있는 후보만 빠르게 거르기)
function nearThree(b, i, col) {
  const r = Math.floor(i / N), c = i % N;
  return DIRS.some(([dr, dc]) => {
    let n = 0;
    for (let k = -4; k <= 4; k++) if (k && cellAt(b, r + dr * k, c + dc * k) === col) n++;
    return n >= 3;
  });
}
// col이 두면 바로 다섯이 되는 자리들
function fivePoints(b, col) {
  return candidates(b).filter((i) => makesFive(b, i, col) && legal(b, i, col));
}

// VCF: 4를 계속 만들어(상대는 막을 수밖에 없음) 결국 다섯을 만드는 수순이 있으면 첫 수를 돌려줌
const VCF_DEPTH = 8;
const BUDGET_MS = 900;       // 어려움이 한 수에 쓰는 최대 시간 (넘으면 거기까지 본 결과로 둠)
let deadline = Infinity;
function findVCF(b, col, depth) {
  if (depth <= 0 || Date.now() > deadline) return null;
  const opp = col === "b" ? "w" : "b";
  const cands = candidates(b);
  const win = cands.find((i) => makesFive(b, i, col) && legal(b, i, col));
  if (win !== undefined) return win;
  if (fivePoints(b, opp).length) return null; // 상대가 먼저 다섯을 만들 수 있으면 VCF 아님
  for (const i of cands) {
    if (!nearThree(b, i, col)) continue;
    const r = Math.floor(i / N), c = i % N;
    if (!DIRS.some(([dr, dc]) => { const s = shapeOf(b, r, c, dr, dc, col); return s === "four" || s === "open4"; })) continue;
    if (!legal(b, i, col)) continue;
    const b2 = place(b, i, col);
    const blocks = fivePoints(b2, col);
    if (blocks.length >= 2) return i;           // 막을 곳이 둘: 이김
    if (blocks.length !== 1) continue;
    const j = blocks[0];
    if (!legal(b2, j, opp)) return i;            // 상대(흑)가 금수라 못 막음: 이김
    if (makesFive(b2, j, opp)) continue;          // 막는 수가 상대의 다섯
    if (findVCF(place(b2, j, opp), col, depth - 1) !== null) return i;
  }
  return null;
}

// 판 b에서 col이 둘 자리
export function chooseMove(b, col, level = "normal") {
  const opp = col === "b" ? "w" : "b";
  const cands = candidates(b);
  if (!cands.length) return b[112] === "." ? 112 : b.indexOf(".");

  const atk = level === "easy" ? 1.0 : 1.1;
  const def = level === "easy" ? 0.55 : 1.0;
  let scored = cands.map((i) => ({ i, s: moveValue(b, i, col) * atk + moveValue(b, i, opp) * def }));

  // 이기는 수는 난이도와 상관없이 둠
  const win = cands.find((i) => moveValue(b, i, col) >= SCORE.five && legal(b, i, col));
  if (win !== undefined) return win;

  if (level === "easy") {
    // 점수를 크게 흔들고 상위 몇 개 중에서 고름 (상대 4는 막지만 3은 자주 놓침)
    scored.forEach((m) => { m.s *= 0.5 + Math.random(); });
    scored.sort((a, z) => z.s - a.s);
    const mustBlock = scored.find((m) => moveValue(b, m.i, opp) >= SCORE.five && legal(b, m.i, col));
    if (mustBlock) return mustBlock.i;
    const top = scored.filter((m) => legal(b, m.i, col)).slice(0, 4);
    if (!top.length) return scored[0].i;
    return top[Math.floor(Math.random() * top.length)].i;
  }

  scored.forEach((m) => { m.s *= 1 + Math.random() * 0.04; }); // 같은 점수면 매번 같은 수만 두지 않게
  scored.sort((a, z) => z.s - a.s);

  if (level === "hard") {
    deadline = Date.now() + BUDGET_MS;
    // 1) 상대가 다음 수에 다섯을 만들 수 있으면 막기
    const oppFive = fivePoints(b, opp).find((i) => legal(b, i, col));
    if (oppFive !== undefined) return oppFive;
    // 2) 4를 연달아 만들어 이기는 수순(VCF)이 있으면 그대로
    const vcf = findVCF(b, col, VCF_DEPTH);
    if (vcf !== null) return vcf;
    // 3) 점수 높은 순으로 보되, 두고 나서 상대에게 VCF가 생기는 수는 피하기
    const top = scored.filter((x) => legal(b, x.i, col)).slice(0, 8);
    const safe = top.find((m) => findVCF(place(b, m.i, col), opp, VCF_DEPTH) === null);
    deadline = Infinity;
    if (safe) return safe.i;
  }

  const pick = scored.find((m) => legal(b, m.i, col));
  return pick ? pick.i : cands[0];
}
