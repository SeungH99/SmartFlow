from django.db import DatabaseError
from django.http import JsonResponse
from django.views.decorators.http import require_safe

from config.problems import problem_response
from organizations.models import Membership


@require_safe
def live(request):
    return JsonResponse({"status": "ok"})


@require_safe
def ready(request):
    try:
        Membership.objects.exists()
    except DatabaseError:
        return problem_response(request, "STORAGE_BUSY")
    return JsonResponse({"status": "ok"})
