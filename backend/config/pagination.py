import re

from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.utils.urls import replace_query_param

from config.api_exceptions import InvalidInput

_DIGITS = re.compile(r"[0-9]+")
# 이보다 긴 숫자는 int() 변환 전에 거절한다(Python의 정수 문자열 길이 제한에 닿으면 500이 난다).
_MAX_DIGITS = 9


class ListPagination(PageNumberPagination):
    """R7: page는 1부터, page_size는 기본 50에 최대 100.

    정수가 아니거나 범위 밖이면 400 INVALID_INPUT이다. 마지막 페이지를 넘는 page는
    200과 빈 results이고 count는 그대로다. 뷰는 정렬이 정해진 queryset을 넘겨야 한다.
    """

    page_size = 50
    max_page_size = 100
    page_query_param = "page"
    page_size_query_param = "page_size"

    def _read_int(self, request, name, default, maximum=None):
        raw = request.query_params.get(name)
        if raw is None:
            return default
        if not _DIGITS.fullmatch(raw):
            raise InvalidInput([{"field": f"/{name}", "message": "1 이상의 정수를 입력하세요."}])
        if len(raw.lstrip("0")) > _MAX_DIGITS:
            if maximum is not None:
                raise InvalidInput([{"field": f"/{name}", "message": f"{maximum} 이하의 정수를 입력하세요."}])
            # 상한이 없는 page는 마지막 페이지를 넘는 값과 같게 다룬다(R7: 200과 빈 results).
            return 10**_MAX_DIGITS
        value = int(raw)
        if value < 1:
            raise InvalidInput([{"field": f"/{name}", "message": "1 이상의 정수를 입력하세요."}])
        if maximum is not None and value > maximum:
            raise InvalidInput([{"field": f"/{name}", "message": f"{maximum} 이하의 정수를 입력하세요."}])
        return value

    def paginate_queryset(self, queryset, request, view=None):
        self.request = request
        self.size = self._read_int(request, self.page_size_query_param, self.page_size, self.max_page_size)
        self.number = self._read_int(request, self.page_query_param, 1)
        self.count = len(queryset) if isinstance(queryset, (list, tuple)) else queryset.count()
        start = (self.number - 1) * self.size
        if start >= self.count:
            return []
        return list(queryset[start : start + self.size])

    def get_paginated_response(self, data):
        has_next = self.number * self.size < self.count
        last_page = -(-self.count // self.size)
        previous_number = min(self.number - 1, last_page)
        url = self.request.build_absolute_uri()
        return Response(
            {
                "count": self.count,
                "next": replace_query_param(url, self.page_query_param, self.number + 1) if has_next else None,
                "previous": (
                    replace_query_param(url, self.page_query_param, previous_number)
                    if previous_number >= 1
                    else None
                ),
                "results": data,
            }
        )
