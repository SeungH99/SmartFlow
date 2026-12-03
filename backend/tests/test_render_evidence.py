import subprocess
import sys
from pathlib import Path
from xml.sax.saxutils import quoteattr

import pytest

BACKEND = Path(__file__).resolve().parents[1]

README = (
    "# 제목\n"
    "\n"
    "위 문단\n"
    "\n"
    "<!-- evidence:start -->\n"
    "낡은 표\n"
    "<!-- evidence:end -->\n"
    "\n"
    "아래 문단\n"
)


def case(name, evidence=None, file="tests/test_auth.py"):
    """pytest가 junit_family=xunit1로 쓰는 testcase 한 건."""
    properties = ""
    if evidence:
        keys = ("evidence_id", "evidence_claim", "evidence_expected", "evidence_actual")
        properties = (
            "<properties>"
            + "".join(
                f"<property name={quoteattr(key)} value={quoteattr(value)} />"
                for key, value in zip(keys, evidence)
            )
            + "</properties>"
        )
    classname = file.removesuffix(".py").replace("/", ".")
    return (
        f"<testcase classname={quoteattr(classname)} name={quoteattr(name)} "
        f'file={quoteattr(file)} line="1" time="0.001">{properties}</testcase>'
    )


def render(tmp_path, *cases, readme=README):
    junit = tmp_path / "junit.xml"
    junit.write_text(
        '<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests">'
        f'<testsuite name="pytest" errors="0" failures="0" skipped="0" tests="{len(cases)}">'
        + "".join(cases)
        + "</testsuite></testsuites>",
        encoding="utf-8",
    )
    target = tmp_path / "README.md"
    target.write_bytes(readme.encode("utf-8"))
    result = subprocess.run(
        [sys.executable, "scripts/render_evidence.py", str(junit), str(target)],
        cwd=BACKEND,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return result, target.read_bytes().decode("utf-8")


def test_render_rewrites_only_the_marked_region_from_recorded_evidence(tmp_path):
    result, text = render(
        tmp_path,
        case("test_plain"),
        case(
            "test_login_rejects_missing_csrf",
            ("A5", "CSRF 토큰 없는 로그인은 거부된다", "403 CSRF_FAILED", "403 CSRF_FAILED"),
        ),
    )
    assert result.returncode == 0, result.stderr
    assert text == (
        "# 제목\n"
        "\n"
        "위 문단\n"
        "\n"
        "<!-- evidence:start -->\n"
        "| ID | 주장 | 기대값 | 실제값 | 재현 명령 | 테스트 |\n"
        "| --- | --- | --- | --- | --- | --- |\n"
        "| A5 | CSRF 토큰 없는 로그인은 거부된다 | 403 CSRF_FAILED | 403 CSRF_FAILED "
        "| `docker compose exec -T backend pytest tests/test_auth.py::test_login_rejects_missing_csrf` "
        "| [test_auth.py](backend/tests/test_auth.py) |\n"
        "<!-- evidence:end -->\n"
        "\n"
        "아래 문단\n"
    )


def test_render_shows_parametrized_cases_with_the_same_evidence_as_one_row(tmp_path):
    row = ("A5", "활성 소속 조직만 보인다", "소속 밖 조직 0건", "소속 밖 조직 0건")
    result, text = render(
        tmp_path,
        case("test_memberships[admin-a]", row),
        case("test_memberships[multi]", row),
    )
    assert result.returncode == 0, result.stderr
    assert text.count("| A5 |") == 1
    assert "pytest tests/test_auth.py::test_memberships` |" in text


def test_render_orders_rows_by_evidence_id_and_keeps_test_order_within_an_id(tmp_path):
    result, text = render(
        tmp_path,
        case("test_b", ("A5", "둘째", "1", "1")),
        case("test_a", ("A2", "첫째", "1", "1"), file="tests/test_stock.py"),
        case("test_c", ("A5", "셋째", "1", "1")),
    )
    assert result.returncode == 0, result.stderr
    claims = [line.split(" | ")[1] for line in text.splitlines() if line.startswith("| A")]
    assert claims == ["첫째", "둘째", "셋째"]


def test_render_escapes_table_separators_inside_values(tmp_path):
    result, text = render(tmp_path, case("test_x", ("A5", "a | b", "1 | 2", "1 | 2")))
    assert result.returncode == 0, result.stderr
    assert "| A5 | a \\| b | 1 \\| 2 | 1 \\| 2 |" in text


@pytest.mark.parametrize(
    "readme",
    [
        "# 제목\n",
        "<!-- evidence:start -->\n표\n",
        "<!-- evidence:end -->\n표\n<!-- evidence:start -->\n",
    ],
)
def test_render_refuses_a_readme_without_an_ordered_marker_pair(tmp_path, readme):
    result, text = render(tmp_path, case("test_x", ("A5", "주장", "1", "1")), readme=readme)
    assert result.returncode == 1
    assert "evidence:start" in result.stderr
    assert text == readme


def test_evidence_refuses_a_measured_value_that_differs_from_the_expected_one(evidence):
    with pytest.raises(AssertionError):
        evidence("A5", "주장", "403 CSRF_FAILED", "200")
