import { AccountPage } from "@/components/page-ui";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <AccountPage title="페이지를 열 수 없습니다">
      <p>주소를 확인하거나 접근할 수 있는 조직으로 이동하세요.</p>
      <Button asChild variant="primary" className="justify-self-start"><a href="/organizations">조직 선택으로 이동</a></Button>
    </AccountPage>
  );
}
