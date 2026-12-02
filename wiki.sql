-- WorldPlay 위키 스피드런 같이 하기 (N명 방 / 공개방·비밀방 / 실시간 진행 / 서버 시각 기록)
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run
-- (supabase.sql 을 먼저 실행해서 profiles 테이블이 있어야 해요. 여러 번 실행해도 괜찮아요)

create extension if not exists pgcrypto with schema extensions;

-- 1) 테이블 (직접 쓰기는 막고, 아래 함수로만 바꿈)
create table if not exists public.wiki_rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users on delete cascade,
  is_public boolean not null default true,
  max_players int not null default 4 check (max_players between 2 and 8),
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'done')),
  level text,
  round int not null default 0,
  from_title text,
  to_title text,
  started_at timestamptz,          -- 출발 시각 (서버 기준, 카운트다운 3초 뒤)
  version int not null default 0,  -- 바뀔 때마다 +1
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.wiki_players (
  room_id uuid not null references public.wiki_rooms on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  nick text not null,
  joined_at timestamptz not null default now(),
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'finished', 'gaveup')),
  clicks int not null default 0,
  finished_ms int,                 -- 출발부터 도착까지 (서버 시각으로 잰 값)
  primary key (room_id, user_id)
);
create index if not exists wiki_players_user_idx on public.wiki_players (user_id);

-- 지나온 경로: 게임 중에는 본인 것만, 판이 끝나면 같은 방 사람 모두 볼 수 있음
create table if not exists public.wiki_paths (
  room_id uuid not null references public.wiki_rooms on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  path text[] not null default '{}',
  primary key (room_id, user_id)
);

-- 비밀방 비밀번호 (bcrypt), 틀린 횟수 (5번 틀리면 1분 막힘). 아무에게도 읽기 권한 없음
create table if not exists public.wiki_room_secrets (
  room_id uuid primary key references public.wiki_rooms on delete cascade,
  password_hash text not null
);
create table if not exists public.wiki_join_fails (
  user_id uuid not null references auth.users on delete cascade,
  room_id uuid not null references public.wiki_rooms on delete cascade,
  fails int not null default 0,
  last_at timestamptz not null default now(),
  primary key (user_id, room_id)
);

alter table public.wiki_rooms enable row level security;
alter table public.wiki_players enable row level security;
alter table public.wiki_paths enable row level security;
alter table public.wiki_room_secrets enable row level security;
alter table public.wiki_join_fails enable row level security;
revoke all on public.wiki_rooms, public.wiki_players, public.wiki_paths, public.wiki_room_secrets, public.wiki_join_fails from anon, authenticated;
grant select on public.wiki_rooms, public.wiki_players, public.wiki_paths to authenticated;

-- 방에 들어와 있는지 (정책 안에서 wiki_players를 다시 읽으면 무한 반복이라 security definer 함수로)
create or replace function public.wiki_is_member(p_room uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.wiki_players where room_id = p_room and user_id = auth.uid());
$$;

-- 같은 방이고 게임 중이 아닐 때 (경로 공개 조건)
create or replace function public.wiki_paths_open(p_room uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.wiki_is_member(p_room)
     and exists (select 1 from public.wiki_rooms where id = p_room and status <> 'playing');
$$;

drop policy if exists "내 위키방 보기" on public.wiki_rooms;
create policy "내 위키방 보기" on public.wiki_rooms for select using (public.wiki_is_member(id));
drop policy if exists "같은 방 사람 보기" on public.wiki_players;
create policy "같은 방 사람 보기" on public.wiki_players for select using (public.wiki_is_member(room_id));
drop policy if exists "경로 보기" on public.wiki_paths;
create policy "경로 보기" on public.wiki_paths for select using (auth.uid() = user_id or public.wiki_paths_open(room_id));

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'wiki_rooms') then
    alter publication supabase_realtime add table public.wiki_rooms;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'wiki_players') then
    alter publication supabase_realtime add table public.wiki_players;
  end if;
end $$;

