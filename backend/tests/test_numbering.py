"""config/numbering.py 검증(2.0 계획 E2-18): 조직별, UTC 연도별 순번 채번을 한 곳으로 뽑았다. 일괄 채번(count)은 MAX를 한 번만 읽는다."""

import datetime

import pytest
from django.db import connection
from django.test.utils import CaptureQueriesContext

from config.api_exceptions import StorageIntegrityError
from config.numbering import next_sequence_no, next_sequence_nos
from inventory import services as inventory_services
from order_helpers import make_order
from sales import services as sales_services
from sales.models import SalesOrder

from test_auth import ORG_A_ID, ORG_B_ID, fast_password_hashing, seeded  # noqa: F401
from test_order_write import TWL

pytestmark = pytest.mark.django_db


def utc(*args):
    return datetime.datetime(*args, tzinfo=datetime.timezone.utc)


NOW = utc(2026, 12, 12, 9, 0)


def order(org_id, order_no):
    return make_order(org_id, [(TWL, 1)], order_no=order_no)


def test_first_number_of_a_year_is_one_and_the_format_is_prefix_year_six_digits(seeded):
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, NOW) == "SO-2026-000001"


def test_next_number_follows_the_highest_numeric_sequence_not_the_text_order(seeded):
    for number in (2, 9, 10):
        order(ORG_A_ID, f"SO-2026-{number:06d}")
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, NOW) == "SO-2026-000011"


def test_batch_numbering_returns_consecutive_numbers_from_one_max_query(seeded):
    order(ORG_A_ID, "SO-2026-000004")
    with CaptureQueriesContext(connection) as captured:
        numbers = next_sequence_nos(SalesOrder, "order_no", "SO", ORG_A_ID, NOW, count=20)
    assert numbers == [f"SO-2026-{n:06d}" for n in range(5, 25)]
    assert len(captured) == 1
    assert "MAX(" in captured.captured_queries[0]["sql"].upper()


def test_year_is_the_utc_year_of_now_and_each_year_restarts_at_one(seeded):
    order(ORG_A_ID, "SO-2026-000007")
    just_after_new_year_utc = utc(2027, 1, 1, 0, 30)
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, just_after_new_year_utc) == "SO-2027-000001"
    korea_morning_of_new_year = datetime.datetime(2027, 1, 1, 8, 30, tzinfo=datetime.timezone(datetime.timedelta(hours=9)))
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, korea_morning_of_new_year) == "SO-2026-000008"


def test_numbers_of_other_organizations_prefixes_and_malformed_values_are_ignored(seeded):
    order(ORG_B_ID, "SO-2026-000050")
    order(ORG_A_ID, "SO-2026-12345")  # 자리 수가 다르다
    order(ORG_A_ID, "XX-2026-000090")  # 다른 접두
    order(ORG_A_ID, "SO-2026-000003")
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, NOW) == "SO-2026-000004"
    assert next_sequence_no(SalesOrder, "order_no", "SO", ORG_B_ID, NOW) == "SO-2026-000051"


def test_exhausting_the_six_digit_sequence_is_a_storage_integrity_error(seeded):
    order(ORG_A_ID, "SO-2026-999999")
    with pytest.raises(StorageIntegrityError, match="order_no_sequence_exhausted"):
        next_sequence_no(SalesOrder, "order_no", "SO", ORG_A_ID, NOW, label="order_no")


def test_a_batch_that_would_pass_the_limit_fails_as_a_whole(seeded):
    order(ORG_A_ID, "SO-2026-999990")
    assert len(next_sequence_nos(SalesOrder, "order_no", "SO", ORG_A_ID, NOW, count=9)) == 9
    with pytest.raises(StorageIntegrityError, match="sequence_exhausted"):
        next_sequence_nos(SalesOrder, "order_no", "SO", ORG_A_ID, NOW, count=10)


def test_order_and_receipt_number_functions_are_thin_wrappers_with_the_same_format(seeded):
    order(ORG_A_ID, "SO-2026-000002")
    assert sales_services.next_order_no(ORG_A_ID, NOW) == "SO-2026-000003"
    assert inventory_services.next_receipt_no(ORG_A_ID, NOW) == "RC-2026-000001"
