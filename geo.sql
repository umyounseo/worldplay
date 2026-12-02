-- WorldPlay 어디게? (위치 맞히기) 같이 하기: N명 방 / 서버 채점(거리·점수) / 서버 시각
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run
-- (supabase.sql 을 먼저 실행해서 profiles 테이블이 있어야 해요. 여러 번 실행해도 괜찮아요)

create extension if not exists pgcrypto with schema extensions;

-- 1) 테이블 (직접 쓰기는 막고, 아래 함수로만 바꿈)
create table if not exists public.geo_rooms (
  id uuid primary key default gen_random_uuid(),
  host_id uuid not null references auth.users on delete cascade,
  is_public boolean not null default true,
  max_players int not null default 4 check (max_players between 2 and 8),
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'done')),
  game int not null default 0,               -- 몇 번째 판
  rounds int not null default 5,             -- 한 판 라운드 수
  time_limit int not null default 90,        -- 라운드 제한 시간(초)
  r_index int not null default 0,            -- 지금 라운드 (0부터)
  r_starts_at timestamptz,
  r_ends_at timestamptz,                     -- 모두 찍으면 앞당겨짐
  version int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.geo_players (
  room_id uuid not null references public.geo_rooms on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  nick text not null,
  joined_at timestamptz not null default now(),
  score int not null default 0,
  guessed_r int not null default -1,         -- 이번 판에서 마지막으로 찍은 라운드
  primary key (room_id, user_id)
);
create index if not exists geo_players_user_idx on public.geo_players (user_id);

-- 정답 위치 (아무도 직접 못 읽음. 사진 id만 geo_current로, 좌표는 라운드가 끝나야 geo_reveal로)
create table if not exists public.geo_locations (
  room_id uuid not null references public.geo_rooms on delete cascade,
  game int not null,
  idx int not null,
  image_id text not null,
  lat double precision not null,
  lng double precision not null,
  primary key (room_id, game, idx)
);

create table if not exists public.geo_guesses (
  room_id uuid not null references public.geo_rooms on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  game int not null,
  idx int not null,
  lat double precision not null,
  lng double precision not null,
  dist_m double precision not null,
  points int not null,
  guessed_at timestamptz not null default now(),
  primary key (room_id, user_id, game, idx)
);

create table if not exists public.geo_room_secrets (
  room_id uuid primary key references public.geo_rooms on delete cascade,
  password_hash text not null
);
create table if not exists public.geo_join_fails (
  user_id uuid not null references auth.users on delete cascade,
  room_id uuid not null references public.geo_rooms on delete cascade,
  fails int not null default 0,
  last_at timestamptz not null default now(),
  primary key (user_id, room_id)
);

alter table public.geo_rooms enable row level security;
alter table public.geo_players enable row level security;
alter table public.geo_locations enable row level security;
alter table public.geo_guesses enable row level security;
alter table public.geo_room_secrets enable row level security;
alter table public.geo_join_fails enable row level security;
revoke all on public.geo_rooms, public.geo_players, public.geo_locations, public.geo_guesses,
  public.geo_room_secrets, public.geo_join_fails from anon, authenticated;
grant select on public.geo_rooms, public.geo_players to authenticated;

create or replace function public.geo_is_member(p_room uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.geo_players where room_id = p_room and user_id = auth.uid());
$$;

drop policy if exists "내 어디게 방 보기" on public.geo_rooms;
create policy "내 어디게 방 보기" on public.geo_rooms for select using (public.geo_is_member(id));
drop policy if exists "같은 방 사람 보기" on public.geo_players;
create policy "같은 방 사람 보기" on public.geo_players for select using (public.geo_is_member(room_id));

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'geo_rooms') then
    alter publication supabase_realtime add table public.geo_rooms;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'geo_players') then
    alter publication supabase_realtime add table public.geo_players;
  end if;
end $$;

