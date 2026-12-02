// 오목 규칙: 렌주룰 흑 금수 판정과 이긴 줄 찾기 (게임 화면과 AI가 같이 씀)
export const N = 15;

// ---------- 렌주룰 흑 금수 (omok.sql 의 _omok_* 함수와 같은 규칙. 바꿀 때는 둘 다 바꿔야 해요) ----------
// 3-3, 4-4, 장목(6목 이상)은 금수. 정확히 다섯이 되면 금수보다 승리가 우선. 서버도 똑같이 막아요.
export const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
export const cellAt = (b, r, c) => (r < 0 || r >= N || c < 0 || c >= N ? "#" : b[r * N + c]);
export const putB = (b, r, c) => b.slice(0, r * N + c) + "b" + b.slice(r * N + c + 1);
export function runOf(b, r, c, dr, dc, col) {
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
export function forbiddenAt(b, r, c, depth = 0) {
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
export const forbiddenMove = (board, idx) =>
  board[idx] !== "." ? null : forbiddenAt(putB(board, Math.floor(idx / N), idx % N), Math.floor(idx / N), idx % N);

// 이긴 줄 찾기 (강조 표시용)
export function fiveLine(board, idx) {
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
