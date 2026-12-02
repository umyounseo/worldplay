-- WorldPlay 오목 (공개방 / 비밀방 / 닉네임 초대 / 실시간 대전 / 방 채팅)
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run
-- (supabase.sql 을 먼저 실행해서 profiles 테이블이 있어야 해요)
-- 여러 번 실행해도 괜찮아요. (예전 버전에서 바뀐 부분은 자동으로 정리)

create extension if not exists pgcrypto with schema extensions;

-- 1) 테이블 (직접 쓰기는 막고, 아래 함수로만 바꿈)
create table if not exists public.omok_rooms (
  id uuid primary key default gen_random_uuid(),
  is_public boolean not null default true,         -- false면 비밀방 (비밀번호 필요)
  host_id uuid not null references auth.users on delete cascade,
  guest_id uuid references auth.users on delete set null,
  black_id uuid references auth.users on delete set null,
  status text not null default 'waiting' check (status in ('waiting', 'playing', 'done')),
  board text not null default repeat('.', 225),   -- 15x15, '.' 빈칸 / 'b' 흑 / 'w' 백
  turn text not null default 'b' check (turn in ('b', 'w')),
  moves int not null default 0,
  last_move int,
  winner text check (winner in ('b', 'w', 'draw')),
  end_reason text,                                 -- five / resign / leave / full
  rematch_by uuid,
  closed_by uuid,                                  -- 끝난 뒤 방을 나간 사람
  version int not null default 0,                  -- 바뀔 때마다 +1 (오래된 실시간 이벤트 무시용)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.omok_rooms drop column if exists code;  -- 예전 버전의 방 코드
create index if not exists omok_rooms_host_idx on public.omok_rooms (host_id, status);
create index if not exists omok_rooms_guest_idx on public.omok_rooms (guest_id, status);

create table if not exists public.omok_invites (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.omok_rooms on delete cascade,
  from_id uuid not null references auth.users on delete cascade,
  to_id uuid not null references auth.users on delete cascade,
  from_nick text not null,
  to_nick text not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'expired')),
  created_at timestamptz not null default now()
);
create index if not exists omok_invites_to_idx on public.omok_invites (to_id, status);

-- 비밀방 비밀번호 (bcrypt 해시). 아무에게도 읽기 권한 없음, 함수 안에서만 확인
create table if not exists public.omok_room_secrets (
  room_id uuid primary key references public.omok_rooms on delete cascade,
  password_hash text not null
);
-- 비밀번호 틀린 횟수 (5번 틀리면 1분 동안 막음)
create table if not exists public.omok_join_fails (
  user_id uuid not null references auth.users on delete cascade,
  room_id uuid not null references public.omok_rooms on delete cascade,
  fails int not null default 0,
  last_at timestamptz not null default now(),
  primary key (user_id, room_id)
);
alter table public.omok_room_secrets enable row level security;
alter table public.omok_join_fails enable row level security;
revoke all on public.omok_room_secrets, public.omok_join_fails from anon, authenticated;

alter table public.omok_rooms enable row level security;
alter table public.omok_invites enable row level security;
revoke all on public.omok_rooms, public.omok_invites from anon, authenticated;
grant select on public.omok_rooms, public.omok_invites to authenticated;

drop policy if exists "내 오목방 보기" on public.omok_rooms;
create policy "내 오목방 보기" on public.omok_rooms
  for select using (auth.uid() = host_id or auth.uid() = guest_id);
drop policy if exists "내 초대 보기" on public.omok_invites;
create policy "내 초대 보기" on public.omok_invites
  for select using (auth.uid() = to_id or auth.uid() = from_id);

-- 실시간 반영 켜기
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'omok_rooms') then
    alter publication supabase_realtime add table public.omok_rooms;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'omok_invites') then
    alter publication supabase_realtime add table public.omok_invites;
  end if;
end $$;

-- 2) 오목 판정: idx에 c를 놓았을 때 5개 이상 이어졌는지 (흑의 장목은 아래 금수 검사에서 먼저 막힘)
create or replace function public.omok_five(p_board text, p_idx int, p_c text)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  r int := p_idx / 15;
  c int := p_idx % 15;
  dr int[] := array[0, 1, 1, 1];
  dc int[] := array[1, 0, 1, -1];
  d int; s int; k int; n int; rr int; cc int;