-- 2) 내부용 함수
-- 방 상태가 바뀌었다고 알림 (사람 목록이 바뀌면 화면이 다시 불러옴)
create or replace function public._wiki_touch(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  update public.wiki_rooms set version = version + 1, updated_at = now() where id = p_room;
$$;

-- 아직 달리는 사람이 없으면 판 끝
create or replace function public._wiki_check_done(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.wiki_rooms where id = p_room and status = 'playing')
     and not exists (select 1 from public.wiki_players where room_id = p_room and status = 'playing') then
    update public.wiki_rooms set status = 'done', version = version + 1, updated_at = now() where id = p_room;
  end if;
end; $$;

-- 방 나가기 (방장이면 다음 사람에게 넘기고, 아무도 없으면 방 삭제)
create or replace function public._wiki_leave(p_uid uuid, p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare next_host uuid;
begin
  delete from public.wiki_players where room_id = p_room and user_id = p_uid;
  if not found then return; end if;
  delete from public.wiki_paths where room_id = p_room and user_id = p_uid;
  select user_id into next_host from public.wiki_players where room_id = p_room order by joined_at limit 1;
  if next_host is null then
    delete from public.wiki_rooms where id = p_room;
    return;
  end if;
  update public.wiki_rooms set host_id = next_host where id = p_room and host_id = p_uid;
  perform public._wiki_touch(p_room);
  perform public._wiki_check_done(p_room);
end; $$;

-- 비밀번호 확인 (틀리면 이유를 돌려주고 횟수 기록)
create or replace function public._wiki_password_error(p_room uuid, p_password text)
returns text language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); h text; f public.wiki_join_fails;
begin
  select * into f from public.wiki_join_fails where user_id = uid and room_id = p_room;
  if found and f.fails >= 5 and f.last_at > now() - interval '1 minute' then
    return '비밀번호를 너무 많이 틀렸어요. 1분 뒤에 다시 해 주세요';
  end if;
  select password_hash into h from public.wiki_room_secrets where room_id = p_room;
  if h is null or p_password is null or extensions.crypt(p_password, h) <> h then
    insert into public.wiki_join_fails as jf (user_id, room_id, fails, last_at) values (uid, p_room, 1, now())
    on conflict (user_id, room_id) do update
      set fails = case when jf.last_at < now() - interval '1 minute' then 1 else jf.fails + 1 end, last_at = now();
    return '비밀번호가 틀렸어요';
  end if;
  return null;
end; $$;

-- 3) 방 만들기 / 들어가기 / 나가기 (한 번에 한 방만: 다른 방에 있으면 거기서 나옴)
create or replace function public.wiki_create(p_public boolean, p_password text default null, p_max int default 4)
returns public.wiki_rooms language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); pub boolean := coalesce(p_public, true); r public.wiki_rooms; old uuid; nick text;
begin
  if uid is null then raise exception '로그인이 필요해요'; end if;
  if not pub and (p_password is null or char_length(p_password) not between 4 and 20) then
    raise exception '비밀번호는 4~20자로 정해 주세요';
  end if;
  if coalesce(p_max, 4) not between 2 and 8 then raise exception '인원은 2~8명으로 정해 주세요'; end if;
  if exists (select 1 from public.wiki_rooms where host_id = uid and created_at > now() - interval '3 seconds') then
    raise exception '잠시 후 다시 시도해 주세요';
  end if;
  for old in select room_id from public.wiki_players where user_id = uid loop
    perform public._wiki_leave(uid, old);
  end loop;
  select nickname into nick from public.profiles where id = uid;
  insert into public.wiki_rooms (host_id, is_public, max_players) values (uid, pub, coalesce(p_max, 4)) returning * into r;
  insert into public.wiki_players (room_id, user_id, nick) values (r.id, uid, coalesce(nick, '알 수 없음'));
  if not pub then
    insert into public.wiki_room_secrets (room_id, password_hash) values (r.id, extensions.crypt(p_password, extensions.gen_salt('bf')));
  end if;
  return r;
