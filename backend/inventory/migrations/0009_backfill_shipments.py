from django.db import migrations, transaction

# 2.0 I-3 3단계(2.0 계획 E2-3, E2-11): 기존 SHIPPED 주문마다 출고 건 한 개를 만든다. RunPython만 있고 스키마는 바꾸지 않는다.
# 스키마 변경과 한 마이그레이션에 두면 같은 트랜잭션에서 행을 바꾼 뒤(지연 FK 검사가 대기 중) ALTER TABLE을 해 실패한다.
#
# - 사전 점검: SHIPPED 주문의 모든 품목이 SHIP 원장 행을 정확히 하나(수량이 품목 수량과 같다) 갖고, SHIPPED가 아닌 주문에는 SHIP 행이 없는지
#   SQL로 센다. 하나라도 어긋나면 주문 번호를 담은 RuntimeError로 멈춘다(배포 실패, 스냅샷으로 복구, 옛 코드가 계속 돌아간다).
# - 집합 기반 SQL이다(Python 행 루프 없음). 조직별, UTC 연도별 순번을 (shipped_at, id) 순으로 SH-{연도}-{6자리}로 붙인다.
#   출고 건의 시각과 출고자는 주문의 shipped_at, shipped_by_user_id, 출고 품목 수량은 주문 품목 수량이고 SHIP 원장 행의 shipment_id와
#   OrderLine.shipped_quantity를 채운다(SHIPPED 주문의 품목만 품목 수량으로). 그 밖의 주문의 shipped_quantity는 건드리지 않는다(서비스가 올린 값이 정본).
#   SHIPPED가 아닌 주문의 SHIP 행은 출고 건이 없는 것만 오염으로 본다(부분 출고 주문은 출고 건이 있는 SHIP 행을 갖는다).
# - 배포 스크립트(deploy/deploy.sh after_release)가 새 backend를 올린 뒤 관리 명령 backfill_shipments로 이 backfill()을 다시 부른다.
# - 멱등: 이미 출고 건이 있는 주문은 건너뛰고, 번호는 그 조직과 연도의 기존 최대 순번 다음부터 이어진다. 배포 창에 옛 코드가 만든
#   SHIPPED 주문(출고 건 없음)은 그 다시 실행이 이어서 채운다.
# - 되돌리기: 출고 건과 출고 품목을 지우고 shipment_id와 shipped_quantity를 비운다. 같은 품목에 SHIP 원장이 둘 이상이면(부분 출고가 이미 있으면)
#   옛 유일 제약을 다시 만들 수 없으므로 아무것도 바꾸지 않고 RuntimeError로 멈춘다.
#   (inventory 0010의 되돌리기가 먼저 같은 검사를 하므로 이 가드는 두 번째 방어선이다.)

NUMBER_PATTERN = "^SH-[0-9]{4}-[0-9]{6}$"
MAX_SEQUENCE = 999999
REPORT_LIMIT = 10

# 아직 출고 건이 없는 SHIPPED 주문
PENDING_ORDERS = """
    o.status = 'SHIPPED'
    AND NOT EXISTS (SELECT 1 FROM sales_shipment s WHERE s.org_id = o.org_id AND s.order_id = o.id)
"""

SHIP_ROWS_OF = (
    "SELECT {columns} FROM inventory_stockmovement m "
    "WHERE m.org_id = l.org_id AND m.order_line_id = l.id AND m.type = 'SHIP'"
)

BAD_SHIPPED_ORDERS = f"""
    SELECT DISTINCT o.order_no
    FROM sales_salesorder o
    LEFT JOIN sales_orderline l ON l.org_id = o.org_id AND l.order_id = o.id
    WHERE {PENDING_ORDERS}
      AND (
        l.id IS NULL
        OR ({SHIP_ROWS_OF.format(columns="count(*)")}) <> 1
        OR NOT EXISTS ({SHIP_ROWS_OF.format(columns="1")} AND -m.on_hand_delta = l.quantity)
      )
    ORDER BY o.order_no
    LIMIT {REPORT_LIMIT}
"""

