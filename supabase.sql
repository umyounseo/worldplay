-- WorldPlay: 통계 권한 + 닉네임 + 계정 삭제
-- Supabase > SQL Editor > New query 에 전체 붙여넣고 Run

-- 1) 게임 통계 테이블 권한 (로그인한 사용자만)
grant select, insert, update on public.game_stats to authenticated;

-- 2) 닉네임 (profiles 테이블)
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  nickname text not null check (char_length(nickname) between 2 and 12),
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_nickname_unique on public.profiles (lower(nickname));

alter table public.profiles enable row level security;
drop policy if exists "닉네임 조회" on public.profiles;
create policy "닉네임 조회" on public.profiles for select using (true);
drop policy if exists "본인 닉네임 수정" on public.profiles;
create policy "본인 닉네임 수정" on public.profiles
  for update using (auth.uid() = id) with check (auth.uid() = id);
grant select on public.profiles to anon, authenticated;
grant update (nickname) on public.profiles to authenticated;

-- 가입하면 자동으로 프로필 생성 (가입 때 입력한 닉네임 사용)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, nickname)
  values (
    new.id,
    left(coalesce(nullif(trim(new.raw_user_meta_data->>'nickname'), ''),
                  new.raw_user_meta_data->>'username',
                  split_part(new.email, '@', 1)), 12)
  );
  return new;
end; $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users for each row execute function public.handle_new_user();

-- 닉네임 중복 확인
create or replace function public.nickname_available(nick text)
returns boolean language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.profiles where lower(nickname) = lower(trim(nick)));
$$;
grant execute on function public.nickname_available(text) to anon, authenticated;

-- 3) 계정 삭제 (로그인한 본인만 자기 계정 삭제 가능)
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'not logged in';
  end if;
  delete from auth.users where id = auth.uid();
end; $$;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;

-- 이미 가입된 계정에도 프로필 만들어 주기
insert into public.profiles (id, nickname)
select id, left(split_part(email, '@', 1), 12) from auth.users
on conflict do nothing;
