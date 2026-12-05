# 시운전 CP5 실행 안내서 (사용자님 전용 · 초안)

**이 문서는 아무것도 실행하지 않아요.** 서버 설치, 승인 메시지, 첫 허가는 모두 사용자님이 직접 해요. Claude는 서버에 접근하지 않고 이 단계를 대신 하지 않아요.

상태: **초안.** PR #3414(CP4b)가 병합된 뒤, 병합된 빌드의 해시를 아래 `<빌드 sha>` 자리에 넣어서 확정해요. 안전 규칙은 그대로예요: PAPER_ONLY, `liveAuthority=NONE`, `productionMutationAllowed=false`, `aiAuthority=ZERO_AUTHORITY`. 진짜 돈은 쓰지 않아요. 가상 돈으로 아주 작은 주문 1~4건만 해 봐요.

## 0. 목적 한 줄
허가 장치가 실제 서버에서 끝까지 동작하는지 작은 모의 주문으로 확인해요. 전략이 이긴다는 증거가 아니에요. 화면에는 "시운전 · 전략 증거 아님"이 붙어요.

## 1. 시작 전에 확인해요 (모두 "예"여야 해요)
1. #3414(CP4b), #3410(CP4), #3409(CP2), #3408(CP1), #3403(CP3)이 모두 병합됐어요.
2. 병합된 빌드가 서버에 배포돼 있고 **주문은 꺼진 상태(`COLLECT_ONLY`)**예요.
3. 릴리스 제안서(`docs/COMMISSIONING_RELEASE_PROPOSAL_2026-12-02.md`)를 읽었어요. 특히 "5절 되돌리기"와 "7절 남은 한계"를 읽었어요.
4. 시운전 한도를 이해했어요: 시장은 허가 하나에 하나만(`KRW-XRP` 또는 `KRW-BTC`, 이 둘뿐. **서버의 모의 수집 시장은 KRW-XRP예요. 첫 허가는 KRW-XRP로 하세요.** PR #3418(CP6)이 병합·배포되기 전에는 `--market` 없는 허가도, 리플 허가도 만들 수 없어요.), 주문 1건 최대 10,000원, 하루 4건, 열린 포지션 1개, 허가 1건은 최대 24시간, 합계 최대 7일.
5. 통계 허가(전략 증거)는 아직 없어요. 시운전은 그 길과 별개이고, 전략 기반 모의 주문은 Alpha Lab 통과 뒤에 해요.

## 2. 단계 (한 번에 하나씩, 각각 따로 "시작" 신호가 필요해요)

### 단계 1 — 릴리스 승인
- 빌드 `<빌드 sha>`를 주문이 꺼진 채로 배포하는 승인이에요.
- 확인: 배포 뒤에도 `NUSA_RUN_MODE=COLLECT_ONLY`이고 `/run/nusa-commissioning`이 없어요.

## 빌드 값 (CP6 #3418 병합 시점의 계산값)
- 병합 커밋: `69cccfa8970e8c5511410a2344310920361a8cca`
- `deploy/control` manifest-sha256 (install.sh 제외 11개 파일, 이 PR의 head 기준): `9c05e99c2d27e37c80b73ffefeb55bd2d67c4770ed6194f0db61b39e78d06ed7`. 이 값은 이 PR의 head 기준이에요. 설치 전에 병합된 커밋에서 다시 계산하세요(값이 다르면 설치 미리보기가 FAIL로 멈추는데, 그게 안전한 결과예요)
- 이 값은 **이 커밋을 그대로 배포했을 때** 맞아요. 나중 커밋을 배포하면 `deploy/control`이 바뀌지 않은 경우에만 같은 값이고, 바뀌었으면 다시 계산해야 해요. 서버의 미리 보기가 manifest 불일치를 FAIL로 알려 줘요. 불일치하면 멈추세요.
- 직접 계산하는 법(릴리스 폴더에서): `cd <릴리스 폴더>/deploy/control && find . -type f ! -name install.sh -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1`

### 단계 2 — 컨트롤러 직접 설치 (D4)
- **CP10(#CP10 PR)이 병합된 뒤에는 컨트롤러를 다시 준비(stage)하고 다시 설치해야 해요.** 컨트롤러 파일이 바뀌어서 manifest 값이 새로 계산돼요. 아래 "빌드 값"의 값은 CP10 이전 값이에요. CP10 병합 커밋에서 아래 계산 명령으로 다시 계산한 값을 쓰세요(이 PR의 head 기준 값은 PR 본문에 있어요. 병합된 커밋에서 다시 계산해야 해요).
- **CP11(스테이지 후 바인드) 병합 뒤에도 컨트롤러를 다시 준비(stage)하고 `--upgrade-controller`로 다시 설치해야 해요.** 컨트롤러 파일이 또 바뀌어서 manifest 값이 새로 계산돼요. 병합된 커밋에서 아래 계산 명령으로 다시 계산한 값만 쓰세요(PR 본문의 값은 그 PR의 head 기준이에요). 값이 다르면 미리 보기가 FAIL로 멈추는데, 그게 안전한 결과예요.
- 서버에서 직접 해요. **먼저 `--apply` 없이** 실행해서 무엇이 바뀌는지만 봐요.
- 명령 형태: `deploy/control/install.sh <빌드 sha> <manifest-sha256> --upgrade-controller`
- 이상이 없을 때만 같은 명령에 `--apply`를 붙여요.
- 확인: `nusa-control status`가 정상이고, 주문 모드는 여전히 꺼져 있어요.
- 되돌리기: 설치 전 컨트롤러로 되돌려요(릴리스 제안서 5절).

### 단계 2b — 호스트 리허설 기록 (CP10 H1 실패, CP11 H1b 성공)
- 2026-12-03 리허설 H1(허가 폴더에 바로 마운트한 뒤 읽기 전용으로 바꿈)은 서비스(`nusa.service`) 안에서 마운트 옵션이 `rw`로 보여서 클라우드가 거절했어요. H1b(임시 경로에 마운트하고 읽기 전용으로 바꾼 뒤 `mount --bind` 한 번)는 서비스 안에서도 `ro`/`ro`로 보였어요. 기록과 같은 절차: `docs/operations/commissioning-cp10-mount-rehearsal.md`.
- CP11 컨트롤러는 H1b 순서로 일해요: `/run/nusa-commissioning-stage`에 tmpfs를 만들고 허가를 쓰고 읽기 전용으로 바꾼 뒤, `/run/nusa-commissioning`에 바인드 한 번. 끝낼 때는 반대로 바인드를 먼저 풀어요.
- **첫 허가가 마지막 증명이에요.** 컨트롤러는 호스트 쪽 표만 읽을 수 있어서, 실제 서비스 안의 모습은 첫 허가 때 확인돼요. 서비스 안에서 `ro`/`ro`가 아니면 클라우드가 거절하고(주문 0건, 안전), **멈추고 결과를 알려 주세요.**

### 리허설 뒷정리 순서 (CP11 P2 보강)
- 리허설 마운트를 치울 때는 **최종 폴더를 먼저, 스테이지를 나중에** 풀어요. 최종: `umount`, 스테이지: `mount -o remount,rw` 뒤 시험 파일 삭제, `umount`, `rmdir` 순서예요.
- **`umount -l`(lazy)은 쓰지 않아요.** 멈추면 거기서 멈추고 화면을 알려 주세요. 자세한 절차는 `docs/operations/commissioning-cp10-mount-rehearsal.md`예요.

### 단계 3 — 승인 메시지 (Stage B)
- 사용자님이 직접 쓰는 글이에요. **시운전 허가만** 지명해야 해요. 전략 기반 주문, 실거래, 한도 변경은 포함하지 않아요.
- 담을 내용: 빌드 해시, 시장 KRW-XRP 한정, 주문당 금액 한도, 하루 4건·허가당 4건, 포지션 1개, 24시간/7일, 승인 참조(`OWNER-YYYYMMDD-토큰` 형태, 허가마다 한 번만 써요).
- Claude는 이 글을 대신 승인하지 않아요. 문안 틀이 필요하면 초안을 드릴 수 있어요.

### 단계 4 — 첫 허가 (서버, root)
- 명령 형태: `nusa-control grant-orders --class commissioning --ttl <시간> --sha <빌드 sha> --approval-ref <승인 참조> --market KRW-XRP --strategy-id owner-baseline-sma-5-20 --strategy-hash 0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d --scaled-max-order-notional <값>`
- **전략 id와 해시는 정해져 있어요.** id는 `owner-baseline-sma-5-20`, 해시는 `0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d`예요. 해시는 저장소의 기준 전략 정의(id, 계열, 계보, 파라미터 SMA 5/20, 비용 모델 버전)를 sha256으로 계산한 값이고, 코드의 `OWNER_BASELINE_SPECIFICATION_HASH`와 같아요(테스트로 고정). 컨트롤러는 이 한 쌍만 받고, 다른 값은 `NOT_BASELINE_STRATEGY`로 거절하며 아무것도 쓰지 않아요. 주문 쪽에서도 이 전략이 아닌 주문(챌린저 전략이거나 기준 전략의 파라미터가 바뀐 경우)은 `NOT_BASELINE_STRATEGY` 또는 `NOT_BASELINE_SPECIFICATION`으로 거절돼요. 거절은 오류가 아니라 안전장치가 일한 거예요.
- **첫 허가는 주문이 하나도 없을 수 있어요.** 기준 전략은 SMA 5/20 교차가 날 때만 거래해요. 교차가 없으면 허가 시간 동안 주문이 0건이어도 정상이에요. 그래서 허가 시간(최대 24시간)은 사용자님이 이 점을 알고 정하는 선택이에요.
- **시간은 짧게 시작하세요.** 예: 1시간. 최대 24시간이에요.
- 허가가 쓰이면 컨트롤러가 같은 단계에서 주문 모드로 들어가고 런타임을 다시 시작해요. 수집이 몇 초 끊길 수 있어요.
- 확인: `nusa-control grant-status`에 허가 종류, 만료 시각, 남은 주문 수가 보여요(비밀은 안 보여요).
- 새 거절 코드(CP10): `GRANT_MOUNT_FAILED`(마운트·재마운트·마운트 표 읽기 실패, 아무것도 남지 않아요), `GRANT_NOT_SEALED`(표에 `ro`/`ro`가 안 보여요, 되돌려요), `GRANT_MOUNT_STUCK`(되돌리기가 끝나지 않았거나 `/var/lib/nusa-control/grant-mount-stuck` 표시가 있어요. 새 허가는 모두 거절돼요). STUCK이면: 표시 파일은 `/var/lib/nusa-control/grant-mount-stuck`이고 재부팅해도 남아요(CP11부터는 허가 폴더와 스테이지 폴더 둘 다 정리됐는지 봐요). 새 허가는 close-only 포함 모두 막히고 `stop`/`collect`는 돼요. `nusa-control grant-status`에 `mountStuck: true`가 보여요. 확인(읽기만): `grep nusa-commissioning /proc/self/mountinfo`가 아무것도 안 나오고, `ls -A /run/nusa-commissioning /run/nusa-commissioning-stage`에 `grant-*`·`commissioning-nonce*`가 없을 때만 `rm /var/lib/nusa-control/grant-mount-stuck`로 지우세요. 남은 마운트가 있으면 허가 폴더를 먼저, 스테이지를 나중에 풀어요(`umount -l`은 쓰지 않아요). 자세한 절차는 리허설 문서 끝부분이에요. (클라우드가 파일을 열고 있어 unmount가 EBUSY로 실패해도 결과는 이 표시일 뿐 잘못 허용되지는 않아요.)
- `grant-status`에 `sealed`(봉인 여부)와 `mountStuck`이 나와요.
- 한도 주의: 주문 한도가 5,050~5,100원이면 주문이 나가지 않아요. 10,000원 한도에서는 상관없어요.

## 3. 멈추는 법 (언제든)
- `nusa-control stop` 또는 `nusa-control collect`: 허가가 바로 지워지고 주문이 끝나요(시험으로 확인됨). 재부팅해도 허가는 없어져요.
- 열린 포지션이 남으면 `grant-orders --class commissioning --close-only ...`로 **매도만** 가능한 정리용 허가를 받아요.
- 만료되면 클라우드가 새 매수를 스스로 거부해요(주문 모드는 최대 약 5분 늦게 꺼질 수 있어요).

## 4. 하지 않는 것
- 실거래, 실제 송금, 한도·임계값·자본 변경, 다른 시장, 전략 기반 모의 주문.
- 허가를 연장하거나 한 번에 두 개 받는 것(허용되지 않아요).
- 이 문서를 근거로 한 자동 실행.

## 5. 알아 둘 한계 (제안서 7절)
- 부분 체결된 주문의 이어 체결은 안 돼요(`DUPLICATE_SIGNAL`).
- 호가 깊이가 없는 시세에서는 장부가 일부 크기를 거부할 수 있어요(거부일 뿐 잘못된 체결은 아니에요).
- 전략 파라미터 해시는 경계에서 강제되지 않고 전략 id만 강제돼요.

## 6. 끝난 뒤
- 화면의 시운전 라벨과 손익을 확인하고, 결과를 기록으로 남겨요. 시운전 결과는 전략 증거로 쓰지 않아요.

## 5. 첫 허가 실행 기록 (2026-12-03)
- 빌드 `8b00cc98…`, 컨트롤러 `5abda9d5`(CP11, 매니페스트 `dcd1097c…`), 허가 1시간(한국시간 19시 27분~20시 27분), 승인 참조 `OWNER-20261203-first`(한 번 썼으니 다시 쓰지 않아요).
- 결과: 발급, 봉인, 서비스 안 마운트 `ro`/`ro`, 주문 모드 `PAPER_ORDERS`, 만료 뒤 허가 없음과 마운트 해제까지 모두 확인됐어요. 주문은 0건이었고(교차 없음), 클라우드가 허가를 받아들였다는 직접 증거는 아직 없어요.
- **만료 시각은 손으로 계산하지 마세요.** `grant-status`의 `expiresAt`(밀리초)을 `TZ=Asia/Seoul date -d @<초>`로 바꿔 보세요(1시간 허가를 19시 47분으로 잘못 계산한 일이 있었어요).
- 확인표는 `docs/operations/commissioning-post-grant-checklist.md`예요.
