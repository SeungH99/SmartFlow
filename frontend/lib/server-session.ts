import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/auth";

export async function getServerSession() {
  const origin = process.env.BACKEND_INTERNAL_URL ?? "http://127.0.0.1:8000";
  const session = (await cookies()).get("sessionid");
  const cookie = session ? `sessionid=${encodeURIComponent(session.value)}` : undefined;
  return readSession({ origin, cookie });
}

export async function getWorkspaceMembership(id: string) {
  const session = await getServerSession();
  if (session.status === "signed-out") redirect("/login");
  if (session.status !== "active") return null;

  const organization = session.organizations.find((membership) => membership.id === id);
  if (!organization) notFound();
  return { organization, canSwitch: session.organizations.length > 1 };
}
