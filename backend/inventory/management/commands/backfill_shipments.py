"""출고 건 백필을 다시 돌린다(2.0 계획 E2-11). deploy/deploy.sh의 after_release가 새 backend를 올린 뒤 부른다.

inventory 0009는 migrate 때 한 번만 돈다. migrate가 끝나고 옛 backend가 내려가기 전에 옛 코드가 출고한 주문은 출고 건이 없으므로,
옛 backend가 모두 내려간 뒤 같은 backfill()을 한 번 더 부른다. 멱등이라 채울 주문이 없으면 아무것도 쓰지 않는다.
사전 점검이 오염 데이터를 찾으면 CommandError(종료 코드 1)로 끝나고 아무것도 쓰지 않는다.

2.0 I-5(inventory 0012)부터는 "SHIP은 출고 건이 있다" CHECK가 걸려 있어 옛 코드의 출고 건 없는 SHIP 행이 더 만들어지지 않는다. 이 명령은 그 뒤에도 배포마다
돌고, 채울 주문을 찾지 못해 "새 출고 건 0건"을 쓰고 종료 코드 0으로 끝난다(tests/test_return_migration.py). 그래서 지우지 않는다. CHECK를 거는 마이그레이션이
출고 건 없는 SHIP 행을 찾아 멈췄을 때 안내하는 복구 수단이기도 하다(먼저 이 명령을 돌리고 migrate를 다시 한다).
"""

import importlib

from django.core.management.base import BaseCommand, CommandError
from django.db import connection

from sales.models import Shipment

BACKFILL_MIGRATION = "inventory.migrations.0009_backfill_shipments"


class Command(BaseCommand):
    help = "출고 건이 없는 SHIPPED 주문에 출고 건을 만든다(inventory 0009와 같은 백필, 멱등)."

    def handle(self, *args, **options):
        backfill = importlib.import_module(BACKFILL_MIGRATION).backfill
        before = Shipment.objects.count()
        try:
            backfill(connection)
        except RuntimeError as error:
            raise CommandError(str(error)) from error
        self.stdout.write(f"출고 건 백필: 새 출고 건 {Shipment.objects.count() - before}건")
