"""출고 건 백필을 다시 돌린다(2.0 계획 E2-11). deploy/deploy.sh의 after_release가 새 backend를 올린 뒤 부른다.

inventory 0009는 migrate 때 한 번만 돈다. migrate가 끝나고 옛 backend가 내려가기 전에 옛 코드가 출고한 주문은 출고 건이 없으므로,
옛 backend가 모두 내려간 뒤 같은 backfill()을 한 번 더 부른다. 멱등이라 채울 주문이 없으면 아무것도 쓰지 않는다.
사전 점검이 오염 데이터를 찾으면 CommandError(종료 코드 1)로 끝나고 아무것도 쓰지 않는다.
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
