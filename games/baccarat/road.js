// 바카라 출목표(대로) 계산
// 실제 카지노 스코어보드 규칙을 따름
const Road = (() => {
  const ROWS = 6;

  // 예전 저장 형식("p","b","t")도 받아들임
  const norm = (r) => (typeof r === "string" ? { w: r, pp: false, bp: false } : r);

  // 대로의 '논리 열': 같은 쪽이 이어지면 한 열, 바뀌면 새 열. 타이는 직전 칸에 표시
  function bigRoadColumns(results) {
    const cols = [];
    let leadTies = 0;
    for (const raw of results) {
      const r = norm(raw);
      if (r.w === "t") {
        const lastCol = cols[cols.length - 1];
        if (lastCol) lastCol[lastCol.length - 1].ties++;
        else leadTies++;
        continue;
      }
      const item = { w: r.w, ties: 0, pp: r.pp, bp: r.bp };
      const lastCol = cols[cols.length - 1];
      if (lastCol && lastCol[0].w === r.w) lastCol.push(item);
      else cols.push([item]);
    }
    return { cols, leadTies };
  }

  // 화면 배치: 아래로 쌓다가 6줄을 넘거나 막히면 오른쪽으로 꺾음(드래곤 테일)
  function place(cols) {
    const occ = new Set();
    const out = [];
    cols.forEach((col, i) => {
      let c = i, r = 0;
      while (occ.has(c + "," + r)) c++;
      let turned = false;
      col.forEach((item, j) => {
        if (j > 0) {
          if (!turned && r + 1 < ROWS && !occ.has(c + "," + (r + 1))) r++;
          else { turned = true; c++; }
        }
        occ.add(c + "," + r);
        out.push({ col: c, row: r, item });
      });
    });
    return out;
  }


  return { ROWS, norm, bigRoadColumns, place };
})();
