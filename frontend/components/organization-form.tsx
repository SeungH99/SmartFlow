"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ordersPath, roleLabels, type Organization } from "@/lib/auth";

export function OrganizationForm({ organizations, cancelPath }: { organizations: Organization[]; cancelPath?: string }) {
  const [selection, setSelection] = useState("");
  const [opening, setOpening] = useState(false);

  function openOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const organization = organizations.find(({ id }) => id === selection);
    if (opening || !organization) return;
    setOpening(true);
    window.location.assign(ordersPath(organization));
  }

  return (
    <form className="organization-form" method="post" onSubmit={openOrganization} aria-busy={opening}>
      <fieldset>
        <legend className="sr-only">접근 가능한 조직</legend>
        {organizations.map((organization) => (
          <label className="organization-option" key={organization.id}>
            <input type="radio" name="organization" value={organization.id} required
              checked={selection === organization.id} onChange={() => setSelection(organization.id)} />
            <span className="option-name">{organization.name}</span>
            <span className="role-label">{roleLabels[organization.role]}</span>
          </label>
        ))}
      </fieldset>
      <div className="organization-actions">
        <Button type="submit" variant="primary" disabled={!selection} loading={opening} loadingLabel="조직을 여는 중">
          조직 열기
        </Button>
        {cancelPath && <Button asChild><a href={`${cancelPath}#switch-organization`}>취소</a></Button>}
      </div>
      <p className="sr-only" role="status">{opening ? "조직 접근 권한을 확인하는 중" : ""}</p>
    </form>
  );
}
