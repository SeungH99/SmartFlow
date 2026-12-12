# 2.0 기능 3(이슈 #93): 상품의 안전재고. 열은 DB 기본값 0으로 더하고(이전 코드가 이 열 없이 상품을 만들어도 INSERT가 통한다) CHECK로 범위를 막는다. 데이터는 바꾸지 않는다.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('catalog', '0004_product_default_cost'),
    ]

    operations = [
        migrations.AddField(
            model_name='product',
            name='safety_stock',
            field=models.IntegerField(db_default=0, default=0),
        ),
        migrations.AddConstraint(
            model_name='product',
            constraint=models.CheckConstraint(condition=models.Q(('safety_stock__gte', 0), ('safety_stock__lte', 2147483647)), name='product_safety_stock_range'),
        ),
    ]
