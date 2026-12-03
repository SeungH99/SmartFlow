import { AccountPage } from "@/components/page-ui";

export default function NotFound() {
  return (
    <AccountPage title="페이지를 열 수 없습니다">
      <p>주소를 확인하거나 접근할 수 있는 조직으로 이동하세요.</p>
      <a className="button primary" href="/organizations">조직 선택으로 이동</a>
    </AccountPage>
  );
}
