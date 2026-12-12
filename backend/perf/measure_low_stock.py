"""2.0 I-2 재고 부족 쿼리의 측정(Eng Review E2-28).

    python -m perf.measure_low_stock --base http://gateway:80 --host-header localhost [--reps 5] [--warmup 20] [--n 100]

perf.seed_perf가 만든 1만 SKU 조직(성능측정유통)에서 잰다. 문턱은 두 가지다.
1. 대시보드 영역 low_stock의 쿼리 시간이 100ms 이내(영역 함수를 프로세스 안에서 100번 부르고, 영역이 보내는 쿼리 둘의 DB 시간 합과 EXPLAIN을 낸다).
2. 재고 목록 `low_stock=1`의 p95가 기존 목록 p95의 1.5배 이내(같은 방식의 HTTP 요청: 로그인한 세션, 워밍업 뒤 100회를 reps번).
대시보드 응답 전체(HTTP)의 p50, p95도 함께 낸다. 문턱을 넘으면 Product.safety_stock을 StockBalance에 복제하는 방안으로 간다(E2-28 b).
"""

import argparse
import json
import time

from perf.common import PERF_ORG_ID, PERF_USERNAME, ApiSession, fmt, perf_password, setup_django, summarize

setup_django()

from django.db import connection  # noqa: E402
from django.test import Client  # noqa: E402
from django.test.utils import CaptureQueriesContext  # noqa: E402

ORG = f"/api/v1/organizations/{PERF_ORG_ID}"
AREA_BUDGET_MS = 100
LIST_RATIO = 1.5
LISTS = {
    "stock-balances (전체, 기준)": f"{ORG}/stock-balances/",
    "stock-balances?low_stock=1": f"{ORG}/stock-balances/?low_stock=1",
    "stock-balances?low_stock=1&stock_state=AVAILABLE": f"{ORG}/stock-balances/?low_stock=1&stock_state=AVAILABLE",
    "dashboard (전체 응답)": f"{ORG}/dashboard/?period=30",
}


def timed(session, path, count):
    values = []
    for _ in range(count):
        start = time.perf_counter()
        status, _ = session.request("GET", path)
        values.append((time.perf_counter() - start) * 1000)
        assert status == 200, f"{path} -> {status}"
    return values


def area_timing(runs):
    """영역 함수 하나를 프로세스 안에서 runs번 부른 시간(ms)과 그 쿼리들. DB 연결과 플래너 캐시가 데워진 뒤의 값이다."""
    from dashboard.services import low_stock

    for _ in range(10):
        low_stock(PERF_ORG_ID)
    values = []
    for _ in range(runs):
        start = time.perf_counter()
        low_stock(PERF_ORG_ID)
        values.append((time.perf_counter() - start) * 1000)
    with CaptureQueriesContext(connection) as captured:
        body = low_stock(PERF_ORG_ID)
    return values, body, list(captured.captured_queries)


def explain(sql):
    with connection.cursor() as cursor:
        cursor.execute("EXPLAIN (ANALYZE, BUFFERS) " + sql)
        return "\n".join(row[0] for row in cursor.fetchall())


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="http://gateway:80")
    parser.add_argument("--host-header", default="localhost")
    parser.add_argument("--reps", type=int, default=5)
    parser.add_argument("--warmup", type=int, default=20)
    parser.add_argument("--n", type=int, default=100)
    args = parser.parse_args()

    with connection.cursor() as cursor:
        cursor.execute("SELECT count(*) FROM catalog_product WHERE org_id = %s", [PERF_ORG_ID])
        products = cursor.fetchone()[0]
        cursor.execute(
            "SELECT count(*) FILTER (WHERE p.safety_stock > 0), "
            "count(*) FILTER (WHERE p.safety_stock > 0 AND b.on_hand - b.reserved < p.safety_stock), "
            "count(*) FILTER (WHERE p.safety_stock > 0 AND b.on_hand - b.reserved >= 1 AND b.on_hand - b.reserved < p.safety_stock) "
            "FROM catalog_product p JOIN inventory_stockbalance b ON b.org_id = p.org_id AND b.product_id = p.id WHERE p.org_id = %s",
            [PERF_ORG_ID],
        )
        with_alert, low, low_area = cursor.fetchone()
    print("## 데이터")
    print(json.dumps({"상품": products, "안전재고 설정": with_alert, "부족(is_low_stock)": low, "대시보드 영역 대상(판매 가능 1 이상)": low_area}, ensure_ascii=False))

    print("## 대시보드 영역 low_stock의 쿼리 시간(프로세스 안, 100회)")
    values, body, queries = area_timing(args.n)
    stats = summarize(values)
    print(f"영역 함수 전체: {fmt(stats)} | 문턱 {AREA_BUDGET_MS}ms {'통과' if stats['p95'] <= AREA_BUDGET_MS else '초과'} (건수 {body['count']}, 행 {len(body['rows'])})")
    for number, query in enumerate(queries, 1):
        print(f"쿼리 {number}: {float(query['time']) * 1000:.1f}ms")
        print("  " + query["sql"][:300])
        print("  EXPLAIN (ANALYZE, BUFFERS):")
        print("    " + explain(query["sql"]).replace("\n", "\n    "))

    session = ApiSession(args.base, args.host_header)
    session.login(PERF_USERNAME, perf_password())
    print(f"## HTTP(게이트웨이 경유, 워밍업 {args.warmup}회 뒤 {args.n}회 x {args.reps}회 반복, 합친 표본 {args.n * args.reps})")
    results = {}
    for name, path in LISTS.items():
        timed(session, path, args.warmup)
        pooled, per_rep = [], []
        for _ in range(args.reps):
            batch = timed(session, path, args.n)
            pooled.extend(batch)
            per_rep.append(summarize(batch)["p95"])
        results[name] = summarize(pooled)
        print(f"{name}: {fmt(results[name])} | 반복별 p95(ms): {' '.join(f'{v:.0f}' for v in per_rep)}")

    base = results["stock-balances (전체, 기준)"]["p95"]
    for name in ("stock-balances?low_stock=1", "stock-balances?low_stock=1&stock_state=AVAILABLE"):
        ratio = results[name]["p95"] / base
        print(f"{name}: p95 {results[name]['p95']:.1f}ms = 기준 p95 {base:.1f}ms의 {ratio:.2f}배 | 문턱 {LIST_RATIO}배 {'통과' if ratio <= LIST_RATIO else '초과'}")

    print("## 요청당 쿼리 수(Django 테스트 클라이언트)")
    from organizations.models import User

    client = Client(SERVER_NAME="localhost")
    client.force_login(User.objects.get(username=PERF_USERNAME))
    for name, path in LISTS.items():
        with CaptureQueriesContext(connection) as captured:
            response = client.get(path)
        assert response.status_code == 200, (path, response.status_code)
        print(f"{name}: 쿼리 {len(captured)}개, DB 시간 합 {sum(float(q['time']) for q in captured.captured_queries) * 1000:.1f}ms")
        if "low_stock=1" in path and "stock_state" not in path:
            slowest = max(captured.captured_queries, key=lambda q: float(q["time"]))
            print("  가장 느린 쿼리 EXPLAIN (ANALYZE, BUFFERS):")
            print("    " + explain(slowest["sql"]).replace("\n", "\n    "))


if __name__ == "__main__":
    main()