end; $$;

-- 성공하면 {"id"}, 실패하면 {"error"} (비밀번호 틀린 횟수를 남기려고 raise하지 않음)
create or replace function public.wiki_join(p_room uuid, p_password text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); r public.wiki_rooms; err text; old uuid; nick text;
begin
  if uid is null then return jsonb_build_object('error', '로그인이 필요해요'); end if;
  select * into r from public.wiki_rooms where id = p_room for update;
  if not found then return jsonb_build_object('error', '방이 없어졌어요'); end if;
  if exists (select 1 from public.wiki_players where room_id = p_room and user_id = uid) then
    return jsonb_build_object('id', r.id);
  end if;
  if r.status = 'playing' then return jsonb_build_object('error', '게임 중이에요. 이번 판이 끝나면 들어올 수 있어요'); end if;
  if (select count(*) from public.wiki_players where room_id = p_room) >= r.max_players then
    return jsonb_build_object('error', '방이 꽉 찼어요');
  end if;
  if not r.is_public then
    err := public._wiki_password_error(p_room, p_password);
    if err is not null then return jsonb_build_object('error', err); end if;
  end if;
  for old in select room_id from public.wiki_players where user_id = uid loop
    perform public._wiki_leave(uid, old);
  end loop;
  select nickname into nick from public.profiles where id = uid;
  insert into public.wiki_players (room_id, user_id, nick) values (p_room, uid, coalesce(nick, '알 수 없음'));
  perform public._wiki_touch(p_room);
  return jsonb_build_object('id', r.id);
end; $$;

