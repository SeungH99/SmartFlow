"""공개 데모 계정 보호(1.0 기능 5). 목록의 출처는 seed_demo의 DEMO_ACCOUNTS와 DEMO_ORGANIZATIONS 하나뿐이다(reset_demo도 같은 것을 쓴다).

데모 계정은 모두가 같은 비밀번호로 쓰는 공용 계정이다. 방문자가 그 비밀번호를 바꾸거나 역할, 상태를 바꾸면 다음 초기화까지 모두가 못 들어간다.
그래서 데모 조직의 데모 계정에 대한 구성원 쓰기와 데모 계정 본인의 비밀번호 변경을 막는다.
"""


def _seed():
    # 관리 명령 모듈은 모델을 가져오므로 앱이 준비된 뒤(호출 때) 읽는다.
    from organizations.management.commands import seed_demo

    return seed_demo


def is_demo_username(username):
    return username in _seed().DEMO_ACCOUNTS


def is_demo_member(organization_id, username):
    """데모 조직의 데모 계정 소속이면 True. 같은 이름의 계정이 다른 조직에 있어도 그 조직에서는 False다."""
    seed = _seed()
    return username in seed.DEMO_ACCOUNTS and organization_id in {org_id for org_id, _ in seed.DEMO_ORGANIZATIONS.values()}