SHIP_ROWS_OF_UNSHIPPED_ORDERS = f"""
    SELECT DISTINCT o.order_no
    FROM inventory_stockmovement m
    JOIN sales_orderline l ON l.org_id = m.org_id AND l.id = m.order_line_id
    JOIN sales_salesorder o ON o.org_id = l.org_id AND o.id = l.order_id
    WHERE m.type = 'SHIP' AND m.shipment_id IS NULL AND o.status <> 'SHIPPED'
    ORDER BY o.order_no
    LIMIT {REPORT_LIMIT}
"""

# 조직과 연도별 기존 최대 순번(형식이 맞는 번호만)
EXISTING_MAX = f"""
    SELECT org_id, substring(shipment_no FROM 4 FOR 4)::int AS year, max(substring(shipment_no FROM 9)::int) AS highest
    FROM sales_shipment
    WHERE shipment_no ~ '{NUMBER_PATTERN}'
    GROUP BY org_id, substring(shipment_no FROM 4 FOR 4)
"""

PENDING_BY_YEAR = f"""
    SELECT o.org_id, extract(year FROM o.shipped_at AT TIME ZONE 'UTC')::int AS year, count(*) AS pending
    FROM sales_salesorder o
    WHERE {PENDING_ORDERS}
    GROUP BY o.org_id, extract(year FROM o.shipped_at AT TIME ZONE 'UTC')
"""

EXHAUSTED_SEQUENCES = f"""
    SELECT p.org_id, p.year
    FROM ({PENDING_BY_YEAR}) p
    LEFT JOIN ({EXISTING_MAX}) e ON e.org_id = p.org_id AND e.year = p.year
    WHERE COALESCE(e.highest, 0) + p.pending > {MAX_SEQUENCE}
    LIMIT {REPORT_LIMIT}
"""

INSERT_SHIPMENTS = f"""
    INSERT INTO sales_shipment (id, org_id, shipment_no, order_id, shipped_at, shipped_by_user_id)
    SELECT gen_random_uuid(),
           p.org_id,
           'SH-' || lpad(p.year::text, 4, '0') || '-' || lpad((COALESCE(e.highest, 0) + p.sequence)::text, 6, '0'),
           p.id,
           p.shipped_at,
           p.shipped_by_user_id
    FROM (
        SELECT o.id, o.org_id, o.shipped_at, o.shipped_by_user_id,
               extract(year FROM o.shipped_at AT TIME ZONE 'UTC')::int AS year,
               row_number() OVER (
                   PARTITION BY o.org_id, extract(year FROM o.shipped_at AT TIME ZONE 'UTC')
                   ORDER BY o.shipped_at, o.id
               ) AS sequence
        FROM sales_salesorder o
        WHERE {PENDING_ORDERS}
    ) p
    LEFT JOIN ({EXISTING_MAX}) e ON e.org_id = p.org_id AND e.year = p.year
"""

INSERT_SHIPMENT_LINES = """
    INSERT INTO sales_shipmentline (id, org_id, shipment_id, order_line_id, quantity)
    SELECT gen_random_uuid(), l.org_id, s.id, l.id, l.quantity
    FROM sales_shipment s
    JOIN sales_salesorder o ON o.org_id = s.org_id AND o.id = s.order_id AND o.status = 'SHIPPED'
    JOIN sales_orderline l ON l.org_id = s.org_id AND l.order_id = s.order_id
    WHERE NOT EXISTS (SELECT 1 FROM sales_shipmentline sl WHERE sl.order_line_id = l.id)
"""

LINK_SHIP_ROWS = """
    UPDATE inventory_stockmovement m
    SET shipment_id = sl.shipment_id
    FROM sales_shipmentline sl
    WHERE m.type = 'SHIP' AND m.shipment_id IS NULL AND m.org_id = sl.org_id AND m.order_line_id = sl.order_line_id
"""

# SHIPPED 주문의 품목은 모두 전량 출고다(옛 전량 출고도, 부분 출고가 모두 나간 주문도). 품목 수량으로 맞춘다.
# 출고 건 품목의 수량으로 맞추면 안 된다: 부분 출고로 한 품목에 출고 품목이 둘 이상이면 UPDATE ... FROM이 그중 하나로 덮어써 출고 누계가 틀어진다.
# PARTIALLY_SHIPPED와 CLOSED 주문의 품목은 서비스가 올린 값이 정본이라 건드리지 않는다(이 명령은 배포마다 돈다).
SET_SHIPPED_QUANTITY = """
    UPDATE sales_orderline l
    SET shipped_quantity = l.quantity
    FROM sales_salesorder o
    WHERE o.org_id = l.org_id AND o.id = l.order_id AND o.status = 'SHIPPED' AND l.shipped_quantity <> l.quantity
"""