begin
  for d in 1..4 loop
    n := 1;
    foreach s in array array[1, -1] loop
      k := 1;
      loop
        rr := r + dr[d] * k * s;
        cc := c + dc[d] * k * s;
        exit when rr < 0 or rr > 14 or cc < 0 or cc > 14 or substr(p_board, rr * 15 + cc + 1, 1) <> p_c;
        n := n + 1;
        k := k + 1;
      end loop;
    end loop;
    if n >= 5 then return true; end if;
  end loop;
  return false;
end; $$;

-- 내부용: 방에서 내 상대 / 내 돌 색
create or replace function public.omok_is_member(r public.omok_rooms)
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() is not null and (auth.uid() = r.host_id or auth.uid() is not distinct from r.guest_id);
$$;

-- 예전 버전 함수 정리 (이름은 같고 인자/반환값이 바뀐 것)
drop function if exists public.omok_create(boolean);
drop function if exists public.omok_join(text);
drop function if exists public.omok_open_rooms();

-- 3) 방 만들기: 공개방, 또는 비밀번호가 있는 비밀방 (이전에 만든 대기 중인 방은 정리)
create or replace function public.omok_create(p_public boolean, p_password text default null)
returns public.omok_rooms language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  pub boolean := coalesce(p_public, true);
  r public.omok_rooms;
begin
  if uid is null then raise exception '로그인이 필요해요'; end if;
  if not pub and (p_password is null or char_length(p_password) not between 4 and 20) then
    raise exception '비밀번호는 4~20자로 정해 주세요';
  end if;
  if exists (select 1 from public.omok_rooms where host_id = uid and created_at > now() - interval '3 seconds') then
    raise exception '잠시 후 다시 시도해 주세요';
  end if;
  delete from public.omok_rooms where host_id = uid and status = 'waiting';
  insert into public.omok_rooms (is_public, host_id, black_id)
  values (pub, uid, uid)
  returning * into r;
  if not pub then
    insert into public.omok_room_secrets (room_id, password_hash)
    values (r.id, extensions.crypt(p_password, extensions.gen_salt('bf')));
  end if;
  return r;
end; $$;

-- 내부용: 방 참가 (흑/백은 무작위)
create or replace function public._omok_join(p_room uuid)
returns public.omok_rooms language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r public.omok_rooms;
begin
  if uid is null then raise exception '로그인이 필요해요'; end if;
  select * into r from public.omok_rooms where id = p_room for update;
  if not found then raise exception '방이 없어졌어요'; end if;
  if public.omok_is_member(r) then return r; end if;
  if r.status <> 'waiting' or r.guest_id is not null then raise exception '이미 게임이 시작된 방이에요'; end if;
  update public.omok_rooms
     set guest_id = uid, status = 'playing',
         black_id = case when random() < 0.5 then host_id else uid end,
         version = version + 1, updated_at = now()
   where id = p_room
  returning * into r;
  update public.omok_invites set status = 'expired'
   where room_id = p_room and status = 'pending' and to_id <> uid;
  update public.omok_invites set status = 'accepted'
   where room_id = p_room and status = 'pending' and to_id = uid;
  return r;
end; $$;

