-- WorldPlay 커뮤니티 업데이트: 관리자 + 게시판 관리 + 공감 + 익명 기본
-- 먼저 사이트에서 아이디 admin 으로 회원가입한 뒤,
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run

-- 1) 관리자
create table if not exists public.admins (
  user_id uuid primary key references auth.users on delete cascade
);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
grant execute on function public.is_admin() to anon, authenticated;

-- 아이디 admin 계정을 관리자로 지정
insert into public.admins (user_id)
select id from auth.users where email = 'admin@users.worldplay.local'
on conflict do nothing;

-- 2) 게시판 목록
create table if not exists public.boards (
  id text primary key default ('b' || substr(md5(random()::text), 1, 7)),
  name text not null check (char_length(name) between 1 and 20),
  description text not null default '' check (char_length(description) <= 100),
  sort int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.boards enable row level security;
revoke all on public.boards from anon, authenticated;
drop policy if exists "게시판 조회" on public.boards;
create policy "게시판 조회" on public.boards for select using (true);
grant select on public.boards to anon, authenticated;

insert into public.boards (id, name, description, sort) values
  ('free', '자유', '아무 이야기나 자유롭게', 1),
  ('game', '게임', 'WorldPlay 게임 이야기, 공략, 자랑', 2),
  ('qna',  '질문', '궁금한 건 여기에', 3)
on conflict (id) do nothing;

-- 3) 글에 게시판 연결 (기존 글은 자유게시판으로)
alter table public.posts add column if not exists board text not null default 'free';
alter table public.posts drop constraint if exists posts_board_check;
update public.posts set board = 'free' where board not in (select id from public.boards);
alter table public.posts drop constraint if exists posts_board_fkey;
alter table public.posts add constraint posts_board_fkey
  foreign key (board) references public.boards (id) on delete cascade;
create index if not exists posts_board_idx on public.posts (board, id desc);

-- 4) 공감
create table if not exists public.post_likes (
  post_id bigint not null references public.posts on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
alter table public.post_likes enable row level security;
revoke all on public.post_likes from anon, authenticated;

-- 5) 공개용 뷰 (작성자 id는 내보내지 않음)
create or replace view public.posts_public as
select
  p.id, p.title, p.body, p.created_at, p.is_anon,
  case when p.is_anon then '익명' else coalesce(pr.nickname, '알 수 없음') end as author,
  (p.author_id = auth.uid()) as mine,
  (select count(*) from public.comments c where c.post_id = p.id) as comment_count,
  p.board,
  (select count(*) from public.post_likes l where l.post_id = p.id) as like_count,
  exists (select 1 from public.post_likes l where l.post_id = p.id and l.user_id = auth.uid()) as liked
from public.posts p
left join public.profiles pr on pr.id = p.author_id;

-- 6) 글쓰기 / 댓글: 익명이 기본값
drop function if exists public.create_post(text, text, boolean);
drop function if exists public.create_post(text, text, text, boolean);
create function public.create_post(p_board text, p_title text, p_body text, p_anon boolean default true)
returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if auth.uid() is null then raise exception '로그인이 필요해요'; end if;
  if not exists (select 1 from public.boards where id = p_board) then raise exception '없는 게시판이에요'; end if;
  if exists (select 1 from public.posts where author_id = auth.uid() and created_at > now() - interval '30 seconds') then
    raise exception '글은 30초에 한 번만 쓸 수 있어요';
  end if;
  insert into public.posts (author_id, board, is_anon, title, body)
  values (auth.uid(), p_board, coalesce(p_anon, true), trim(p_title), trim(p_body))
  returning id into new_id;
  return new_id;
end; $$;

create or replace function public.create_comment(p_post bigint, p_body text, p_anon boolean)
returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if auth.uid() is null then raise exception '로그인이 필요해요'; end if;
  if exists (select 1 from public.comments where author_id = auth.uid() and created_at > now() - interval '5 seconds') then
    raise exception '댓글은 5초에 한 번만 쓸 수 있어요';
  end if;
  insert into public.comments (post_id, author_id, is_anon, body)
  values (p_post, auth.uid(), coalesce(p_anon, true), trim(p_body))
  returning id into new_id;
  return new_id;
end; $$;