-- 2) 계산 / 내부용 함수
-- 두 좌표 사이 거리(m), 하버사인 공식
create or replace function public.geo_distance(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

-- 점수: 25m 안이면 5000점, 멀어질수록 줄어듦 (2,000km마다 약 1/e배)
create or replace function public.geo_points(dist_m double precision)
returns int language sql immutable set search_path = '' as $$
  select case when dist_m <= 25 then 5000 else round(5000 * exp(-dist_m / 2000000.0))::int end;
$$;

create or replace function public._geo_touch(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  update public.geo_rooms set version = version + 1, updated_at = now() where id = p_room;
$$;

-- 지금 라운드를 모두 찍었으면 마감을 앞당김
create or replace function public._geo_check_all_guessed(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.geo_rooms r
     set r_ends_at = now(), version = version + 1, updated_at = now()
   where r.id = p_room and r.status = 'playing' and r.r_ends_at > now() and r.r_starts_at <= now()
     and not exists (select 1 from public.geo_players p where p.room_id = p_room and p.guessed_r < r.r_index);
end; $$;

create or replace function public._geo_leave(p_uid uuid, p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare next_host uuid;
begin
  delete from public.geo_players where room_id = p_room and user_id = p_uid;
  if not found then return; end if;
  select user_id into next_host from public.geo_players where room_id = p_room order by joined_at limit 1;
  if next_host is null then
    delete from public.geo_rooms where id = p_room;
    return;
  end if;
  update public.geo_rooms set host_id = next_host where id = p_room and host_id = p_uid;
  perform public._geo_touch(p_room);
  perform public._geo_check_all_guessed(p_room);
end; $$;

create or replace function public._geo_password_error(p_room uuid, p_password text)
returns text language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); h text; f public.geo_join_fails;
begin
  select * into f from public.geo_join_fails where user_id = uid and room_id = p_room;
  if found and f.fails >= 5 and f.last_at > now() - interval '1 minute' then
    return '비밀번호를 너무 많이 틀렸어요. 1분 뒤에 다시 해 주세요';
  end if;
  select password_hash into h from public.geo_room_secrets where room_id = p_room;
  if h is null or p_password is null or extensions.crypt(p_password, h) <> h then
    insert into public.geo_join_fails as jf (user_id, room_id, fails, last_at) values (uid, p_room, 1, now())
    on conflict (user_id, room_id) do update
      set fails = case when jf.last_at < now() - interval '1 minute' then 1 else jf.fails + 1 end, last_at = now();
    return '비밀번호가 틀렸어요';
  end if;
  return null;
end; $$;

-- 3) 방 만들기 / 들어가기 / 나가기 (한 번에 한 방만)
create or replace function public.geo_create(p_public boolean, p_password text default null, p_max int default 4)
returns public.geo_rooms language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); pub boolean := coalesce(p_public, true); r public.geo_rooms; old uuid; nick text;
begin
  if uid is null then raise exception '로그인이 필요해요'; end if;
  if not pub and (p_password is null or char_length(p_password) not between 4 and 20) then
    raise exception '비밀번호는 4~20자로 정해 주세요';
  end if;
  if coalesce(p_max, 4) not between 2 and 8 then raise exception '인원은 2~8명으로 정해 주세요'; end if;
  if exists (select 1 from public.geo_rooms where host_id = uid and created_at > now() - interval '3 seconds') then
    raise exception '잠시 후 다시 시도해 주세요';
  end if;
  for old in select room_id from public.geo_players where user_id = uid loop
    perform public._geo_leave(uid, old);
  end loop;
  select nickname into nick from public.profiles where id = uid;
  insert into public.geo_rooms (host_id, is_public, max_players) values (uid, pub, coalesce(p_max, 4)) returning * into r;
  insert into public.geo_players (room_id, user_id, nick) values (r.id, uid, coalesce(nick, '알 수 없음'));
  if not pub then
    insert into public.geo_room_secrets (room_id, password_hash) values (r.id, extensions.crypt(p_password, extensions.gen_salt('bf')));
  end if;
  return r;
end; $$;

create or replace function public.geo_join(p_room uuid, p_password text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); r public.geo_rooms; err text; old uuid; nick text;
begin
  if uid is null then return jsonb_build_object('error', '로그인이 필요해요'); end if;
  select * into r from public.geo_rooms where id = p_room for update;
  if not found then return jsonb_build_object('error', '방이 없어졌어요'); end if;
  if exists (select 1 from public.geo_players where room_id = p_room and user_id = uid) then
    return jsonb_build_object('id', r.id);
  end if;
  if r.status = 'playing' then return jsonb_build_object('error', '게임 중이에요. 이번 판이 끝나면 들어올 수 있어요'); end if;
  if (select count(*) from public.geo_players where room_id = p_room) >= r.max_players then
    return jsonb_build_object('error', '방이 꽉 찼어요');
  end if;
  if not r.is_public then
    err := public._geo_password_error(p_room, p_password);
    if err is not null then return jsonb_build_object('error', err); end if;
  end if;
  for old in select room_id from public.geo_players where user_id = uid loop
    perform public._geo_leave(uid, old);
  end loop;
  select nickname into nick from public.profiles where id = uid;
  insert into public.geo_players (room_id, user_id, nick) values (p_room, uid, coalesce(nick, '알 수 없음'));
  perform public._geo_touch(p_room);
  return jsonb_build_object('id', r.id);
end; $$;

create or replace function public.geo_leave(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  select public._geo_leave(auth.uid(), p_room);
$$;

create or replace function public.geo_open_rooms()
returns table (id uuid, host text, is_secret boolean, players int, max_players int, status text)
language sql stable security definer set search_path = '' as $$
  select r.id, coalesce(h.nick, '알 수 없음'), not r.is_public,
         (select count(*)::int from public.geo_players p where p.room_id = r.id), r.max_players, r.status
  from public.geo_rooms r
  left join public.geo_players h on h.room_id = r.id and h.user_id = r.host_id
  where r.status in ('waiting', 'done')
    and r.updated_at > now() - interval '2 minutes'
    and not exists (select 1 from public.geo_players p where p.room_id = r.id and p.user_id = auth.uid())
    and (select count(*) from public.geo_players p where p.room_id = r.id) < r.max_players
  order by r.created_at desc
  limit 30;
$$;

create or replace function public.geo_ping(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  update public.geo_rooms set updated_at = now() where id = p_room and public.geo_is_member(p_room);
$$;

create or replace function public.geo_now()
returns timestamptz language sql stable as $$ select now(); $$;

-- 4) 진행
-- 방장이 시작: 장소(사진 id + 좌표)는 방장 화면이 Mapillary에서 골라서 보냄
-- p_locs: [{"image_id": "...", "lat": 37.5, "lng": 127.0}, ...] (1~10개)
create or replace function public.geo_start(p_room uuid, p_locs jsonb, p_time_limit int default 90)
returns public.geo_rooms language plpgsql security definer set search_path = '' as $$
declare r public.geo_rooms; n int; i int; loc jsonb;
begin
  select * into r from public.geo_rooms where id = p_room for update;
  if not found or r.host_id is distinct from auth.uid() then raise exception '방장만 시작할 수 있어요'; end if;
  if r.status = 'playing' then raise exception '이미 게임 중이에요'; end if;
  if (select count(*) from public.geo_players where room_id = p_room) < 2 then raise exception '2명 이상이어야 시작할 수 있어요'; end if;
  if jsonb_typeof(p_locs) <> 'array' then raise exception '장소가 올바르지 않아요'; end if;
  n := jsonb_array_length(p_locs);
  if n not between 1 and 10 then raise exception '장소는 1~10개여야 해요'; end if;
  if coalesce(p_time_limit, 90) not between 20 and 600 then raise exception '제한 시간은 20~600초로 정해 주세요'; end if;
  for i in 0..n - 1 loop
    loc := p_locs -> i;
    if coalesce(loc ->> 'image_id', '') = '' or char_length(loc ->> 'image_id') > 64
       or (loc ->> 'lat')::double precision not between -90 and 90
       or (loc ->> 'lng')::double precision not between -180 and 180 then
      raise exception '장소가 올바르지 않아요';
    end if;
    insert into public.geo_locations (room_id, game, idx, image_id, lat, lng)
    values (p_room, r.game + 1, i, loc ->> 'image_id', (loc ->> 'lat')::double precision, (loc ->> 'lng')::double precision)
    on conflict (room_id, game, idx) do update set image_id = excluded.image_id, lat = excluded.lat, lng = excluded.lng;
  end loop;
  delete from public.geo_locations where room_id = p_room and game <= r.game;  -- 이전 판 장소 정리
  delete from public.geo_guesses where room_id = p_room and game <= r.game;
  update public.geo_players set score = 0, guessed_r = -1 where room_id = p_room;
  update public.geo_rooms
     set status = 'playing', game = game + 1, rounds = n, time_limit = coalesce(p_time_limit, 90), r_index = 0,
         r_starts_at = now() + interval '3 seconds',
         r_ends_at = now() + interval '3 seconds' + make_interval(secs => coalesce(p_time_limit, 90)),
         version = version + 1, updated_at = now()
   where id = p_room
  returning * into r;
  return r;
end; $$;

-- 지금 라운드 사진 (좌표 없이)
create or replace function public.geo_current(p_room uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.geo_rooms; img text;
begin
  select * into r from public.geo_rooms where id = p_room;
  if not found or not public.geo_is_member(p_room) then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'playing' then return null; end if;
  if now() < r.r_starts_at then
    return jsonb_build_object('idx', r.r_index, 'rounds', r.rounds, 'ready', false);
  end if;
  select image_id into img from public.geo_locations where room_id = p_room and game = r.game and idx = r.r_index;
  return jsonb_build_object('idx', r.r_index, 'rounds', r.rounds, 'ready', true, 'image_id', img);
end; $$;

-- 핀 찍기 (라운드마다 한 번, 마감 전까지). 거리와 점수는 서버가 계산
create or replace function public.geo_guess(p_room uuid, p_idx int, p_lat double precision, p_lng double precision)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.geo_rooms; p public.geo_players; loc public.geo_locations; d double precision; pts int;
begin
  select * into r from public.geo_rooms where id = p_room for update;
  select * into p from public.geo_players where room_id = p_room and user_id = auth.uid() for update;
  if r.id is null or p.user_id is null then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'playing' or p_idx <> r.r_index then raise exception '지금 라운드가 아니에요'; end if;
  if now() < r.r_starts_at then raise exception '아직 시작 전이에요'; end if;
  if now() > r.r_ends_at then raise exception '시간이 끝났어요'; end if;
  if p.guessed_r >= p_idx then raise exception '이미 찍었어요'; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception '위치가 올바르지 않아요';
  end if;
  select * into loc from public.geo_locations where room_id = p_room and game = r.game and idx = p_idx;
  d := public.geo_distance(loc.lat, loc.lng, p_lat, p_lng);
  pts := public.geo_points(d);
  insert into public.geo_guesses (room_id, user_id, game, idx, lat, lng, dist_m, points)
  values (p_room, auth.uid(), r.game, p_idx, p_lat, p_lng, d, pts);
  update public.geo_players set score = score + pts, guessed_r = p_idx where room_id = p_room and user_id = auth.uid();
  perform public._geo_check_all_guessed(p_room);
  return jsonb_build_object('ok', true);
end; $$;

-- 라운드 결과: 정답 위치와 모두의 핀 (마감이 지난 라운드만)
create or replace function public.geo_reveal(p_room uuid, p_idx int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.geo_rooms; loc public.geo_locations;
begin
  select * into r from public.geo_rooms where id = p_room;
  if not found or not public.geo_is_member(p_room) then raise exception '방을 찾을 수 없어요'; end if;
  if p_idx is null or p_idx < 0 or p_idx >= r.rounds then raise exception '없는 라운드예요'; end if;
  if r.status = 'playing' and (p_idx > r.r_index or (p_idx = r.r_index and now() < r.r_ends_at)) then
    raise exception '아직 공개 전이에요';
  end if;
  select * into loc from public.geo_locations where room_id = p_room and game = r.game and idx = p_idx;
  return jsonb_build_object(
    'idx', p_idx, 'lat', loc.lat, 'lng', loc.lng, 'image_id', loc.image_id,
    'guesses', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', g.user_id, 'nick', p.nick, 'lat', g.lat, 'lng', g.lng,
                                          'dist_m', round(g.dist_m), 'points', g.points) order by g.points desc)
      from public.geo_guesses g join public.geo_players p on p.room_id = g.room_id and p.user_id = g.user_id
      where g.room_id = p_room and g.game = r.game and g.idx = p_idx), '[]'::jsonb));
