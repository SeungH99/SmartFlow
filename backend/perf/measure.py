"""A9 핵심 목록의 응답 시간(p50, p95)과 요청당 쿼리 수를 잰다.

    python -m perf.measure --base http://gateway:80 --host-header localhost [--reps 5] [--warmup 20] [--explain]

시간은 실행 중인 스택에 세션 로그인(perf-admin)한 HTTP 요청으로 잰다(요청을 보내고 본문을 다 읽을 때까지, time.perf_counter).
측정 순서:
1. 첫 배치(cold): 로그인 직후 워밍업 없이 보낸 첫 100회. 목록마다 따로. 서버를 방금 다시 시작했다면 프로세스, 연결, 캐시가 차가운 상태다.
2. 워밍업 20회(버린다) 뒤 웜 구간 100회를 reps번 반복한다. 반복마다 p50, p95를 내고 전체(reps x 100)를 합쳐 p50, p95도 낸다.
   같은 URL을 반복해 PostgreSQL 공유 버퍼와 플래너 캐시가 데워진 상태를 잰다. 깊은 cursor(끝에서 약 100행 앞에서 시작하는 쪽)는
   별도 행이다. 측정 전에 next_cursor를 page_size=100으로 끝까지 따라가 그 cursor를 얻는다(측정 시간에는 넣지 않는다).
쿼리 수는 HTTP 측정과 별개로, 같은 URL을 이 프로세스 안에서 Django 테스트 클라이언트(`Client`, force_login)로 호출하며
CaptureQueriesContext가 DB 쿼리 개수를 센 값이다(서버 프로세스를 거치지 않는 in-process 호출이므로 서버 로그나 코드는
그대로이고, 같은 뷰와 직렬화 코드가 실행된다). 같은 요청을 두 번 보내 수가 같은지도 확인한다.
--explain이면 요청마다 가장 오래 걸린 SELECT의 EXPLAIN (ANALYZE, BUFFERS)를 출력한다.
"""

import argparse
import json
import platform
import time

from perf.common import PERF_ORG_ID, PERF_USERNAME, ApiSession, fmt, perf_password, setup_django, summarize

setup_django()

from django.db import connection  # noqa: E402
from django.test import Client  # noqa: E402
from django.test.utils import CaptureQueriesContext  # noqa: E402

ORG = f"/api/v1/organizations/{PERF_ORG_ID}"
LISTS = {
    "stock-balances": f"{ORG}/stock-balances/",
    "orders": f"{ORG}/orders/",
    "stock-movements": f"{ORG}/stock-movements/",
}
BUDGET_MS = 500


def timed_batch(session, path, count):
    """GET을 count번 보내 걸린 시간(ms) 목록과 마지막 응답 본문을 돌려준다. 본문 해석은 시간에 넣지 않는다."""
    values = []
    data = b""
    for _ in range(count):
        start = time.perf_counter()
        status, data = session.request("GET", path)
        values.append((time.perf_counter() - start) * 1000)
        assert status == 200, f"{path} -> {status}"
    return values, data


def deep_cursor_path(session, path):
    """next_cursor를 page_size=100으로 끝까지 따라가, 마지막 요청에 쓴 cursor로 만든 URL을 돌려준다(끝에서 약 100행 앞).

    다음 쪽이 없는 첫 목록이면 cursor가 없으므로 첫 쪽을 돌려준다.
    """
    cursor, last_used = None, None
    while True:
        query = "?page_size=100" + (f"&cursor={cursor}" if cursor else "")
        status, data = session.request("GET", path + query)
        assert status == 200, f"{path} -> {status}"
        cursor, last_used = json.loads(data)["next_cursor"], cursor
        if cursor is None:
            return path + "?page_size=50" + (f"&cursor={last_used}" if last_used else "")


def environment():
    with connection.cursor() as cursor:
        cursor.execute("SELECT version()")
        version = cursor.fetchone()[0]
        settings = {}
        for name in ("shared_buffers", "work_mem", "effective_cache_size", "max_connections", "random_page_cost"):
            cursor.execute(f"SHOW {name}")
            settings[name] = cursor.fetchone()[0]
    try:
        with open("/proc/meminfo") as handle:
            mem_kb = int(handle.readline().split()[1])
    except OSError:
        mem_kb = 0
    import django, os

    return {
        "postgres": version,
        "postgres_settings": settings,
        "python": platform.python_version(),
        "django": django.get_version(),
        "container_os": platform.platform(),
        "container_cpus_visible": os.cpu_count(),
        "container_mem_gib": round(mem_kb / 1024 / 1024, 1),
    }


