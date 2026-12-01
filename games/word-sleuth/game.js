(() => {
  const LEN = 5, TRIES = 6;
  const VALID = new Set([...ANSWERS, ...EXTRA_GUESSES]);

  const $ = (id) => document.getElementById(id);
  const boardEl = $('board'), kbEl = $('keyboard'), toastEl = $('toast');

  // ---------- 저장소 (실패해도 게임은 동작) ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('wp-word-' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('wp-word-' + k, JSON.stringify(v)); } catch {} },
  };

  const randomWord = () => ANSWERS[Math.floor(Math.random() * ANSWERS.length)];

  // ---------- 상태 ----------
  let answer, guesses, current, over, busy = false;

  function newGame() {
    answer = randomWord();
    guesses = []; current = ''; over = false; busy = false;
    render(true);
  }

  // ---------- 채점 ----------
  function score(guess, ans) {
    const res = Array(LEN).fill('miss');
    const left = {};
    for (let i = 0; i < LEN; i++) {
      if (guess[i] === ans[i]) res[i] = 'hit';
      else left[ans[i]] = (left[ans[i]] || 0) + 1;
    }
    for (let i = 0; i < LEN; i++) {
      if (res[i] !== 'hit' && left[guess[i]]) { res[i] = 'near'; left[guess[i]]--; }
    }
    return res;
  }

  // ---------- 렌더링 ----------
  function buildBoard() {
    boardEl.innerHTML = '';
    for (let r = 0; r < TRIES; r++) {
      const row = document.createElement('div');
      row.className = 'row';
      for (let c = 0; c < LEN; c++) {
        const t = document.createElement('div');
        t.className = 'tile';
        row.appendChild(t);
      }
      boardEl.appendChild(row);
    }
  }

  const KB = ['qwertyuiop', 'asdfghjkl', '<zxcvbnm>'];
  function buildKeyboard() {
    kbEl.innerHTML = '';
    KB.forEach(line => {
      const row = document.createElement('div');
      row.className = 'kb-row';
      [...line].forEach(ch => {
        const k = document.createElement('button');
        k.className = 'key';
        if (ch === '<') { k.textContent = 'ENTER'; k.dataset.key = 'Enter'; k.classList.add('wide'); }
        else if (ch === '>') { k.textContent = '⌫'; k.dataset.key = 'Backspace'; k.classList.add('wide'); }
        else { k.textContent = ch; k.dataset.key = ch; }
        row.appendChild(k);
      });
      kbEl.appendChild(row);
    });
  }

  function render(all) {
    const rows = boardEl.children;
    for (let r = 0; r < TRIES; r++) {
      const tiles = rows[r].children;
      rows[r].classList.remove('win');
      const g = guesses[r];
      const res = g ? score(g, answer) : null;
      const word = g || (r === guesses.length ? current : '');
      for (let c = 0; c < LEN; c++) {
        const t = tiles[c];
        t.textContent = word[c] || '';
        t.className = 'tile' + (word[c] ? ' filled' : '') + (res ? ' ' + res[c] : '');
      }
    }
    if (all) paintKeys();
  }

  function paintKeys() {
    const rank = { miss: 1, near: 2, hit: 3 };
    const best = {};
    guesses.forEach(g => score(g, answer).forEach((s, i) => {
      if (!best[g[i]] || rank[s] > rank[best[g[i]]]) best[g[i]] = s;
    }));
    kbEl.querySelectorAll('.key').forEach(k => {
      k.classList.remove('hit', 'near', 'miss');
      if (best[k.dataset.key]) k.classList.add(best[k.dataset.key]);
    });
  }

  function toast(msg, ms = 1400) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => toastEl.classList.remove('show'), ms);
  }

  // ---------- 입력 ----------
  function press(key) {
    if (over || busy) return;
    if (key === 'Enter') return submit();
    if (key === 'Backspace') { current = current.slice(0, -1); return render(); }
    if (/^[a-z]$/i.test(key) && current.length < LEN) { current += key.toLowerCase(); render(); }
  }

  function submit() {
    const row = boardEl.children[guesses.length];
    if (current.length < LEN) return invalid(row, '글자 수가 부족해요');
    if (!VALID.has(current)) return invalid(row, '단어 목록에 없는 단어예요');

    guesses.push(current);
    current = '';
    const res = score(guesses[guesses.length - 1], answer);
    busy = true;
    render();
    [...row.children].forEach((t, i) => {
      t.classList.remove(res[i]);
      t.style.animationDelay = i * 0.12 + 's';
      setTimeout(() => t.classList.add('reveal', res[i]), 0);
    });

    setTimeout(() => {
      [...row.children].forEach(t => { t.style.animationDelay = ''; t.classList.remove('reveal'); });
      busy = false;
      paintKeys();
      const won = res.every(s => s === 'hit');
      if (won || guesses.length === TRIES) finish(won, row);
    }, LEN * 120 + 450);
  }

  function invalid(row, msg) {
    toast(msg);
    row.classList.remove('shake'); void row.offsetWidth; row.classList.add('shake');
  }

  // ---------- 결과 / 통계 ----------
  const PRAISE = ['천재!', '놀라워요!', '훌륭해요!', '잘했어요!', '좋아요!', '휴, 아슬아슬!'];

  function finish(won, row) {
    over = true;
    const stats = store.get('stats-free', { played: 0, wins: 0, streak: 0, max: 0, dist: [0, 0, 0, 0, 0, 0] });
    stats.played++;
    if (won) {
      stats.wins++; stats.streak++; stats.max = Math.max(stats.max, stats.streak);
      stats.dist[guesses.length - 1]++;
      row.classList.add('win');
      toast(PRAISE[guesses.length - 1]);
    } else {
      stats.streak = 0;
      toast('정답: ' + answer.toUpperCase(), 2500);
    }
    store.set('stats-free', stats);
    window.dispatchEvent(new CustomEvent('wp-stats-saved', { detail: { key: 'wp-word-stats-free', value: stats } }));
    setTimeout(showStats, 1600);
  }

  function showStats() {
    const s = store.get('stats-free', { played: 0, wins: 0, streak: 0, max: 0, dist: [0, 0, 0, 0, 0, 0] });
    $('statsTitle').textContent = '통계';
    $('stPlayed').textContent = s.played;
    $('stWin').textContent = s.played ? Math.round((s.wins / s.played) * 100) : 0;
    $('stStreak').textContent = s.streak;
    $('stMax').textContent = s.max;

    const won = over && guesses[guesses.length - 1] === answer;
    $('resultMsg').textContent = over
      ? (won ? `🎉 ${guesses.length}번 만에 성공! 정답은 ${answer.toUpperCase()}` : `😢 아쉬워요. 정답은 ${answer.toUpperCase()}`)
      : '';

    const maxD = Math.max(1, ...s.dist);
    $('dist').innerHTML = s.dist.map((n, i) =>
      `<div class="dist-row"><span>${i + 1}</span><div class="dist-bar${won && guesses.length === i + 1 ? ' now' : ''}" style="width:${Math.max(8, (n / maxD) * 100)}%">${n}</div></div>`
    ).join('');

    $('shareBtn').hidden = !over;
    $('nextBtn').hidden = !over;
    $('statsDlg').showModal();
  }

  function shareText() {
    const emoji = { hit: '🟩', near: '🟨', miss: '⬜' };
    const won = guesses[guesses.length - 1] === answer;
    const head = `WorldPlay Word Guess ${won ? guesses.length : 'X'}/${TRIES}`;
    return head + '\n' + guesses.map(g => score(g, answer).map(s => emoji[s]).join('')).join('\n');
  }

  // ---------- 이벤트 ----------
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    press(e.key);
  });
  kbEl.addEventListener('click', e => {
    const k = e.target.closest('.key');
    if (k) { press(k.dataset.key); k.blur(); }
  });
  $('newBtn').onclick = (e) => { e.currentTarget.blur(); newGame(); };
  $('helpBtn').onclick = () => $('helpDlg').showModal();
  $('statsBtn').onclick = showStats;
  $('nextBtn').onclick = () => { $('statsDlg').close(); newGame(); };
  $('shareBtn').onclick = async () => {
    try { await navigator.clipboard.writeText(shareText()); toast('결과를 복사했어요!'); }
    catch { toast('복사에 실패했어요'); }
  };

  // ---------- 시작 ----------
  buildBoard();
  buildKeyboard();
  newGame();
  if (!store.get('seen-help', false)) { $('helpDlg').showModal(); store.set('seen-help', true); }
})();
