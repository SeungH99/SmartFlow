"""A9 같은 SKU 10건 동시 확정 경합 시험: 잠금 대기, 지연 p95, 실패율을 재고 기대 성공 수와 함께 확인한다.

    python -m perf.contention --base http://backend:8000 --host-header backend [--rounds 20]

라운드마다 임시 상품(PRF-HOT-{S|A|B}-NNNNN, 시나리오 태그와 라운드 번호라 라운드 수와 무관하게 겹치지 않는다) 하나와 초안 주문 10건(각 1개, 수량 1)을 만들고, 10개 스레드가 각자 별도 TCP 연결(서버
개발 서버가 연결마다 스레드와 DB 연결을 따로 쓴다)과 같은 세션 쿠키로 `threading.Barrier`에서 동시에 출발해 주문마다
확정(POST confirm)을 보낸다. 모든 요청이 같은 잔고 행을 FOR UPDATE로 잠그므로 직렬화되어야 한다.

시나리오(모두 라운드마다 새 상품):
- 재고 충분: 실재고 10 -> 확정 10건이 모두 200이어야 한다(예약 10).
- 재고 부족: 실재고 5  -> 정확히 5건 200, 5건 409 INSUFFICIENT_STOCK이어야 한다(예약 5, 초과 예약 없음).
기대와 다르면(성공 수, 응답 코드, 예약 합, 원장 행 수, 주문 상태) 즉시 비정상 종료한다. "실패율"은 기대한 응답(200과
409 INSUFFICIENT_STOCK)이 아닌 응답(5xx, 교착 등)의 비율이다. 재고 부족 시나리오의 409는 기대한 업무 거절이다.

잠금 대기는 별도 DB 연결이 pg_stat_activity에서 wait_event_type='Lock'인 백엔드를 폴링해(약 1ms 간격) 대기 시작부터 풀릴
때까지를 잰다. 해상도는 폴링 간격이다. 비교용으로 같은 확정 10건을 순차(경합 없음)로 보낸 지연도 잰다.
끝나면 이 시험이 만든 임시 상품, 주문, 원장, 멱등 키를 지운다(시작할 때도 지난 실행의 잔재를 지운다).
"""

import argparse
import json
import threading
import time
import uuid

from perf.common import HOT_PREFIX, PERF_ORG_ID, PERF_USERNAME, ApiSession, fmt, perf_password, setup_django, summarize

setup_django()

from django.db import connection  # noqa: E402

from catalog.models import Product  # noqa: E402
from idempotency.models import IdempotencyRecord  # noqa: E402
from inventory.models import MovementType, Receipt, StockBalance, StockMovement  # noqa: E402
from organizations.models import User  # noqa: E402
from sales.models import OrderLine, OrderStatus, SalesOrder  # noqa: E402

ORG = f"/api/v1/organizations/{PERF_ORG_ID}"
CONCURRENCY = 10


def cleanup_hot():
    """임시 상품(PRF-HOT-)과 그에 딸린 행만 지운다. 측정용 본 데이터는 건드리지 않는다."""
    hot = list(Product.objects.filter(org_id=PERF_ORG_ID, sku__startswith=HOT_PREFIX).values_list("id", flat=True))
    if not hot:
        return 0
    order_ids = [str(i) for i in OrderLine.objects.filter(product_id__in=hot).values_list("order_id", flat=True)]
    with connection.cursor() as cursor:
        cursor.execute("DELETE FROM idempotency_idempotencyrecord WHERE org_id = %s AND target_key = ANY(%s)", [PERF_ORG_ID, order_ids])
        cursor.execute("DELETE FROM inventory_stockmovement WHERE product_id = ANY(%s)", [hot])
        cursor.execute("DELETE FROM sales_orderline WHERE product_id = ANY(%s)", [hot])
        cursor.execute("DELETE FROM sales_salesorder WHERE id = ANY(%s::uuid[])", [order_ids])
        cursor.execute("DELETE FROM inventory_receipt WHERE product_id = ANY(%s)", [hot])
        cursor.execute("DELETE FROM inventory_stockbalance WHERE product_id = ANY(%s)", [hot])
        cursor.execute("DELETE FROM catalog_product WHERE id = ANY(%s)", [hot])
    return len(hot)


def make_round(user, tag, number, stock):
    """상품 1개(실재고 stock, 입고 원장 포함)와 초안 주문 10건을 만들고 (상품, 주문 id 목록)을 돌려준다."""
    product = Product.objects.create(org_id=PERF_ORG_ID, sku=f"{HOT_PREFIX}{tag}-{number:05d}", name=f"경합 시험 상품 {tag}-{number:05d}")
    receipt = Receipt.objects.create(
        org_id=PERF_ORG_ID, receipt_no=f"RC-HOT-{uuid.uuid4().hex[:12].upper()}", product=product, quantity=stock, received_by_user=user
    )
    StockMovement.objects.create(
        org_id=PERF_ORG_ID, product=product, type=MovementType.RECEIPT, on_hand_delta=stock, reserved_delta=0, actor_user=user, receipt=receipt
    )
    StockBalance.objects.create(org_id=PERF_ORG_ID, product=product, on_hand=stock, reserved=0)
    order_ids = []
    for _ in range(CONCURRENCY):
        order = SalesOrder.objects.create(org_id=PERF_ORG_ID, order_no=f"SO-HOT-{uuid.uuid4().hex[:16].upper()}", status=OrderStatus.DRAFT, version=1)
        OrderLine.objects.create(org_id=PERF_ORG_ID, order=order, product=product, quantity=1, position=1)
        order_ids.append(order.id)
    return product, order_ids


