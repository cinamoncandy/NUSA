# 시운전 허가 후 확인표 (사용자님용)

허가를 낸 뒤 서버에서 무엇을 보면 되는지의 순서예요. 모든 명령은 읽기 전용이고, `stop`만 허가를 끝내요. 허가 자체의 규칙은 `docs/COMMISSIONING_CP5_OWNER_GUIDE_2026-12-02.md`가 정해요.

## 1. 허가 직전
- 릴리스나 스테이징이 돌고 있지 않은지 확인해요.
- `sudo /opt/nusa-control/nusa-control.sh status`: `desired:COLLECT_ONLY`, `runtime.ok:true`, `grant:null`.
- 승인 글을 먼저 남겨요(승인 참조는 허가마다 새 값).

## 2. 허가 직후 (각 명령은 따로)
- `sudo /opt/nusa-control/nusa-control.sh grant-status`: `grant`에 종류, 만료 시각, 남은 주문 4. `sealed:true`, `mountStuck:false`. 실패하면 `code`와 `detail`을 그대로 붙여 주세요.
- `sudo /opt/nusa-control/nusa-control.sh status`: `runtime.ok:true`(재시작에 몇 초 걸려요).
- `grep nusa-commissioning /proc/self/mountinfo`: 두 줄(최종, `-stage`), 둘 다 마운트 옵션과 `- tmpfs …` 뒤 옵션에 `ro`.
- **5분 안에** 서비스 안에서도 `ro`/`ro`인지: `sudo nsenter -t $(systemctl show -p MainPID --value nusa.service) -m grep nusa-commissioning /proc/self/mountinfo`. 클라우드는 허가를 처음 본 시점이 발급 5분을 넘으면 거부해요.
- 만료 시각: `grant-status`의 `expiresAt`을 초로 바꿔 `TZ=Asia/Seoul date -d @<초>`로 확인해요(손계산 금지).

## 3. 주문이 나왔는지
- GitHub Actions `Oracle Host Diagnose`를 `health_only`로 실행하고 `paperOrderCount`, `paperFillCount`, `decisionCount`, `runMode`, `orderPathReady`를 읽어요(허가 중에는 `runMode: PAPER_ORDERS`).
- 폰 주문 이력의 "시운전 · 전략 증거 아님" 라벨 행.
- 기준 전략은 SMA 5/20 교차 때만 거래해서 허가 시간 안에 **0건이어도 정상**이에요. 클라우드가 허가를 받아들였다는 직접 신호는 주문이 나올 때에야 보여요.

## 4. 문제가 보이면
- `sudo /opt/nusa-control/nusa-control.sh stop`: 허가 삭제, 마운트 해제, 주문 모드 종료. **수집 타이머와 서비스도 같이 꺼져요.** 다시 켜려면 `sudo /opt/nusa-control/nusa-control.sh collect`(`start`라는 명령은 없어요).
- 멈춘 뒤 `grant-status`가 `grant:null`, `sealed:false`, 마운트 없음인지 봐요. 마운트가 남으면 `mountStuck:true`가 되고 새 허가는 모두 거절돼요. 그때는 허가 폴더를 먼저, 스테이지를 나중에 풀어요(`umount -l` 금지).

## 5. 만료 뒤
- 새 매수는 만료 시점에 거절되고 주문 모드는 최대 약 5분 뒤에 꺼져요.
- `grant-status`: `grant:null`, `sealed:false`, `mountStuck:false`. `grep nusa-commissioning /proc/self/mountinfo`: 아무것도 안 나와요.
- **열린 포지션**이 남으면 매도만 되는 정리용 허가(`--close-only`)가 필요해요.

## 6. 붙여 줄 것
허가 명령 출력, `grant-status`, `status`, 두 `grep` 결과, 진단의 주문·체결·판단 수.

## 알려진 한계
허가 수락을 직접 보여 주는 로그·헬스 항목의 위치는 아직 확인되지 않았어요. 첫 허가(2026-12-03)는 주문 0건이었어요.