-- 목록에서 입장. 비밀방은 비밀번호 확인 (초대받은 사람은 비밀번호 없이 입장)
-- 틀린 횟수를 저장해야 해서 오류를 raise하지 않고 {"error": "..."} 로 돌려줌 (raise하면 기록도 취소됨)
create or replace function public.omok_join(p_room uuid, p_password text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r public.omok_rooms;
  h text;
  f public.omok_join_fails;
begin
  if uid is null then return jsonb_build_object('error', '로그인이 필요해요'); end if;
  select * into r from public.omok_rooms where id = p_room;
  if not found then return jsonb_build_object('error', '방이 없어졌어요'); end if;
  if public.omok_is_member(r) then return jsonb_build_object('id', r.id); end if;
  if r.status <> 'waiting' or r.guest_id is not null then
    return jsonb_build_object('error', '이미 게임이 시작된 방이에요');
  end if;

  if not r.is_public and not exists (
    select 1 from public.omok_invites where room_id = p_room and to_id = uid and status = 'pending'
  ) then
    select * into f from public.omok_join_fails where user_id = uid and room_id = p_room;
    if found and f.fails >= 5 and f.last_at > now() - interval '1 minute' then
      return jsonb_build_object('error', '비밀번호를 너무 많이 틀렸어요. 1분 뒤에 다시 해 주세요');
    end if;
    select password_hash into h from public.omok_room_secrets where room_id = p_room;
    if h is null or p_password is null or extensions.crypt(p_password, h) <> h then
      insert into public.omok_join_fails as jf (user_id, room_id, fails, last_at)
      values (uid, p_room, 1, now())
      on conflict (user_id, room_id) do update
        set fails = case when jf.last_at < now() - interval '1 minute' then 1 else jf.fails + 1 end,
            last_at = now();
      return jsonb_build_object('error', '비밀번호가 틀렸어요');
    end if;
  end if;

  return jsonb_build_object('id', (public._omok_join(p_room)).id);
end; $$;

-- 열린 방 목록: 공개방 + 비밀방(자물쇠 표시). 방장이 30초마다 신호를 보내는 방만
create or replace function public.omok_open_rooms()
returns table (id uuid, host text, is_secret boolean, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, coalesce(p.nickname, '알 수 없음'), not r.is_public, r.created_at
  from public.omok_rooms r
  left join public.profiles p on p.id = r.host_id
  where r.status = 'waiting'
    and r.host_id <> auth.uid()
    and r.updated_at > now() - interval '90 seconds'
  order by r.created_at desc
  limit 30;
$$;

-- 방장이 방에 있다는 신호 (대기 중일 때만)
create or replace function public.omok_ping(p_room uuid)
returns void language sql security definer set search_path = '' as $$
  update public.omok_rooms set updated_at = now()
   where id = p_room and host_id = auth.uid() and status = 'waiting';
$$;

-- 2-1) 렌주룰 흑 금수: 3-3, 4-4, 장목(6목 이상). 정확히 다섯이 되면 금수보다 승리가 우선
--      games/omok/game.js 의 renju 함수들과 같은 규칙이에요. 바꿀 때는 둘 다 바꿔야 해요.
create or replace function public._omok_cell(b text, r int, c int)
returns text language sql immutable set search_path = '' as $$
  select case when r < 0 or r > 14 or c < 0 or c > 14 then '#' else substr(b, r * 15 + c + 1, 1) end;
$$;

-- (r,c)에서 한 줄로 이어진 같은 색 돌 수: {뒤쪽, 앞쪽} (가운데 제외)
create or replace function public._omok_run(b text, r int, c int, dr int, dc int, col text)
returns int[] language plpgsql immutable set search_path = '' as $$
declare n int := 0; p int := 0;
begin
  while public._omok_cell(b, r + dr * (p + 1), c + dc * (p + 1)) = col loop p := p + 1; end loop;
  while public._omok_cell(b, r - dr * (n + 1), c - dc * (n + 1)) = col loop n := n + 1; end loop;
  return array[n, p];
end; $$;

-- 한 줄의 4 개수: 한 수 더 두면 (r,c)를 포함해 정확히 다섯이 되는 자리 수 (열린 4는 1개)
create or replace function public._omok_fours_dir(b text, r int, c int, dr int, dc int)
returns int language plpgsql immutable set search_path = '' as $$
declare pts int[] := '{}'; k int; rr int; cc int; run int[];
begin
  for k in -4..4 loop
    continue when k = 0;
    rr := r + dr * k; cc := c + dc * k;
    continue when public._omok_cell(b, rr, cc) <> '.';
    run := public._omok_run(overlay(b placing 'b' from rr * 15 + cc + 1 for 1), r, c, dr, dc, 'b');
    if run[1] + run[2] + 1 = 5 and k between -run[1] and run[2] then pts := pts || k; end if;
  end loop;
  if cardinality(pts) = 2 and abs(pts[1] - pts[2]) = 5 then return 1; end if;
  return cardinality(pts);
end; $$;

-- 한 줄이 열린 3인지: 금수가 아닌 한 수로 열린 4(양 끝 어느 쪽에 둬도 정확히 다섯)를 만들 수 있는가
create or replace function public._omok_open_three_dir(b text, r int, c int, dr int, dc int, depth int)
returns boolean language plpgsql immutable set search_path = '' as $$
declare k int; rr int; cc int; b2 text; run int[]; n int; p int;
begin
  for k in -4..4 loop
    continue when k = 0;
    rr := r + dr * k; cc := c + dc * k;
    continue when public._omok_cell(b, rr, cc) <> '.';
    b2 := overlay(b placing 'b' from rr * 15 + cc + 1 for 1);
    run := public._omok_run(b2, r, c, dr, dc, 'b');
    n := run[1]; p := run[2];
    continue when n + p + 1 <> 4 or k not between -n and p;
    -- 양 끝이 비어 있고, 그 바깥이 흑이 아니어야 (흑이면 끝에 둘 때 장목)
    continue when public._omok_cell(b2, r - dr * (n + 1), c - dc * (n + 1)) <> '.'
               or public._omok_cell(b2, r + dr * (p + 1), c + dc * (p + 1)) <> '.'
               or public._omok_cell(b2, r - dr * (n + 2), c - dc * (n + 2)) = 'b'
               or public._omok_cell(b2, r + dr * (p + 2), c + dc * (p + 2)) = 'b';
    if public._omok_forbidden(b2, rr, cc, depth + 1) is null then return true; end if;
  end loop;
  return false;
end; $$;

-- (r,c)에 흑이 놓인 판에서 그 수가 금수면 이유('3-3' / '4-4' / '장목'), 아니면 null
create or replace function public._omok_forbidden(b text, r int, c int, depth int default 0)
returns text language plpgsql immutable set search_path = '' as $$
declare
  dr int[] := array[0, 1, 1, 1];
  dc int[] := array[1, 0, 1, -1];
  d int; run int[]; fours int[] := array[0, 0, 0, 0]; total int := 0; threes int := 0; long boolean := false;
begin
  for d in 1..4 loop
    run := public._omok_run(b, r, c, dr[d], dc[d], 'b');
    if run[1] + run[2] + 1 = 5 then return null; end if;   -- 정확히 다섯: 승리
    if run[1] + run[2] + 1 >= 6 then long := true; end if;
  end loop;
  if long then return '장목'; end if;
  for d in 1..4 loop
    fours[d] := public._omok_fours_dir(b, r, c, dr[d], dc[d]);
    total := total + fours[d];
  end loop;
  if total >= 2 then return '4-4'; end if;
  if depth >= 3 then return null; end if;                    -- 너무 깊은 재귀는 생략
  for d in 1..4 loop
    if fours[d] = 0 and public._omok_open_three_dir(b, r, c, dr[d], dc[d], depth) then
      threes := threes + 1;
      if threes >= 2 then return '3-3'; end if;
    end if;
  end loop;
  return null;
end; $$;

-- 화면/테스트용: 빈 자리 idx에 흑을 두면 금수인지
create or replace function public.omok_forbidden(p_board text, p_idx int)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_board is null or char_length(p_board) <> 225 or p_idx is null or p_idx < 0 or p_idx > 224
      or substr(p_board, p_idx + 1, 1) <> '.' then null
    else public._omok_forbidden(overlay(p_board placing 'b' from p_idx + 1 for 1), p_idx / 15, p_idx % 15, 0)
  end;
$$;

-- 4) 돌 놓기 (차례·빈칸·흑 금수 확인과 승패 판정은 서버에서)
create or replace function public.omok_move(p_room uuid, p_idx int)
returns public.omok_rooms language plpgsql security definer set search_path = '' as $$
declare
  r public.omok_rooms;
  me text;
  reason text;
