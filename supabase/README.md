# HelloLucky 지도 사진 보호 설치 및 검증

신규 DB는 `schema.sql`, `clover_photos.sql`, `lucky_letters.sql` 뒤에 아래 증분 파일을 순서대로 적용한다. 이전 버전 DB는 이미 적용한 증분 파일 다음부터 실행한다. 신규 설치와 업그레이드가 같은 증분 파일을 사용한다. 기본 SQL 파일을 다시 적용했다면 마지막에 증분 파일을 다시 적용한다. 설치와 롤백 검증은 격리한 DB와 테스트 버킷에서 진행한다.

1. [`20261220_pin_media_withdrawal.sql`](migrations/20261220_pin_media_withdrawal.sql)
2. [`20261221_map_post_receipts.sql`](migrations/20261221_map_post_receipts.sql)
3. [`20261222_letter_operation_receipts.sql`](migrations/20261222_letter_operation_receipts.sql)

이행 중 핀·편지·신고·Storage 목록 변경은 잠시 대기한다. 적용 전 테스트 DB에서 경로 자체를 외부로 내보내지 않고 아래 집계로 분류 규모를 확인한다. 실제 실패 보고에는 개수와 테스트에서 생성한 경로만 쓴다.

```sql
select
  (select count(*) from public.shared_finds where has_photo) as pins_with_photos,
  (select count(distinct photo) from public.lucky_letters) as current_letter_paths,
  (select count(*) from public.letter_reports) as historical_letter_reports,
  (select count(*) from storage.objects where bucket_id = 'clovers') as clover_objects;
```

기존 편지와 릴레이가 가리키는 사진에는 보호를 표시한다. 이전 신고 처리에서 이미 서로 다른 편지의 사진 경로를 비운 기록은 원래 경로를 역추적할 수 없으므로, 마이그레이션 때 기존 신고가 한 건이라도 있으면 기존 핀 사진도 보수적으로 남긴다. 마이그레이션 이후에는 편지 첨부 트리거가 보호를 먼저 기록하므로 신고로 참조가 비워져도 파일이 유지된다. 기존 미분류 파일과 편지·핀 겸용 사진도 보호 대상이다.

`withdraw_map_pins`는 세션과 소유자 인수를 대조하고 해당 소유자의 핀을 철회한다. 같은 소유자와 작업 UUID로 재시도하면 최초 사진 경로를 반환한다. `confirm_map_pin_withdrawal`은 같은 영수증에 속하며 Storage 카탈로그에 남아 있는 경로를 반환한다. 앱은 이 경로를 최대 100개씩 Storage API로 제거하고 다시 확인한다. 확인에는 Storage API의 동작, 실제 객체 부재와 호환성 검증이 필요하다. 이미 지운 개별 핀은 같은 소유자의 보존된 철회 기록에서 찾아 완료 상태를 확인할 수 있다.

구버전이 핀 행을 직접 삭제해도 같은 트랜잭션에서 사진 제거 자격을 남긴다. 폴더 전체 파일을 삭제하던 구버전은 보호 파일이 첫 페이지를 채우면 정리를 멈출 수 있다. 신규 앱의 전체 철회를 다시 실행하면 남은 삭제 대상까지 처리한다. 자동으로 지워서는 안 되는 파일의 판단은 사진을 보관하는 운영 절차에서 다룬다. 미확인 핀 미디어와 신고 보관 파일을 삭제 후보로 승격하지 않는다.

## 게시와 편지 발송의 재시도

지도 앱은 작업 UUID와 핀 UUID를 기기에 저장한 뒤 `prepare_map_pin`으로 게시를 준비한다. 사진이 있으면 준비 성공 후 Storage에 업로드하고 `publish_map_pin`을 호출한다. 응답을 잃었으면 같은 인수로 다시 호출한다. 준비되지 않은 계정의 게시나 실제 사진이 없을 때의 사진 핀 게시를 서버가 거절한다.

게시 취소 시 원래 게시 작업 UUID로 `cancel_map_post`를 호출하고, 별도의 철회 작업 UUID로 `withdraw_map_pins`와 Storage 확인을 이어간다. 준비보다 취소 요청이 먼저 와도 같은 소유자의 해당 핀은 나중에 게시할 수 없다. 아직 분류가 없는 사진에는 제거 자격을 부여하지 않는다. 사진의 실제 바이트까지 확인하려면 테스트 버킷에서 업로드와 취소 요청을 겹쳐 검증한다.

편지 앱은 발송 인수와 작업 UUID를 보관한 뒤 `send_lucky_letter_once`를 호출한다. 발송 응답을 받지 못했다면 `get_lucky_letter_send_receipt`로 결과를 대조할 수 있다. 같은 계정의 같은 작업 UUID와 같은 인수는 발송 제한 및 릴레이 재발송 검사에 앞서 최초 결과를 돌려준다. `list_my_thanks`는 조회만 하고, 앱이 감사 반영을 저장한 뒤 `ack_my_thanks`에 편지 ID들을 전달한다. 구버전의 `send_lucky_letter` 및 한 번에 조회·확인하는 `my_thanks` 호출도 가능하다. 같은 계정에서 구버전이 감사 스티커를 먼저 확인한 경우에는 신버전 조회에서 이미 처리된 상태로 보인다.

