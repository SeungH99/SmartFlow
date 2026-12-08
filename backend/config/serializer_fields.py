import datetime

from rest_framework import serializers


class UtcDateTimeField(serializers.DateTimeField):
    """읽기 전용 시각 필드. 현재 시간대 설정과 무관하게 항상 UTC, 끝은 Z다."""

    def default_timezone(self):
        return datetime.timezone.utc