begin
  select * into r from public.omok_rooms where id = p_room for update;
  if not found or not public.omok_is_member(r) then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'playing' then raise exception '지금은 둘 수 없어요'; end if;
  me := case when auth.uid() = r.black_id then 'b' else 'w' end;
  if r.turn <> me then raise exception '상대 차례예요'; end if;
  if p_idx is null or p_idx < 0 or p_idx > 224 then raise exception '잘못된 자리예요'; end if;
  if substr(r.board, p_idx + 1, 1) <> '.' then raise exception '이미 돌이 있어요'; end if;

  r.board := overlay(r.board placing me from p_idx + 1 for 1);
  if me = 'b' then
    reason := public._omok_forbidden(r.board, p_idx / 15, p_idx % 15, 0);
    if reason is not null then raise exception '금수예요 (%)', reason; end if;
  end if;
  r.moves := r.moves + 1;
  r.last_move := p_idx;
  if public.omok_five(r.board, p_idx, me) then
    r.status := 'done'; r.winner := me; r.end_reason := 'five';
  elsif r.moves >= 225 then
    r.status := 'done'; r.winner := 'draw'; r.end_reason := 'full';
  else
    r.turn := case me when 'b' then 'w' else 'b' end;
  end if;

  update public.omok_rooms
     set board = r.board, moves = r.moves, last_move = r.last_move, turn = r.turn,
         status = r.status, winner = r.winner, end_reason = r.end_reason,
         version = version + 1, updated_at = now()
   where id = p_room
  returning * into r;
  return r;
