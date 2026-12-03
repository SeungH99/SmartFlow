from uuid import uuid4

from django.core.exceptions import DisallowedHost

from config.problems import bad_request


def api_response_headers(get_response):
    def middleware(request):
        request.request_id = str(uuid4())
        try:
            request.get_host()
        except DisallowedHost:
            response = bad_request(request)
        else:
            response = get_response(request)

        response.headers["X-Request-ID"] = request.request_id
        response.headers["Cache-Control"] = "no-store"
        return response

    return middleware
