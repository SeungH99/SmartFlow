import { AccessState } from "@/components/access-state";
import { AccountPage } from "@/components/page-ui";

// 셸 밖의 404(소속이 아닌 조직의 주소, 없는 주소). 찾던 대상과 조직의 정보를 보이지 않고, 갈 수 있는 조직을 고르게 한다.
// AccessState가 제목(h1)을 그리므로 AccountPage의 제목은 쓰지 않는다.
export default function NotFound() {
  return (
    <AccountPage>
      <AccessState kind="not-found" href="/organizations" linkLabel="조직 선택으로 이동" />
    </AccountPage>
  );
}
