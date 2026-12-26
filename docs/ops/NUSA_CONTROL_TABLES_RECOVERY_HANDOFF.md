# 서버 제어 테이블 복구 인계서 (2026-12-24, 초안)

이 문서는 인계서이며 설치·컷오버 승인서가 아니다. 서버 명령 실행과 운영 DB 변경은 이 문서의 범위 밖이다. PAPER_ONLY, liveAuthority=NONE, FAIL_CLOSED 유지.

## 1. 현재 증거 (읽기 전용 진단, 2026-12-24 07:33 UTC, 서버 86ab64e2)
- runtime.controlState: mode FAULTED, killSwitchActive true, reason CONTROL_UNVERIFIABLE, stage TABLES_MISSING
- 뜻: 운영 DB에 control_runtime_state, control_audit_records 가 없어 제어 기록을 확인할 수 없다. 앱은 빨간 안전 정지를 보여준다. runMode 는 COLLECT_ONLY.
- 정책이 required 인 것은 NUSA_REQUIRE_RUN_MODE 또는 NUSA_RUN_MODE 가 설정돼서다 (apps/cloud/src/runtime.ts).
- 운영자 보고: 같은 대시보드 DB에 제어 테이블이 없고 점검한 백업 9개에도 제어 객체가 없었다. 보관 기간 때문에 과거 이력을 확인할 수 없다.

## 2. 기존 기록 확인: 두 경우를 나눈다
- 경우 A. 기존 제어 기록이 발견됨: 그 기록과 감사 체인을 원본 그대로 보존하고 복구 설계의 기준으로 삼는다. 임의로 다시 만들지 않는다.
- 경우 B. 기록을 찾지 못함: 결과는 "과거 정지 이력을 확인할 수 없음"이다. "정지 이력이 없었다"가 아니다. 어떤 정지 기록이나 감사 항목도 만들어내지 않는다.
- 어느 경우든 확인 범위(어떤 백업, 어떤 기간)와 못 본 범위를 기록한다.

## 3. 백업 복사 검증 도구가 해결하는 범위와 아닌 범위
도구: scripts/paper-control-offline.js (문서 docs/implementation/sqlite-control-plane-v0.2.md)

해결하는 것:
- 승인된 백업 사본 하나를 새 비공개 폴더에 복사하고 바이트와 SHA-256 을 검증한다.
- 사본에 제어 객체가 남아 있지 않은지, 무결성과 외래키를 검사하고 정지(STOPPED) 사본을 다시 열어 재생 검증한다.
- 결과 STOPPED_COPY_VERIFIED 는 그 사본 하나에만 해당한다.

해결하지 않는 것:
- 운영 DB 에 제어 테이블을 설치하지 않는다. TABLES_MISSING 을 해소하지 않는다.
- 운영 DB 를 대체하거나 컷오버하지 않는다. 사본은 운영 쓰기보다 이미 뒤처졌을 수 있다.
- 과거 이력을 복원하거나 확정하지 않는다. 정지를 풀지 않는다.
- 사본 검증 통과를 운영 문제 해결로 표시하지 않는다.

## 4. 별도 단계: 운영 DB 초기화/복구 (MAIN/Codex 가 작성해야 하는 작업)
위 도구와는 별개의 절차이며 현재 존재하지 않는다. 제어 담당이 아래 항목을 포함해 작성한다.
1. 대상 DB 식별: 실제 운영 파일 경로, 소유 프로세스, 크기, 마지막 쓰기 시각. 대시보드 DB 와 같은지 증거로 확인.
2. 쓰기 차단(writer fencing): 적용 중 다른 쓰기 주체가 없음을 보장하는 방법과 확인 방법.
3. 사전 백업: 별도 기록된 SHA-256 과 복구 가능성 확인.
4. 스키마와 초기 상태: 테이블 정의(packages/storage/src/controlPlaneStore.ts 기준), 초기 상태는 fail-closed STOPPED, healthy false, 승인된 명령 없음.
5. 검증: 적용 직후와 재시작 후 읽기 전용 확인, 감사 체인 재생 일치.
6. 실패 시 롤백: 전 상태로 되돌리는 절차와 판단 기준.
7. 릴리스 동결 시간과 담당자.

## 5. 초기 상태 원칙
- 초기 상태는 STOPPED 로 유지한다. 적용 직후에도 정지는 풀리지 않는다.
- 과거 정지 기록과 감사 체인을 임의 생성하지 않는다.
- PAPER 재개(RESUME_PAPER)는 이 절차에서 승인하지 않는다. 강하게 인증된 별도 명령으로만 가능하다.

## 6. 승인 흐름 (운영 적용 전)
독립 검토 -> Validator -> Audit -> Release 승인. 이 단계가 끝나기 전에는 운영 적용을 하지 않는다. 자동 병합은 보장되지 않는다.

## 7. 적용 후 읽기 전용 확인
paper-host-diagnose.yml health_only=true 로 controlState 를 읽는다. 기대: stage 가 TABLES_MISSING 에서 NONE 으로 바뀐다. 주의: 초기 상태는 STOPPED, healthy false 이므로 paperControlOverlay 는 controlState 를 mode FAULTED, reason CONTROL_FAULT, killSwitchActive true 로 보여준다 (코드 기준 추정, 기기 확인 전). /health 는 저장된 mode 를 직접 보여주지 않으므로 STOPPED 유지는 복구 도구 결과(mode, auditRecordCount, resumeAllowed false)로 확인한다. 다른 stage 가 나오면 멈추고 기록한다. 같은 시도를 되풀이하지 않는다.

## 8. 필요한 값 (검증 전, 모두 미확인)
아래는 실행 승인이 아니다. 이 칸이 증거로 채워지고 4절 절차가 검토를 통과하기 전에는 실행하지 않는다.
- 백업에 제어 기록이 있는지(경우 A/B): 미확인
- 선택한 백업과 별도 기록된 SHA-256: 미확인
- 운영 DB 복구 절차(4절) 작성과 검토: 없음
- 컷오버 일정, 담당자, 릴리스 동결: 미정

## 9. 책임 분담
- 4절 작성과 운영 적용: MAIN/Codex 와 주인님. Claude 는 서버 명령을 실행하지 않고 운영 DB 를 바꾸지 않는다.
- Claude: 이 문서와 적용 후 읽기 전용 진단 보고.
