from rest_framework.authentication import SessionAuthentication as DRFSessionAuthentication
from rest_framework.exceptions import PermissionDenied

from config.api_exceptions import CsrfFailed


class SessionAuthentication(DRFSessionAuthentication):
    def enforce_csrf(self, request):
        try:
            # Check the raw Django request before DRF parses the JSON body.
            super().enforce_csrf(request._request)
        except PermissionDenied:
            raise CsrfFailed() from None
