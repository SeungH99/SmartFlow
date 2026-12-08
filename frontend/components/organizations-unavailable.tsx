import { RotateCw } from "lucide-react";
import { Icon } from "@/components/icon";
import { LogoutButton } from "@/components/logout-button";
import { AccountPage } from "@/components/page-ui";
import { ReloadButton } from "@/components/reload-button";
import { InlineAlert } from "@/components/ui/alert";

// 조회한 시각을 서울 시간 초 단위로 적는다(시안 "2026-12-03 09:02:14"). 서버가 그릴 때의 값이다.
function seoulTime(date: Date) {
  return date.toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
}

// ERP-S02 조회 실패(시안 4번). 로그인은 유지되므로 [로그아웃]을 두고, [다시 시도]는 같은 주소를 다시 불러온다(ReloadButton).
// 요청 ID는 서버가 알려 준 경우에만 적는다. 연결이 끊긴 경우처럼 없는 값을 만들어 내지 않는다.
export function OrganizationsUnavailable({ requestId, now = new Date() }: { requestId?: string; now?: Date }) {
  return (
    <AccountPage title="조직 선택" actions={<LogoutButton floatingAlert />}>
      <InlineAlert tone="danger" title="조직 목록을 불러오지 못했습니다"
        actions={(
          <ReloadButton size="sm"><Icon icon={RotateCw} />다시 시도</ReloadButton>
        )}
        meta={(
          <>
            {requestId && <>요청 ID <span className="font-mono text-mono-sm">{requestId}</span> · </>}
            {seoulTime(now)}
          </>
        )}>
        로그인은 유지됩니다. 다시 시도하세요.
      </InlineAlert>
    </AccountPage>
  );
}