def query_counts(targets, explain):
    """Django 테스트 클라이언트로 각 URL의 쿼리 수를 센다. 같은 요청을 두 번 보내 둘의 수가 같은지도 확인한다."""
    from organizations.models import User

    client = Client(SERVER_NAME="localhost")
    client.force_login(User.objects.get(username=PERF_USERNAME))
    result = {}
    for name, path in targets.items():
        counts, queries = [], []
        for _ in range(2):
            with CaptureQueriesContext(connection) as captured:
                response = client.get(path)
            assert response.status_code == 200, (path, response.status_code)
            body = response.json()
            counts.append(len(captured))
            queries = list(captured.captured_queries)
        assert counts[0] == counts[1], (name, counts)
        slowest = max(queries, key=lambda q: float(q["time"]))
        result[name] = {
            "queries": counts[0],
            "rows": len(body["results"]),
            "count": body["count"],
            "db_ms": round(sum(float(q["time"]) for q in queries) * 1000, 1),
            "slowest_ms": round(float(slowest["time"]) * 1000, 1),
            "slowest_sql": slowest["sql"],
        }
        if explain:
            with connection.cursor() as cursor:
                cursor.execute("EXPLAIN (ANALYZE, BUFFERS) " + slowest["sql"])
                result[name]["explain"] = "\n".join(row[0] for row in cursor.fetchall())
                # 쪽의 키를 고르는 쿼리(키 열만 SELECT하고 ORDER BY 1)의 계획도 따로 본다. 깊은 cursor에서도 인덱스 범위 탐색이어야 한다.
                key_sql = next((q["sql"] for q in queries if " ORDER BY 1 " in q["sql"]), None)
                if key_sql:
                    cursor.execute("EXPLAIN (ANALYZE, BUFFERS) " + key_sql)
                    result[name]["key_explain"] = "\n".join(row[0] for row in cursor.fetchall())
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="http://gateway:80")
    parser.add_argument("--host-header", default="localhost")
    parser.add_argument("--reps", type=int, default=5)
    parser.add_argument("--warmup", type=int, default=20)
    parser.add_argument("--n", type=int, default=100)
    parser.add_argument("--explain", action="store_true")
    args = parser.parse_args()

    env = environment()
    print("## 환경")
    print(json.dumps(env, ensure_ascii=False, indent=2))

    session = ApiSession(args.base, args.host_header)
    session.login(PERF_USERNAME, perf_password())

    # 첫 배치: 로그인 직후 이 목록들을 처음 부른다(워밍업 없음). 마지막 응답의 count와 행 수를 데이터 크기로 쓴다.
    cold, sizes = {}, {}
    for name, path in LISTS.items():
        cold[name], body = timed_batch(session, path, args.n)
        body = json.loads(body)
        assert len(body["results"]) == 50, (name, len(body["results"]))
        sizes[name] = body["count"]
    deep = {f"{name} (깊은 cursor)": deep_cursor_path(session, path) for name, path in LISTS.items()}
    print("## 데이터 크기(응답의 count)")
    print(json.dumps(sizes, ensure_ascii=False))

    warm, reps = {}, {}
    targets = {**LISTS, **deep}
    for name, path in targets.items():
        timed_batch(session, path, args.warmup)
        rep_stats = []
        pooled = []
        for _ in range(args.reps):
            values, _ = timed_batch(session, path, args.n)
            pooled.extend(values)
            rep_stats.append(summarize(values))
        warm[name] = summarize(pooled)
        reps[name] = rep_stats

    queries = query_counts(targets, args.explain)

    print("## 첫 배치(cold, 워밍업 없음, 100회)")
    for name, values in cold.items():
        print(f"{name}: 첫 요청 {values[0]:.1f}ms, {fmt(summarize(values))}")
    print(f"## 웜(워밍업 {args.warmup}회 뒤 {args.n}회 x {args.reps}회 반복, 합친 표본 {args.n * args.reps})")
    for name, stats in warm.items():
        per_rep = " ".join(f"{r['p95']:.0f}" for r in reps[name])
        verdict = "통과" if stats["p95"] <= BUDGET_MS else "초과"
        print(f"{name}: {fmt(stats)} | 반복별 p95(ms): {per_rep} | {BUDGET_MS}ms {verdict}")
    print("## 요청당 쿼리 수(Django 테스트 클라이언트, CaptureQueriesContext)")
    for name, info in queries.items():
        print(f"{name}: 쿼리 {info['queries']}개, 행 {info['rows']}, count {info['count']}, DB 시간 합 {info['db_ms']}ms, 가장 느린 쿼리 {info['slowest_ms']}ms")
        print(f"  가장 느린 SQL: {info['slowest_sql'][:400]}")
        if args.explain:
            print("  EXPLAIN (ANALYZE, BUFFERS):")
            print("    " + info["explain"].replace("\n", "\n    "))
            if "key_explain" in info:
                print("  쪽의 키 쿼리 EXPLAIN (ANALYZE, BUFFERS):")
                print("    " + info["key_explain"].replace("\n", "\n    "))

    print("## 마크다운 표(웜 합친 표본)")
    print("| 목록 | 행 수 | 쿼리 수 | 첫 요청 | cold p50 | cold p95 | 웜 p50 | 웜 p95 | 웜 max |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for name in LISTS:
        c = summarize(cold[name])
        w = warm[name]
        d = warm[f"{name} (깊은 cursor)"]
        print(f"| {name} | {sizes[name]} | {queries[name]['queries']} | {cold[name][0]:.0f}ms | {c['p50']:.0f}ms | {c['p95']:.0f}ms | {w['p50']:.0f}ms | {w['p95']:.0f}ms | {w['max']:.0f}ms |")
        print(f"| {name} 깊은 cursor | {sizes[name]} | {queries[f'{name} (깊은 cursor)']['queries']} | - | - | - | {d['p50']:.0f}ms | {d['p95']:.0f}ms | {d['max']:.0f}ms |")


if __name__ == "__main__":
    main()
