// 게임 페이지 제목을 관리자가 정한 이름(games 테이블)으로 바꿈
// 게임 페이지에 <script type="module" src="../../assets/game-title.js"></script> 를 넣고,
// 바꿀 제목 요소에 data-game-title 을 붙이면 돼요. 게임 id는 주소의 games/<id>/ 에서 읽어요.
import { supabase } from "./auth.js";

const id = location.pathname.match(/\/games\/([^/]+)\//)?.[1];
if (supabase && id) {
  supabase.from("games").select("title").eq("id", id).maybeSingle().then(({ data }) => {
    if (!data?.title) return;
    document.querySelectorAll("[data-game-title]").forEach((el) => { el.textContent = data.title; });
    document.title = `${data.title} - WorldPlay`;
  }, () => {});
}
