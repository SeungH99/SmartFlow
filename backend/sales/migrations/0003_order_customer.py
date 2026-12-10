import django.db.models.deletion
from django.db import migrations, models

# 거래처도 다른 표와 같이 (org_id, customer_id) -> customers_customer (org_id, id) 복합 FK로 같은 조직의 거래처만 가리킨다.
# 기본 NO ACTION이라 주문에 붙은 거래처를 지우면 거절된다. 열 일부가 NULL이면 검사하지 않는 기본(MATCH SIMPLE)이라
# customer_id가 빈 주문(거래처 없음)은 검사하지 않는다.
ADD_CUSTOMER_FK = (
    "ALTER TABLE sales_salesorder ADD CONSTRAINT sales_order_org_customer_fk "
    "FOREIGN KEY (org_id, customer_id) REFERENCES customers_customer (org_id, id)"
)
DROP_CUSTOMER_FK = "ALTER TABLE sales_salesorder DROP CONSTRAINT sales_order_org_customer_fk"


class Migration(migrations.Migration):

    dependencies = [
        ('customers', '0001_initial'),
        ('sales', '0002_order_cancel'),
    ]

    operations = [
        migrations.AddField(
            model_name='salesorder',
            name='customer',
            field=models.ForeignKey(null=True, on_delete=django.db.models.deletion.PROTECT, related_name='+', to='customers.customer'),
        ),
        migrations.RunSQL(sql=ADD_CUSTOMER_FK, reverse_sql=DROP_CUSTOMER_FK),
    ]