class LockWaitSampler(threading.Thread):
    """pg_stat_activity를 폴링해 잠금 대기 중인 백엔드의 대기 시간(ms)과 동시 대기 수를 모은다."""

    def __init__(self):
        super().__init__(daemon=True)
        self.stop = threading.Event()
        self.waits_ms = []
        self.max_waiters = 0
        self.events = {}

    def run(self):
        started = {}
        try:
            with connection.cursor() as cursor:
                while not self.stop.is_set():
                    cursor.execute(
                        "SELECT pid, wait_event FROM pg_stat_activity "
                        "WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'"
                    )
                    now = time.perf_counter()
                    current = dict(cursor.fetchall())
                    for pid, event in current.items():
                        started.setdefault(pid, now)
                        self.events[event] = self.events.get(event, 0) + 1
                    for pid in [p for p in started if p not in current]:
                        self.waits_ms.append((now - started.pop(pid)) * 1000)
                    self.max_waiters = max(self.max_waiters, len(current))
                    time.sleep(0.001)
                now = time.perf_counter()
                for pid in list(started):
                    self.waits_ms.append((now - started.pop(pid)) * 1000)
        finally:
            connection.close()


def confirm_path(order_id):
    return f"{ORG}/orders/{order_id}/confirm/"


def send_confirm(session, order_id):
    start = time.perf_counter()
    status, data = session.request("POST", confirm_path(order_id), {"version": 1}, {"Idempotency-Key": str(uuid.uuid4())})
    return (time.perf_counter() - start) * 1000, status, data


def classify(status, data):
    if status is None:
        return f"예외 {str(data)[:60]}"
    if status == 200:
        return "200"
    if status == 409:
        return "409 " + json.loads(data).get("code", "?")
    return f"{status} 예상 밖"


def run_round(base_session, user, tag, number, stock):
    product, order_ids = make_round(user, tag, number, stock)
    sessions = [base_session.clone() for _ in order_ids]
    for session in sessions:
        session.conn.connect()  # TCP 연결 시간을 지연에 넣지 않는다.
    barrier = threading.Barrier(CONCURRENCY + 1)
    results = [None] * CONCURRENCY

    def work(index):
        # 예외(연결 오류, 장벽 깨짐 등)도 기대 밖 응답으로 기록한다. 스레드가 조용히 죽어 None이 남지 않게 한다.
        began = time.perf_counter()
        try:
            barrier.wait(timeout=30)
            results[index] = send_confirm(sessions[index], order_ids[index])
        except BaseException as exc:  # noqa: BLE001
            results[index] = ((time.perf_counter() - began) * 1000, None, f"{type(exc).__name__}: {exc}")

    threads = [threading.Thread(target=work, args=(i,)) for i in range(CONCURRENCY)]
    for thread in threads:
        thread.start()
    barrier.wait(timeout=30)
    start = time.perf_counter()
    for thread in threads:
        thread.join(timeout=60)
        assert not thread.is_alive(), "스레드가 끝나지 않았습니다(교착 의심)"
    total_ms = (time.perf_counter() - start) * 1000
    for session in sessions:
        session.conn.close()

    outcomes = [classify(status, data) for _, status, data in results]
    expected_ok = min(stock, CONCURRENCY)
    balance = StockBalance.objects.get(org_id=PERF_ORG_ID, product=product)
    reserves = StockMovement.objects.filter(product=product, type=MovementType.RESERVE).count()
    confirmed = SalesOrder.objects.filter(id__in=order_ids, status=OrderStatus.CONFIRMED).count()
    problems = []
    if outcomes.count("200") != expected_ok:
        problems.append(f"200이 {outcomes.count('200')}건(기대 {expected_ok})")
    if outcomes.count("409 INSUFFICIENT_STOCK") != CONCURRENCY - expected_ok:
        problems.append(f"409 INSUFFICIENT_STOCK이 {outcomes.count('409 INSUFFICIENT_STOCK')}건(기대 {CONCURRENCY - expected_ok})")
    if (balance.on_hand, balance.reserved) != (stock, expected_ok):
        problems.append(f"잔고 {balance.on_hand}/{balance.reserved}(기대 {stock}/{expected_ok})")
    if reserves != expected_ok or confirmed != expected_ok:
        problems.append(f"RESERVE 원장 {reserves}행, CONFIRMED {confirmed}건(기대 {expected_ok})")
    failure = f"라운드 {number}, 재고 {stock}: {'; '.join(problems)}; 응답 {outcomes}" if problems else None
    return [ms for ms, _, _ in results], outcomes, total_ms, failure


