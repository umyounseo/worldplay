-- WorldPlay 방 채팅 (위키 스피드런 · 어디게? 방). 오목 채팅은 omok.sql 에 따로 있어요.
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run
-- (wiki.sql, geo.sql 을 먼저 실행해야 해요. 여러 번 실행해도 괜찮아요)
-- 방에 들어온 사람만 읽고 쓰기, 200자, 5초에 5개까지. 방이 지워지면 대화도 같이 지워짐

-- 위키 스피드런
create table if not exists public.wiki_messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.wiki_rooms on delete cascade,
  sender_id uuid not null references auth.users on delete cascade,
  nick text not null,
  body text not null check (char_length(body) between 1 and 200),
  created_at timestamptz not null default now()
);
create index if not exists wiki_messages_room_idx on public.wiki_messages (room_id, id);
create index if not exists wiki_messages_sender_idx on public.wiki_messages (sender_id, created_at);
alter table public.wiki_messages enable row level security;
revoke all on public.wiki_messages from anon, authenticated;
grant select on public.wiki_messages to authenticated;
drop policy if exists "같은 방 채팅 보기" on public.wiki_messages;
create policy "같은 방 채팅 보기" on public.wiki_messages for select using (public.wiki_is_member(room_id));

create or replace function public.wiki_chat(p_room uuid, p_body text)
returns public.wiki_messages language plpgsql security definer set search_path = '' as $$
declare msg text := trim(coalesce(p_body, '')); nick text; m public.wiki_messages;
begin
  select p.nick into nick from public.wiki_players p where p.room_id = p_room and p.user_id = auth.uid();
  if nick is null then raise exception '방에 들어와 있지 않아요'; end if;
  if msg = '' then raise exception '메시지를 입력해 주세요'; end if;
  if char_length(msg) > 200 then raise exception '메시지는 200자까지 쓸 수 있어요'; end if;
  if (select count(*) from public.wiki_messages where sender_id = auth.uid() and created_at > now() - interval '5 seconds') >= 5 then
    raise exception '너무 빨라요. 잠시 후 다시 보내 주세요';
  end if;
  insert into public.wiki_messages (room_id, sender_id, nick, body) values (p_room, auth.uid(), nick, msg) returning * into m;
  return m;
end; $$;

-- 어디게?
create table if not exists public.geo_messages (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.geo_rooms on delete cascade,
  sender_id uuid not null references auth.users on delete cascade,
  nick text not null,
  body text not null check (char_length(body) between 1 and 200),
  created_at timestamptz not null default now()
);
create index if not exists geo_messages_room_idx on public.geo_messages (room_id, id);
create index if not exists geo_messages_sender_idx on public.geo_messages (sender_id, created_at);
alter table public.geo_messages enable row level security;
revoke all on public.geo_messages from anon, authenticated;
grant select on public.geo_messages to authenticated;
drop policy if exists "같은 방 채팅 보기" on public.geo_messages;
create policy "같은 방 채팅 보기" on public.geo_messages for select using (public.geo_is_member(room_id));

create or replace function public.geo_chat(p_room uuid, p_body text)
returns public.geo_messages language plpgsql security definer set search_path = '' as $$
declare msg text := trim(coalesce(p_body, '')); nick text; m public.geo_messages;
begin
  select p.nick into nick from public.geo_players p where p.room_id = p_room and p.user_id = auth.uid();
  if nick is null then raise exception '방에 들어와 있지 않아요'; end if;
  if msg = '' then raise exception '메시지를 입력해 주세요'; end if;
  if char_length(msg) > 200 then raise exception '메시지는 200자까지 쓸 수 있어요'; end if;
  if (select count(*) from public.geo_messages where sender_id = auth.uid() and created_at > now() - interval '5 seconds') >= 5 then
    raise exception '너무 빨라요. 잠시 후 다시 보내 주세요';
  end if;
  insert into public.geo_messages (room_id, sender_id, nick, body) values (p_room, auth.uid(), nick, msg) returning * into m;
  return m;
end; $$;

-- 실시간 반영
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'wiki_messages') then
    alter publication supabase_realtime add table public.wiki_messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'geo_messages') then
    alter publication supabase_realtime add table public.geo_messages;
  end if;
end $$;

revoke execute on function public.wiki_chat(uuid, text), public.geo_chat(uuid, text) from public, anon;
grant execute on function public.wiki_chat(uuid, text), public.geo_chat(uuid, text) to authenticated;