create or replace function public.wiki_leave(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  select public._wiki_leave(auth.uid(), p_room);
$$;

-- 열린 방 목록 (대기 중이거나 판이 끝난 방, 자리가 남은 방, 2분 안에 누군가 있었던 방)
create or replace function public.wiki_open_rooms()
returns table (id uuid, host text, is_secret boolean, players int, max_players int, status text)
language sql stable security definer set search_path = '' as $$
  select r.id, coalesce(h.nick, '알 수 없음'), not r.is_public,
         (select count(*)::int from public.wiki_players p where p.room_id = r.id), r.max_players, r.status
  from public.wiki_rooms r
  left join public.wiki_players h on h.room_id = r.id and h.user_id = r.host_id
  where r.status in ('waiting', 'done')
    and r.updated_at > now() - interval '2 minutes'
    and not exists (select 1 from public.wiki_players p where p.room_id = r.id and p.user_id = auth.uid())
    and (select count(*) from public.wiki_players p where p.room_id = r.id) < r.max_players
  order by r.created_at desc
  limit 30;
$$;

-- 방에 있다는 신호 (30초마다)
create or replace function public.wiki_ping(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  update public.wiki_rooms set updated_at = now() where id = p_room and public.wiki_is_member(p_room);
$$;

-- 서버 시각 (화면 타이머를 서버에 맞추는 용도)
create or replace function public.wiki_now()
returns timestamptz language sql stable as $$ select now(); $$;

-- 4) 게임 진행
-- 방장이 시작: 문제(출발/목표 문서)는 방장 화면이 위키백과에서 골라서 보냄
create or replace function public.wiki_start(p_room uuid, p_from text, p_to text, p_level text)
returns public.wiki_rooms language plpgsql security definer set search_path = '' as $$
declare r public.wiki_rooms;
begin
  select * into r from public.wiki_rooms where id = p_room for update;
  if not found or r.host_id is distinct from auth.uid() then raise exception '방장만 시작할 수 있어요'; end if;
  if r.status = 'playing' then raise exception '이미 게임 중이에요'; end if;
  if (select count(*) from public.wiki_players where room_id = p_room) < 2 then raise exception '2명 이상이어야 시작할 수 있어요'; end if;
  if coalesce(trim(p_from), '') = '' or coalesce(trim(p_to), '') = '' or p_from = p_to
     or char_length(p_from) > 255 or char_length(p_to) > 255 then
    raise exception '문제가 올바르지 않아요';
  end if;
  update public.wiki_players
     set status = 'playing', clicks = 0, finished_ms = null
   where room_id = p_room;
  delete from public.wiki_paths where room_id = p_room;
  update public.wiki_rooms
     set status = 'playing', round = round + 1, from_title = p_from, to_title = p_to, level = p_level,
         started_at = now() + interval '3 seconds', version = version + 1, updated_at = now()
   where id = p_room
  returning * into r;
  return r;
end; $$;

-- 문서에 도착할 때마다 보고. 목표 문서면 도착 처리 (시간은 서버 시각으로)
create or replace function public.wiki_progress(p_room uuid, p_title text, p_clicks int)
returns public.wiki_players language plpgsql security definer set search_path = '' as $$
declare r public.wiki_rooms; p public.wiki_players;
begin
  select * into r from public.wiki_rooms where id = p_room;
  select * into p from public.wiki_players where room_id = p_room and user_id = auth.uid() for update;
  if r.id is null or p.user_id is null then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'playing' or p.status <> 'playing' then return p; end if;
  if now() < r.started_at then raise exception '아직 출발 전이에요'; end if;
  if p_title is null or char_length(p_title) > 255 or p_clicks is null or p_clicks < 0 or p_clicks > 10000 then
    raise exception '잘못된 기록이에요';
  end if;
  update public.wiki_players
     set clicks = p_clicks,
         status = case when p_title = r.to_title then 'finished' else 'playing' end,
         finished_ms = case when p_title = r.to_title
                            then (extract(epoch from (now() - r.started_at)) * 1000)::int end
   where room_id = p_room and user_id = auth.uid()
  returning * into p;
  insert into public.wiki_paths as wp (room_id, user_id, path) values (p_room, auth.uid(), array[p_title])
  on conflict (room_id, user_id) do update
    set path = case when cardinality(wp.path) >= 300 then wp.path else wp.path || p_title end;
  if p.status = 'finished' then perform public._wiki_check_done(p_room); end if;
  return p;
end; $$;

create or replace function public.wiki_giveup(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.wiki_players set status = 'gaveup'
   where room_id = p_room and user_id = auth.uid() and status = 'playing';
  if found then perform public._wiki_check_done(p_room); end if;
end; $$;

-- 방장이 판 끝내기 (아직 달리는 사람은 포기 처리)
create or replace function public.wiki_end(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.wiki_rooms where id = p_room and host_id = auth.uid() and status = 'playing') then
    raise exception '방장만 판을 끝낼 수 있어요';
  end if;
  update public.wiki_players set status = 'gaveup' where room_id = p_room and status = 'playing';
  perform public._wiki_check_done(p_room);
end; $$;

-- 5) 실행 권한 (로그인한 사용자만, 내부용 함수는 막음)
revoke execute on function public._wiki_touch(uuid), public._wiki_check_done(uuid), public._wiki_leave(uuid, uuid),
  public._wiki_password_error(uuid, text) from public, anon, authenticated;
revoke execute on function
  public.wiki_create(boolean, text, int), public.wiki_join(uuid, text), public.wiki_leave(uuid),
  public.wiki_open_rooms(), public.wiki_ping(uuid), public.wiki_now(), public.wiki_start(uuid, text, text, text),
  public.wiki_progress(uuid, text, int), public.wiki_giveup(uuid), public.wiki_end(uuid), public.wiki_is_member(uuid), public.wiki_paths_open(uuid)
  from public, anon;
grant execute on function
  public.wiki_create(boolean, text, int), public.wiki_join(uuid, text), public.wiki_leave(uuid),
  public.wiki_open_rooms(), public.wiki_ping(uuid), public.wiki_now(), public.wiki_start(uuid, text, text, text),
  public.wiki_progress(uuid, text, int), public.wiki_giveup(uuid), public.wiki_end(uuid), public.wiki_is_member(uuid), public.wiki_paths_open(uuid)
  to authenticated;