def run_baseline(base_session, user, tag, number):
    """경합 없는 기준: 같은 상품의 확정 10건을 순차로 보낸다(별도 연결 하나)."""
    _, order_ids = make_round(user, tag, number, CONCURRENCY)
    session = base_session.clone()
    latencies = []
    for order_id in order_ids:
        ms, status, _ = send_confirm(session, order_id)
        assert status == 200, status
        latencies.append(ms)
    return latencies


def scenario(label, tag, stock, rounds, base_session, user):
    sampler = LockWaitSampler()
    sampler.start()
    latencies, round_totals, outcome_counts, failures = [], [], {}, []
    for index in range(rounds):
        ms, outcomes, total, failure = run_round(base_session, user, tag, index + 1, stock)
        if failure:
            failures.append(failure)
        latencies.extend(ms)
        round_totals.append(total)
        for outcome in outcomes:
            outcome_counts[outcome] = outcome_counts.get(outcome, 0) + 1
    sampler.stop.set()
    sampler.join(timeout=5)
    unexpected = sum(n for key, n in outcome_counts.items() if key not in ("200", "409 INSUFFICIENT_STOCK"))
    total_requests = rounds * CONCURRENCY
    print(f"### {label} (실재고 {stock}, {rounds}라운드 x {CONCURRENCY}건 = {total_requests}요청)")
    print(f"응답: {outcome_counts}, 기대 밖 응답(실패) {unexpected}건 = {unexpected / total_requests:.1%}")
    print(f"요청 지연: {fmt(summarize(latencies))}")
    print(f"라운드 전체(출발 -> 마지막 응답): {fmt(summarize(round_totals))}")
    if sampler.waits_ms:
        print(f"잠금 대기(폴링 관찰, 대기자 {len(sampler.waits_ms)}명): {fmt(summarize(sampler.waits_ms))}, 동시 대기 최대 {sampler.max_waiters}명, 대기 종류 {sampler.events}")
    else:
        print("잠금 대기: 관찰 없음")
    for failure in failures:
        print(f"기대와 다름: {failure}")
    return {"latencies": latencies, "unexpected": unexpected, "waits": sampler.waits_ms, "totals": round_totals, "failures": failures}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="http://backend:8000")
    parser.add_argument("--host-header", default="backend")
    parser.add_argument("--rounds", type=int, default=20)
    args = parser.parse_args()

    removed = cleanup_hot()
    if removed:
        print(f"지난 실행의 임시 상품 {removed}개를 지웠습니다.")
    session = ApiSession(args.base, args.host_header)
    session.login(PERF_USERNAME, perf_password())
    user = User.objects.get(username=PERF_USERNAME)

    try:
        # 기준: 순차 확정. 시작 전에 연결과 서버 경로를 한 번 데운다.
        run_baseline(session, user, "W", 0)
        baseline = []
        for number in range(1, args.rounds + 1):
            baseline.extend(run_baseline(session, user, "S", number))
        print(f"### 기준: 같은 상품 확정 10건을 순차 전송({args.rounds}라운드 x 10건, 경합 없음)")
        print(f"요청 지연: {fmt(summarize(baseline))}")
        enough = scenario("경합 A 재고 충분", "A", CONCURRENCY, args.rounds, session, user)
        short = scenario("경합 B 재고 부족", "B", CONCURRENCY // 2, args.rounds, session, user)
    finally:
        cleanup_hot()
    failures = enough["failures"] + short["failures"]
    if failures:
        raise SystemExit(f"경합 시험 실패: 기대와 다른 라운드 {len(failures)}개(위 '기대와 다름' 참고)")
    print("## 통과: 모든 라운드에서 성공 수, 409 수, 잔고, 예약 원장, 주문 상태가 기대와 같았습니다.")
    print("| 시나리오 | 요청 | 기대 밖 실패 | 지연 p50 | 지연 p95 | 지연 max | 잠금 대기 p95 | 잠금 대기 max |")
    print("| --- | --- | --- | --- | --- | --- | --- | --- |")
    b = summarize(baseline)
    print(f"| 순차(경합 없음) | {b['n']} | 0 | {b['p50']:.0f}ms | {b['p95']:.0f}ms | {b['max']:.0f}ms | - | - |")
    for label, result in (("재고 충분(10/10 성공)", enough), ("재고 부족(5 성공, 5 거절)", short)):
        s = summarize(result["latencies"])
        w = summarize(result["waits"]) if result["waits"] else None
        wait_p95 = f"{w['p95']:.0f}ms" if w else "-"
        wait_max = f"{w['max']:.0f}ms" if w else "-"
        print(f"| {label} | {s['n']} | {result['unexpected']} | {s['p50']:.0f}ms | {s['p95']:.0f}ms | {s['max']:.0f}ms | {wait_p95} | {wait_max} |")


if __name__ == "__main__":
    main()
