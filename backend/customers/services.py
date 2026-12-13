"""거래처 쓰기 서비스(1.0 기능 4). 모든 함수는 호출한 쪽이 연 트랜잭션 안에서 실행한다(run_idempotent의 work).

잠금 순서: 조직 행(이름을 만들거나 바꿀 때만) -> 거래처 행. 주문(sales.services)은 조직 행 -> 주문 행 -> 거래처 행 -> 상품 행이라
같은 방향이므로 "사용 안 함으로 바꾸기"와 주문 저장이 동시에 와도 교착 없이 한쪽이 끝난 뒤 다른 쪽이 본다.
"""

from django.db import IntegrityError, transaction
from rest_framework.exceptions import NotFound

from config.api_exceptions import InvalidInput
from customers.models import Customer
from idempotency.service import DeterministicConflict
from organizations.models import Organization

INACTIVE_MESSAGE = "사용 안 함 거래처는 고를 수 없습니다."


def customer_row(organization_id, customer_id):
    """응답용 거래처 한 행. 현재 조직에 없으면 404."""
    row = Customer.objects.filter(org_id=organization_id, id=customer_id).first()
    if row is None:
        raise NotFound()
    return row


def ensure_name_free(organization_id, name, exclude_id=None):
    # 유일 제약(org, name)과 같은 식으로 견준다. 대소문자를 구별하므로 글자가 완전히 같을 때만 겹친다.
    taken = Customer.objects.filter(org_id=organization_id, name=name)
    if exclude_id is not None:
        taken = taken.exclude(id=exclude_id)
    if taken.exists():
        raise DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS")


def create_customer(organization_id, name, contact_name, contact_memo):
    """거래처 한 건을 만든다. 같은 이름(대소문자 구별)이 이미 있으면 저장되는 409 CUSTOMER_NAME_ALREADY_EXISTS다.

    조직 행을 잠가 같은 조직의 이름 만들기와 바꾸기를 직렬화하므로 확인과 쓰기 사이에 같은 이름이 끼어들지 못한다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    ensure_name_free(organization_id, name)
    customer = Customer(org_id=organization_id, name=name, contact_name=contact_name, contact_memo=contact_memo)
    try:
        with transaction.atomic():
            customer.save(force_insert=True)
    except IntegrityError as error:
        # 위의 잠금과 확인을 지나서도 유일 제약이 거절하면 같은 뜻이다.
        if "customer_org_name_uniq" in str(error):
            raise DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS") from None
        raise
    return customer


def create_customers(organization_id, items):
    """거래처 여러 건을 한 번에 만든다(엑셀 가져오기, 2.0 기능 4). items는 {name, contact_name?, contact_memo?} dict 목록이고
    값은 호출한 쪽이 등록과 같은 규칙(read_customer_body)으로 검증을 마친 것이다. 규칙은 create_customer와 같다:
    조직 행을 잠그고, 같은 이름(대소문자 구별)이 하나라도 이미 있으면 저장되는 409 CUSTOMER_NAME_ALREADY_EXISTS다.
    """
    Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    if Customer.objects.filter(org_id=organization_id, name__in=[item["name"] for item in items]).exists():
        raise DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS")
    customers = [
        Customer(
            org_id=organization_id,
            name=item["name"],
            contact_name=item.get("contact_name", ""),
            contact_memo=item.get("contact_memo", ""),
        )
        for item in items
    ]
    try:
        with transaction.atomic():
            Customer.objects.bulk_create(customers, batch_size=500)
    except IntegrityError as error:
        if "customer_org_name_uniq" in str(error):
            raise DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS") from None
        raise
    return customers


def update_customer(organization_id, customer_id, changes):
    """이름, 담당자, 연락처 메모, 사용 여부를 바꾼다. changes는 검증을 마친 {name?, contact_name?, contact_memo?, is_active?}다.

    이름이 다른 거래처의 이름이면 저장되는 409다. 사용 안 함으로 바꿔도 주문에 붙은 거래처는 그대로 남는다.
    """
    if "name" in changes:
        Organization.objects.select_for_update(no_key=True).get(id=organization_id)
    customer = Customer.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=customer_id).first()
    if customer is None:
        raise NotFound()

    update_fields = []
    if "name" in changes and changes["name"] != customer.name:
        ensure_name_free(organization_id, changes["name"], exclude_id=customer.id)
        customer.name = changes["name"]
        update_fields.append("name")
    for field in ("contact_name", "contact_memo", "is_active"):
        if field in changes and changes[field] != getattr(customer, field):
            setattr(customer, field, changes[field])
            update_fields.append(field)
    if update_fields:
        try:
            with transaction.atomic():
                customer.save(update_fields=update_fields)
        except IntegrityError as error:
            if "customer_org_name_uniq" in str(error):
                raise DeterministicConflict("CUSTOMER_NAME_ALREADY_EXISTS") from None
            raise
    return customer


def resolve_order_customer(organization_id, customer_id, current_customer_id=None):
    """주문에 붙일 거래처를 확인하고 잠가 돌려준다(customer_id가 None이면 거래처 없음이라 None).

    현재 조직에 없으면(다른 조직 포함) 404다. 사용 안 함이면 400(/customer_id)이다. 다만 그 주문에 이미 붙어 있는 거래처
    (current_customer_id)는 사용 안 함이어도 그대로 둘 수 있다. FOR NO KEY UPDATE로 잠그므로 같은 거래처를 사용 안 함으로
    바꾸는 요청과 동시에 와도 한쪽이 끝난 뒤에 다른 쪽이 본다.
    """
    if customer_id is None:
        return None
    customer = Customer.objects.select_for_update(no_key=True).filter(org_id=organization_id, id=customer_id).first()
    if customer is None:
        raise NotFound()
    if not customer.is_active and customer.id != current_customer_id:
        raise InvalidInput([{"field": "/customer_id", "message": INACTIVE_MESSAGE}])
    return customer