end; $$;

-- 기권
create or replace function public.omok_resign(p_room uuid)
returns public.omok_rooms language plpgsql security definer set search_path = '' as $$
declare r public.omok_rooms;
begin
  select * into r from public.omok_rooms where id = p_room for update;
  if not found or not public.omok_is_member(r) then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'playing' then raise exception '게임 중이 아니에요'; end if;
  update public.omok_rooms
     set status = 'done', winner = case when auth.uid() = black_id then 'w' else 'b' end,
         end_reason = 'resign', version = version + 1, updated_at = now()
   where id = p_room
  returning * into r;
  return r;
end; $$;

-- 나가기: 대기 중이면 방 삭제, 게임 중이면 기권패, 끝난 뒤면 나갔다고 표시
create or replace function public.omok_leave(p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.omok_rooms;
begin
  select * into r from public.omok_rooms where id = p_room for update;
  if not found or not public.omok_is_member(r) then return; end if;
  if r.status = 'waiting' then
    delete from public.omok_rooms where id = p_room;
  elsif r.status = 'playing' then
    update public.omok_rooms
       set status = 'done', winner = case when auth.uid() = black_id then 'w' else 'b' end,
           end_reason = 'leave', closed_by = auth.uid(), version = version + 1, updated_at = now()
     where id = p_room;
  elsif r.closed_by is null then
    update public.omok_rooms
       set closed_by = auth.uid(), rematch_by = null, version = version + 1, updated_at = now()
     where id = p_room;
  end if;
end; $$;

-- 다시하기: 한 명이 요청하고 상대도 누르면 흑/백 바꿔서 새 판
create or replace function public.omok_rematch(p_room uuid)
returns public.omok_rooms language plpgsql security definer set search_path = '' as $$
declare r public.omok_rooms;
begin
  select * into r from public.omok_rooms where id = p_room for update;
  if not found or not public.omok_is_member(r) then raise exception '방을 찾을 수 없어요'; end if;
  if r.status <> 'done' then raise exception '게임이 아직 안 끝났어요'; end if;
  if r.closed_by is not null then raise exception '상대가 방을 나갔어요'; end if;
  if r.rematch_by = auth.uid() then return r; end if;
  if r.rematch_by is null then
    update public.omok_rooms set rematch_by = auth.uid(), version = version + 1, updated_at = now()
     where id = p_room returning * into r;
  else
    update public.omok_rooms
       set board = repeat('.', 225), turn = 'b', moves = 0, last_move = null,
           status = 'playing', winner = null, end_reason = null, rematch_by = null,
           black_id = case when black_id = host_id then guest_id else host_id end,
           version = version + 1, updated_at = now()
     where id = p_room returning * into r;
  end if;
  return r;
end; $$;

-- 5) 닉네임으로 초대
create or replace function public.omok_invite(p_room uuid, p_nick text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r public.omok_rooms;
  target public.profiles;
  my_nick text;
begin
  select * into r from public.omok_rooms where id = p_room;
  if not found or r.host_id is distinct from uid then raise exception '방장만 초대할 수 있어요'; end if;
  if r.status <> 'waiting' then raise exception '이미 게임이 시작됐어요'; end if;
  select * into target from public.profiles where lower(nickname) = lower(trim(p_nick));
  if not found then raise exception '그 닉네임의 사용자가 없어요'; end if;
  if target.id = uid then raise exception '나 자신은 초대할 수 없어요'; end if;
  if exists (select 1 from public.omok_invites where from_id = uid and to_id = target.id and room_id = p_room
             and created_at > now() - interval '15 seconds') then
    raise exception '방금 초대했어요. 잠시 후 다시 해 주세요';
  end if;
  if (select count(*) from public.omok_invites where from_id = uid and created_at > now() - interval '1 minute') >= 10 then
    raise exception '초대가 너무 많아요. 잠시 후 다시 해 주세요';
  end if;
  select nickname into my_nick from public.profiles where id = uid;
  insert into public.omok_invites (room_id, from_id, to_id, from_nick, to_nick)
  values (p_room, uid, target.id, coalesce(my_nick, '알 수 없음'), target.nickname);
end; $$;

-- 초대 수락/거절 (수락하면 방 id를 돌려줌)
create or replace function public.omok_respond_invite(p_invite bigint, p_accept boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare inv public.omok_invites;
begin
  select * into inv from public.omok_invites where id = p_invite and to_id = auth.uid();
  if not found then raise exception '초대가 없어졌어요'; end if;
  if inv.status <> 'pending' then raise exception '이미 끝난 초대예요'; end if;
  if inv.created_at < now() - interval '10 minutes' then
    update public.omok_invites set status = 'expired' where id = p_invite;
    raise exception '초대가 만료됐어요';
  end if;
  if not p_accept then
    update public.omok_invites set status = 'declined' where id = p_invite;
    return null;
  end if;
  return (public._omok_join(inv.room_id)).id;
end; $$;

-- 6) 실행 권한 (로그인한 사용자만)
grant execute on function public.omok_forbidden(text, int) to authenticated;
revoke execute on function public._omok_join(uuid) from public, anon, authenticated;
revoke execute on function
  public.omok_create(boolean, text), public.omok_join(uuid, text), public.omok_open_rooms(), public.omok_ping(uuid),
  public.omok_move(uuid, int), public.omok_resign(uuid), public.omok_leave(uuid), public.omok_rematch(uuid),
  public.omok_invite(uuid, text), public.omok_respond_invite(bigint, boolean)
  from public, anon;
grant execute on function
  public.omok_create(boolean, text), public.omok_join(uuid, text), public.omok_open_rooms(), public.omok_ping(uuid),
  public.omok_move(uuid, int), public.omok_resign(uuid), public.omok_leave(uuid), public.omok_rematch(uuid),
  public.omok_invite(uuid, text), public.omok_respond_invite(bigint, boolean)
  to authenticated;

-- 7) 방 채팅 (방에 참가한 두 사람만 읽고 쓰기, 방이 지워지면 같이 지워짐)
create table if not exists public.omok_messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.omok_rooms on delete cascade,
  sender_id uuid not null references auth.users on delete cascade,
  body text not null check (char_length(body) between 1 and 200),
  created_at timestamptz not null default now()
);
create index if not exists omok_messages_room_idx on public.omok_messages (room_id, id);
create index if not exists omok_messages_sender_idx on public.omok_messages (sender_id, created_at);

