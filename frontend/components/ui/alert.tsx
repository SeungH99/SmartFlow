import type { ComponentProps, ReactNode } from "react";
import { CircleCheck, CircleX, Info, TriangleAlert } from "lucide-react";
import { Icon } from "@/components/icon";
import { cn } from "@/lib/utils";

const tones = {
  danger: { icon: CircleX, box: "border-danger-border bg-danger-bg", ink: "text-danger-text" },
  warning: { icon: TriangleAlert, box: "border-warning-border bg-warning-bg", ink: "text-warning-text" },
  info: { icon: Info, box: "border-info-border bg-info-bg", ink: "text-info-text" },
  success: { icon: CircleCheck, box: "border-success-border bg-success-bg", ink: "text-success-text" },
} as const;

type InlineAlertProps = Omit<ComponentProps<"div">, "title" | "role"> & {
  tone: keyof typeof tones;
  title?: ReactNode;
  // 코드, 요청 ID 같은 보조 정보.
  meta?: ReactNode;
  // 재시도 같은 다음 행동.
  actions?: ReactNode;
  // 같은 문구를 다른 aria-live="assertive" 영역이 이미 읽었다(브라우저 쪽 검증 실패, validation-feedback).
  // role="alert"가 한 번 더 읽지 않도록 group으로 그린다. 시각과 포커스는 그대로다.
  announcedElsewhere?: boolean;
};

// DESIGN InlineAlert: 틴트 면 + 1px 테두리 + 16px 아이콘. 왼쪽 색 세로줄은 쓰지 않는다. toast가 아니라
// 다음 행동이 끝날 때까지 남는다. 그래서 범용 Alert를 내보내지 않는다.
// 제출 실패를 알리는 danger와 warning은 role="alert"이고 tabindex="-1"이라 포커스를 받을 수 있다.
// (DESIGN 쓰기 결과: 409 상태 충돌, 503 결과 미확정은 warning이고 포커스를 알림으로 보낸다.)
// 성공과 안내는 role="status"다.
function InlineAlert({ tone, title, meta, actions, announcedElsewhere, className, children, ...props }: InlineAlertProps) {
  const { icon, box, ink } = tones[tone];
  const urgent = tone === "danger" || tone === "warning";
  return (
    <div
      data-slot="inline-alert"
      data-tone={tone}
      role={announcedElsewhere ? "group" : urgent ? "alert" : "status"}
      tabIndex={urgent ? -1 : undefined}
      className={cn(
        "grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 rounded-md border px-4 py-3 text-body text-default",
        box,
        className,
      )}
      {...props}
    >
      {/* 아이콘은 첫 줄(22px)의 가운데에 놓는다. 시안의 margin-top 3px과 같다. */}
      <span className="flex h-5.5 items-center">
        <Icon icon={icon} className={ink} />
      </span>
      <div className="grid min-w-0 gap-1">
        {title && <p className={cn("text-body-strong", ink)}>{title}</p>}
        {children && <div>{children}</div>}
        {actions && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
        {/* div다: 메타에는 [지원 정보] 펼침(details)이 들어간다(Decisions 121). details는 p 안에 둘 수 없다. */}
        {meta && <div className="text-caption text-muted">{meta}</div>}
      </div>
    </div>
  );
}

export { InlineAlert };