-- 7) 삭제: 본인 또는 관리자
create or replace function public.delete_post(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.posts where id = p_id and (author_id = auth.uid() or public.is_admin());
  if not found then raise exception '삭제할 수 없어요'; end if;
end; $$;

create or replace function public.delete_comment(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.comments where id = p_id and (author_id = auth.uid() or public.is_admin());
  if not found then raise exception '삭제할 수 없어요'; end if;
end; $$;

-- 8) 공감 누르기 / 취소 (내 글에는 불가)
create or replace function public.toggle_like(p_post bigint)
returns json language plpgsql security definer set search_path = '' as $$
declare now_liked boolean;
begin
  if auth.uid() is null then raise exception '로그인이 필요해요'; end if;
  if not exists (select 1 from public.posts where id = p_post) then raise exception '없는 글이에요'; end if;
  if exists (select 1 from public.posts where id = p_post and author_id = auth.uid()) then
    raise exception '내 글에는 공감할 수 없어요';
  end if;
  delete from public.post_likes where post_id = p_post and user_id = auth.uid();
  if found then now_liked := false;
  else
    insert into public.post_likes (post_id, user_id) values (p_post, auth.uid());
    now_liked := true;
  end if;
  return json_build_object('liked', now_liked, 'count', (select count(*) from public.post_likes where post_id = p_post));
end; $$;

-- 9) 게시판 관리 (관리자만)
create or replace function public.admin_save_board(p_id text, p_name text, p_description text)
returns text language plpgsql security definer set search_path = '' as $$
declare bid text;
begin
  if not public.is_admin() then raise exception '관리자만 할 수 있어요'; end if;
  if p_id is null or p_id = '' then
    insert into public.boards (name, description, sort)
    values (trim(p_name), trim(coalesce(p_description, '')), coalesce((select max(sort) from public.boards), 0) + 1)
    returning id into bid;
  else
    update public.boards set name = trim(p_name), description = trim(coalesce(p_description, '')) where id = p_id
    returning id into bid;
    if bid is null then raise exception '없는 게시판이에요'; end if;
  end if;
  return bid;
end; $$;

create or replace function public.admin_delete_board(p_id text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception '관리자만 할 수 있어요'; end if;
  if (select count(*) from public.boards) <= 1 then raise exception '게시판은 최소 1개 있어야 해요'; end if;
  delete from public.boards where id = p_id;  -- 그 게시판의 글/댓글/공감도 함께 삭제됨
end; $$;

create or replace function public.admin_move_board(p_id text, p_dir int)
returns void language plpgsql security definer set search_path = '' as $$
declare cur_sort int; other_id text; other_sort int;
begin
  if not public.is_admin() then raise exception '관리자만 할 수 있어요'; end if;
  select sort into cur_sort from public.boards where id = p_id;
  if p_dir < 0 then
    select id, sort into other_id, other_sort from public.boards where sort < cur_sort or (sort = cur_sort and id < p_id) order by sort desc, id desc limit 1;
  else
    select id, sort into other_id, other_sort from public.boards where sort > cur_sort or (sort = cur_sort and id > p_id) order by sort, id limit 1;
  end if;
  if other_id is null then return; end if;
  if other_sort = cur_sort then other_sort := cur_sort + sign(p_dir); end if;
  update public.boards set sort = other_sort where id = p_id;
  update public.boards set sort = cur_sort where id = other_id;
end; $$;

-- 게시판별 글 수 (관리 화면용)
create or replace view public.boards_public as
select b.id, b.name, b.description, b.sort,
       (select count(*) from public.posts p where p.board = b.id) as post_count
from public.boards b;
grant select on public.boards_public to anon, authenticated;

-- 10) 실행 권한
revoke execute on function
  public.create_post(text, text, text, boolean), public.create_comment(bigint, text, boolean),
  public.delete_post(bigint), public.delete_comment(bigint), public.toggle_like(bigint),
  public.admin_save_board(text, text, text), public.admin_delete_board(text), public.admin_move_board(text, int)
from public, anon;
grant execute on function
  public.create_post(text, text, text, boolean), public.create_comment(bigint, text, boolean),
  public.delete_post(bigint), public.delete_comment(bigint), public.toggle_like(bigint),
  public.admin_save_board(text, text, text), public.admin_delete_board(text), public.admin_move_board(text, int)
to authenticated;