alter table public.omok_messages enable row level security;
revoke all on public.omok_messages from anon, authenticated;
grant select on public.omok_messages to authenticated;
drop policy if exists "내 방 채팅 보기" on public.omok_messages;
create policy "내 방 채팅 보기" on public.omok_messages
  for select using (exists (
    select 1 from public.omok_rooms r
    where r.id = room_id and (auth.uid() = r.host_id or auth.uid() = r.guest_id)
  ));

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'omok_messages') then
    alter publication supabase_realtime add table public.omok_messages;
  end if;
end $$;

create or replace function public.omok_chat(p_room uuid, p_body text)
returns public.omok_messages language plpgsql security definer set search_path = '' as $$
declare
  r public.omok_rooms;
  msg text := trim(coalesce(p_body, ''));
  m public.omok_messages;
begin
  select * into r from public.omok_rooms where id = p_room;
  if not found or not public.omok_is_member(r) then raise exception '방을 찾을 수 없어요'; end if;
  if msg = '' then raise exception '메시지를 입력해 주세요'; end if;
  if char_length(msg) > 200 then raise exception '메시지는 200자까지 쓸 수 있어요'; end if;
  if (select count(*) from public.omok_messages
      where sender_id = auth.uid() and created_at > now() - interval '5 seconds') >= 5 then
    raise exception '너무 빨라요. 잠시 후 다시 보내 주세요';
  end if;
  insert into public.omok_messages (room_id, sender_id, body)
  values (p_room, auth.uid(), msg)
  returning * into m;
  return m;
end; $$;
revoke execute on function public.omok_chat(uuid, text) from public, anon;
grant execute on function public.omok_chat(uuid, text) to authenticated;
