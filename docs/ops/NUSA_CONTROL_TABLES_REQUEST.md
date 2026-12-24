# 서버 제어 테이블 설치 요청서 (2026-12-24, 초안)

대상: 제어 담당(Codex)과 주인님. 이 문서는 요청서이며 서버를 바꾸지 않는다. PAPER_ONLY, liveAuthority=NONE 그대로.

## 1. 현재 증거 (읽기 전용 진단, 2026-12-24 07:33 UTC, 서버 86ab64e2)
- runtime.controlState: mode FAULTED, killSwitchActive true, reason CONTROL_UNVERIFIABLE, stage TABLES_MISSING
- 뜻: 서버 DB에 control_runtime_state, control_audit_records 가 없어 제어 기록을 확인할 수 없다. 앱은 빨간 안전 정지를 보여준다. runMode 는 COLLECT_ONLY.
- 서버 정책이 required 인 것은 NUSA_REQUIRE_RUN_MODE 또는 NUSA_RUN_MODE 가 설정돼서다 (apps/cloud/src/runtime.ts).
- 운영자 보고: 같은 대시보드 DB에 제어 테이블이 없고, 점검한 백업 9개에도 제어 객체가 없었다. 보관 기간 때문에 제어 기록이 원래 없었다고 단정할 수 없다 (docs/implementation/sqlite-control-plane-v0.2.md).

## 2. 먼저 확인할 것 (설치 전)
1. 이전에 비상 정지나 일시 정지를 한 적이 있는지 (주인님 기억, 알림 기록, 릴리스 기록).
2. 더 오래된 백업이나 이전 DB 파일에 제어 기록이 남아 있는지.
3. 없다고 결론 내면 그 근거를 PR이나 handoff 에 남긴다. 정지 기록을 지어내지 않는다.

## 3. 설치 방법 (문서에 있는 방법)
- 도구: node scripts/paper-control-offline.js "$ABSOLUTE_SNAPSHOT" "$NEW_PRIVATE_DIRECTORY" "$EXPECTED_SHA256"
- 같은 호스트의 비공개 폴더에서만 실행. 검토된 커밋을 먼저 빌드. 백업 사본을 개발자 PC로 보내지 않는다.
- EXPECTED_SHA256 은 승인된 백업 실행에서 따로 기록한 값. 옆의 manifest 만으로는 증명이 안 된다.
- 운영 백업 처리는 별도 승인이 필요하다 (문서 명시). 이 승인은 주인님이 준다.
- 결과는 STOPPED_COPY_VERIFIED: 복사본 하나만 검증된다. 제어 상태는 STOPPED, healthy false, 승인된 명령 없음, 감사 체인 비어 있음.
- 결과 복사본은 민감한 전체 DB다. 중단된 폴더는 미검증으로 취급.

## 4. 이 도구가 하지 않는 것 (요청서가 약속하지 않는 것)
- 복사본이 운영 DB 를 대체하지 않는다. 컷오버, 쓰기 담당 고정(writer fencing), 이력 정리는 별도 단계이며 아직 승인되지 않았다.
- 정지가 풀리지 않는다. 복구는 STOPPED 로 시작하고 재개는 강하게 인증된 RESUME_PAPER 명령이 있어야 한다.
- 복사본은 이미 운영 쓰기보다 뒤처졌을 수 있다.

## 5. 승인 항목 (주인님)
- [ ] 운영 백업을 복사본 처리하는 것을 승인
- [ ] 사용할 백업과 그 sha256 값 (독립 기록)
- [ ] 컷오버 시점과 담당 (제어 담당)
- [ ] 컷오버 중 릴리스 금지 시간

## 6. 확인 방법 (적용 후, 읽기 전용)
- paper-host-diagnose.yml health_only=true 로 controlState 를 읽는다.
- 기대: killSwitchActive 가 설치 직후에는 STOPPED 이라 true 일 수 있다. reason/stage 가 TABLES_MISSING 에서 바뀌어야 한다.
- 바뀌지 않거나 다른 stage(VERIFY_PERSISTED_STATE 등)가 나오면 멈추고 원인을 기록한다. 같은 시도를 되풀이하지 않는다.

## 7. 책임 분담
- 설치와 컷오버, 호스트 명령: 주인님 또는 제어 담당. Claude 는 하지 않는다.
- Claude: 이 요청서, 적용 후 읽기 전용 진단과 결과 보고.
