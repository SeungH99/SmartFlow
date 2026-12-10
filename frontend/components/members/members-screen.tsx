"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHead } from "@/components/app-shell/page-head";
import { useShell } from "@/components/app-shell/shell-context";
import { BusyRegion } from "@/components/data/busy-region";
import { ListEmpty, ListError, ListLoading } from "@/components/data/list-states";
import { Pagination } from "@/components/data/pagination";
import { KoreaTime } from "@/components/data/time";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { apiFetch, type Problem } from "@/lib/api";
import { parseMemberPage, type MemberRow, type MemberSecret, type Page } from "@/lib/erp";
import { formatCount } from "@/lib/format";
import { readFailureCause, type ReadFailureKind } from "@/lib/inventory";
import { initialListState, isCursorRejected, isInitialList, replaceListUrl, toApiQuery, type ListState } from "@/lib/list-query";
import { memberLabel, memberListSchema, membersListHref, membersListPath } from "@/lib/members";
import { queryKey, ReadError, refreshAfterWrite, unwrapRead, useQueryScope } from "@/lib/query";
import { AddDialog, ConfirmDialog, ManageSheet, RoleDialog, SecretDialog, type ConfirmAction, type MemberResult } from "./member-dialogs";
import { MembersTable, type MemberAction } from "./members-table";

// ERP-S12 구성원 (화면정의서 ERP-S12, SB-ERP-S12-1440, -1440-password, -1440-deactivate, -390, Decisions 158, 159). 관리자만 본다.
// 목록(이름 · 아이디 · 역할 · 부서 · 상태 · 관리, 50행, 새로 추가한 순)과 페이지 머리의 [구성원 추가]. 검색과 필터는 없다(구성원 수가 적다).
// 추가는 대화상자(390px는 전체 화면 시트) 뒤에 임시 비밀번호 대화상자가 이어진다. 역할 변경, 비활성, 비밀번호 재설정은 행의 버튼이고,
// 390px에서는 행 전체가 관리 시트를 연다. 목록의 읽기 규칙은 거래처 화면과 같다: 첫 읽기는 서버가 하고 주소의 cursor가 목록 상태이며,
// 사람이 시작한 읽기는 aria-busy를 달고 300ms가 넘으면 스켈레톤을 보인다.

export type MembersInitialRead = {
  // When the server read it (epoch ms).
  at: number;
  page: Page<MemberRow> | null;
  failure: { kind: ReadFailureKind; problem?: Problem } | null;
};

type Props = {
  initialState: ListState;
  initial: MembersInitialRead;
};

const wideColumns = [
  { header: "이름", width: 120 },
  { header: "아이디", width: 120 },
  { header: "역할", width: 72 },
  { header: "부서", width: 96 },
  { header: "상태", width: 64 },
  { header: <span className="sr-only">관리</span>, width: 200 },
];
const narrowColumns = [
  { header: "이름 · 아이디", width: 144, subWidth: 120 },
  { header: "상태", width: 64 },
  { header: <span className="sr-only">열기</span>, width: 16 },
];

type DialogState =
  | { kind: "add"; token: number }
  | { kind: "manage"; member: MemberRow; token: number }
  | { kind: "role"; member: MemberRow; token: number }
  | { kind: "confirm"; action: ConfirmAction; member: MemberRow; token: number }
  | { kind: "secret"; secret: MemberSecret; mode: "added" | "reset"; token: number };

// Omit on a union flattens it, so this takes the token off each member of the union.
type NewDialog = DialogState extends infer D ? (D extends { token: number } ? Omit<D, "token"> : never) : never;