end; $$;

-- 다음 라운드로 (결과 공개 10초가 지난 뒤, 또는 방장이 바로 넘김. 아무나 불러도 한 번만 넘어감)
create or replace function public.geo_advance(p_room uuid, p_idx int)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.geo_rooms;
begin
  select * into r from public.geo_rooms where id = p_room for update;
  if not found or not public.geo_is_member(p_room) then return; end if;
  if r.status <> 'playing' or r.r_index <> p_idx or now() < r.r_ends_at then return; end if;
  if now() < r.r_ends_at + interval '10 seconds' and r.host_id is distinct from auth.uid() then return; end if;
  if p_idx + 1 >= r.rounds then
    update public.geo_rooms set status = 'done', version = version + 1, updated_at = now() where id = p_room;
  else
    update public.geo_rooms
       set r_index = p_idx + 1, r_starts_at = now(), r_ends_at = now() + make_interval(secs => time_limit),
           version = version + 1, updated_at = now()
     where id = p_room;
  end if;
end; $$;

create or replace function public.geo_end(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.geo_rooms set status = 'done', version = version + 1, updated_at = now()
   where id = p_room and host_id = auth.uid() and status = 'playing';
  if not found then raise exception '방장만 판을 끝낼 수 있어요'; end if;
end; $$;

-- 5) 실행 권한
revoke execute on function public._geo_touch(uuid), public._geo_check_all_guessed(uuid), public._geo_leave(uuid, uuid),
  public._geo_password_error(uuid, text) from public, anon, authenticated;
revoke execute on function
  public.geo_create(boolean, text, int), public.geo_join(uuid, text), public.geo_leave(uuid), public.geo_open_rooms(),
  public.geo_ping(uuid), public.geo_now(), public.geo_start(uuid, jsonb, int), public.geo_current(uuid),
  public.geo_guess(uuid, int, double precision, double precision), public.geo_reveal(uuid, int),
  public.geo_advance(uuid, int), public.geo_end(uuid), public.geo_is_member(uuid)
  from public, anon;
grant execute on function
  public.geo_create(boolean, text, int), public.geo_join(uuid, text), public.geo_leave(uuid), public.geo_open_rooms(),
  public.geo_ping(uuid), public.geo_now(), public.geo_start(uuid, jsonb, int), public.geo_current(uuid),
  public.geo_guess(uuid, int, double precision, double precision), public.geo_reveal(uuid, int),
  public.geo_advance(uuid, int), public.geo_end(uuid), public.geo_is_member(uuid)
  to authenticated;
