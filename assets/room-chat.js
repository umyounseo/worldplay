// 방 채팅 공통 부품 (위키 스피드런 · 어디게? 방에서 사용)
// mountChat({ supabase, me, table: "wiki_messages", rpc: "wiki_chat", roomId, root }) → { destroy() }
// root 요소 안에 채팅창을 그리고, 실시간으로 새 메시지를 받아요. 서버 쪽은 chat.sql
const CSS = `
.rc h2 { margin: 0 0 10px; font-size: 1.05rem; font-weight: 600; }
.rc-list { list-style: none; margin: 0; padding: 4px 2px; height: 260px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; overscroll-behavior: contain; }
.rc-list:empty::before { content: "아직 메시지가 없어요. 인사를 건네 보세요."; color: var(--muted); font-size: .85rem; margin: auto; text-align: center; }
.rc-list li { display: flex; flex-direction: column; align-items: flex-start; max-width: 85%; }
.rc-list li.mine { align-self: flex-end; align-items: flex-end; }
.rc-list li.gap { margin-top: 8px; }
.rc-who { font-size: .75rem; color: var(--muted); margin: 0 4px 3px; }
.rc-bubble { background: var(--bg); padding: 8px 12px; border-radius: 16px; border-bottom-left-radius: 5px; font-size: .9rem; line-height: 1.4; white-space: pre-wrap; word-break: break-word; }
.rc-list li.mine .rc-bubble { background: var(--ink); color: var(--on-ink); border-radius: 16px; border-bottom-right-radius: 5px; }
.rc-list li.pending .rc-bubble { opacity: .55; }
.rc-time { font-size: .68rem; color: var(--muted); margin: 2px 4px 0; }
.rc-form { display: flex; gap: 8px; margin-top: 10px; }
.rc-input { flex: 1; min-width: 0; border: 1px solid var(--line); background: var(--bg); color: var(--text); border-radius: 999px; padding: 9px 14px; font: inherit; font-size: .92rem; }
.rc-input:focus { outline: 2px solid var(--ink); outline-offset: -1px; }
.rc-err { min-height: 1.1em; margin: 6px 0 0; font-size: .8rem; color: #d93025; }
`;
let styled = false;

const hhmm = (t) => new Date(t).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });

export function mountChat({ supabase, me, table, rpc, roomId, root }) {
  if (!styled) {
    const st = document.createElement("style");
    st.textContent = CSS;
    document.head.appendChild(st);
    styled = true;
  }
  root.classList.add("rc");
  root.innerHTML = `
    <h2>채팅</h2>
    <ul class="rc-list" aria-live="polite"></ul>
    <form class="rc-form">
      <input class="rc-input" maxlength="200" placeholder="메시지 보내기" autocomplete="off" enterkeyhint="send">
      <button class="btn primary">전송</button>
    </form>
    <p class="rc-err" aria-live="polite"></p>`;
  const list = root.querySelector(".rc-list");
  const form = root.querySelector(".rc-form");
  const input = root.querySelector(".rc-input");
  const err = root.querySelector(".rc-err");
  let msgs = [];       // id 순서, 보내는 중인 내 메시지는 tmp
  let alive = true;

  const atBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const sorted = (arr) => arr.filter((m) => !m.tmp).sort((a, b) => a.id - b.id).concat(arr.filter((m) => m.tmp));

  function render(scroll = false) {
    const keep = scroll || atBottom();
    list.replaceChildren(...msgs.map((m, i) => {
      const prev = msgs[i - 1], next = msgs[i + 1];
      const mine = m.sender_id === me.id;
      const li = document.createElement("li");
      li.className = (mine ? "mine" : "") + (m.tmp ? " pending" : "") + (prev && prev.sender_id !== m.sender_id ? " gap" : "");
      if (!mine && prev?.sender_id !== m.sender_id) {
        const who = document.createElement("span");
        who.className = "rc-who";
        who.textContent = m.nick;
        li.appendChild(who);
      }
      const b = document.createElement("span");
      b.className = "rc-bubble";
      b.textContent = m.body;
      li.appendChild(b);
      const sameNext = next && !next.tmp && !m.tmp && next.sender_id === m.sender_id && hhmm(next.created_at) === hhmm(m.created_at);
      if (!m.tmp && !sameNext) {
        const t = document.createElement("span");
        t.className = "rc-time";
        t.textContent = hhmm(m.created_at);
        li.appendChild(t);
      }
      return li;
    }));
    if (keep) list.scrollTop = list.scrollHeight;
  }

  function add(m) {
    if (!alive || msgs.some((x) => x.id === m.id)) return;
    msgs = sorted([...msgs, m]);
    render(m.sender_id === me.id);
  }

  async function load() {
    const { data } = await supabase.from(table).select("id, sender_id, nick, body, created_at")
      .eq("room_id", roomId).order("id", { ascending: false }).limit(100);
    if (!alive || !data) return;
    const byId = new Map(msgs.filter((m) => !m.tmp).map((m) => [m.id, m]));
    data.forEach((m) => byId.set(m.id, m));
    msgs = sorted([...byId.values(), ...msgs.filter((m) => m.tmp)]);
    render(true);
  }

  const ch = supabase.channel(`chat:${table}:${roomId}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table, filter: `room_id=eq.${roomId}` }, (p) => add(p.new))
    .subscribe((status) => { if (status === "SUBSCRIBED") load(); });

  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    input.value = "";
    err.textContent = "";
    const tmp = { tmp: Math.random(), sender_id: me.id, nick: "", body };
    msgs.push(tmp);
    render(true);
    const { data, error } = await supabase.rpc(rpc, { p_room: roomId, p_body: body });
    if (!alive) return;
    msgs = msgs.filter((m) => m !== tmp);
    if (error) {
      err.textContent = error.code === "P0001" ? error.message : "메시지를 보내지 못했어요";
      if (!input.value) input.value = body; // 못 보낸 내용 돌려놓기
      render();
      return;
    }
    add(data);
  };

  return {
    destroy() {
      alive = false;
      supabase.removeChannel(ch);
      root.replaceChildren();
    },
  };
}
