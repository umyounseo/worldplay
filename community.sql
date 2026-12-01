-- WorldPlay 커뮤니티 (게시글 / 댓글 / 익명)
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run

-- 1) 테이블 (직접 접근은 막고, 아래 뷰/함수로만 읽고 씀)
create table if not exists public.posts (
  id bigint generated always as identity primary key,
  author_id uuid not null references auth.users on delete cascade,
  is_anon boolean not null default false,
  title text not null check (char_length(title) between 1 and 100),
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);

create table if not exists public.comments (
  id bigint generated always as identity primary key,
  post_id bigint not null references public.posts on delete cascade,
  author_id uuid not null references auth.users on delete cascade,
  is_anon boolean not null default false,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists comments_post_idx on public.comments (post_id, id);

alter table public.posts enable row level security;
alter table public.comments enable row level security;
revoke all on public.posts, public.comments from anon, authenticated;

-- 2) 공개용 뷰: 작성자 id는 절대 내보내지 않고, 이름만 보여줌
create or replace view public.posts_public as
select
  p.id, p.title, p.body, p.created_at, p.is_anon,
  case when p.is_anon then '익명' else coalesce(pr.nickname, '알 수 없음') end as author,
  (p.author_id = auth.uid()) as mine,
  (select count(*) from public.comments c where c.post_id = p.id) as comment_count
from public.posts p
left join public.profiles pr on pr.id = p.author_id;

create or replace view public.comments_public as
with anon_order as (
  select c2.post_id, c2.author_id,
         row_number() over (partition by c2.post_id order by min(c2.id)) as n
  from public.comments c2
  join public.posts p2 on p2.id = c2.post_id
  where c2.is_anon and c2.author_id <> p2.author_id
  group by c2.post_id, c2.author_id
)
select
  c.id, c.post_id, c.body, c.created_at,
  case
    when c.is_anon and c.author_id = p.author_id then '익명(글쓴이)'
    when c.is_anon then '익명' || ao.n
    else coalesce(pr.nickname, '알 수 없음') || case when c.author_id = p.author_id then ' (글쓴이)' else '' end
  end as author,
  (c.author_id = auth.uid()) as mine
from public.comments c
join public.posts p on p.id = c.post_id
left join public.profiles pr on pr.id = c.author_id
left join anon_order ao on ao.post_id = c.post_id and ao.author_id = c.author_id;

grant select on public.posts_public, public.comments_public to anon, authenticated;

-- 3) 쓰기 / 삭제 함수 (로그인한 사용자만, 본인 것만 삭제)
create or replace function public.create_post(p_title text, p_body text, p_anon boolean)
returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if auth.uid() is null then raise exception '로그인이 필요해요'; end if;
  if exists (select 1 from public.posts where author_id = auth.uid() and created_at > now() - interval '30 seconds') then
    raise exception '글은 30초에 한 번만 쓸 수 있어요';
  end if;
  insert into public.posts (author_id, is_anon, title, body)
  values (auth.uid(), coalesce(p_anon, false), trim(p_title), trim(p_body))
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
  values (p_post, auth.uid(), coalesce(p_anon, false), trim(p_body))
  returning id into new_id;
  return new_id;
end; $$;

create or replace function public.delete_post(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.posts where id = p_id and author_id = auth.uid();
  if not found then raise exception '삭제할 수 없어요'; end if;
end; $$;

create or replace function public.delete_comment(p_id bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.comments where id = p_id and author_id = auth.uid();
  if not found then raise exception '삭제할 수 없어요'; end if;
end; $$;

revoke execute on function public.create_post(text, text, boolean), public.create_comment(bigint, text, boolean),
  public.delete_post(bigint), public.delete_comment(bigint) from public, anon;
grant execute on function public.create_post(text, text, boolean), public.create_comment(bigint, text, boolean),
  public.delete_post(bigint), public.delete_comment(bigint) to authenticated;