## 격리 환경 확인과 복구

1. 테스트 계정 두 개로 일반·숨김·사진 없는 핀, 편지·릴레이·신고 보관·미분류 사진을 만든다. 같은 테스트 버킷에서 구버전 직접 삭제와 신규 앱 철회를 각각 실행한다.
2. 저장소 요청 실패를 주입한 뒤 같은 작업 UUID로 재개한다. 반복 호출 사이에 게시한 핀, 다른 계정의 사진, 편지 사진이 그대로이고 최초 대상으로 확정된 핀과 전용 사진만 제거되는지 확인한다.
3. 신규 앱 철회 경로에 문제가 생기면 해당 앱 변경을 중지하고 서버 보호 정책과 기록은 유지한다. `clovers delete own`을 이전의 폴더 단위 권한으로 돌리면 편지 보호가 사라진다. 마이그레이션 실패로 트랜잭션이 취소된 경우에는 오류를 해결하고 같은 전체 파일을 다시 적용한다.

로컬 SQL 테스트는 PGlite 0.3.14로 실행한다. 임시 디렉터리에 설치하면 저장소 종속성을 변경하지 않는다.

```powershell
$pinTestDir = Join-Path $env:TEMP ('hellolucky-pglite-' + [guid]::NewGuid().ToString('N'))
npm install --prefix $pinTestDir --no-save --no-audit --no-fund @electric-sql/pglite@0.3.14
$env:HELLOLUCKY_PGLITE_ENTRY = Join-Path $pinTestDir 'node_modules/@electric-sql/pglite/dist/index.js'
node --test supabase/tests/pin_media_withdrawal.test.mjs
Remove-Item Env:HELLOLUCKY_PGLITE_ENTRY
node --test --test-name-pattern=R5 tests/sharingSafety.test.mts
```

PGlite는 실제 PostgreSQL 정책과 영수증을 시험한다. 실제 Supabase Storage 서버와 물리 객체 삭제, 구버전 앱 실행은 별도의 격리 환경에서 확인해야 한다.

## 만료 세션과 계정 전환 중 지도 철회

위 PGlite 설치 경로를 `HELLOLUCKY_PGLITE_ENTRY`로 지정한 상태에서 `node --test supabase/tests/auth_queue_http.test.mjs`를 실행한다. 네이티브 저장소는 메모리 대역이며 테스트용 인증·REST·Storage 응답은 루프백 HTTP로만 제공한다. 앱과 설치된 Supabase SDK가 실제로 세션을 저장하고 갱신한다. SDK의 주기적 갱신만 꺼서 재시작 시점을 고정한다.

마지막 기록 삭제 후 재시작, 만료된 세션 갱신, 철회 영수증 응답 중 계정 교체, 재발급 거절, 원래 계정으로 복귀를 차례로 확인한다. `Refresh token revoked`는 의도한 오류 응답이다. 타 계정 파일이 남고 최초 영수증 한 건으로 대상만 한 번 제거해야 성공한다. 실제 인증 서버·네이티브 저장소·CDN 전파 시간은 별도 시험한다.

## Windows에서 여러 PostgreSQL 세션과 로컬 파일 검증

프로젝트 의존성을 설치한 뒤 저장소 루트에서 실행한다. 테스트는 전용 PostgreSQL 바이너리를 임시 폴더에 설치하고 테스트마다 새 데이터 디렉터리를 만든다. 임의의 루프백 포트와 일회용 로컬 인증으로 실행하며 외부 DB 주소나 사용자 세션을 받지 않는다.

```powershell
$serverTest = Join-Path $env:TEMP ('hl-test-tools-' + [guid]::NewGuid().ToString('N'))
npm install --prefix $serverTest --no-audit --no-fund --ignore-scripts --no-save @embedded-postgres/windows-x64@19.0.0-beta.20 pg@8.23.1
$env:HL_QA_PG_MODULES = Join-Path $serverTest 'node_modules'
try {
  node --test supabase/tests/postgres_sessions.test.mjs
  if ($LASTEXITCODE) { throw 'PostgreSQL session test failed' }
  node --test supabase/tests/storage_http.test.mjs
  if ($LASTEXITCODE) { throw 'Storage client test failed' }
} finally {
  Remove-Item Env:HL_QA_PG_MODULES
}
```

- postgres_sessions.test.mjs는 새 설치와 이전 증분이 적용된 DB를 각각 만들고 3개 증분을 두 번씩 실행한다. 여러 세션에서 게시, 발송, 취소, 감사와 사진 첨부를 시작한 뒤 pg_blocking_pids로 잠금 대기를 확인하고 커밋 또는 롤백한다.
- storage_http.test.mjs는 sharing.ts와 설치된 Supabase JS SDK에서 임시 HTTP 서버를 호출한다. 실제 SQL 정책이 삭제를 허용한 이름에 한해 해당 임시 파일을 삭제한다. 부분 삭제 후 응답 실패, 계정 전환, 새 게시 뒤 원래 작업을 재실행하고 파일 바이트와 카탈로그를 대조한다.
- 인증·HTTP 경로·저장소 메타데이터·예약 작업은 테스트용이다. 실제 Supabase Auth의 토큰 갱신, Storage 서비스의 객체 처리, CDN 캐시와 운영 설정은 별도 검증 대상이다.