export function MembersScreen({ initialState, initial }: Props) {
  const { organization } = useShell();
  const orgId = organization.id;
  const schema = memberListSchema;
  const scope = useQueryScope();
  const queryClient = useQueryClient();
  const toast = useToast();
  const narrow = useNarrow();
  const listColumns = narrow ? narrowColumns : wideColumns;

  // ---- the list ------------------------------------------------------------------------------------------------
  const [list, setList] = useState<ListState>(initialState);
  const apiQuery = toApiQuery(schema, list);
  const serverQuery = useRef(toApiQuery(schema, initialState));
  const [held, setHeld] = useState(initial.failure !== null);
  const holding = held && apiQuery === serverQuery.current;
  const [armed, setArmed] = useState(false);
  const touched = useRef(false);

  const query = useQuery({
    queryKey: queryKey(scope, "members", apiQuery),
    queryFn: async ({ signal }) => unwrapRead(await apiFetch(membersListPath(orgId, list), { signal }), parseMemberPage),
    enabled: !holding,
    initialData: apiQuery === serverQuery.current && initial.page ? initial.page : undefined,
    initialDataUpdatedAt: initial.at,
    refetchOnMount: () => touched.current,
    placeholderData: keepPreviousData,
  });
  const data = query.data;
  const busy = armed && query.isFetching;

  useEffect(() => {
    if (armed && !query.isFetching) setArmed(false);
  }, [armed, query.isFetching]);

  const rawFailure = useMemo<ReadError | null>(() => {
    if (holding && initial.failure) return new ReadError(initial.failure.kind, initial.failure.problem);
    if (query.isError && !data && query.error instanceof ReadError) return query.error;
    if (query.isError && !data) return new ReadError("unavailable");
    return null;
  }, [holding, initial.failure, query.isError, query.error, data]);
  // The API refused the address's cursor (an old or altered link): the list starts again from the first page, not an error screen.
  const cursorRejected = list.cursor !== null && rawFailure !== null && isCursorRejected(rawFailure.problem);
  const failure = cursorRejected ? null : rawFailure;
  const failedAt = holding ? initial.at : query.errorUpdatedAt;
  const atFirstFilter = isInitialList(schema, list);

  useEffect(() => {
    if (cursorRejected) commit({ ...list, cursor: null }, { user: false });
  }, [cursorRejected]);

  // A valid cursor whose page came back empty (the rows after it were removed meanwhile): move to the previous page or the first.
  const emptyPastCursor = !!data && !query.isPlaceholderData && list.cursor !== null && data.count > 0 && data.results.length === 0;
  useEffect(() => {
    if (emptyPastCursor && data) commit({ ...list, cursor: data.previousCursor }, { user: false });
  }, [emptyPastCursor]);

  function commit(next: ListState, options: { user: boolean } = { user: true }) {
    setList(next);
    replaceListUrl(window, schema, next);
    if (options.user) {
      touched.current = true;
      setHeld(false);
      setArmed(true);
    }
  }

  const [retryFocus, setRetryFocus] = useState(false);

  function retry() {
    touched.current = true;
    setHeld(false);
    setArmed(true);
    setRetryFocus(true);
    void query.refetch();
  }

  useEffect(() => {
    if (retryFocus && query.isSuccess && !query.isFetching) {
      document.getElementById("page-title")?.focus();
      setRetryFocus(false);
    }
  }, [retryFocus, query.isSuccess, query.isFetching]);

  // ---- the dialogs ---------------------------------------------------------------------------------------------
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // What had the focus when the first dialog opened: the focus goes back to it when the last one closes ([구성원 추가] or the row's button).
  const opener = useRef<HTMLElement | null>(null);
  const tokens = useRef(0);

  function open(next: NewDialog, from?: HTMLElement | null) {
    if (from !== undefined) opener.current = from;
    tokens.current += 1;
    setDialog({ ...next, token: tokens.current } as DialogState);
    setDialogOpen(true);
  }

  function restoreFocus() {
    const target = opener.current;
    // The opener can be gone (a list that moved): the page title takes the focus then.
    (target?.isConnected ? target : document.getElementById("page-title"))?.focus();
  }

  function afterClose(event: Event) {
    event.preventDefault();
    restoreFocus();
  }

  function onAction(member: MemberRow, action: MemberAction, from: HTMLElement | null) {
    if (action.kind === "manage") {
      // 이름 링크: 넓은 화면은 역할 변경 대화상자를, 좁은 화면과 본인 행은 관리 시트를 연다.
      if (narrow || member.isSelf || member.isProtected) open({ kind: "manage", member }, from);
      else open({ kind: "role", member }, from);
    } else if (action.kind === "role") {
      open({ kind: "role", member }, from);
    } else {
      open({ kind: "confirm", action: action.kind, member }, from);
    }
  }

  // 쓰기 뒤 목록을 다시 읽는다. 추가한 구성원은 맨 위에 보이도록 첫 쪽으로 돌린다(새로 추가한 순).
  function refreshList(resetToFirst: boolean) {
    touched.current = true;
    setHeld(false);
    if (resetToFirst && list.cursor !== null) commit({ ...initialListState(schema) });
    // 날아가는 읽기는 쓰기보다 먼저 보낸 것이라 답에 낡은 행이 남아 있을 수 있다: 취소하고 쓰기 뒤의 새 읽기로 바꾼다(refreshAfterWrite).
    void refreshAfterWrite(queryClient, [queryKey(scope, "members")]);
  }

  function closeSecret() {
    // 임시 비밀번호는 닫는 순간 이 화면의 상태에서도 지운다.
    setDialogOpen(false);
    setDialog(null);
    requestAnimationFrame(restoreFocus);
  }

  function handleResult(result: MemberResult) {
    if (result.kind === "added") {
      refreshList(true);
      open({ kind: "secret", secret: result.secret, mode: "added" });
    } else if (result.kind === "reset") {
      refreshList(false);
      open({ kind: "secret", secret: result.secret, mode: "reset" });
    } else if (result.kind === "changed") {
      const current = dialog;
      if (current && (current.kind === "role" || current.kind === "confirm")) {
        const name = current.member.name;
        if (current.kind === "role") toast(`${name} 님의 역할을 바꿨습니다`);
        else if (current.action === "deactivate") toast(`${name} 님을 비활성으로 바꿨습니다`);
        else toast(`${name} 님을 사용으로 바꿨습니다`);
      }
      refreshList(false);
      setDialogOpen(false);
    } else if (result.kind === "unreadable") {
      // 처리됐을 수 있다: 대화상자가 알리고 목록은 새로 읽는다(추가했다면 맨 위에 보이도록 첫 쪽으로).
      refreshList(true);
    } else {
      // 다른 곳에서 사라진 구성원이다. 대화상자는 그 사실을 알리며 열어 두고 목록만 새로 읽는다.
      refreshList(false);
    }
  }

  // ---- drawing -------------------------------------------------------------------------------------------------
  const status = busy ? (
    "구성원 목록을 불러오는 중입니다"
  ) : data && !failure ? (
    <ListStatus count={data.count} at={query.dataUpdatedAt} />
  ) : undefined;

  const createButton = (className?: string) => (
    <Button variant="primary" onClick={(event) => open({ kind: "add" }, event.currentTarget)} className={className}>
      <Icon icon={Plus} className="max-md:hidden" />
      구성원 추가
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-6 max-md:gap-4">
      <PageHead title="구성원" actions={narrow ? undefined : createButton()} />
      {narrow && createButton("w-full")}
      {status && <p data-slot="list-status" className="text-caption text-muted" aria-live="polite">{status}</p>}

      <div data-slot="member-list" className="min-w-0">
        {failure ? (
          <ListError
            title="구성원 목록을 불러오지 못했습니다"
            description={`${readFailureCause(failure.kind)} 조직은 그대로입니다.`}
            error={failure}
            occurredAt={failedAt || undefined}
            onRetry={retry}
            retrying={query.isFetching}
          />
        ) : data && data.count === 0 ? (
          <ListEmpty title="구성원이 없습니다" description="[구성원 추가]로 첫 구성원을 만드세요." />
        ) : (
          <BusyRegion
            busy={busy || (!data && query.isFetching)}
            fallback={<ListLoading tableLabel="구성원 목록" columns={listColumns} label={false} />}
          >
            {data && !emptyPastCursor ? (
              <>
                <MembersTable rows={data.results} href={membersListHref(orgId)} onAction={onAction} />
                <Pagination
                  count={data.count}
                  previousCursor={data.previousCursor}
                  nextCursor={data.nextCursor}
                  unit="명"
                  onCursorChange={(cursor) => commit({ ...list, cursor })}
                />
              </>
            ) : (
              <ListLoading tableLabel="구성원 목록" columns={listColumns} label={false} />
            )}
          </BusyRegion>
        )}
      </div>

      {dialog?.kind === "add" && (
        <AddDialog key={dialog.token} open={dialogOpen} onOpenChange={setDialogOpen} onCloseAutoFocus={afterClose} onResult={handleResult} />
      )}
      {dialog?.kind === "manage" && (
        <ManageSheet
          key={dialog.token}
          member={dialog.member}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCloseAutoFocus={afterClose}
          onPick={(action) => {
            // 시트에서 고른 동작: 같은 열기 버튼을 이어 받아 다음 시트를 연다.
            if (action === "role") open({ kind: "role", member: dialog.member });
            else open({ kind: "confirm", action, member: dialog.member });
          }}
        />
      )}
      {dialog?.kind === "role" && (
        <RoleDialog key={dialog.token} member={dialog.member} open={dialogOpen} onOpenChange={setDialogOpen} onCloseAutoFocus={afterClose} onResult={handleResult} />
      )}
      {dialog?.kind === "confirm" && (
        <ConfirmDialog
          key={dialog.token}
          action={dialog.action}
          member={dialog.member}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          onCloseAutoFocus={afterClose}
          onResult={handleResult}
        />
      )}
      {dialog?.kind === "secret" && (
        <SecretDialog key={dialog.token} secret={dialog.secret} mode={dialog.mode} open={dialogOpen} onClose={closeSecret} onCloseAutoFocus={afterClose} />
      )}
    </div>
  );
}

// 「9명 · 12-10 09:30 기준」.
function ListStatus({ count, at }: { count: number; at: number }) {
  const lead = `${formatCount(count)}명`;
  if (count === 0) return <span>{lead}</span>;
  return (
    <span>
      {`${lead} · `}
      <KoreaTime value={at} style="list" />
      {" 기준"}
    </span>
  );
}