LINES_WITH_SEVERAL_SHIP_ROWS = f"""
    SELECT l.order_id, m.order_line_id, count(*)
    FROM inventory_stockmovement m
    JOIN sales_orderline l ON l.org_id = m.org_id AND l.id = m.order_line_id
    WHERE m.type = 'SHIP'
    GROUP BY l.order_id, m.order_line_id
    HAVING count(*) > 1
    ORDER BY l.order_id, m.order_line_id
    LIMIT {REPORT_LIMIT}
"""


def fetch(cursor, sql):
    cursor.execute(sql)
    return cursor.fetchall()


def preflight(cursor):
    """오염 데이터가 있으면 주문 번호를 담은 RuntimeError를 낸다. 아무것도 쓰지 않는다."""
    bad = [row[0] for row in fetch(cursor, BAD_SHIPPED_ORDERS)]
    if bad:
        raise RuntimeError(
            "출고 건 백필을 멈췄습니다. SHIPPED 주문의 품목이 SHIP 원장을 정확히 하나(수량 일치) 갖지 않거나 품목이 없습니다. "
            f"주문 번호: {', '.join(bad)}. 아무것도 바꾸지 않았습니다."
        )
    stray = [row[0] for row in fetch(cursor, SHIP_ROWS_OF_UNSHIPPED_ORDERS)]
    if stray:
        raise RuntimeError(
            "출고 건 백필을 멈췄습니다. SHIPPED가 아닌 주문에 출고 건 없는 SHIP 원장이 있습니다. "
            f"주문 번호: {', '.join(stray)}. 아무것도 바꾸지 않았습니다."
        )
    exhausted = fetch(cursor, EXHAUSTED_SEQUENCES)
    if exhausted:
        raise RuntimeError(f"출고 건 번호의 연간 순번(6자리)이 모자랍니다: {exhausted}. 아무것도 바꾸지 않았습니다.")


def backfill(connection):
    """SHIPPED 주문마다 출고 건 한 개를 만든다(멱등). 한 트랜잭션이고 사전 점검이 실패하면 아무것도 쓰지 않는다."""
    with transaction.atomic(using=connection.alias), connection.cursor() as cursor:
        preflight(cursor)
        cursor.execute(INSERT_SHIPMENTS)
        cursor.execute(INSERT_SHIPMENT_LINES)
        cursor.execute(LINK_SHIP_ROWS)
        cursor.execute(SET_SHIPPED_QUANTITY)


def unbackfill(connection):
    """출고 건과 출고 품목을 지우고 shipment_id와 shipped_quantity를 비운다. SHIP 원장 행과 주문은 그대로다."""
    with transaction.atomic(using=connection.alias), connection.cursor() as cursor:
        found = fetch(cursor, LINES_WITH_SEVERAL_SHIP_ROWS)
        if found:
            listed = ", ".join(f"order={order_id} line={line_id} ships={count}" for order_id, line_id, count in found)
            raise RuntimeError(
                "같은 주문 품목에 SHIP 원장이 둘 이상이라 출고 건 백필을 되돌릴 수 없습니다(옛 유일 제약을 다시 만들 수 없음). "
                f"아무것도 바꾸지 않았습니다(SHIP 중복: {listed})."
            )
        cursor.execute("UPDATE inventory_stockmovement SET shipment_id = NULL WHERE shipment_id IS NOT NULL")
        cursor.execute("UPDATE sales_orderline SET shipped_quantity = 0 WHERE shipped_quantity <> 0")
        cursor.execute("DELETE FROM sales_shipmentline")
        cursor.execute("DELETE FROM sales_shipment")


def forward(apps, schema_editor):
    backfill(schema_editor.connection)


def backward(apps, schema_editor):
    unbackfill(schema_editor.connection)


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0008_stockmovement_shipment'),
    ]

    operations = [
        migrations.RunPython(forward, backward),
    ]
