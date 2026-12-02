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

## 오목 (AI 대전 · 공개방 · 비밀방 · 친구 초대 · 실시간 대전 · 채팅)

**혼자 하기(AI 대전)**는 서버 설정 없이 바로 돼요. 난이도 쉬움/보통/어려움, 두던 판은 저장돼서 이어할 수 있고, 난이도별 전적은 계정에 동기화돼요. (`games/omok/ai.js`, 어려움은 연속 4 수읽기(VCF)까지 해요)

친구와 하기(1:1)는 `omok.sql` 파일 전체를 SQL Editor에서 실행하세요. (`supabase.sql`을 먼저 실행해야 해요. 다시 실행해도 괜찮고, 파일이 바뀌면 다시 실행하면 돼요)
- **공개방**은 로비의 열린 방 목록에서 누구나 바로 들어와요.
- **비밀방**은 목록에 🔒로 보이고, 방장이 정한 비밀번호(4~20자)를 입력해야 들어와요. 비밀번호는 암호화(bcrypt)해서 저장하고, 5번 틀리면 1분 동안 막혀요.
- 방장은 **친구 닉네임**으로 초대할 수 있어요. 초대받은 사람은 어느 페이지에 있든 오른쪽 아래에 수락/거절 알림이 뜨고, 비밀방이어도 비밀번호 없이 들어와요.
- 돌을 놓을 때 차례·빈칸 확인과 승패 판정은 서버(Supabase 함수)가 해서, 브라우저를 조작해도 반칙할 수 없어요.
- 규칙은 렌주룰이에요. 흑은 3-3, 4-4, 6목 이상이 금수(화면에 ✕ 표시, 서버에서도 막음)이고, 백은 제한이 없어요. 다시하기를 하면 흑/백이 바뀌어요.
- 방 안에서 두 사람이 채팅할 수 있어요. 대화는 저장돼서 새로고침해도 남고, 방이 지워지면 같이 지워져요. (200자, 5초에 5개까지)
- 실시간 반영은 Supabase Realtime을 써요. SQL이 `supabase_realtime`에 테이블을 자동으로 추가해요.

## 위키 스피드런

랜덤으로 정해진 출발 문서에서 본문 링크만 눌러 목표 문서까지 가는 게임이에요. (한국어 위키백과 API를 브라우저에서 바로 사용, 서버 설정 필요 없음)
- 난이도는 목표 문서의 길이로 나눠요 (쉬움 4만 / 보통 1.5만 / 어려움 5천 바이트 이상). 동음이의어·연도·날짜·목록 문서는 빼요.
- 뒤로 가기는 클릭 1번으로 세고, 목표로 넘겨주는 문서에 도착해도 성공이에요.
- 기록(도전·성공·난이도별 최소 클릭/최단 시간·최근 기록)과 하던 판은 계정에 동기화돼요.
- 본문은 위키백과(CC BY-SA 4.0) 내용이라 문서 아래에 출처를 표시해요.

**같이 하기(N명 방)**는 `wiki.sql` 파일 전체를 SQL Editor에서 실행하세요.
- 공개방/비밀방(비밀번호), 최대 2~8명. 방장이 난이도를 고르고 시작하면 모두 같은 문제로 3초 뒤 함께 출발해요.
- 게임 중에는 다른 사람의 클릭 수·도착 여부만 보이고, 경로는 판이 끝나야 공개돼요 (서버에서 막음).
- 도착 시간은 서버 시각으로 재고, 순위는 도착 시간 → 클릭 수 순이에요. 방장이 나가면 다음 사람이 방장이 돼요.

## 검 강화하기

골드를 내고 검을 강화하는 게임이에요. 서버 설정 필요 없음 (기록은 다른 게임처럼 계정에 동기화).
- 강화: 단계가 오를수록 성공 확률은 낮아지고(100% → 5%) 비용은 올라가요. 실패하면 검이 부서져요.
- 부서지면 방지권으로 되살리거나(높은 단계일수록 많이 듦), 조각을 주워요. +10 이상에서는 가끔 별의 결정도 나와요.
- 판매로 골드를 벌고, 조합소에서 조각·결정으로 방지권이나 높은 단계 검을 만들 수 있어요.
- 일반/하드 모드는 따로 저장되고 따로 초기화할 수 있어요. 도감과 기록이 있어요.
- 확률·비용·가격은 `games/sword/game.js` 맨 위의 표와 식에서 바꿀 수 있어요.

## 어디게? (위치 맞히기)

거리 사진만 보고 세계 어디인지 지도에 찍는 게임이에요. 사진은 Mapillary, 지도는 OpenStreetMap(Leaflet)을 써요.

1. https://www.mapillary.com/dashboard/developers 에서 앱을 등록하고 **Client Token**(`MLY|...`)을 복사해 `assets/mapillary-config.js`에 넣으세요. (읽기 전용 공개 토큰)
2. 같이 하기를 쓰려면 `geo.sql` 파일 전체를 SQL Editor에서 실행하세요.

- 혼자 하기: 5라운드, 라운드마다 최대 5,000점(가까울수록 높음). 시간 무제한/2분/1분. 기록은 계정에 동기화돼요.
- 같이 하기: 공개방/비밀방, 2~8명. 방장이 라운드 제한 시간을 정하고 시작하면 모두 같은 장소를 봐요. 거리·점수는 서버가 계산하고, 정답 좌표와 다른 사람의 핀은 라운드가 끝나야 공개돼요. 모두 찍으면 바로 마감, 결과 10초 뒤 다음 라운드(방장은 바로 넘길 수 있음).
- 장소는 `games/where/geo.js`의 도시 목록 근처에서 Mapillary 사진을 무작위로 골라요.

## 게임 관리 (관리자)

`games.sql` 파일 전체를 SQL Editor에서 실행하세요. (`community-boards.sql`의 관리자 설정이 먼저 있어야 해요)
- 관리자로 로그인하면 메인 화면 "게임" 제목 옆에 **게임 관리** 버튼이 보여요.
- 게임 카드의 순서(↑↓), 이름, 분류, 설명을 바꿀 수 있어요. 카드 그림은 그대로예요.
- 바꾼 이름은 각 게임 페이지의 큰 제목과 브라우저 탭 제목에도 적용돼요 (`assets/game-title.js`, 제목 요소에 `data-game-title`).
- 새 게임을 추가하면 `games.sql`의 insert 목록에 한 줄 넣고 다시 실행하세요. (DB에 없는 게임은 메인 화면 맨 뒤에 보여요)

## 방 채팅

위키 스피드런·어디게? 방(대기실·결과 화면)에 채팅이 있어요. `chat.sql`을 SQL Editor에서 실행하세요. (`wiki.sql`, `geo.sql` 다음에)
- 방에 들어온 사람만 읽고 쓰기, 200자, 5초에 5개까지. 방이 지워지면 대화도 지워져요.
- 화면은 공통 부품 `assets/room-chat.js`를 써요. 오목 채팅은 `omok.sql`에 따로 있어요.
