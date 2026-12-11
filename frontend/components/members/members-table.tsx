"use client";

import type { MouseEvent } from "react";
import { ChevronRight } from "lucide-react";
import { tableAboveFooter } from "@/components/data/pagination";
import { Icon } from "@/components/icon";
import { useNarrow } from "@/components/use-narrow";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MemberRow } from "@/lib/erp";
import { roleLabels } from "@/lib/auth";
import type { ConfirmAction } from "./member-dialogs";

// ERP-S12 구성원 목록 (DESIGN DataTable, SB-ERP-S12-1440, -390). 768px부터 이름(링크) / 아이디(mono) / 역할 / 부서 / 상태 / 관리다.
// 이름 링크는 그 구성원의 [역할 변경] 대화상자를 연다(구성원 상세 화면이 없다). 관리 칸은 행마다 [역할 변경] · [비밀번호 재설정] · [비활성]이고
// 비활성 행은 [사용으로 바꾸기] 하나다. 본인 행은 버튼 대신 「본인 계정은 역할과 상태를 바꿀 수 없습니다」를 쓴다(숨기지 않고 이유를 보인다).
// 768px 미만은 행 두 줄이다: 이름 아래 「아이디 · 역할 · 부서」, 오른쪽에 상태 배지, 끝에 chevron. 행 전체가 관리 시트를 연다.

export type MemberAction = { kind: "role" } | { kind: "manage" } | { kind: ConfirmAction };

type Props = {
  rows: readonly MemberRow[];
  href: string;
  onAction: (member: MemberRow, action: MemberAction, opener: HTMLElement | null) => void;
};

function isPlainPress(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

export function MembersTable({ rows, href, onAction }: Props) {
  return (
    <Table label="구성원 목록" className={tableAboveFooter}>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>
            <span className="max-md:hidden">이름</span>
            <span className="md:hidden">이름 · 아이디</span>
          </TableHead>
          <TableHead className="max-md:hidden">아이디</TableHead>
          <TableHead className="max-md:hidden">역할</TableHead>
          <TableHead className="max-md:hidden">부서</TableHead>
          <TableHead className="md:w-32 max-md:w-px">상태</TableHead>
          <TableHead className="max-md:hidden">
            <span className="sr-only">관리</span>
          </TableHead>
          <TableHead className="w-11 px-1 md:hidden">
            <span className="sr-only">열기</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((member) => (
          <MemberRowView key={member.userId} member={member} href={href} onAction={onAction} />
        ))}
      </TableBody>
    </Table>
  );
}

function Dash() {
  return (
    <span className="text-muted">
      <span aria-hidden="true">-</span>
      <span className="sr-only">없음</span>
    </span>
  );
}

function MemberRowView({ member, href, onAction }: { member: MemberRow; href: string; onAction: Props["onAction"] }) {
  const narrow = useNarrow();
  const roleLabel = roleLabels[member.role];
  const narrowLine = [member.username, roleLabel, member.department].filter(Boolean).join(" · ");
  const press = (action: MemberAction) => (event: MouseEvent<HTMLElement>) => onAction(member, action, event.currentTarget);
  return (
    <TableRow data-member-username={member.username} className="max-md:relative">
      {/* 768px부터 이름 열은 w-48(192px)까지 자라고 min-w-32(128px) 밑으로는 줄지 않는다. max-w-0만 있으면 자동 너비 표가 이 열을
          칸 안쪽 여백 한 줄(링크 22px)까지 줄이고 남는 폭을 관리 열이 다 가져간다(이슈 #82). 768px 미만은 카드 행이라 max-w-0 그대로다. */}
      <TableCell className="max-w-0 truncate max-md:w-full max-md:overflow-hidden max-md:py-2 md:w-48 md:max-w-48 md:min-w-32">
        {/* 본인은 바꿀 것이 없어 링크가 아니다. 좁은 화면에서는 본인 행도 시트를 열어 이유를 보인다. */}
        {(member.isSelf || member.isProtected) && !narrow ? (
          <>
            <span title={member.name} className="inline-block max-w-full truncate align-bottom text-strong">{member.name}</span>
            <span className="ml-1 text-caption text-muted">(나)</span>
          </>
        ) : (
          <a
            href={href}
            data-member-link={member.userId}
            title={member.name}
            onClick={(event) => {
              if (!isPlainPress(event)) return;
              event.preventDefault();
              // 넓은 화면은 역할 변경 대화상자, 좁은 화면은 관리 시트(두 모양을 화면이 고른다).
              onAction(member, { kind: "manage" }, event.currentTarget);
            }}
            className="inline-block max-w-full truncate rounded-xs align-bottom text-link underline decoration-1 underline-offset-4 hover:text-link-hover focus-visible:focus-ring max-md:after:absolute max-md:after:inset-0"
          >
            {member.name}
          </a>
        )}
        {member.isSelf && narrow && <span className="ml-1 text-caption text-muted">(나)</span>}
        <span className="block min-w-0 truncate font-mono text-mono-sm leading-4 text-muted md:hidden" title={narrowLine}>
          {narrowLine}
        </span>
      </TableCell>
      <TableCell className="font-mono text-mono-sm text-default max-md:hidden">{member.username}</TableCell>
      <TableCell className="text-default max-md:hidden">{roleLabel}</TableCell>
      {/* 부서 열도 max-w-0 칸이라 900px에서 한 글자(46px)로 줄었다. min-w-24(96px) 바닥을 둔다(이슈 #82). */}
      <TableCell className="max-w-0 min-w-24 truncate text-default max-md:hidden" title={member.department || undefined}>
        {member.department ? member.department : <Dash />}
      </TableCell>
      <TableCell className="md:w-32 max-md:w-px max-md:py-2">
        <StatusBadge status={member.isActive ? "ACTIVE" : "DEACTIVATED"} />
      </TableCell>
      {/* 안내 문장은 줄을 바꿀 수 있다(whitespace-normal). 한 줄로 두면 이 열의 최소 너비가 242px라 768px에서 표가 옆으로 넘친다(이슈 #82). */}
      <TableCell className="text-right max-md:hidden">
        {member.isSelf ? (
          <span className="text-caption whitespace-normal text-muted">본인 계정은 역할과 상태를 바꿀 수 없습니다</span>
        ) : member.isProtected ? (
          <span className="text-caption whitespace-normal text-muted">공개 데모 계정은 바꿀 수 없습니다</span>
        ) : member.isActive ? (
          <span className="inline-flex flex-wrap justify-end gap-1">
            <Button variant="ghost" size="sm" aria-label={`${member.name} 역할 변경`} onClick={press({ kind: "role" })}>역할 변경</Button>
            <Button variant="ghost" size="sm" aria-label={`${member.name} 비밀번호 재설정`} onClick={press({ kind: "reset" })}>비밀번호 재설정</Button>
            <Button variant="ghost" size="sm" aria-label={`${member.name} 비활성`} onClick={press({ kind: "deactivate" })}>비활성</Button>
          </span>
        ) : (
          <Button variant="ghost" size="sm" aria-label={`${member.name} 사용으로 바꾸기`} onClick={press({ kind: "activate" })}>사용으로 바꾸기</Button>
        )}
      </TableCell>
      <TableCell className="w-11 px-1 text-subtle md:hidden">
        <Icon icon={ChevronRight} />
      </TableCell>
    </TableRow>
  );
}
