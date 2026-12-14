"""pytest junit 결과에서 README의 증거 표를 다시 그린다.

사용: python scripts/render_evidence.py <junit.xml>... <README.md>

junit은 여러 개를 줄 수 있다(병렬 묶음과 직렬 묶음의 결과). 마지막 인자가 README다. 표의 순서는 junit 파일의 순서나
테스트가 끝난 순서(병렬 워커가 섞는다)에 기대지 않는다. 증거 ID, 실행 묶음, 테스트 파일, 파일 안의 줄 번호 순서로 정하므로
한 번에 차례로 돌린 결과와 같다. 실행 묶음은 pytest-django가 정하는 순서(트랜잭션 롤백 테스트, transaction=True 테스트 순)로,
tests/conftest.py의 evidence가 증거와 함께 남긴다.

표에는 실행할 때마다 같은 값만 넣는다. 소요 시간이나 시각처럼 실행마다 달라지는 값을
넣으면 CI의 README 차이 검사가 항상 실패한다.
"""

import re
import sys
from pathlib import Path
from xml.etree import ElementTree

START = "<!-- evidence:start -->"
END = "<!-- evidence:end -->"
HEADER = ("ID", "주장", "기대값", "실제값", "재현 명령", "테스트")
FIELDS = ("evidence_id", "evidence_claim", "evidence_expected", "evidence_actual")
NOT_PASSED = ("failure", "error", "skipped")


def order(entry: tuple[tuple[str, ...], int, str, int]) -> tuple[str, int, str, int, str, int]:
    row, group, file, line = entry
    # ID를 문자열로 견주면 A10이 A2보다 앞선다. 숫자 부분은 수로 견준다(A2 < A2b < A10).
    prefix, number, suffix = re.fullmatch(r"(\D*)(\d*)(.*)", row[0], re.DOTALL).groups()
    # 같은 ID 안에서는 pytest-django의 실행 묶음, 테스트 파일 이름, 파일 안의 정의 순서(줄 번호) 순이다.
    # pytest가 전체를 한 번에 차례로 돌릴 때의 순서와 같다.
    return prefix, int(number or 0), suffix, group, file, line


def rows(junits: list[Path]) -> list[tuple[str, ...]]:
    found: dict[tuple[str, ...], tuple[tuple[str, ...], int, str, int]] = {}
    for junit in junits:
        for entry in cases(junit):
            # 같은 줄은 한 번만 둔다(매개변수화한 테스트가 같은 증거를 여러 번 남긴다).
            found.setdefault(entry[0], entry)
    return [entry[0] for entry in sorted(found.values(), key=order)]


def cases(junit: Path) -> list[tuple[tuple[str, ...], int, str, int]]:
    found = []
    for case in ElementTree.parse(junit).iter("testcase"):
        properties = [(item.get("name"), item.get("value")) for item in case.iter("property")]
        recorded = dict(properties)
        if "evidence_id" not in recorded:
            continue
        file = case.get("file")
        # 매개변수화한 테스트는 같은 증거를 여러 번 남기므로 함수 단위로 한 줄만 둔다.
        test = case.get("name").split("[", 1)[0]
        if any(case.find(outcome) is not None for outcome in NOT_PASSED):
            # 실패, 오류, 건너뜀, xfail로 끝난 테스트가 남긴 값은 검증된 결과가 아니다.
            raise SystemExit(f"{file}::{test}: 통과하지 않은 테스트의 증거는 표에 넣지 않습니다.")
        if len(properties) != len(recorded):
            # 같은 이름의 속성은 마지막 값만 남으므로 앞선 증거가 표에서 조용히 사라진다.
            raise SystemExit(f"{file}::{test}: 증거는 테스트 하나에 한 번만 남길 수 있습니다.")
        row = (
            *(recorded[field] for field in FIELDS),
            f"`docker compose exec -T backend pytest {file}::{test}`",
            f"[{Path(file).name}](backend/{file})",
        )
        found.append((row, int(recorded.get("evidence_run_group") or 0), file, int(case.get("line") or 0)))
    return found


def table(junits: list[Path]) -> str:
    lines = (HEADER, ("---",) * len(HEADER), *rows(junits))
    return "".join(
        "| " + " | ".join(cell.replace("|", "\\|") for cell in line) + " |\n" for line in lines
    )


def render(junits: list[Path], readme: Path) -> None:
    before, start, rest = readme.read_text(encoding="utf-8").partition(START)
    _, end, after = rest.partition(END)
    if not (start and end):
        raise SystemExit(f"{readme}에 {START} … {END} 구간이 없습니다.")
    readme.write_text(f"{before}{START}\n{table(junits)}{END}{after}", encoding="utf-8")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        raise SystemExit("사용: python scripts/render_evidence.py <junit.xml>... <README.md>")
    render([Path(arg) for arg in sys.argv[1:-1]], Path(sys.argv[-1]))
