# SmartFlow ERP

[![CI](https://github.com/SeungH99/SmartFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/SeungH99/SmartFlow/actions/workflows/ci.yml)

중소 도매·유통팀을 위한 ERP 프로젝트입니다. 현재 구현 범위는 로컬 Docker 환경, 로그인과 로그아웃, 조직 선택, 조직별 역할을 확인할 수 있는 주문 화면 진입까지입니다.

## 검증 결과

아래 표는 테스트가 실제 PostgreSQL에서 측정한 값으로 만듭니다. 사람이 직접 고치지 않습니다. CI가 표를 다시 만들어 저장소의 표와 다르면 실패하므로, 표가 낡은 채로 병합되지 않습니다. A5는 조직 격리와 인증에 대한 수용 기준이며, 지금은 로그인과 조직 소속 범위까지 구현돼 있습니다.

<!-- evidence:start -->
| ID | 주장 | 기대값 | 실제값 | 재현 명령 | 테스트 |
| --- | --- | --- | --- | --- | --- |
| A1 | 입고 한 건이 실재고 +q, 예약 유지, 입고 1행, RECEIPT 원장 1행을 만든다 | 201, on_hand 7->12, reserved 3, 입고 1, 원장 1 | 201, on_hand 7->12, reserved 3, 입고 1, 원장 1 | `docker compose exec -T backend pytest tests/test_receipts.py::test_receipt_increases_on_hand_keeps_reserved_and_writes_one_ledger_row` | [test_receipts.py](backend/tests/test_receipts.py) |
| A3 | 원장 기록 직전의 실패는 입고, 잔고, 키 행을 모두 되돌린다 | 입고 0, 원장 0, 키 0, on_hand 0 | 입고 0, 원장 0, 키 0, on_hand 0 | `docker compose exec -T backend pytest tests/test_receipts.py::test_failure_before_the_ledger_write_rolls_back_receipt_balance_and_key` | [test_receipts.py](backend/tests/test_receipts.py) |
| A4 | 같은 키 동시 두 요청은 부수 효과 1회, 둘 다 같은 201 본문이다 | 201 201, 입고 1, 원장 1, on_hand 9 | 201 201, 입고 1, 원장 1, on_hand 9 | `docker compose exec -T backend pytest tests/test_receipts.py::test_concurrent_requests_with_the_same_key_apply_once_and_both_get_the_stored_201` | [test_receipts.py](backend/tests/test_receipts.py) |
| A5 | CSRF 토큰 없는 로그인 요청은 인증 전에 거부된다 | 403 CSRF_FAILED | 403 CSRF_FAILED | `docker compose exec -T backend pytest tests/test_auth.py::test_login_rejects_missing_csrf_before_authentication` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 세션 없는 조회는 CSRF 실패와 다른 코드로 거부된다 | 403 AUTH_REQUIRED | 403 AUTH_REQUIRED | `docker compose exec -T backend pytest tests/test_auth.py::test_missing_session_has_sanitized_problem_and_unique_request_id` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 가상 계정마다 로그인과 세션 응답에 자기 활성 소속 조직만 나온다 | 소속 밖 조직 0건 | 소속 밖 조직 0건 | `docker compose exec -T backend pytest tests/test_auth.py::test_login_and_session_show_only_active_memberships` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 소속을 비활성화하면 이미 로그인한 세션에서도 그 조직이 바로 사라진다 | 조직 2개 → 1개 | 조직 2개 → 1개 | `docker compose exec -T backend pytest tests/test_auth.py::test_revoked_membership_disappears_during_an_existing_session` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 로그인하면 세션과 CSRF 토큰이 바뀌고, 로그아웃한 세션은 다시 쓸 수 없다 | 세션 교체 · CSRF 토큰 교체 · 로그아웃 204 · 이후 조회 403 AUTH_REQUIRED | 세션 교체 · CSRF 토큰 교체 · 로그아웃 204 · 이후 조회 403 AUTH_REQUIRED | `docker compose exec -T backend pytest tests/test_auth.py::test_login_rotates_session_and_csrf_and_logout_rejects_stale_token` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 다른 조직의 products/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 stock-balances/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 stock-movements/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 상품 목록과 건수에 다른 조직 상품이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_products_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 재고 잔고 목록과 건수에 다른 조직 행이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_balances_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 product_id, receipt_id 필터는 정보 없는 404다 | 404 NOT_FOUND x4 | 404 NOT_FOUND x4 | `docker compose exec -T backend pytest tests/test_read_api.py::test_movements_unknown_or_foreign_ids_are_not_found_without_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 원장 목록과 건수에 다른 조직 행이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_movements_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
<!-- evidence:end -->

표를 다시 만들려면 다음 명령을 실행합니다. 전체 백엔드 테스트를 실행한 뒤 위 구간을 다시 씁니다.

```sh
docker compose --profile evidence run --rm evidence
```

## 로컬 실행

Docker Desktop 또는 Docker Engine과 Compose v2를 준비하고 `SmartFlow ERP` 폴더에서 실행합니다. 처음 실행할 때 `.env.example`을 `.env`로 복사합니다. 예제 자격 증명은 로컬 가상 데이터에만 사용합니다.

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose config --quiet
docker compose up --build --detach --wait --wait-timeout 120
docker compose ps -a
```

**macOS / Linux**

```sh
[ -f .env ] || cp .env.example .env
docker compose config --quiet
docker compose up --build --detach --wait --wait-timeout 120
docker compose ps -a
```

`db`가 연결을 받을 수 있게 되면 `migrate`가 스키마를 적용하고 종료합니다. `backend`는 마이그레이션에 성공한 뒤 시작합니다. `gateway`는 Django의 DB 준비 확인과 Next.js 헬스 체크를 모두 통과하면 시작합니다. 성공하면 `migrate`는 `Exited (0)`, 나머지 네 서비스는 `healthy`로 표시됩니다.

브라우저에서 `http://localhost:3000` 또는 `http://127.0.0.1:3000`을 엽니다. 포트가 사용 중이면 `.env`의 `SMARTFLOW_PORT`를 바꾸고 같은 `docker compose up` 명령을 실행합니다. 로그인부터 로그아웃까지 처음 고른 주소를 계속 사용합니다. 브라우저는 Nginx의 같은 오리진을 통해 UI와 `/api/v1/`에 접근합니다. PostgreSQL은 Compose 내부 네트워크에서 백엔드와 마이그레이션 서비스에 연결됩니다.

## 가상 계정 만들기

초기 데이터베이스에는 스키마만 들어 있습니다. 데모 로그인에 필요한 가상 조직과 계정을 명시적으로 생성합니다.

```sh
docker compose exec -T backend python manage.py seed_demo
```

계정을 처음 만들 때 `.env`의 `DEMO_PASSWORD`를 공통 비밀번호로 사용합니다. 새 비밀번호를 지정하려면 첫 시드 전에 값을 바꾸고 Compose를 다시 올립니다.

| 계정 | 화면에서 확인할 내용 |
| --- | --- |
| `admin-a` | 첫 번째 조직에 관리자 역할로 진입 |
| `sales-a` | 첫 번째 조직에 영업 역할로 진입 |
| `warehouse-a` | 첫 번째 조직에 창고 역할로 진입하고 창고 기본 필터 확인 |
| `admin-b` | 두 번째 조직에 관리자 역할로 진입 |
| `multi` | 두 조직 중 활성 조직을 선택 |
| `no-org` | 접속할 수 있는 조직이 없다는 안내 표시 |

같은 데이터베이스에서 시드를 다시 실행하면 기존 계정, 비밀번호, 조직 및 멤버십을 보존합니다. `docker compose down`으로 서비스를 종료하면 PostgreSQL 볼륨에 데이터가 남습니다. 가상 데이터를 모두 지우고 빈 DB에서 다시 시작하려면 `docker compose down --volumes`로 볼륨을 삭제한 뒤 로컬 실행과 시드 절차를 다시 수행합니다.

## 스모크 확인

기본 포트로 실행한 경우 Windows에서는 다음 명령을 사용합니다. macOS와 Linux에서는 `curl.exe` 대신 `curl`을 사용합니다. 포트를 바꿨다면 URL에도 반영합니다.

```powershell
curl.exe --fail --silent --show-error http://localhost:3000/healthz
curl.exe --fail --silent --show-error http://localhost:3000/api/v1/health/live/
curl.exe --fail --silent --show-error http://localhost:3000/api/v1/health/ready/
curl.exe -i -X POST -H 'Content-Type: application/json' --data '{}' http://localhost:3000/api/v1/auth/login/
```

헬스 체크 세 건은 각각 HTTP `200`으로 응답합니다. CSRF 토큰 없이 보낸 로그인 요청은 HTTP `403`과 `CSRF_FAILED`로 응답합니다.

1. `admin-a`로 로그인한 다음 주문 화면을 새로고침하고 세션과 현재 조직이 유지되는지 확인합니다. 이 주소를 복사해 둡니다.
2. 로그아웃한 뒤 주문 화면 주소를 열어 로그인으로 돌아가는지 확인합니다.
3. `admin-b`로 로그인한 뒤 첫 번째 조직의 주문 주소를 직접 열어 일반 404 화면을 확인합니다.
4. `multi`, `no-org`, `warehouse-a`로 각각 로그인해 조직 선택, 조직 없음 안내, 창고 기본 필터를 확인합니다. 브라우저의 390px 뷰포트에서도 로그인과 조직 선택을 확인합니다.

## 테스트 및 로그

```sh
docker compose exec -T backend python manage.py makemigrations --check --dry-run
docker compose exec -T backend pytest
docker compose logs --tail 100 db migrate backend frontend gateway
```

프론트엔드는 Node.js와 npm을 사용할 수 있는 환경에서 검사합니다.

```sh
cd frontend
npm ci
npm test
npm run typecheck
npm run build
```

시작에 실패하면 `docker compose ps -a`와 해당 서비스 로그에서 중단 지점을 확인합니다. Nginx 액세스 로그에는 HTTP 메서드, 응답 상태, 처리 시간과 Django가 반환한 요청 ID를 기록합니다. 진단 내용을 공유할 때는 `.env`, 요청 본문, 비밀번호, 쿠키 및 CSRF 토큰을 제외합니다.

현재 로컬 작업공간의 설계 문서를 참고할 수 있습니다. [시스템 아키텍처](<Docs/시스템 아키텍처.md>) · [API 명세서](<Docs/API 명세서.md>)

## 운영 구성

`backend/Dockerfile`에는 타깃이 두 개 있습니다.

| 타깃 | 용도 | 실행 방식 |
| --- | --- | --- |
| `dev` | 로컬 실행과 테스트 | Django 개발 서버, 개발 의존성 포함 |
| `prod` | 운영 | gunicorn, root가 아닌 사용자, pytest와 테스트 코드 없음 |

`compose.yaml`은 `dev`를 씁니다. 타깃을 지정하지 않고 `docker build backend`를 실행하면 마지막 스테이지인 `prod`가 만들어집니다. 운영 구성은 `compose.prod.yaml`을 겹쳐서 올립니다. 게이트웨이가 HTTPS로 응답하므로 호스트 이름과 인증서가 필요합니다. 로컬에서는 가상 호스트 이름 `smartflow.test`와 자체 서명 인증서로 올리고, 확인 스크립트 두 개를 실행합니다. 아래 명령은 Git Bash 기준입니다.

```sh
export COMPOSE_FILE="compose.yaml;compose.prod.yaml"   # Linux와 macOS는 ; 대신 :
export SMARTFLOW_HOST=smartflow.test SMARTFLOW_HTTP_PORT=8080 SMARTFLOW_HTTPS_PORT=8443
export DJANGO_ALLOWED_HOSTS=smartflow.test,127.0.0.1,backend DJANGO_SECURE_COOKIES=1 DJANGO_HSTS_SECONDS=300

deploy/dev-cert.sh smartflow.test
docker compose up --build --detach --wait --wait-timeout 180
docker compose exec -T backend python - < deploy/check_prod_image.py

SMOKE_HTTP_CONNECT=127.0.0.1:8080 SMOKE_HTTPS_CONNECT=127.0.0.1:8443 \
SMOKE_CACERT=deploy/.state/letsencrypt/live/smartflow.test/fullchain.pem \
deploy/smoke.sh smartflow.test
```

`deploy/smoke.sh`는 HTTP가 HTTPS로 301 리다이렉트되는지, 모르는 Host를 거부하는지, 백엔드가 준비됐는지, 화면 서버가 백엔드에서 세션을 읽는지, 쿠키에 `Secure; HttpOnly; SameSite=Lax`가 붙는지, HTTPS에서 CSRF 검증이 통과하는지 확인합니다. EC2 배포 절차와 되돌리기는 [deploy/README.md](deploy/README.md)에 있습니다.

확인 스크립트는 프로세스가 root가 아닌지, 컨테이너의 첫 프로세스가 gunicorn인지, pytest와 테스트 코드가 없는지 검사합니다. 모두 맞으면 통과 문구를 출력하고 0으로 끝납니다. CI도 운영 구성으로 스택을 올린 뒤 같은 확인 스크립트 두 개를 실행합니다.

gunicorn 워커 수는 `WEB_CONCURRENCY` 환경 변수로 바꿉니다. `compose.prod.yaml`의 기본값 2는 성능을 측정하기 전의 임시값입니다. 이 변수 없이 이미지만 실행하면 워커는 1개입니다. 운영 이미지에는 pytest가 없으므로, 테스트를 실행하려면 위 환경 변수를 지운 새 셸에서 `docker compose up --build --detach --wait`로 로컬 구성을 다시 올립니다.
