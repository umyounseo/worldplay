# WorldPlay

## 실행

```sh
./serve.sh
```

브라우저에서 http://localhost:8000 이 열려요.

## Supabase 로그인 설정 (최초 1회)

로그인은 **아이디 + 비밀번호** 방식이에요. Supabase는 원래 이메일이 필요해서, 아이디를
내부용 주소(`아이디@users.worldplay.local`)로 바꿔 저장해요. 실제 메일은 보내지 않아요.

1. https://supabase.com 에서 **New project** 생성 (Region: Northeast Asia (Seoul) 추천)
2. **Project Settings > API**에서 `Project URL`과 `anon public` 키를 복사해
   `assets/supabase-config.js`에 붙여넣기
   - `service_role` 키는 절대 넣지 마세요.
3. **Authentication > Sign In / Providers > Email**에서
   - **Confirm email** 끄기 (꼭 꺼야 아이디 가입이 돼요)
4. **SQL Editor**에서 아래 SQL 실행 (게임 통계 저장용 테이블):

```sql
create table public.game_stats (
  user_id uuid not null references auth.users on delete cascade,
  key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.game_stats enable row level security;

create policy "본인 통계 읽기" on public.game_stats
  for select using (auth.uid() = user_id);
create policy "본인 통계 쓰기" on public.game_stats
  for insert with check (auth.uid() = user_id);
create policy "본인 통계 수정" on public.game_stats
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

## 참고

- 이메일이 없으니 **비밀번호 찾기는 지원하지 않아요.** 잊어버리면 Supabase 대시보드의
  Authentication > Users에서 해당 사용자를 지우고 다시 가입하면 돼요.

## 닉네임 · 계정 삭제 · 통계 권한

위 테이블을 만든 뒤 `supabase.sql` 파일 전체를 SQL Editor에서 한 번 실행하세요.
- 회원가입 때 닉네임을 정하고, 헤더의 닉네임을 누르면 **내 계정** 페이지에서 바꾸거나 계정을 삭제할 수 있어요.
