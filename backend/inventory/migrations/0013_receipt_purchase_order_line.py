import django.db.models.deletion
from django.db import migrations, models

# 2.0 I-7(2.0 계획 E2-13): Receipt.purchase_order_line(null 허용)과 복합 FK. 열 이름은 purchase_order_line_id이고 db_constraint=False라
# Django는 단일 열 FK를 만들지 않는다. 대신 (org_id, product_id, purchase_order_line_id) -> purchasing_purchaseorderline (org_id, product_id, id) 복합 FK를
# RunSQL로 건다(참조되는 유일 제약 po_line_org_product_id_uniq는 purchasing 0001이 이미 만들었다). 그래서 다른 조직이나 다른 상품의 발주 품목을 DB가 막는다.
# 기본 NO ACTION이고 열 일부가 NULL이면 검사하지 않는 기본(MATCH SIMPLE)이라 purchase_order_line_id가 빈 행(발주 없는 입고, 옛 코드가 쓰는 행)은 검사하지 않는다.
#
# 배포 창: 열은 NULL 허용이고 기본값이 없어도 되므로 이 마이그레이션이 끝난 뒤 옛 코드(main, purchasing을 모름)가 이 열을 이름 짓지 않고 INSERT해도 NULL로 들어간다.
# 새 테이블 구조는 purchasing 0001이 먼저 만들었고 이 마이그레이션은 그 뒤에 돈다(의존). 되돌리면 제약, 인덱스, 열 순서로 지운다(RunSQL의 reverse_sql).
ADD_PO_LINE_FK = (
    "ALTER TABLE inventory_receipt ADD CONSTRAINT receipt_org_product_po_line_fk "
    "FOREIGN KEY (org_id, product_id, purchase_order_line_id) "
    "REFERENCES purchasing_purchaseorderline (org_id, product_id, id)"
)
DROP_PO_LINE_FK = "ALTER TABLE inventory_receipt DROP CONSTRAINT receipt_org_product_po_line_fk"


class Migration(migrations.Migration):

    dependencies = [
        ('inventory', '0012_return_constraints'),
        ('purchasing', '0001_initial'),
    ]

    operations = [
        migrations.AddField(
            model_name='receipt',
            name='purchase_order_line',
            field=models.ForeignKey(db_constraint=False, db_index=False, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='receipts', to='purchasing.purchaseorderline'),
        ),
        migrations.RunSQL(sql=ADD_PO_LINE_FK, reverse_sql=DROP_PO_LINE_FK),
        # 복합 FK를 받치는 인덱스. 발주 품목 삭제(NO ACTION 검사, Django PROTECT)와 발주 상세의 입고 목록이 입고 전체를 읽지 않게 한다.
        migrations.AddIndex(
            model_name='receipt',
            index=models.Index(condition=models.Q(('purchase_order_line__isnull', False)), fields=['org', 'purchase_order_line'], name='receipt_org_po_line_idx'),
        ),
    ]
