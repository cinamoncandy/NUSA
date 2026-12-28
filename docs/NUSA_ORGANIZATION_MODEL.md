# NUSA 역할 및 협업 모델

OWNER는 최종 지휘와 권한 결정을 담당한다. 총괄지휘는 업무 방향과 우선순위를 조정한다.

| 담당 | 범위 |
| --- | --- |
| CORE (Codex) | 시스템 구조, 공통 계약, 데이터 공급·저장, PAPER/SHADOW 실행·회계, Risk와 권한 경계, 인프라·CI·통합·장애 복구 |
| Claude Code | 퀀트 연구·전략 구현과 UI/UX 설계·구현 |
| 서포터 | 비작성자 독립 리뷰, 독립 연구 및 기술 문제 해결 지원 |
| Validator·Audit·Release | 작성자와 독립된 검증과 기존 결정적 승인·릴리스 절차 |

전략은 신호와 근거를 제공하며 주문 권한을 갖지 않는다. CORE는 투자 전략이나 UI 디자인을 임의로 결정하지 않는다. 전략이 공유 데이터·체결·Risk 계약을 필요로 하거나 UI가 IPC·API·공통 타입을 필요로 하면 담당자들이 먼저 계약을 조정한다.

`packages/core`, `packages/contracts`, `packages/storage`와 Cloud 데이터·실행 기반은 CORE의 관리 범위다. `apps/cloud`에는 연구와 실행 코드가 함께 있으므로 디렉터리 전체를 한 사람에게 일괄 할당하지 않는다. 데스크톱·모바일에서는 UI 표현은 Claude Code, IPC·preload·백엔드와 안전 경계는 CORE가 맡는다. 공통 파일은 기존 WO·PR에서 파일별 단일 작성자를 지정하고 다른 작업은 순서를 정해 충돌을 피한다. 기록에는 대상 파일, 계약 버전, 정확한 SHA, 검증, 미해결 의존성 및 다음 담당자를 남긴다.

이 역할 배치는 권한을 부여하거나 설정을 변경하지 않는다. PAPER_ONLY, ZERO_AUTHORITY, FAIL_CLOSED, Risk, Canonical TradePermission과 독립 Validator·Audit·Release를 유지한다. 실제 주문·자금 이동, LIVE 활성화, 무단 배포·운영 DB 변경, 보호된 main 직접 병합, 자가 승인 및 안전 게이트 완화는 금지한다. 기존 Claude 중심 운영 결정은 `docs/CLAUDE_CENTERED_OPERATING_MODEL.md`와 관련 ADR에 이력으로 보존한다.
