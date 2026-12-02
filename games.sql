-- WorldPlay 게임 목록 관리 (메인 화면 카드의 순서·이름·분류·설명을 관리자가 바꿈)
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run
-- (community-boards.sql 을 먼저 실행해서 admins 테이블과 is_admin() 함수가 있어야 해요. 여러 번 실행해도 괜찮아요)
-- id 는 games/ 폴더 이름과 같아요. 새 게임을 추가하면 아래 insert 에 한 줄 넣고 다시 실행하세요.

create table if not exists public.games (
  id text primary key,
  title text not null check (char_length(title) between 1 and 30),
  eyebrow text not null default '' check (char_length(eyebrow) <= 40),       -- 카드 위 작은 분류 문구
  description text not null default '' check (char_length(description) <= 120),
  sort int not null default 0
);

alter table public.games enable row level security;
revoke all on public.games from anon, authenticated;
grant select on public.games to anon, authenticated;
drop policy if exists "게임 목록 보기" on public.games;
create policy "게임 목록 보기" on public.games for select using (true);

-- 처음 값 (이미 있으면 관리자가 바꾼 내용을 지키도록 건드리지 않음)
insert into public.games (id, title, eyebrow, description, sort) values
  ('word-sleuth',   'Word Guess',   '단어 퍼즐',             '다섯 글자 영단어를 여섯 번 안에 맞히기', 1),
  ('baccarat',      '바카라',        '카드 · 가상 칩',         '플레이어와 뱅커, 9에 더 가까운 쪽에 걸기', 2),
  ('omok',          '오목',          '보드 · AI 대전 · 1:1 대전', 'AI와 혼자, 또는 친구와 1:1로 다섯 줄 먼저 잇기', 3),
  ('wiki-speedrun', '위키 스피드런', '위키백과 · 길 찾기',      '링크만 눌러서 목표 문서까지 가장 빨리 가기', 4),
  ('sword',         '검 강화하기',   '강화 · 확률',            '골드를 걸고 검을 +20까지 강화하기. 부서지면 방지권으로 되살리기', 5),
  ('where',         '어디게?',       '지도 · 위치 맞히기',      '거리 사진만 보고 세계 어디인지 지도에 찍기', 6)
on conflict (id) do nothing;

-- 이름·분류·설명 저장 (관리자만)
create or replace function public.admin_save_game(p_id text, p_title text, p_eyebrow text, p_description text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception '관리자만 할 수 있어요'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception '게임 이름을 입력해 주세요'; end if;
  if char_length(trim(p_title)) > 30 then raise exception '게임 이름은 30자까지 쓸 수 있어요'; end if;
  if char_length(trim(coalesce(p_eyebrow, ''))) > 40 then raise exception '분류는 40자까지 쓸 수 있어요'; end if;
  if char_length(trim(coalesce(p_description, ''))) > 120 then raise exception '설명은 120자까지 쓸 수 있어요'; end if;
  update public.games
     set title = trim(p_title), eyebrow = trim(coalesce(p_eyebrow, '')), description = trim(coalesce(p_description, ''))
   where id = p_id;
  if not found then raise exception '없는 게임이에요'; end if;
end; $$;

-- 순서 한 칸 올리기(p_dir < 0) / 내리기(p_dir > 0) (관리자만)
create or replace function public.admin_move_game(p_id text, p_dir int)
returns void language plpgsql security definer set search_path = '' as $$
declare ids text[]; i int; j int;
begin
  if not public.is_admin() then raise exception '관리자만 할 수 있어요'; end if;
  select array_agg(id order by sort, id) into ids from public.games;
  i := array_position(ids, p_id);
  if i is null then raise exception '없는 게임이에요'; end if;
  j := i + sign(p_dir)::int;
  if j < 1 or j > cardinality(ids) then return; end if;
  ids[i] := ids[j];
  ids[j] := p_id;
  -- 1부터 다시 번호를 매겨서 순서가 꼬이지 않게
  update public.games g set sort = t.n from unnest(ids) with ordinality as t(id, n) where g.id = t.id;
end; $$;

revoke execute on function public.admin_save_game(text, text, text, text), public.admin_move_game(text, int) from public, anon;
grant execute on function public.admin_save_game(text, text, text, text), public.admin_move_game(text, int) to authenticated;
