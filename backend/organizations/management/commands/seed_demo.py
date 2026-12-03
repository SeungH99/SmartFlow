import os
from uuid import UUID

from django.contrib.auth.hashers import make_password
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from organizations.models import Membership, Organization, Role, User

DEMO_ORGANIZATIONS = {
    "a": (UUID("a1000000-0000-4000-8000-000000000001"), "새봄유통"),
    "b": (UUID("b1000000-0000-4000-8000-000000000002"), "한빛유통"),
}
DEMO_ACCOUNTS = {
    "admin-a": {"a": Role.ADMIN},
    "sales-a": {"a": Role.SALES},
    "warehouse-a": {"a": Role.WAREHOUSE},
    "admin-b": {"b": Role.ADMIN},
    "multi": {"a": Role.SALES, "b": Role.WAREHOUSE},
    "no-org": {},
}


class Command(BaseCommand):
    help = "Create the fictional organizations and accounts for the local demo."

    @transaction.atomic
    def handle(self, *args, **options):
        password = os.getenv("DEMO_PASSWORD", "")
        if not password.strip():
            raise CommandError("Set DEMO_PASSWORD before running seed_demo.")

        organizations = {
            key: Organization.objects.get_or_create(pk=org_id, defaults={"name": name})[0]
            for key, (org_id, name) in DEMO_ORGANIZATIONS.items()
        }
        for username, roles in DEMO_ACCOUNTS.items():
            user, _ = User.objects.get_or_create(
                username=username, defaults={"password": lambda: make_password(password)}
            )
            for org, role in roles.items():
                Membership.objects.get_or_create(
                    org=organizations[org], user=user, defaults={"role": role}
                )

        self.stdout.write(self.style.SUCCESS("Demo organizations and accounts are ready."))
