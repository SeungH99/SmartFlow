# SmartFlow ERP

[![CI](https://github.com/SeungH99/SmartFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/SeungH99/SmartFlow/actions/workflows/ci.yml)

중소 도매·유통팀을 위한 ERP 프로젝트입니다. 현재 구현 범위는 로컬 Docker 환경, 로그인과 로그아웃, 조직 선택, 조직별 역할을 확인할 수 있는 주문 화면 진입까지입니다.

## 검증 결과

아래 표는 테스트가 실제 PostgreSQL에서 측정한 값으로 만듭니다. 사람이 직접 고치지 않습니다. CI가 표를 다시 만들어 저장소의 표와 다르면 실패하므로, 표가 낡은 채로 병합되지 않습니다. A5는 조직 격리와 인증에 대한 수용 기준이며, 지금은 로그인과 조직 소속 범위까지 구현돼 있습니다.

<!-- evidence:start -->
| ID | 주장 | 기대값 | 실제값 | 재현 명령 | 테스트 |
| --- | --- | --- | --- | --- | --- |
| A1 | 확정 취소가 품목마다 RELEASE 원장 1행(예약 -n, 실재고 0)을 남기고 주문을 CANCELLED로 바꾸며 판매 가능 수량이 복구된다 | 200 CANCELLED v3, RELEASE 2행, 실재고 8/10 유지, 예약 0/0, 시각 일치 | 200 CANCELLED v3, RELEASE 2행, 실재고 8/10 유지, 예약 0/0, 시각 일치 | `docker compose exec -T backend pytest tests/test_order_cancel.py::test_cancel_releases_every_line_and_keeps_on_hand` | [test_order_cancel.py](backend/tests/test_order_cancel.py) |
| A1 | 확정이 품목을 예약해 reserved를 올리고 RESERVE 원장 1행을 만든다 | 200 CONFIRMED v2, on_hand/reserved 1/0 -> 1/1, RESERVE 1행 | 200 CONFIRMED v2, on_hand/reserved 1/0 -> 1/1, RESERVE 1행 | `docker compose exec -T backend pytest tests/test_order_confirm.py::test_confirm_reserves_one_line_and_writes_one_reserve_movement` | [test_order_confirm.py](backend/tests/test_order_confirm.py) |
| A1 | 초안 삭제는 DRAFT 주문과 품목 행만 지우고 잔고와 원장은 바뀌지 않으며 삭제한 주문의 상세는 404다 | 200 {id, order_no}, 주문 0행 품목 0행, 잔고와 원장 불변, 상세 404 | 200 {id, order_no}, 주문 0행 품목 0행, 잔고와 원장 불변, 상세 404 | `docker compose exec -T backend pytest tests/test_order_delete.py::test_delete_removes_the_draft_and_its_lines_and_touches_neither_balance_nor_ledger` | [test_order_delete.py](backend/tests/test_order_delete.py) |
| A1 | 입고, 초안, 확정, 출고 후 잔고 실재고/예약/판매 가능이 1/0/1 -> 1/1/0 -> 0/0/0이고 SHIP 원장 1행이 남는다 | 1/0/1 -> 1/1/0 -> 0/0/0, DRAFT -> CONFIRMED -> SHIPPED, v1 -> v2 -> v3, RESERVE 1행 SHIP 1행 | 1/0/1 -> 1/1/0 -> 0/0/0, DRAFT -> CONFIRMED -> SHIPPED, v1 -> v2 -> v3, RESERVE 1행 SHIP 1행 | `docker compose exec -T backend pytest tests/test_order_ship.py::test_one_line_order_goes_from_receipt_to_shipment_through_the_api` | [test_order_ship.py](backend/tests/test_order_ship.py) |
| A1 | 상품 등록은 SKU를 대문자로 정규화하고 잔고 행(실재고 0, 예약 0)을 함께 만들며 재고 목록에 바로 나온다 | 201 TWL-100-AB, 잔고 0/0, 재고 목록 1행 | 201 TWL-100-AB, 잔고 0/0, 재고 목록 1행 | `docker compose exec -T backend pytest tests/test_products.py::test_register_creates_the_product_and_a_zero_balance_row` | [test_products.py](backend/tests/test_products.py) |
| A1 | 같은 SKU(대소문자나 공백만 달라도)의 등록은 409 SKU_ALREADY_EXISTS이고 상품과 잔고 행이 늘지 않는다 | 409 SKU_ALREADY_EXISTS, 행 수 불변 | 409 SKU_ALREADY_EXISTS, 행 수 불변 | `docker compose exec -T backend pytest tests/test_products.py::test_register_same_sku_is_a_stored_conflict_even_when_only_case_or_spaces_differ` | [test_products.py](backend/tests/test_products.py) |
| A1 | 사용 안 함 상품은 재고 잔고 목록(SKU 선택 모달이 읽는다)에서 빠지고 상품 목록에는 남는다 | 재고 목록 5행(BSK 없음), 상품 목록 6행 | 재고 목록 5행(BSK 없음), 상품 목록 6행 | `docker compose exec -T backend pytest tests/test_products.py::test_inactive_products_leave_the_stock_balance_list_but_not_the_product_list` | [test_products.py](backend/tests/test_products.py) |
| A1 | 이력(입고, 주문 품목, 재고 이동)이 있는 상품의 SKU 수정은 400(/sku)이고 상품은 바뀌지 않는다 | 400 INVALID_INPUT /sku, SKU 불변 | 400 INVALID_INPUT /sku, SKU 불변 | `docker compose exec -T backend pytest tests/test_products.py::test_sku_is_locked_once_any_receipt_order_line_or_movement_exists` | [test_products.py](backend/tests/test_products.py) |
| A1 | 이력이 없는 상품의 삭제는 상품과 잔고 행을 지우고, 같은 키 재시도는 같은 200이다 | 200 {id, sku}, 상품 0행 잔고 0행, 같은 키 200 | 200 {id, sku}, 상품 0행 잔고 0행, 같은 키 200 | `docker compose exec -T backend pytest tests/test_products.py::test_delete_removes_a_product_without_history_and_its_balance_row` | [test_products.py](backend/tests/test_products.py) |
| A1 | 입고 한 건이 실재고 +q, 예약 유지, 입고 1행, RECEIPT 원장 1행을 만든다 | 201, on_hand 7->12, reserved 3, 입고 1, 원장 1 | 201, on_hand 7->12, reserved 3, 입고 1, 원장 1 | `docker compose exec -T backend pytest tests/test_receipts.py::test_receipt_increases_on_hand_keeps_reserved_and_writes_one_ledger_row` | [test_receipts.py](backend/tests/test_receipts.py) |
| A1 | 입고 번호는 RC-연도-6자리이고 응답과 원장 출처에 같은 값이 나온다 | RC-연도-000001, RC-연도-000002, 원장 출처 일치 | RC-연도-000001, RC-연도-000002, 원장 출처 일치 | `docker compose exec -T backend pytest tests/test_receipts.py::test_receipt_number_has_the_format_and_counts_up_from_one_in_the_response_row_and_ledger` | [test_receipts.py](backend/tests/test_receipts.py) |
| A1 | reset_demo가 입고, 주문, 확정, 출고를 서비스로 쌓아도 상품별 원장 합계가 잔고와 같다 | 조직 a 68건(출고 62 확정 2 초안 2 일부 출고 1 종결 1) 잔고 6개, 조직 b 33건(31 1 1) 잔고 3개, 원장 310행과 149행, 장부 일치 | 조직 a 68건(출고 62 확정 2 초안 2 일부 출고 1 종결 1) 잔고 6개, 조직 b 33건(31 1 1) 잔고 3개, 원장 310행과 149행, 장부 일치 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_builds_the_fixed_scenario_with_balanced_books` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| A1 | reset_demo를 두 번 실행하면 방문자가 남긴 주문, 입고, 멱등 키, 상품이 지워지고 같은 건수와 잔고가 된다 | 주문 101, 입고 72, 원장 459, 멱등 키 0, 첫 실행과 같은 번호, 상태, 잔고 | 주문 101, 입고 72, 원장 459, 멱등 키 0, 첫 실행과 같은 번호, 상태, 잔고 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_second_run_gives_the_same_counts_and_balances_and_removes_leftovers` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| A1 | 재고 조정은 실사 수량으로 실재고를 맞추고 ADJUST 원장 1행(실재고 -6, 예약 0, 사유와 메모)을 남긴다 | 200, 실재고 124, 예약 20, ADJUST 1행 -6/0 | 200, 실재고 124, 예약 20, ADJUST 1행 -6/0 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_adjust_down_writes_one_adjust_movement_and_sets_on_hand` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A1 | 실사 수량이 확정 주문의 예약보다 적으면 400(/counted_quantity)이고 예약 수량을 문구에 담으며 아무것도 바뀌지 않는다 | 400 INVALID_INPUT, 예약 360 문구, 원장 변화 0 | 400 INVALID_INPUT, 예약 360 문구, 원장 변화 0 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_below_the_reserved_quantity_is_400_with_the_reserved_count_and_writes_nothing` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A1 | 화면이 본 실재고(expected_on_hand)가 현재와 다르면 409 STOCK_CHANGED와 현재 실재고, 예약, 기준 시각을 주고 아무것도 조정하지 않는다 | 409 STOCK_CHANGED, 기대 1600, 현재 1640, 예약 360, ADJUST 0행 | 409 STOCK_CHANGED, 기대 1600, 현재 1640, 예약 360, ADJUST 0행 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_a_changed_on_hand_is_409_stock_changed_with_the_new_current_values` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A2 | 재고 1개에 두 주문을 동시에 확정하면 하나만 200, 다른 하나는 409 INSUFFICIENT_STOCK이다 | 200 하나, 409 하나(available 0), RESERVE 1행, reserved 1 | 200 하나, 409 하나(available 0), RESERVE 1행, reserved 1 | `docker compose exec -T backend pytest tests/test_order_confirm.py::test_two_orders_competing_for_one_unit_exactly_one_wins` | [test_order_confirm.py](backend/tests/test_order_confirm.py) |
| A2 | 동시 입고 2건의 입고 번호는 겹치지 않는다 | 000001, 000002 | 000001, 000002 | `docker compose exec -T backend pytest tests/test_receipts.py::test_concurrent_receipts_of_different_products_get_different_numbers` | [test_receipts.py](backend/tests/test_receipts.py) |
| A2b | 예약이 남은 상품은 사용 안 함으로 바꿀 수 없다(409 PRODUCT_HAS_RESERVATION, 예약 수량을 알려 준다) | 409 PRODUCT_HAS_RESERVATION reserved_quantity 3, 상품은 사용 중 | 409 PRODUCT_HAS_RESERVATION reserved_quantity 3, 상품은 사용 중 | `docker compose exec -T backend pytest tests/test_products.py::test_deactivate_is_blocked_while_a_reservation_remains_and_works_after_cancel` | [test_products.py](backend/tests/test_products.py) |
| A2b | 확정 취소와 출고가 같은 주문에 동시에 오면 정확히 하나만 200이고 다른 하나는 409 ORDER_STATE_CONFLICT다 | 200 + 409, 최종 version 3, RELEASE와 SHIP 중 하나만 기록, 원장 합계 = 잔고 | 200 + 409, 최종 version 3, RELEASE와 SHIP 중 하나만 기록, 원장 합계 = 잔고 | `docker compose exec -T backend pytest tests/test_order_cancel.py::test_cancel_and_ship_at_once_have_exactly_one_winner` | [test_order_cancel.py](backend/tests/test_order_cancel.py) |
| A2b | 같은 version으로 편집과 확정이 경쟁하면 정확히 하나만 성공하고 최종 version은 2다 | 200 하나, 409 ORDER_STATE_CONFLICT 하나, version 2 | 200 하나, 409 ORDER_STATE_CONFLICT 하나, version 2 | `docker compose exec -T backend pytest tests/test_order_confirm.py::test_edit_and_confirm_with_the_same_version_race_has_exactly_one_winner` | [test_order_confirm.py](backend/tests/test_order_confirm.py) |
| A2b | 초안 삭제와 확정이 같은 주문에 동시에 오면 정확히 하나만 200이고 진 쪽은 404 또는 409이며 주문과 예약이 어긋나지 않는다 | 200 + 패배 응답, 주문 0행 예약 0행 또는 주문 1행 예약 1행 | 200 + 패배 응답, 주문 0행 예약 0행 또는 주문 1행 예약 1행 | `docker compose exec -T backend pytest tests/test_order_delete.py::test_delete_and_confirm_at_once_have_exactly_one_winner` | [test_order_delete.py](backend/tests/test_order_delete.py) |
| A2b | 서로 다른 키로 같은 주문을 동시에 출고하면 정확히 하나만 200이고 다른 하나는 409 ORDER_STATE_CONFLICT다 | 200 하나, 409 ORDER_STATE_CONFLICT 하나(current SHIPPED v3), SHIP 2행(품목 수), 잔고 한 번만 차감 | 200 하나, 409 ORDER_STATE_CONFLICT 하나(current SHIPPED v3), SHIP 2행(품목 수), 잔고 한 번만 차감 | `docker compose exec -T backend pytest tests/test_order_ship.py::test_two_different_keys_shipping_the_same_order_have_exactly_one_winner` | [test_order_ship.py](backend/tests/test_order_ship.py) |
| A2b | 같은 주문을 담은 일괄 출고 둘을 동시에 보내면 정확히 하나만 200이고 다른 하나는 409 conflicts다 | 200 하나, 409 ORDER_STATE_CONFLICT 하나(conflicts 2건, current SHIPPED v3), SHIP 행 품목 수만큼 한 번 | 200 하나, 409 ORDER_STATE_CONFLICT 하나(conflicts 2건, current SHIPPED v3), SHIP 행 품목 수만큼 한 번 | `docker compose exec -T backend pytest tests/test_order_ship_batch_concurrency.py::test_two_batches_sharing_the_same_orders_have_exactly_one_winner` | [test_order_ship_batch_concurrency.py](backend/tests/test_order_ship_batch_concurrency.py) |
| A2b | 상품 사용 안 함 전환과 같은 상품이 든 주문 확정이 동시에 오면 정확히 한쪽만 200이고 다른 쪽은 409이며 사용 안 함인데 예약이 남은 상품은 생기지 않는다 | 200 1건, 409 1건, 사용 안 함이면서 예약 남음 0건 | 200 1건, 409 1건, 사용 안 함이면서 예약 남음 0건 | `docker compose exec -T backend pytest tests/test_products.py::test_deactivate_and_confirm_racing_leave_exactly_one_winner_without_a_deadlock` | [test_products.py](backend/tests/test_products.py) |
| A2b | 커밋 전의 입고(FK 삽입)가 있는 상품의 삭제는 삽입이 끝나길 기다린 뒤 이력을 다시 보고 409 PRODUCT_HAS_HISTORY로 거절한다(500이 아니다) | 409 PRODUCT_HAS_HISTORY, 상품 남음 | 409 PRODUCT_HAS_HISTORY, 상품 남음 | `docker compose exec -T backend pytest tests/test_products.py::test_delete_waits_for_an_uncommitted_receipt_insert_and_then_refuses_instead_of_failing_on_the_foreign_key` | [test_products.py](backend/tests/test_products.py) |
| A2b | 같은 실재고를 본 재고 조정 둘이 동시에 오면 정확히 하나만 200이고 다른 하나는 409 STOCK_CHANGED다 | 200 409, ADJUST 1행 | 200 409, ADJUST 1행 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_two_adjusts_from_the_same_view_at_once_have_exactly_one_winner` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A3 | 다품목 중 한 품목만 부족해도 주문은 DRAFT, 잔고와 원장은 변하지 않는다 | 409 INSUFFICIENT_STOCK, DRAFT v1, reserved 0/0/0, RESERVE 0행 | 409 INSUFFICIENT_STOCK, DRAFT v1, reserved 0/0/0, RESERVE 0행 | `docker compose exec -T backend pytest tests/test_order_confirm.py::test_only_the_last_of_three_lines_is_short_and_earlier_lines_stay_untouched` | [test_order_confirm.py](backend/tests/test_order_confirm.py) |
| A3 | 출고 중 첫 잔고 변경 직후 예외가 나면 500이고 주문, 잔고, 원장, 키 행은 모두 그대로다 | 500 INTERNAL_ERROR, CONFIRMED v2, 잔고 5/1 6/2 7/3, SHIP 0행, 키 0 | 500 INTERNAL_ERROR, CONFIRMED v2, 잔고 5/1 6/2 7/3, SHIP 0행, 키 0 | `docker compose exec -T backend pytest tests/test_order_ship.py::test_failure_in_the_middle_of_shipping_rolls_back_everything_and_the_key_is_reusable` | [test_order_ship.py](backend/tests/test_order_ship.py) |
| A3 | 사용 안 함 상품이 든 초안의 확정은 409 PRODUCT_INACTIVE와 해당 SKU 목록이고 주문, 잔고, 원장은 변하지 않는다 | 409 PRODUCT_INACTIVE [MUG-350-CR], DRAFT v1 유지, 잔고와 원장 불변 | 409 PRODUCT_INACTIVE [MUG-350-CR], DRAFT v1 유지, 잔고와 원장 불변 | `docker compose exec -T backend pytest tests/test_products.py::test_a_draft_with_an_inactive_product_can_be_saved_but_not_confirmed` | [test_products.py](backend/tests/test_products.py) |
| A3 | 원장 기록 직전의 실패는 입고, 잔고, 키 행을 모두 되돌린다 | 입고 0, 원장 0, 키 0, on_hand 0 | 입고 0, 원장 0, 키 0, on_hand 0 | `docker compose exec -T backend pytest tests/test_receipts.py::test_failure_before_the_ledger_write_rolls_back_receipt_balance_and_key` | [test_receipts.py](backend/tests/test_receipts.py) |
| A4 | 같은 키로 확정 취소를 다시 보내면 같은 200 본문이고 RELEASE 원장은 늘지 않는다 | 200 200, 같은 본문, RELEASE 2행, 키 행 1 | 200 200, 같은 본문, RELEASE 2행, 키 행 1 | `docker compose exec -T backend pytest tests/test_order_cancel.py::test_same_key_replays_the_same_200_and_writes_no_second_release` | [test_order_cancel.py](backend/tests/test_order_cancel.py) |
| A4 | 같은 키로 상품 등록을 다시 보내면 같은 201 본문이고 상품과 잔고 행은 하나뿐이며, 본문이 다르면 409 IDEMPOTENCY_KEY_CONFLICT다 | 201 201 같은 본문, 상품 1, 잔고 1, 다른 본문 409 | 201 201 같은 본문, 상품 1, 잔고 1, 다른 본문 409 | `docker compose exec -T backend pytest tests/test_products.py::test_register_replay_returns_the_stored_201_and_a_different_body_is_a_key_conflict` | [test_products.py](backend/tests/test_products.py) |
| A4 | 같은 키로 재고 조정을 다시 보내면 같은 200 본문이고 ADJUST 원장은 늘지 않는다 | 200 200, 같은 본문, ADJUST 1행, 키 행 1 | 200 200, 같은 본문, ADJUST 1행, 키 행 1 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_the_same_key_and_body_replays_the_same_200_without_a_second_adjustment` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A4 | 같은 키로 동시에 두 번 확정 취소해도 RELEASE 원장은 한 번이고 둘 다 같은 200 본문이다 | 200 200, 같은 본문, RELEASE 2행, 키 행 1 | 200 200, 같은 본문, RELEASE 2행, 키 행 1 | `docker compose exec -T backend pytest tests/test_order_cancel.py::test_the_same_key_sent_twice_at_once_releases_once` | [test_order_cancel.py](backend/tests/test_order_cancel.py) |
| A4 | 같은 키로 동시에 두 번 확정해도 예약은 한 번이고 둘 다 같은 200 본문이다 | 200 200, RESERVE 2행(품목 수), reserved 2/3, version 2 | 200 200, RESERVE 2행(품목 수), reserved 2/3, version 2 | `docker compose exec -T backend pytest tests/test_order_confirm.py::test_concurrent_requests_with_the_same_key_reserve_once_and_both_get_the_same_200` | [test_order_confirm.py](backend/tests/test_order_confirm.py) |
| A4 | 같은 키로 동시에 두 번 출고해도 SHIP 원장은 한 번이고 둘 다 같은 200 본문이다 | 200 200, SHIP 2행(품목 수), 잔고 5/0 5/0, version 3 | 200 200, SHIP 2행(품목 수), 잔고 5/0 5/0, version 3 | `docker compose exec -T backend pytest tests/test_order_ship.py::test_concurrent_requests_with_the_same_key_ship_once_and_both_get_the_same_200` | [test_order_ship.py](backend/tests/test_order_ship.py) |
| A4 | 같은 키로 동시에 두 번 일괄 출고해도 SHIP 원장은 한 번이고 둘 다 같은 200 본문이다 | 200 200, SHIP 행 품목 수만큼 한 번, version 3 | 200 200, SHIP 행 품목 수만큼 한 번, version 3 | `docker compose exec -T backend pytest tests/test_order_ship_batch_concurrency.py::test_concurrent_batches_with_the_same_key_ship_once_and_both_get_the_same_200` | [test_order_ship_batch_concurrency.py](backend/tests/test_order_ship_batch_concurrency.py) |
| A4 | 같은 키 동시 두 요청은 부수 효과 1회, 둘 다 같은 201 본문이다 | 201 201, 입고 1, 원장 1, on_hand 9 | 201 201, 입고 1, 원장 1, on_hand 9 | `docker compose exec -T backend pytest tests/test_receipts.py::test_concurrent_requests_with_the_same_key_apply_once_and_both_get_the_stored_201` | [test_receipts.py](backend/tests/test_receipts.py) |
| A5 | CSRF 토큰 없는 로그인 요청은 인증 전에 거부된다 | 403 CSRF_FAILED | 403 CSRF_FAILED | `docker compose exec -T backend pytest tests/test_auth.py::test_login_rejects_missing_csrf_before_authentication` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 세션 없는 조회는 CSRF 실패와 다른 코드로 거부된다 | 403 AUTH_REQUIRED | 403 AUTH_REQUIRED | `docker compose exec -T backend pytest tests/test_auth.py::test_missing_session_has_sanitized_problem_and_unique_request_id` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 가상 계정마다 로그인과 세션 응답에 자기 활성 소속 조직만 나온다 | 소속 밖 조직 0건 | 소속 밖 조직 0건 | `docker compose exec -T backend pytest tests/test_auth.py::test_login_and_session_show_only_active_memberships` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 소속을 비활성화하면 이미 로그인한 세션에서도 그 조직이 바로 사라진다 | 조직 2개 → 1개 | 조직 2개 → 1개 | `docker compose exec -T backend pytest tests/test_auth.py::test_revoked_membership_disappears_during_an_existing_session` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 로그인하면 세션과 CSRF 토큰이 바뀌고, 로그아웃한 세션은 다시 쓸 수 없다 | 세션 교체 · CSRF 토큰 교체 · 로그아웃 204 · 이후 조회 403 AUTH_REQUIRED | 세션 교체 · CSRF 토큰 교체 · 로그아웃 204 · 이후 조회 403 AUTH_REQUIRED | `docker compose exec -T backend pytest tests/test_auth.py::test_login_rotates_session_and_csrf_and_logout_rejects_stale_token` | [test_auth.py](backend/tests/test_auth.py) |
| A5 | 다른 조직 계정의 확정 취소는 두 조직 경로 모두 정보 없는 404이고 두 조직의 변화는 0이다 | 404 NOT_FOUND x2, 주문 CONFIRMED 유지, RELEASE 0행 | 404 NOT_FOUND x2, 주문 CONFIRMED 유지, RELEASE 0행 | `docker compose exec -T backend pytest tests/test_order_cancel.py::test_other_organizations_cannot_cancel_or_see_an_order` | [test_order_cancel.py](backend/tests/test_order_cancel.py) |
| A5 | 다른 조직 계정의 초안 삭제는 두 조직 경로 모두 정보 없는 404이고 두 조직의 주문은 그대로다 | 404 NOT_FOUND x2, 주문 2행 유지 | 404 NOT_FOUND x2, 주문 2행 유지 | `docker compose exec -T backend pytest tests/test_order_delete.py::test_other_organizations_cannot_delete_or_see_a_draft` | [test_order_delete.py](backend/tests/test_order_delete.py) |
| A5 | 다른 조직의 주문 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_order_read_api.py::test_other_organization_is_empty_not_found` | [test_order_read_api.py](backend/tests/test_order_read_api.py) |
| A5 | 다른 조직 계정의 주문 조회, 수정, 확정, 출고, 이력 조회 5개 경로는 모두 정보 없는 404이고 두 조직의 변화는 0이다 | 404 NOT_FOUND x5 (조직 경로 2곳씩), 주문 CONFIRMED 유지, SHIP 0행 | 404 NOT_FOUND x5 (조직 경로 2곳씩), 주문 CONFIRMED 유지, SHIP 0행 | `docker compose exec -T backend pytest tests/test_order_ship.py::test_other_organizations_see_no_trace_of_an_order_in_five_paths` | [test_order_ship.py](backend/tests/test_order_ship.py) |
| A5 | 다른 조직 계정의 상품 조회, 등록, 수정, 삭제는 두 조직 경로 모두 정보 없는 404이고 두 조직의 데이터는 그대로다 | 404 NOT_FOUND x6, 데이터 불변 | 404 NOT_FOUND x6, 데이터 불변 | `docker compose exec -T backend pytest tests/test_products.py::test_other_organizations_admin_gets_information_free_404_everywhere` | [test_products.py](backend/tests/test_products.py) |
| A5 | 다른 조직의 products/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 stock-balances/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 stock-movements/ 조회는 정보 없는 404다 | 404 NOT_FOUND | 404 NOT_FOUND | `docker compose exec -T backend pytest tests/test_read_api.py::test_non_member_gets_empty_not_found_without_organization_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 상품 목록과 건수에 다른 조직 상품이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_products_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 재고 잔고 목록과 건수에 다른 조직 행이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_balances_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 다른 조직의 product_id, receipt_id 필터는 정보 없는 404다 | 404 NOT_FOUND x4 | 404 NOT_FOUND x4 | `docker compose exec -T backend pytest tests/test_read_api.py::test_movements_unknown_or_foreign_ids_are_not_found_without_details` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | 원장 목록과 건수에 다른 조직 행이 섞이지 않는다 | 다른 조직 행 0건 | 다른 조직 행 0건 | `docker compose exec -T backend pytest tests/test_read_api.py::test_movements_do_not_mix_organizations` | [test_read_api.py](backend/tests/test_read_api.py) |
| A5 | reset_demo는 데모 조직만 바꾸고 다른 조직의 상품, 주문, 입고, 원장, 잔고, 멱등 키, 사용자, 세션은 그대로 둔다 | 다른 조직 행 변화 0, 비밀번호와 세션 유지 | 다른 조직 행 변화 0, 비밀번호와 세션 유지 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_non_demo_organization_and_users_are_untouched` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| A5 | 다른 조직 상품의 재고 조정은 정보 없는 404이고 두 조직의 원장과 잔고는 바뀌지 않는다 | 404 NOT_FOUND, 변화 0 | 404 NOT_FOUND, 변화 0 | `docker compose exec -T backend pytest tests/test_stock_adjust.py::test_other_organizations_product_is_not_found_without_details_and_nothing_changes` | [test_stock_adjust.py](backend/tests/test_stock_adjust.py) |
| A8 | 주문 수정에서 빈 품목, 21개, 중복 SKU, 수량 0·소수·상한 초과는 400이고 DRAFT 주문, 품목, 잔고, 키는 그대로다 | 400 INVALID_INPUT x6, 변화 0, 같은 버전 1로 경계 수량 1과 1,000,000 수정은 200 v2 | 400 INVALID_INPUT x6, 변화 0, 같은 버전 1로 경계 수량 1과 1,000,000 수정은 200 v2 | `docker compose exec -T backend pytest tests/test_boundary_inputs.py::test_invalid_update_lines_are_400_and_leave_the_draft_balances_and_keys_untouched` | [test_boundary_inputs.py](backend/tests/test_boundary_inputs.py) |
| A8 | 같은 updated_at 주문 5건이 쪽 경계에 걸쳐도 cursor로 이어 붙인 순서가 전체 순서와 같고 빠지거나 겹치는 행이 없다 | 3+3+1행, 전체 순서와 같음(updated_at 내림차순, 같으면 id 내림차순), 중복 0, 되돌아가면 같은 쪽, page는 400 | 3+3+1행, 전체 순서와 같음(updated_at 내림차순, 같으면 id 내림차순), 중복 0, 되돌아가면 같은 쪽, page는 400 | `docker compose exec -T backend pytest tests/test_boundary_inputs.py::test_pages_keep_the_order_when_updated_at_ties_straddle_the_page_boundary` | [test_boundary_inputs.py](backend/tests/test_boundary_inputs.py) |
| A9 | 같은 SKU를 담은 주문 10건을 동시에 확정하면 재고 10개만큼만 200이고 나머지는 409 INSUFFICIENT_STOCK이다 | 200 10건, 409 0건, reserved 10, RESERVE 10행 | 200 10건, 409 0건, reserved 10, RESERVE 10행 | `docker compose exec -T backend pytest tests/test_confirm_contention.py::test_ten_concurrent_confirms_on_one_sku_succeed_exactly_as_stock_allows` | [test_confirm_contention.py](backend/tests/test_confirm_contention.py) |
| A9 | 같은 SKU를 담은 주문 10건을 동시에 확정하면 재고 5개만큼만 200이고 나머지는 409 INSUFFICIENT_STOCK이다 | 200 5건, 409 5건, reserved 5, RESERVE 5행 | 200 5건, 409 5건, reserved 5, RESERVE 5행 | `docker compose exec -T backend pytest tests/test_confirm_contention.py::test_ten_concurrent_confirms_on_one_sku_succeed_exactly_as_stock_allows` | [test_confirm_contention.py](backend/tests/test_confirm_contention.py) |
| A10 | 확정 주문 3건을 한 요청으로 출고하면 세 주문이 모두 SHIPPED이고 품목별 잔고가 합계만큼 줄고 SHIP 이력이 품목마다 남는다 | 200, 3건 SHIPPED v3, SHIP 7행, 잔고 TWL 5/0 MUG 5/0 PLW 5/0 | 200, 3건 SHIPPED v3, SHIP 7행, 잔고 TWL 5/0 MUG 5/0 PLW 5/0 | `docker compose exec -T backend pytest tests/test_order_ship_batch.py::test_three_orders_ship_together_with_summed_stock_and_one_timestamp` | [test_order_ship_batch.py](backend/tests/test_order_ship_batch.py) |
| A10 | 한 건이 이미 출고됐거나 버전이 다르면 409 ORDER_STATE_CONFLICT와 conflicts 2건이고 세 주문과 잔고와 이력은 변하지 않는다 | 409 ORDER_STATE_CONFLICT, conflicts 2건, 주문 잔고 이력 변화 0 | 409 ORDER_STATE_CONFLICT, conflicts 2건, 주문 잔고 이력 변화 0 | `docker compose exec -T backend pytest tests/test_order_ship_batch.py::test_one_shipped_and_one_stale_order_make_the_whole_batch_409_and_change_nothing` | [test_order_ship_batch.py](backend/tests/test_order_ship_batch.py) |
| A10 | 같은 키 재시도는 같은 200 본문이고 SHIP 행은 늘지 않는다 | 200 200, 같은 본문, SHIP 7행 유지 | 200 200, 같은 본문, SHIP 7행 유지 | `docker compose exec -T backend pytest tests/test_order_ship_batch.py::test_same_key_and_body_replays_the_same_200_without_new_ship_rows` | [test_order_ship_batch.py](backend/tests/test_order_ship_batch.py) |
| A10 | 21건과 중복 id는 400, SALES는 403, 다른 조직 주문이 섞이면 404 | 21건 400 INVALID_INPUT, 중복 id 400 INVALID_INPUT, SALES 403 ROLE_REQUIRED, 다른 조직 주문 404 NOT_FOUND, 변화 0 | 21건 400 INVALID_INPUT, 중복 id 400 INVALID_INPUT, SALES 403 ROLE_REQUIRED, 다른 조직 주문 404 NOT_FOUND, 변화 0 | `docker compose exec -T backend pytest tests/test_order_ship_batch.py::test_limits_permissions_and_other_organization_orders` | [test_order_ship_batch.py](backend/tests/test_order_ship_batch.py) |
| A10 | 일괄 출고가 겹치는 상품의 단건 확정과 동시에 와도 교착 없이 모두 200이다 | 200 200 x10, 교착 0, SHIP 20행 | 200 200 x10, 교착 0, SHIP 20행 | `docker compose exec -T backend pytest tests/test_order_ship_batch_concurrency.py::test_batch_ship_and_single_confirm_sharing_products_never_deadlock` | [test_order_ship_batch_concurrency.py](backend/tests/test_order_ship_batch_concurrency.py) |
| A10b | 일괄 출고, 단건 출고, 단건 확정이 같은 상품으로 동시에 와도 교착 없이 모두 200이고 출고 건 번호가 연속이다 | 200 x30, 교착 0, 출고 건 30개 번호 연속 | 200 x30, 교착 0, 출고 건 30개 번호 연속 | `docker compose exec -T backend pytest tests/test_order_ship_batch_concurrency.py::test_batch_single_ship_and_confirm_overlapping_never_deadlock_and_numbers_stay_consecutive` | [test_order_ship_batch_concurrency.py](backend/tests/test_order_ship_batch_concurrency.py) |
| A14 | 거래처 등록은 앞뒤 공백을 자른 이름으로 저장하고 목록에 바로 나온다 | 201 새봄 거래처, 사용, 목록 1행 | 201 새봄 거래처, 사용, 목록 1행 | `docker compose exec -T backend pytest tests/test_customers.py::test_register_creates_the_customer_and_it_shows_in_the_list` | [test_customers.py](backend/tests/test_customers.py) |
| A14 | 같은 이름(앞뒤 공백만 달라도)의 거래처 등록은 409 CUSTOMER_NAME_ALREADY_EXISTS이고 행이 늘지 않는다 | 409 CUSTOMER_NAME_ALREADY_EXISTS, 행 수 불변 | 409 CUSTOMER_NAME_ALREADY_EXISTS, 행 수 불변 | `docker compose exec -T backend pytest tests/test_customers.py::test_same_name_is_a_stored_conflict_even_when_only_edge_spaces_differ` | [test_customers.py](backend/tests/test_customers.py) |
| A14 | 대소문자만 다른 이름은 다른 거래처로 저장된다(대소문자 구별, 2026-12-11 사용자 결정) | 201, 2행 | 201, 2행 | `docker compose exec -T backend pytest tests/test_customers.py::test_names_that_differ_only_in_case_are_different_customers` | [test_customers.py](backend/tests/test_customers.py) |
| A14 | 같은 키로 거래처 등록을 다시 보내면 같은 201 본문이고 행은 하나뿐이며, 본문이 다르면 409 IDEMPOTENCY_KEY_CONFLICT다 | 201 201 같은 본문, 거래처 1, 다른 본문 409 | 201 201 같은 본문, 거래처 1, 다른 본문 409 | `docker compose exec -T backend pytest tests/test_customers.py::test_same_key_replays_the_stored_201_and_a_different_body_is_a_key_conflict` | [test_customers.py](backend/tests/test_customers.py) |
| A14 | 다른 조직의 거래처 목록, 등록, 수정은 모두 정보 없는 404이고 자기 조직 경로로 남의 거래처 id를 보내도 404다 | 404 404 404 404, 자기 조직 목록 2행, 행 불변 | 404 404 404 404, 자기 조직 목록 2행, 행 불변 | `docker compose exec -T backend pytest tests/test_customers.py::test_other_organizations_members_get_information_free_404_and_see_only_their_own_customers` | [test_customers.py](backend/tests/test_customers.py) |
| A14 | 거래처를 붙여 만든 초안은 응답, 상세, 목록 행에 같은 거래처(id, 이름, 사용 여부)를 담는다 | 201 해든유통(가상), 상세 같음, 목록 같음 | 201 해든유통(가상), 상세 같음, 목록 같음 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_create_with_a_customer_returns_it_in_the_detail_and_the_list` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | 거래처 없이도 초안이 저장되고 확정된다(거래처는 선택 항목이다) | 201 거래처 없음, 확정 200 거래처 없음 | 201 거래처 없음, 확정 200 거래처 없음 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_create_without_a_customer_is_allowed_and_confirms_with_no_customer` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | 다른 조직의 거래처를 붙인 주문은 정보 없는 404이고 주문, 품목, 멱등 키가 남지 않는다 | 404 NOT_FOUND, 행 불변 | 404 NOT_FOUND, 행 불변 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_another_organizations_customer_is_a_404_and_nothing_is_stored` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | 사용 안 함 거래처를 새로 고르면 400이고 /customer_id에 연결되며 주문이 남지 않는다 | 400 INVALID_INPUT /customer_id, 주문 불변 | 400 INVALID_INPUT /customer_id, 주문 불변 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_an_inactive_customer_cannot_be_chosen_for_a_new_draft` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | 주문에 이미 붙은 거래처가 사용 안 함이 돼도 이름이 그대로 보이고 같은 거래처로 다시 저장된다. 다른 곳으로 옮기면 다시 고를 수 없다 | 상세 사용 안 함, 다시 저장 200, 옮기기 200, 되돌리기 400 | 상세 사용 안 함, 다시 저장 200, 옮기기 200, 되돌리기 400 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_a_customer_that_went_inactive_stays_on_the_order_and_can_be_saved_again` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | 주문 목록 검색은 거래처 이름 부분 일치로도 주문을 찾고 거래처 없는 주문은 거래처 검색에 걸리지 않는다 | 해든 1건, 마트 본 1건, (가상) 2건, 없는거래처 0건 | 해든 1건, 마트 본 1건, (가상) 2건, 없는거래처 0건 | `docker compose exec -T backend pytest tests/test_order_customer.py::test_list_search_finds_orders_by_customer_name` | [test_order_customer.py](backend/tests/test_order_customer.py) |
| A14 | reset_demo의 주문 시나리오는 데모 거래처를 일부 주문에 붙이고 거래처 없는 주문도 남기며 잔고 기대값은 그대로다 | 거래처 있는 주문 80건, 없는 주문 21건, 조직 a 거래처 6곳 중 사용 안 함 1곳, 잔고 기대값 그대로 | 거래처 있는 주문 80건, 없는 주문 21건, 조직 a 거래처 6곳 중 사용 안 함 1곳, 잔고 기대값 그대로 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_scenario_orders_carry_demo_customers_and_some_have_none` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| A15 | 임시 비밀번호가 발급된 사용자의 로그인과 세션 조회는 must_change_password true를 알린다 | 일반 사용자 false, 임시 비밀번호 사용자 true(로그인과 세션) | 일반 사용자 false, 임시 비밀번호 사용자 true(로그인과 세션) | `docker compose exec -T backend pytest tests/test_first_password.py::test_session_and_login_report_the_flag` | [test_first_password.py](backend/tests/test_first_password.py) |
| A15 | 임시 비밀번호 사용자는 허용 목록(세션 조회, CSRF, 상태 확인, 비밀번호 변경, 로그아웃) 밖의 API가 모두 403 PASSWORD_CHANGE_REQUIRED다 | 읽기와 쓰기, 다른 조직, 없는 경로 403 PASSWORD_CHANGE_REQUIRED, 허용 목록 200 | 읽기와 쓰기, 다른 조직, 없는 경로 403 PASSWORD_CHANGE_REQUIRED, 허용 목록 200 | `docker compose exec -T backend pytest tests/test_first_password.py::test_flagged_user_is_blocked_everywhere_except_the_allowed_requests` | [test_first_password.py](backend/tests/test_first_password.py) |
| A15 | 비밀번호를 바꾸면 플래그가 꺼지고 같은 세션으로 막혔던 API가 열리며 옛 비밀번호는 쓸 수 없다 | 204, 플래그 꺼짐, 같은 세션 주문 목록 200, 옛 비밀번호 로그인 403, 새 비밀번호 로그인 200 | 204, 플래그 꺼짐, 같은 세션 주문 목록 200, 옛 비밀번호 로그인 403, 새 비밀번호 로그인 200 | `docker compose exec -T backend pytest tests/test_first_password.py::test_change_clears_the_flag_keeps_the_session_and_opens_the_api` | [test_first_password.py](backend/tests/test_first_password.py) |
| A15 | 공개 데모 계정은 비밀번호 변경 API가 403 DEMO_ACCOUNT_PROTECTED이고 비밀번호가 그대로라 공개 로그인이 유지된다 | 403 DEMO_ACCOUNT_PROTECTED, 비밀번호 불변, 같은 비밀번호로 로그인 200 | 403 DEMO_ACCOUNT_PROTECTED, 비밀번호 불변, 같은 비밀번호로 로그인 200 | `docker compose exec -T backend pytest tests/test_first_password.py::test_public_demo_accounts_cannot_change_their_shared_password` | [test_first_password.py](backend/tests/test_first_password.py) |
| A15 | 구성원 추가는 아이디, 이름, 역할, 부서로 사용자와 소속을 만들고 서버가 만든 임시 비밀번호를 응답에 한 번 담으며 비밀번호 변경 대기로 둔다 | 201, 소속 SALES 영업팀, 임시 비밀번호 xxxx-xxxx-xxxx 형식, 해시만 저장, 변경 대기 켜짐, 목록 맨 위 | 201, 소속 SALES 영업팀, 임시 비밀번호 xxxx-xxxx-xxxx 형식, 해시만 저장, 변경 대기 켜짐, 목록 맨 위 | `docker compose exec -T backend pytest tests/test_members.py::test_add_creates_the_user_and_returns_the_temporary_password_once` | [test_members.py](backend/tests/test_members.py) |
| A15 | 같은 요청 키로 구성원 추가를 다시 보내면 사용자는 하나뿐이고 재생 응답은 임시 비밀번호를 다시 내주지 않으며 저장된 응답에도 없다 | 201 201, 사용자 1, 첫 응답에만 비밀번호, 재생과 저장 본문 null, 다른 본문 409 IDEMPOTENCY_KEY_CONFLICT | 201 201, 사용자 1, 첫 응답에만 비밀번호, 재생과 저장 본문 null, 다른 본문 409 IDEMPOTENCY_KEY_CONFLICT | `docker compose exec -T backend pytest tests/test_members.py::test_same_key_replays_without_the_password_and_never_stores_it` | [test_members.py](backend/tests/test_members.py) |
| A15 | 추가된 구성원은 임시 비밀번호로 로그인하면 비밀번호를 바꾸기 전까지 막히고 바꾼 뒤 같은 세션으로 업무 API를 쓴다 | 로그인 200 변경 대기, 주문 목록 403 PASSWORD_CHANGE_REQUIRED, 변경 204, 주문 목록 200 | 로그인 200 변경 대기, 주문 목록 403 PASSWORD_CHANGE_REQUIRED, 변경 204, 주문 목록 200 | `docker compose exec -T backend pytest tests/test_members.py::test_the_new_member_signs_in_with_the_temporary_password_and_must_change_it` | [test_members.py](backend/tests/test_members.py) |
| A15 | 이미 있는 아이디(다른 조직의 사용자나 대소문자만 다른 아이디)의 추가는 409 USERNAME_ALREADY_EXISTS이고 기존 사용자를 이 조직에 붙이지 않는다 | 409 USERNAME_ALREADY_EXISTS, 사용자 수 불변, 이 조직 소속 없음, 재생 같은 409 | 409 USERNAME_ALREADY_EXISTS, 사용자 수 불변, 이 조직 소속 없음, 재생 같은 409 | `docker compose exec -T backend pytest tests/test_members.py::test_existing_username_is_a_stored_409_even_in_another_organization_or_case` | [test_members.py](backend/tests/test_members.py) |
| A15 | 관리자가 아닌 역할(영업 담당, 창고 담당)은 구성원 목록, 추가, 변경, 비밀번호 재설정이 모두 403 ROLE_REQUIRED이고 아무것도 바뀌지 않는다 | 403 403 403 403 ROLE_REQUIRED, 사용자와 소속 수 불변, 대상 역할 불변 | 403 403 403 403 ROLE_REQUIRED, 사용자와 소속 수 불변, 대상 역할 불변 | `docker compose exec -T backend pytest tests/test_members.py::test_only_admins_may_use_the_members_api` | [test_members.py](backend/tests/test_members.py) |
| A15 | 다른 조직의 관리자는 구성원 목록, 추가, 변경, 재설정이 모두 정보 없는 404이고 자기 조직 경로로 남의 구성원 id를 보내도 404다 | 404 404 404 404 404 404, 대상 역할과 상태 불변, 자기 조직 목록 2명 | 404 404 404 404 404 404, 대상 역할과 상태 불변, 자기 조직 목록 2명 | `docker compose exec -T backend pytest tests/test_members.py::test_other_organizations_admin_gets_information_free_404_and_cannot_reach_foreign_members` | [test_members.py](backend/tests/test_members.py) |
| A15 | 역할 변경은 그 사람의 다음 요청부터 바로 반영된다(같은 세션) | 200 SALES, 같은 세션의 입고 등록 403 ROLE_REQUIRED, 주문 목록 200 | 200 SALES, 같은 세션의 입고 등록 403 ROLE_REQUIRED, 주문 목록 200 | `docker compose exec -T backend pytest tests/test_members.py::test_role_change_takes_effect_on_the_very_next_request_of_a_logged_in_session` | [test_members.py](backend/tests/test_members.py) |
| A15 | 비활성은 그 조직의 소속만 끄고 다음 요청부터 403 MEMBERSHIP_INACTIVE이며 세션과 다른 조직의 접근은 그대로다 | 200 비활성, 같은 세션의 그 조직 403 MEMBERSHIP_INACTIVE, 세션 200, 다른 조직 주문 목록 200, 소속 행 유지 | 200 비활성, 같은 세션의 그 조직 403 MEMBERSHIP_INACTIVE, 세션 200, 다른 조직 주문 목록 200, 소속 행 유지 | `docker compose exec -T backend pytest tests/test_members.py::test_deactivation_blocks_only_that_organization_from_the_next_request_and_keeps_the_session` | [test_members.py](backend/tests/test_members.py) |
| A15 | 자기 자신의 관리자 역할 빼기, 비활성, 비밀번호 재설정은 403 CANNOT_CHANGE_SELF이고 값이 그대로 남는다 | 403 403 403 403 CANNOT_CHANGE_SELF, 역할 ADMIN 사용 유지, 비밀번호 불변 | 403 403 403 403 CANNOT_CHANGE_SELF, 역할 ADMIN 사용 유지, 비밀번호 불변 | `docker compose exec -T backend pytest tests/test_members.py::test_self_role_status_and_password_cannot_be_changed` | [test_members.py](backend/tests/test_members.py) |
| A15 | 비밀번호 재설정은 새 임시 비밀번호를 한 번 주고 옛 비밀번호와 열려 있던 세션을 끊으며 다시 비밀번호 변경 대기로 둔다 | 200 새 임시 비밀번호, 옛 비밀번호 로그인 403, 열려 있던 세션 403 AUTH_REQUIRED, 새 비밀번호 로그인 뒤 PASSWORD_CHANGE_REQUIRED | 200 새 임시 비밀번호, 옛 비밀번호 로그인 403, 열려 있던 세션 403 AUTH_REQUIRED, 새 비밀번호 로그인 뒤 PASSWORD_CHANGE_REQUIRED | `docker compose exec -T backend pytest tests/test_members.py::test_reset_makes_a_new_temporary_password_ends_the_sessions_and_requires_a_change` | [test_members.py](backend/tests/test_members.py) |
| A15 | 다른 조직에도 속한 계정의 비밀번호 재설정은 403 MEMBER_SHARED_ACCOUNT이고 비밀번호가 바뀌지 않는다(계정 탈취 방지) | 403 MEMBER_SHARED_ACCOUNT, 비밀번호 불변, 키 저장 안 함, 이 조직에만 속한 사람은 200 | 403 MEMBER_SHARED_ACCOUNT, 비밀번호 불변, 키 저장 안 함, 이 조직에만 속한 사람은 200 | `docker compose exec -T backend pytest tests/test_members.py::test_reset_is_refused_for_an_account_that_also_belongs_to_another_organization` | [test_members.py](backend/tests/test_members.py) |
| A15 | 공개 데모 계정은 데모 관리자도 역할 변경, 비활성, 비밀번호 재설정을 할 수 없다(403 DEMO_ACCOUNT_PROTECTED) | 403 403 403 DEMO_ACCOUNT_PROTECTED, 역할 사용 비밀번호 변경 대기 모두 불변 | 403 403 403 DEMO_ACCOUNT_PROTECTED, 역할 사용 비밀번호 변경 대기 모두 불변 | `docker compose exec -T backend pytest tests/test_members.py::test_public_demo_accounts_cannot_be_changed_or_reset_by_a_demo_admin` | [test_members.py](backend/tests/test_members.py) |
| A15 | 전각 글자로 쓴 아이디(ＡＤＭＩＮ-A)는 NFKC로 맞춘 뒤 중복을 확인해 409 USERNAME_ALREADY_EXISTS다 | 409 USERNAME_ALREADY_EXISTS, 사용자 수 불변 | 409 USERNAME_ALREADY_EXISTS, 사용자 수 불변 | `docker compose exec -T backend pytest tests/test_members.py::test_fullwidth_lookalike_usernames_are_normalized_before_the_uniqueness_check` | [test_members.py](backend/tests/test_members.py) |
| A15 | reset_demo는 데모 계정의 must_change_password를 꺼 두어 공개 데모 로그인이 임시 비밀번호 흐름으로 바뀌지 않는다 | 데모 계정 6개 모두 꺼짐, 열려 있던 세션 삭제, 로그인 200 must_change_password false | 데모 계정 6개 모두 꺼짐, 열려 있던 세션 삭제, 로그인 200 must_change_password false | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_reset_keeps_demo_accounts_free_of_the_password_change_flag` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| A15 | 두 관리자가 서로의 관리자 역할을 동시에 빼면 하나만 성공하고 조직에는 활성 관리자가 한 명 남는다 | 200 1건, 403 1건, 활성 관리자 1명 | 200 1건, 403 1건, 활성 관리자 1명 | `docker compose exec -T backend pytest tests/test_members.py::test_two_admins_removing_each_other_at_once_leave_exactly_one_admin` | [test_members.py](backend/tests/test_members.py) |
| A16 | 입고 본문에 매입 단가가 없으면 상품의 기본 매입가를 쓰고 그 값을 입고 행과 응답에 담는다 | 201 단가 5600 금액 22400, 입고 행 단가 5600 5600 | 201 단가 5600 금액 22400, 입고 행 단가 5600 5600 | `docker compose exec -T backend pytest tests/test_receipts.py::test_a_missing_unit_cost_takes_the_products_default_cost_and_stores_it` | [test_receipts.py](backend/tests/test_receipts.py) |
| A16 | 기본 매입가로 채운 입고의 같은 키 재시도는 기본 매입가가 바뀐 뒤에도 저장된 응답을 재생하고 입고를 더하지 않는다 | 201 단가 5600, 재생 201 단가 5600 5600 둘 다, 입고 1, on_hand 2 | 201 단가 5600, 재생 201 단가 5600 5600 둘 다, 입고 1, on_hand 2 | `docker compose exec -T backend pytest tests/test_receipts.py::test_a_replay_returns_the_stored_cost_even_after_the_default_cost_changed` | [test_receipts.py](backend/tests/test_receipts.py) |
| A16 | 주문 초안은 품목 단가를 저장하고 응답의 품목 금액(수량 x 단가)과 주문 합계는 서버가 계산한다 | 201, 금액 1068000 960000 360000, 합계 2388000, 상세 같음 | 201, 금액 1068000 960000 360000, 합계 2388000, 상세 같음 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_create_stores_unit_prices_and_the_server_works_out_every_amount` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 초안은 단가가 비어도 저장되고(생략과 null이 같다) 금액과 합계는 null이다 | 201 201, 단가 null, 금액 null, 합계 null | 201 201, 단가 null, 금액 null, 합계 null | `docker compose exec -T backend pytest tests/test_unit_price.py::test_a_draft_is_saved_without_prices_and_its_amounts_are_null` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 수정 본문이 단가 키를 보내지 않으면 저장된 단가를 그대로 두고(새 상품은 단가 없음) 명시한 null만 단가를 지운다 | 200 단가 8900 500 없음, null 명시 뒤 없음 500 없음 | 200 단가 8900 500 없음, null 명시 뒤 없음 500 없음 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_a_save_that_leaves_the_unit_price_key_out_keeps_the_saved_price` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 단가가 빈 품목이 있는 초안을 확정하면 409 UNIT_PRICE_REQUIRED이고 빈 품목(품목 id, SKU, 순번)을 알리며 재고, 원장, 주문은 변하지 않고 같은 키 재시도는 같은 409다 | 409 UNIT_PRICE_REQUIRED, 빈 품목 2건(2번 MUG-350-CR, 3번 PLW-5070-BG), 예약 0행, 주문 DRAFT, 재생 같음 | 409 UNIT_PRICE_REQUIRED, 빈 품목 2건(2번 MUG-350-CR, 3번 PLW-5070-BG), 예약 0행, 주문 DRAFT, 재생 같음 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_confirm_with_a_missing_price_is_409_unit_price_required_and_nothing_changes` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 모든 품목에 단가가 있으면 기존 확정대로 예약하고 응답에 서버가 계산한 금액과 합계가 담긴다 | 200 CONFIRMED, 금액 44500 15000, 합계 59500, TWL 예약 5 | 200 CONFIRMED, 금액 44500 15000, 합계 59500, TWL 예약 5 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_a_draft_with_every_price_confirms_and_the_amounts_stay` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 확정된 주문의 단가를 바꾸는 저장은 409 ORDER_STATE_CONFLICT로 거절되고 단가는 그대로다 | 409 ORDER_STATE_CONFLICT(기대 DRAFT, 현재 CONFIRMED), 단가 8900 그대로 | 409 ORDER_STATE_CONFLICT(기대 DRAFT, 현재 CONFIRMED), 단가 8900 그대로 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_a_price_cannot_change_after_the_confirm` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 상품의 기본 매입가는 등록과 수정으로 정하고 지울 수 있으며(SKU가 잠긴 상품도) 키를 보내지 않거나 기본 판매가만 바꾸면 그대로다 | 200 6100, 200 6100(이름만 바꿈), 200 6100(판매가만 바꿈), 200 없음(지움), 목록 없음 | 200 6100, 200 6100(이름만 바꿈), 200 6100(판매가만 바꿈), 200 없음(지움), 목록 없음 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_edit_sets_changes_and_clears_the_default_cost_independently_of_the_default_price` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A16 | 상품의 기본 판매가는 등록과 수정으로 정하고 지울 수 있으며(SKU가 잠긴 상품도) 키를 보내지 않으면 그대로다 | 200 9100, 200 없음(지움), 200 없음(이름만 바꿈), 목록 없음 | 200 9100, 200 없음(지움), 200 없음(이름만 바꿈), 목록 없음 | `docker compose exec -T backend pytest tests/test_unit_price.py::test_edit_sets_changes_and_clears_the_default_price_even_when_the_sku_is_locked` | [test_unit_price.py](backend/tests/test_unit_price.py) |
| A18 | 대시보드 period가 30·90이 아니면 400 INVALID_INPUT | (400, 'INVALID_INPUT') | (400, 'INVALID_INPUT') | `docker compose exec -T backend pytest tests/test_dashboard.py::test_any_other_period_is_400` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | KST 자정 앞(14:59:59Z)과 뒤(15:00:00Z) 출고는 다른 날 구간이다 | (10000, 20000) | (10000, 20000) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_kst_midnight_splits_two_shipments_seconds_apart_into_two_days` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 90일 추세는 13구간이고 첫 구간은 6일이다 | (13, 6) | (13, 6) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_90_days_has_13_buckets_and_the_first_covers_6_days` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 매출은 SHIP 이동 수량 x 저장된 판매 단가의 합이다 | 111500 | 111500 | `docker compose exec -T backend pytest tests/test_dashboard.py::test_revenue_and_purchases_use_the_saved_prices_of_the_ledger` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 단가가 없는 출고·입고는 합계에서 빼고 excluded로 센다 | {'shipped': 2, 'received': 1, 'returned': 0} | {'shipped': 2, 'received': 1, 'returned': 0} | `docker compose exec -T backend pytest tests/test_dashboard.py::test_rows_without_a_saved_price_are_left_out_and_counted` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 직전 기간에 단가 없는 출고가 있으면 매출 비교 퍼센트는 null이고 previous_incomplete가 참이다 | (None, True) | (None, True) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_a_previous_period_with_unpriced_rows_has_no_percent_but_says_why` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | WAREHOUSE 응답에는 금액 키가 없다(서버가 뺀다) | [] | [] | `docker compose exec -T backend pytest tests/test_dashboard.py::test_warehouse_response_has_no_money_key_anywhere` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 다른 조직의 거래는 대시보드 집계에 섞이지 않는다 | (2000, 10000) | (2000, 10000) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_other_organizations_activity_never_mixes_in` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| A18 | 집계 한 영역이 실패해도 나머지는 그대로 오고 실패한 영역만 unavailable로 알린다 | ('DASHBOARD_UNAVAILABLE', True) | ('DASHBOARD_UNAVAILABLE', True) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_one_failing_section_is_reported_and_the_others_stay` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I1 | 원본 주문번호는 앞뒤 공백을 지우고 입력한 표기 그대로 저장되고 생성 응답, 상세, 목록 행이 같은 값을 담는다 | 201, 저장 ord-20261201-0457, 상세 같음, 목록 같음 | 201, 저장 ord-20261201-0457, 상세 같음, 목록 같음 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_create_stores_the_trimmed_value_as_typed_and_returns_it_everywhere` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1b | 같은 원본 주문번호의 두 번째 저장은 기존 주문의 id와 번호를 담은 저장되는 409이고 주문이 늘지 않는다 | 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS, 기존 주문 id·번호, 저장된 409, 주문 1건 | 409 EXTERNAL_ORDER_NO_ALREADY_EXISTS, 기존 주문 id·번호, 저장된 409, 주문 1건 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_same_number_again_is_a_stored_409_with_the_existing_order` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1c | 취소된 주문의 번호는 풀려 새 초안이 쓸 수 있고 취소된 주문에는 번호가 그대로 보이며, 막힌 요청의 같은 키 재시도는 처음 409를 재생한다 | 새 키 201, 취소 주문 번호 유지, 같은 키 409 재생 | 새 키 201, 취소 주문 번호 유지, 같은 키 409 재생 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_a_cancelled_orders_number_is_released_and_still_shown_on_it` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1d | 초안 수정은 원본 주문번호를 정하고, 생략하면 그대로 두고, 표기만 바꿔도 되고, null이나 공백뿐인 값은 지운다 | 정함 200, 생략 200 유지, 표기 변경 200, null 200 지움, 공백뿐 200 지움 | 정함 200, 생략 200 유지, 표기 변경 200, null 200 지움, 공백뿐 200 지움 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_update_sets_changes_keeps_and_clears_the_number` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1e | DB에 길이 CHECK와 (org, lower(external_order_no)) 부분 유일 인덱스(NULL과 취소됨 제외)가 있다 | 유일 인덱스: org_id, lower(external_order_no), NULL 아님, CANCELLED 아님. 길이 CHECK 1~64 | 유일 인덱스: org_id, lower(external_order_no), NULL 아님, CANCELLED 아님. 길이 CHECK 1~64 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_the_unique_index_is_partial_functional_and_by_organization` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1f | 주문 목록 검색 q가 원본 주문번호의 앞부분(대소문자 무시)에 걸리고 다른 조직 주문과 번호 없는 주문은 섞이지 않는다 | ORD-20261201 2건, 전체 번호 1건, 중간 일부 0건, 와일드카드 0건 | ORD-20261201 2건, 전체 번호 1건, 중간 일부 0건, 와일드카드 0건 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_list_search_finds_orders_by_the_start_of_the_original_number` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1g | 원본 주문번호 기능 전에 저장된 생성 키(본문에 필드 없음)는 같은 본문으로 다시 보내면 저장된 응답을 재생하고 주문이 늘지 않는다 | 재생 201 저장된 응답, 주문 0건, 필드를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT | 재생 201 저장된 응답, 주문 0건, 필드를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_a_create_key_stored_before_the_field_existed_still_replays` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1h | 같은 원본 주문번호(대소문자만 다름)를 두 요청이 동시에 생성하면 정확히 하나만 201이고 나머지는 409이며 주문은 1건이다 | 201 1건, 409 1건, 주문 1건 | 201 1건, 409 1건, 주문 1건 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_two_creates_with_the_same_number_at_once_let_exactly_one_through` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I1i | 서로 다른 두 초안을 동시에 같은 원본 주문번호로 수정하면 정확히 하나만 200이고 나머지는 409이며 진 쪽은 바뀌지 않는다 | 200 1건, 409 1건, 번호를 가진 주문 1건, 진 쪽 version 1 | 200 1건, 409 1건, 번호를 가진 주문 1건, 진 쪽 version 1 | `docker compose exec -T backend pytest tests/test_order_external_no.py::test_two_updates_to_the_same_number_at_once_let_exactly_one_through` | [test_order_external_no.py](backend/tests/test_order_external_no.py) |
| I2 | 상품 등록은 안전재고를 생략하면 0(사용 안 함)이고 보내면 그 값이며, 목록과 응답이 같은 값을 담는다 | 201 0, 201 40, 201 0, 목록 {NEW-1: 0, NEW-2: 40, NEW-3: 0} | 201 0, 201 40, 201 0, 목록 {NEW-1: 0, NEW-2: 40, NEW-3: 0} | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_a_new_product_defaults_to_no_alert_and_takes_a_safety_stock` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2b | 상품 수정은 안전재고를 정하고 0으로 끄며, 키를 보내지 않으면 그대로 둔다 | 200 120, 200 120(이름만 바꿈), 200 0(끔) | 200 120, 200 120(이름만 바꿈), 200 0(끔) | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_an_update_sets_and_clears_the_safety_stock_and_leaves_it_when_omitted` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2c | 안전재고 열은 DB 기본값 0이라 이 열을 모르는 이전 코드의 상품 INSERT가 그대로 통한다 | 기본값 0, NOT NULL, 이전 코드 INSERT 뒤 값 0 | 기본값 0, NOT NULL, 이전 코드 INSERT 뒤 값 0 | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_the_column_has_a_db_default_so_old_code_can_still_insert_products` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2d | 안전재고 기능 전에 저장된 상품 수정 키는 같은 본문으로 다시 보내면 저장된 응답을 재생하고 상품은 바뀌지 않으며, 안전재고를 더한 같은 키는 키 충돌이다 | 재생 200 저장된 응답, 상품 그대로, 안전재고를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT | 재생 200 저장된 응답, 상품 그대로, 안전재고를 더한 같은 키는 409 IDEMPOTENCY_KEY_CONFLICT | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_an_update_key_stored_before_the_feature_still_replays` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2e | low_stock=1은 판매 가능이 안전재고보다 작은 사용 중 상품만 담는다(같으면 제외, 안전재고 0 제외, 사용 안 함 제외, 판매 가능 0은 포함) | MUG-350-CR, RUG-120-NV 2건 | MUG-350-CR, RUG-120-NV 2건 | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_the_low_stock_filter_keeps_only_low_active_rows_and_skips_zero_and_inactive` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2f | low_stock=1은 stock_state, 검색과 AND다(부족 + 판매 가능, 부족 + 판매 불가, 부족 + 검색, 충분한 상품 검색) | MUG-350-CR RUG-120-NV, PLW-5070-BG, MUG-350-CR, 0건 | MUG-350-CR RUG-120-NV, PLW-5070-BG, MUG-350-CR, 0건 | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_the_low_stock_filter_is_an_and_with_the_other_filters` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2g | 대시보드 재고 부족 영역은 판매 가능 1 이상이고 안전재고 미만인 상품만 판매 가능이 적은 순으로 보이고, 판매 불가 영역과 겹치지 않는다 | BSK-RTN-M 2/5, MUG-350-CR 45/50, 판매 불가 영역과 겹침 0건 | BSK-RTN-M 2/5, MUG-350-CR 45/50, 판매 불가 영역과 겹침 0건 | `docker compose exec -T backend pytest tests/test_safety_stock.py::test_the_area_lists_low_stock_with_available_at_least_one_and_the_least_available_first` | [test_safety_stock.py](backend/tests/test_safety_stock.py) |
| I2h | reset_demo는 방문자가 바꾼 안전재고를 시드 값으로 되돌린다 | MUG-350-CR 50, TWL-4080-GY 50, MAT-6090-GR(b) 10 | MUG-350-CR 50, TWL-4080-GY 50, MAT-6090-GR(b) 10 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_reset_restores_the_safety_stocks_a_visitor_changed` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| I3 | 전량 출고가 출고 건 한 개와 품목마다 출고 품목 한 행, shipped_quantity, SHIP 원장의 shipment를 한 번에 만든다 | 출고 건 1, 출고 품목 3, shipped_quantity 2/3/1, SHIP 3행 모두 같은 출고 건, 번호 SH-연도-000001 | 출고 건 1, 출고 품목 3, shipped_quantity 2/3/1, SHIP 3행 모두 같은 출고 건, 번호 SH-연도-000001 | `docker compose exec -T backend pytest tests/test_shipments.py::test_single_ship_creates_one_shipment_with_a_row_per_order_line` | [test_shipments.py](backend/tests/test_shipments.py) |
| I3b | 일괄 출고 20건이 출고 건 20개를 연속 번호로 만들고 번호 조회는 한 번이다 | 출고 건 20, 번호 000001~000020 연속, 번호 MAX 조회 1회 | 출고 건 20, 번호 000001~000020 연속, 번호 MAX 조회 1회 | `docker compose exec -T backend pytest tests/test_shipments.py::test_batch_of_twenty_creates_twenty_shipments_with_consecutive_numbers` | [test_shipments.py](backend/tests/test_shipments.py) |
| I3c | 백필이 SHIPPED 주문마다 출고 건 한 개를 조직별, UTC 연도별 번호로 만들고 SHIP 원장과 shipped_quantity를 채운다 | 출고 건 4, 출고 품목 5, shipment가 채워진 SHIP 5행, 불변식 통과 | 출고 건 4, 출고 품목 5, shipment가 채워진 SHIP 5행, 불변식 통과 | `docker compose exec -T backend pytest tests/test_shipment_backfill.py::test_backfill_makes_one_shipment_per_shipped_order_numbered_per_org_and_utc_year` | [test_shipment_backfill.py](backend/tests/test_shipment_backfill.py) |
| I3d | 오염 데이터(SHIP 원장이 없는 SHIPPED 품목)가 있으면 백필이 주문 번호를 담은 예외로 멈추고 아무것도 바꾸지 않는다 | RuntimeError(주문 번호 포함), 출고 건 0, 마이그레이션 0009 미적용 | RuntimeError(주문 번호 포함), 출고 건 0, 마이그레이션 0009 미적용 | `docker compose exec -T backend pytest tests/test_shipment_backfill.py::test_dirty_data_stops_the_backfill_with_the_order_number_and_changes_nothing` | [test_shipment_backfill.py](backend/tests/test_shipment_backfill.py) |
| I4 | 일부 수량 출고가 SHIP 원장, 잔고, shipped_quantity, 출고 건, 주문 상태를 한 트랜잭션에서 맞춘다 | TWL 10개 중 4개 출고: 실재고 -4, 예약 -4, 주문 PARTIALLY_SHIPPED, shipped_at 없음, 장부 일치 | TWL 10개 중 4개 출고: 실재고 -4, 예약 -4, 주문 PARTIALLY_SHIPPED, shipped_at 없음, 장부 일치 | `docker compose exec -T backend pytest tests/test_partial_ship.py::test_partial_ship_writes_ledger_balance_shipment_and_state_in_one_transaction` | [test_partial_ship.py](backend/tests/test_partial_ship.py) |
| I4b | 잔량 취소는 잔량이 있는 품목에만 RELEASE를 쓰고(잔량 0 품목은 행 없음) 주문을 종결한다 | 3품목 중 TWL은 전량 출고: RELEASE 2행(각 4), 예약 0, 주문 CLOSED, 장부 일치 | 3품목 중 TWL은 전량 출고: RELEASE 2행(각 4), 예약 0, 주문 CLOSED, 장부 일치 | `docker compose exec -T backend pytest tests/test_partial_ship.py::test_close_remaining_releases_only_lines_with_remaining_and_closes_the_order` | [test_partial_ship.py](backend/tests/test_partial_ship.py) |
| I4c | 같은 version으로 보낸 부분 출고 두 건은 한쪽만 통과하고 진 쪽은 저장되는 409 ORDER_STATE_CONFLICT다 | 200 1건과 409 1건, SHIP 1행, 출고 건 1개, 주문 PARTIALLY_SHIPPED v3, 장부 일치 | 200 1건과 409 1건, SHIP 1행, 출고 건 1개, 주문 PARTIALLY_SHIPPED v3, 장부 일치 | `docker compose exec -T backend pytest tests/test_partial_ship_concurrency.py::test_two_partial_ships_with_the_same_version_have_exactly_one_winner` | [test_partial_ship_concurrency.py](backend/tests/test_partial_ship_concurrency.py) |
| I4d | 잔량 취소와 남은 수량 출고가 겹치면 한쪽만 이기고 진 쪽은 저장되는 409다 | 200 1건과 409 1건, 잔고 예약 0, 장부 일치 | 200 1건과 409 1건, 잔고 예약 0, 장부 일치 | `docker compose exec -T backend pytest tests/test_partial_ship_concurrency.py::test_close_remaining_and_ship_of_the_rest_have_exactly_one_winner` | [test_partial_ship_concurrency.py](backend/tests/test_partial_ship_concurrency.py) |
| I5 | 반품이 RETURN 원장, 잔고, returned_quantity, 반품 건을 한 트랜잭션에서 맞추고 주문 상태는 그대로 둔다 | TWL 10개 중 4개 반품: 실재고 +4, 예약 0, 주문 SHIPPED v4, 장부 일치 | TWL 10개 중 4개 반품: 실재고 +4, 예약 0, 주문 SHIPPED v4, 장부 일치 | `docker compose exec -T backend pytest tests/test_order_return.py::test_return_writes_ledger_balance_return_lines_and_returned_quantity_in_one_transaction` | [test_order_return.py](backend/tests/test_order_return.py) |
| I5b | 잔량 취소로 종결(CLOSED)한 주문도 이미 출고한 만큼은 반품할 수 있다 | CLOSED 주문에서 출고분 12개 반품: 200, 상태 CLOSED 그대로, 예약 불변, 장부 일치 | CLOSED 주문에서 출고분 12개 반품: 200, 상태 CLOSED 그대로, 예약 불변, 장부 일치 | `docker compose exec -T backend pytest tests/test_order_return.py::test_closed_order_can_return_what_it_shipped` | [test_order_return.py](backend/tests/test_order_return.py) |
| I5c | SHIP 원장에 출고 건이 없는 행이 있으면 CHECK 마이그레이션이 행을 알리며 멈추고, backfill_shipments 뒤에는 통과한다 | 사전 점검 RuntimeError(주문 id, backfill_shipments 안내), 0012 미적용, 백필 뒤 0012 적용 | 사전 점검 RuntimeError(주문 id, backfill_shipments 안내), 0012 미적용, 백필 뒤 0012 적용 | `docker compose exec -T backend pytest tests/test_return_migration.py::test_the_check_refuses_to_start_while_a_ship_row_has_no_shipment_and_lists_the_rows` | [test_return_migration.py](backend/tests/test_return_migration.py) |
| I5d | RETURN 원장 행이 있으면 CHECK 마이그레이션의 되돌리기가 아무것도 바꾸지 않고 멈춘다 | RuntimeError(RETURN), 0012 그대로 적용, 제약과 인덱스 그대로, 반품 기록 그대로 | RuntimeError(RETURN), 0012 그대로 적용, 제약과 인덱스 그대로, 반품 기록 그대로 | `docker compose exec -T backend pytest tests/test_return_migration.py::test_reverse_refuses_while_return_rows_exist_and_changes_nothing` | [test_return_migration.py](backend/tests/test_return_migration.py) |
| I5e | 배포 창에 이전 main 코드가 쓰는 행(출고 건이 있는 SHIP, 예약, 조정, 새 열을 모르는 품목)은 새 CHECK와 제약을 모두 만족한다 | 원장 4행(입고, 예약, 출고, 조정) 수용, returned_quantity 0, return_record_id NULL | 원장 4행(입고, 예약, 출고, 조정) 수용, returned_quantity 0, return_record_id NULL | `docker compose exec -T backend pytest tests/test_return_migration.py::test_rows_the_previous_main_code_writes_satisfy_every_new_check_and_constraint` | [test_return_migration.py](backend/tests/test_return_migration.py) |
| I5f | 반품은 반품 시각에 음수 매출로 차감한다(출고한 날의 숫자는 그대로) | (10000, -4000, 6000) | (10000, -4000, 6000) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_a_return_is_taken_off_the_revenue_at_the_time_of_the_return_not_at_the_shipment` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I5g | 구간 순매출이 음수일 수 있고 기간 합도 음수일 수 있다 | (-3000, -3000) | (-3000, -3000) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_a_bucket_can_be_negative_and_so_can_the_period_total` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I5h | 직전 기간 순매출이 0 이하이면 change_percent는 null이다 | (None, None) | (None, None) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_change_percent_is_none_when_the_previous_net_revenue_is_not_above_zero` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I5i | 상위 5는 상품별 순매출(출고 - 반품)이고 1 이상인 상품만 낸다 | [('MUG-350-CR', 5000), ('TWL-4080-GY', 3000)] | [('MUG-350-CR', 5000), ('TWL-4080-GY', 3000)] | `docker compose exec -T backend pytest tests/test_dashboard.py::test_top_products_rank_by_net_revenue_and_leave_out_products_whose_net_is_not_above_zero` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I5j | 단가 없는 출고분의 반품은 금액에서 빠지고 excluded.returned로 센다 | (2, 4000) | (2, 4000) | `docker compose exec -T backend pytest tests/test_dashboard.py::test_excluded_counts_the_returns_of_shipments_without_a_price_and_they_are_not_taken_off` | [test_dashboard.py](backend/tests/test_dashboard.py) |
| I5k | 같은 품목 전량을 겹쳐 반품하면 한쪽만 통과하고 진 쪽은 저장되는 409 ORDER_STATE_CONFLICT다 | 200 1건과 409 1건, RETURN 1행, 반품 건 1개, returned_quantity 10, 장부 일치 | 200 1건과 409 1건, RETURN 1행, 반품 건 1개, returned_quantity 10, 장부 일치 | `docker compose exec -T backend pytest tests/test_order_return_concurrency.py::test_two_returns_of_the_same_line_with_the_same_version_have_exactly_one_winner` | [test_order_return_concurrency.py](backend/tests/test_order_return_concurrency.py) |
| I5l | 반품과 부분 출고가 겹치면 주문 행 잠금에서 직렬화되어 한쪽만 이기고 진 쪽은 저장되는 409다 | 200 1건과 409 1건, 이어서 한 요청으로 둘 다 반영, 장부 일치 | 200 1건과 409 1건, 이어서 한 요청으로 둘 다 반영, 장부 일치 | `docker compose exec -T backend pytest tests/test_order_return_concurrency.py::test_a_return_and_a_partial_ship_of_the_same_order_have_exactly_one_winner` | [test_order_return_concurrency.py](backend/tests/test_order_return_concurrency.py) |
| I5m | reset_demo가 반품을 서비스로 만든다(종결한 주문의 반품 포함) | 반품 건 3개(조직 a 2, b 1), RETURN 원장 3행, 종결 주문 반품 1, 장부 일치 | 반품 건 3개(조직 a 2, b 1), RETURN 원장 3행, 종결 주문 반품 1, 장부 일치 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_the_scenario_has_returns_made_by_the_service_including_one_on_the_closed_order` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| I6 | 창고 담당이 공급처를 등록하면 목록에 바로 나온다 | 201, 공급처 1곳 | 201, 공급처 1곳 | `docker compose exec -T backend pytest tests/test_purchasing_suppliers.py::test_register_creates_the_supplier_and_it_shows_in_the_list` | [test_purchasing_suppliers.py](backend/tests/test_purchasing_suppliers.py) |
| I6b | 같은 이름의 공급처는 저장되는 409(SUPPLIER_NAME_ALREADY_EXISTS)이고 같은 키로 다시 보내면 같은 응답을 되돌려준다 | 409, 같은 응답 재생, 공급처 1곳 | 409, 같은 응답 재생, 공급처 1곳 | `docker compose exec -T backend pytest tests/test_purchasing_suppliers.py::test_same_name_is_a_stored_conflict_even_when_only_edge_spaces_differ` | [test_purchasing_suppliers.py](backend/tests/test_purchasing_suppliers.py) |
| I6c | 같은 공급처 이름을 동시에 두 번 등록하면 하나만 만들어지고 다른 하나는 409다 | 201 · 409, 공급처 1곳 | 201 · 409, 공급처 1곳 | `docker compose exec -T backend pytest tests/test_purchasing_suppliers.py::test_concurrent_registrations_of_the_same_name_create_exactly_one` | [test_purchasing_suppliers.py](backend/tests/test_purchasing_suppliers.py) |
| I6d | 다른 조직의 공급처 목록과 쓰기는 정보를 주지 않는 404이고 자기 조직 경로로 남의 공급처를 고칠 수도 없다 | 404 · 404 · 404 · 404 | 404 · 404 · 404 · 404 | `docker compose exec -T backend pytest tests/test_purchasing_suppliers.py::test_other_organizations_members_get_information_free_404_and_see_only_their_own_suppliers` | [test_purchasing_suppliers.py](backend/tests/test_purchasing_suppliers.py) |
| I6e | 창고 담당이 발주 초안을 쓰면 PO 번호와 서버 합계가 붙고 품목은 요청 순서대로 저장된다 | 201 DRAFT v1 PO-연도-000001, 품목 2행, 합계 79,500원 | 201 DRAFT v1 PO-연도-000001, 품목 2행, 합계 79,500원 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_create_makes_a_numbered_draft_with_lines_in_request_order_and_server_totals` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6f | 다른 조직의 공급처나 상품으로 발주를 쓰면 정보를 주지 않는 404이고 아무것도 저장되지 않는다 | 404 · 404 · 404, 발주 0행 키 0행 | 404 · 404 · 404, 발주 0행 키 0행 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_a_supplier_of_another_organization_or_an_unknown_one_is_404_and_stores_nothing` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6g | 같은 키와 같은 본문은 저장된 201을 재생하고 발주는 하나뿐이며, 다른 본문은 IDEMPOTENCY_KEY_CONFLICT다 | 201 재생 같은 응답, 409 IDEMPOTENCY_KEY_CONFLICT 둘, 발주 1행 | 201 재생 같은 응답, 409 IDEMPOTENCY_KEY_CONFLICT 둘, 발주 1행 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_create_replays_the_stored_201_for_the_same_key_and_conflicts_on_a_different_body` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6h | 낡은 version이나 초안이 아닌 발주의 수정은 저장되는 409 PO_STATE_CONFLICT이고 현재 상태와 버전을 알려 준다 | 409 DRAFT v1 대 v5, 409 ORDERED v2, 발주 v2 유지 | 409 DRAFT v1 대 v5, 409 ORDERED v2, 발주 v2 유지 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_update_with_a_stale_version_or_a_non_draft_is_a_stored_po_state_conflict` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6i | 발주 확정(submit)은 승인 없이 바로 ORDERED가 되고 확정 시각과 사람을 남기며 재고는 건드리지 않는다 | 200 ORDERED v2, 확정자 이하준, 원장 0행 | 200 ORDERED v2, 확정자 이하준, 원장 0행 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_submit_moves_a_draft_to_ordered_and_records_who_and_when` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6j | 전이 표 밖의 동작(상태 6가지 x 확정·취소·종료)은 모두 저장되는 409 PO_STATE_CONFLICT이고 발주는 바뀌지 않는다 | 허용 3가지 외 15가지 모두 409, 상태와 버전 불변 | 허용 3가지 외 15가지 모두 409, 상태와 버전 불변 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_transition_table_every_forbidden_move_is_a_stored_409_and_changes_nothing` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6k | 잔량 종료는 일부 입고된 발주를 CLOSED로 끝내고 입고 누계를 그대로 남긴다 | 200 CLOSED v3, 입고 누계 3·0, 잔량 7·5 | 200 CLOSED v3, 입고 누계 3·0, 잔량 7·5 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_close_ends_the_remainder_of_a_partially_received_po_and_keeps_received_quantities` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6l | 같은 발주를 동시에 두 번 확정하면 하나만 200이고 다른 하나는 409 PO_STATE_CONFLICT다 | 200 · 409, ORDERED v2 | 200 · 409, ORDERED v2 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_two_submits_at_once_have_exactly_one_winner` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6m | 영업 담당(SALES)은 발주를 읽을 수만 있고 작성·수정·삭제·확정·취소·종료는 모두 403 ROLE_REQUIRED이며 아무것도 바뀌지 않는다 | 읽기 200 · 200, 쓰기 6가지 모두 403 | 읽기 200 · 200, 쓰기 6가지 모두 403 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_admin_may_write_and_sales_may_read_but_not_write` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6n | 다른 조직의 발주는 목록, 상세, 모든 쓰기에서 정보를 주지 않는 404이고 자기 조직 경로로도 남의 발주를 바꿀 수 없다 | 목록 자기 것만, 시도 8가지 모두 404, 발주 불변 | 목록 자기 것만, 시도 8가지 모두 404, 발주 불변 | `docker compose exec -T backend pytest tests/test_purchasing_orders.py::test_other_organizations_members_get_information_free_404_and_see_only_their_own_pos` | [test_purchasing_orders.py](backend/tests/test_purchasing_orders.py) |
| I6o | reset_demo가 공급처와 발주(초안, 발주됨, 취소됨, 일부 입고)를 서비스로 만들고 번호와 시각 순서가 맞다 | 공급처 8곳, 발주 8건(발주됨 2, 일부 입고 1, 승인 대기 2, 취소됨 1, 초안 2), 잔고는 고정 시나리오와 같음 | 공급처 8곳, 발주 8건(발주됨 2, 일부 입고 1, 승인 대기 2, 취소됨 1, 초안 2), 잔고는 고정 시나리오와 같음 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_scenario_has_suppliers_and_purchase_orders_made_by_the_real_services` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| I7 | 발주 품목에 연결해 잔량 이하로 입고하면 201이고 발주는 일부 입고가 되며 입고 누계와 잔량, 재고, 원장이 같이 바뀐다 | 201 PARTIALLY_RECEIVED v3, 입고 누계 4 잔량 6, 재고 +4, 원장 1행 | 201 PARTIALLY_RECEIVED v3, 입고 누계 4 잔량 6, 재고 +4, 원장 1행 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_a_linked_receipt_within_the_remainder_makes_the_po_partially_received_and_defaults_the_cost_to_the_po_line` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7b | 모든 품목을 다 입고하면 발주는 입고 완료가 되고 그 뒤 입고는 저장되는 409 PO_STATE_CONFLICT다 | 201 · 201 RECEIVED v4, 이어서 409 PO_STATE_CONFLICT, 입고 2건 | 201 · 201 RECEIVED v4, 이어서 409 PO_STATE_CONFLICT, 입고 2건 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_receiving_every_remainder_makes_the_po_received_and_it_takes_no_more` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7c | 발주 잔량보다 많이 입고하면 저장되는 409 PO_RECEIPT_EXCEEDS_REMAINING이고 잔량을 알려 주며 재고와 발주는 바뀌지 않는다 | 409 remaining 6, 같은 키 재생 같은 응답, 입고 1건, 재고 불변, 발주 입고 누계 4 | 409 remaining 6, 같은 키 재생 같은 응답, 입고 1건, 재고 불변, 발주 입고 누계 4 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_more_than_the_remainder_is_a_stored_409_with_the_remaining_quantity_and_changes_nothing` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7d | 없는 발주 품목, 다른 조직의 발주 품목, 다른 상품의 품목, 형식이 틀린 ID는 저장 없이 404 또는 400이다 | 404 · 404 · 400 · 400 · 400, 입고 0건 키 불변, 발주 ORDERED v2 | 404 · 404 · 400 · 400 · 400, 입고 0건 키 불변, 발주 ORDERED v2 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_unknown_foreign_or_mismatched_po_lines_never_store_anything` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7e | 같은 키로 연결 입고를 다시 보내면 저장된 201을 재생하고 한 번만 입고되며, 다른 발주 품목이면 IDEMPOTENCY_KEY_CONFLICT다 | 201 재생 같은 응답, 입고 1건 누계 4, 409 IDEMPOTENCY_KEY_CONFLICT | 201 재생 같은 응답, 입고 1건 누계 4, 409 IDEMPOTENCY_KEY_CONFLICT | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_the_same_key_replays_the_stored_201_and_receives_once` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7f | 발주 연결 전에 저장된 키의 본문(발주 품목 칸 없음)은 같은 해시로 계속 재생되고, 같은 키에 연결 본문을 보내면 키 충돌이다 | 해시 같음, 201 재생 같은 응답, 연결 본문은 409 IDEMPOTENCY_KEY_CONFLICT | 해시 같음, 201 재생 같은 응답, 연결 본문은 409 IDEMPOTENCY_KEY_CONFLICT | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_a_key_stored_before_po_links_existed_still_replays_and_a_linked_body_under_it_conflicts` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7g | 같은 발주 품목에 두 입고가 동시에 와 잔량에 둘 다 들어가지 않으면 하나만 201이고 다른 하나는 갱신된 잔량으로 409다 | 201 · 409 remaining 4, 입고 누계 6, 입고 1건 | 201 · 409 remaining 4, 입고 누계 6, 입고 1건 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_two_receipts_at_once_that_do_not_both_fit_have_exactly_one_winner` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7h | 발주 취소와 입고가 동시에 오면 발주 행 잠금이 직렬화해 하나만 성공하고 취소된 발주에는 입고가 남지 않는다 | 4라운드 모두 하나만 성공, 취소된 발주의 입고 0건 | 4라운드 모두 하나만 성공, 취소된 발주의 입고 0건 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_a_cancel_and_a_receipt_at_once_never_both_win` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7i | 발주 품목의 입고 누계는 연결된 입고 수량의 합이자 원장 입고 합과 같고, 연결하지 않은 입고는 대사에 들어가지 않는다 | 품목 3개 모두 누계 = 입고 합 = 원장 합, 발주 상태가 합과 맞음 | 품목 3개 모두 누계 = 입고 합 = 원장 합, 발주 상태가 합과 맞음 | `docker compose exec -T backend pytest tests/test_purchasing_receipt.py::test_received_quantities_equal_the_linked_receipts_and_the_ledger_and_the_status_matches` | [test_purchasing_receipt.py](backend/tests/test_purchasing_receipt.py) |
| I7j | reset_demo가 부분 입고된 발주(PLW 전부, TWL 100개 중 40개)를 연결 입고로 만들고 입고 누계, 상태, 원장이 맞는다 | 일부 입고 v4, PLW 50/50, TWL 40/100, 연결된 입고 2건 | 일부 입고 v4, PLW 50/50, TWL 40/100, 연결된 입고 2건 | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_scenario_has_a_partially_received_purchase_order_made_by_linked_receipts` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| I8 | 발주 합계가 승인 기준을 초과하면 승인 대기가 되고 기준과 같거나 낮거나 기준이 없으면 바로 확정된다 | 초과 승인 대기, 같음 · 미만 · 기준 없음 확정 | 초과 승인 대기, 같음 · 미만 · 기준 없음 확정 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_the_boundary_summary_is_recorded` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8b | 승인 기준을 바꿔도 이미 낸 승인 요청과 확정된 발주는 소급해서 바뀌지 않는다 | 대기 유지 후 승인, 새 요청 확정, 확정 불변 | 대기 유지 후 승인, 새 요청 확정, 확정 불변 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_changing_the_threshold_later_never_changes_a_request_already_made` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8c | 관리자의 승인은 승인 대기 발주를 바로 발주됨(ORDERED)으로 바꾸고 승인자와 시각을 이력에 남긴다 | 200 ORDERED v3, 승인자 김서연, 이력 작성 · 승인 요청 · 승인 | 200 ORDERED v3, 승인자 김서연, 이력 작성 · 승인 요청 · 승인 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_admin_approval_confirms_the_po_and_records_who_and_when` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8d | 관리자가 자기가 요청한 발주를 승인하면 막지 않고 응답과 이력에 본인 승인(self_approved)이 서버 값으로 붙는다 | 200 ORDERED, self_approved true | 200 ORDERED, self_approved true | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_an_admin_may_approve_their_own_request_and_it_is_marked_as_self_approval` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8e | 승인과 반려는 관리자만 하고 창고 담당·영업 담당은 403 ROLE_REQUIRED이며 아무것도 바뀌지 않는다 | 5가지 모두 403, 상태와 버전 불변 | 5가지 모두 403, 상태와 버전 불변 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_only_admin_may_approve_or_reject_and_a_refusal_changes_nothing` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8f | 반려는 사유가 필수이고(비면 400) 반려하면 REJECTED로 끝나 사유와 반려자가 응답과 이력에 남는다 | 빈 사유 400, 200 REJECTED v3, 이력 마지막 반려 | 빈 사유 400, 200 REJECTED v3, 이력 마지막 반려 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_rejection_requires_a_reason_and_ends_the_po` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8g | 승인 대기 발주는 품목·단가 수정, 삭제, 재요청, 취소, 잔량 종료가 모두 저장되는 409이고 발주는 바뀌지 않는다 | 5가지 모두 409, 상태와 품목 불변 | 5가지 모두 409, 상태와 품목 불변 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_a_pending_po_cannot_be_edited_deleted_cancelled_closed_or_resubmitted` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8h | 승인 대기와 반려된 발주에는 연결 입고를 받지 않는다(저장되는 409 PO_STATE_CONFLICT) | 승인 대기 409, 반려 409, 입고 0건 | 승인 대기 409, 반려 409, 입고 0건 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_a_pending_or_rejected_po_does_not_take_linked_receipts` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8i | 작성자의 철회는 승인 대기 발주를 초안으로 되돌리고 요청 열을 비우며 다시 고쳐 요청할 수 있다 | 200 DRAFT v3, 요청 열 비움, 수정 200 | 200 DRAFT v3, 요청 열 비움, 수정 200 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_withdraw_returns_a_pending_po_to_an_editable_draft` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8j | 승인·반려·철회는 같은 키로 다시 보내면 저장된 응답을 그대로 돌려주고 한 번만 처리한다 | 200 · 200 · 200 재생, 발주 상태 불변 | 200 · 200 · 200 재생, 발주 상태 불변 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_approve_reject_withdraw_replay_the_stored_answer_for_the_same_key` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8k | 승인과 철회가 동시에 오면 한쪽만 성공하고 진 쪽은 저장되는 409 PO_STATE_CONFLICT다 | 200 · 409, 발주 v3 | 200 · 409, 발주 v3 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_approve_and_withdraw_at_once_have_exactly_one_winner` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8l | 다른 조직의 발주는 승인·반려·철회가 모두 정보를 주지 않는 404이고 아무것도 바뀌지 않는다 | 4가지 모두 404, 상태 불변 | 4가지 모두 404, 상태 불변 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_other_organizations_pos_are_information_free_404_for_approve_reject_withdraw` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8m | 승인 기준은 관리자·창고 담당이 읽고 바꾸는 것은 관리자만이며 영업 담당은 읽기도 403이다 | 관리자·창고 읽기 200, 창고·영업 쓰기와 영업 읽기 403 | 관리자·창고 읽기 200, 창고·영업 쓰기와 영업 읽기 403 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_the_threshold_is_readable_by_admin_and_warehouse_and_writable_by_admin_only` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8n | 대시보드의 승인 대기 발주 영역은 관리자 응답에만 있고 요청이 오래된 순으로 합계와 요청자를 담는다 | 관리자 2건 요청순, 영업·창고 응답에 영역 없음 | 관리자 2건 요청순, 영업·창고 응답에 영역 없음 | `docker compose exec -T backend pytest tests/test_purchasing_approval.py::test_the_dashboard_lists_pending_requests_oldest_first_for_admin_only` | [test_purchasing_approval.py](backend/tests/test_purchasing_approval.py) |
| I8o | reset_demo가 방문자가 바꾼 승인 기준을 5,000,000원으로 되돌리고 기준을 넘는 승인 대기 발주를 조직마다 한 건씩 서비스로 만든다 | 기준 5,000,000원 · 5,000,000원, 승인 대기 2건(합계가 기준 초과) | 기준 5,000,000원 · 5,000,000원, 승인 대기 2건(합계가 기준 초과) | `docker compose exec -T backend pytest tests/test_reset_demo.py::test_scenario_has_pending_approval_requests_over_the_restored_threshold_and_they_wait_for_the_admin` | [test_reset_demo.py](backend/tests/test_reset_demo.py) |
| I9 | 거래처 가져오기 적용은 거래처를 만들고 비운 담당자와 메모는 빈 문자열로 두며 전화번호 모양의 +로 시작하는 메모를 받는다 | 201 3개, 거래처 +3, 메모 +82-10-1234-5678 | 201 3개, 거래처 +3, 메모 +82-10-1234-5678 | `docker compose exec -T backend pytest tests/test_import_customers.py::test_apply_creates_customers_with_empty_strings_for_blank_optionals` | [test_import_customers.py](backend/tests/test_import_customers.py) |
| I9 | 상품 가져오기의 검증(dry_run)은 건수와 오류만 돌려주고 상품, 잔고, 원장, 멱등 키를 하나도 쓰지 않는다 | 200 행 3 · 만들 3 · 오류 0, 쓰기 0건 | 200 행 3 · 만들 3 · 오류 0, 쓰기 0건 | `docker compose exec -T backend pytest tests/test_import_products.py::test_dry_run_reports_counts_and_writes_nothing` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 검증 오류가 많아도 표시는 50개까지이고 전체 오류 개수를 함께 알려 화면이 외 n개를 쓴다 | 200 오류 80 · 표시 50 | 200 오류 80 · 표시 50 | `docker compose exec -T backend pytest tests/test_import_products.py::test_dry_run_shows_at_most_50_errors_and_the_total` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 상품 가져오기 적용은 상품과 0 잔고 행을 만들고 원장은 쓰지 않으며 SKU를 대문자로 정규화한다 | 201 3개, 상품 +3 잔고 +3 원장 +0, NEW-002 정규화 | 201 3개, 상품 +3 잔고 +3 원장 +0, NEW-002 정규화 | `docker compose exec -T backend pytest tests/test_import_products.py::test_apply_creates_products_with_zero_balances_and_no_ledger_rows` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | CP949로 저장한 한국어 엑셀 CSV와 BOM이 있는 UTF-8 CSV가 한글이 깨지지 않고 들어간다 | 201, 이름 한글 상품명 값 | 201, 이름 한글 상품명 값 | `docker compose exec -T backend pytest tests/test_import_products.py::test_apply_reads_csv_saved_by_korean_excel_as_cp949` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 1,000행 가져오기는 행마다 등록 서비스를 불러도 2초 안에 끝나고 1,001행은 거절한다 | 201 1000개, 2초 미만, 1001행 400 | 201 1000개, 2초 미만, 1001행 400 | `docker compose exec -T backend pytest tests/test_import_products.py::test_one_thousand_rows_apply_within_two_seconds_and_one_more_is_rejected` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 머리글이 양식과 다르면 400 INVALID_INPUT(/file)이고 아무것도 쓰지 않는다 | 400 INVALID_INPUT /file, 쓰기 0건 | 400 INVALID_INPUT /file, 쓰기 0건 | `docker compose exec -T backend pytest tests/test_import_products.py::test_header_mismatch_is_a_400_that_names_the_expected_headers` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 2MB를 넘는 파일은 Content-Length 검사와 업로드 처리기 검사 어느 쪽에서든 400 INVALID_INPUT(/file)이다 | 400, 400 | 400, 400 | `docker compose exec -T backend pytest tests/test_import_products.py::test_a_file_over_two_megabytes_is_a_400_and_nginx_sized_bodies_are_not_a_413` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 가져오기 경로에 JSON 본문을 보내면 415이고 문구는 multipart 파일을 받는다고 말한다 | 415 UNSUPPORTED_MEDIA_TYPE, multipart/form-data 안내 | 415 UNSUPPORTED_MEDIA_TYPE, multipart/form-data 안내 | `docker compose exec -T backend pytest tests/test_import_products.py::test_json_body_on_an_import_path_is_a_415_with_the_multipart_message` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 가져오기 두 경로 밖의 쓰기 경로는 파서를 바꾸지 않았다(text/plain은 415와 기존 JSON 안내 문구, multipart 파일은 받지 않아 저장 0건) | 415 UNSUPPORTED_MEDIA_TYPE, JSON 본문 안내, multipart 400, 저장 0건 | 415 UNSUPPORTED_MEDIA_TYPE, JSON 본문 안내, multipart 400, 저장 0건 | `docker compose exec -T backend pytest tests/test_import_products.py::test_other_paths_keep_the_json_only_415_and_never_take_a_multipart_upload` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 같은 키와 같은 파일의 재시도는 저장된 201을 그대로 재생하고(파일 이름이 달라도) 행이 늘지 않는다 | 201, 201, 쓰기 불변 | 201, 201, 쓰기 불변 | `docker compose exec -T backend pytest tests/test_import_products.py::test_same_key_and_same_file_replay_the_stored_result_even_after_the_rows_exist` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 행 오류가 하나라도 있으면 적용은 400이고 상품, 잔고, 멱등 키를 하나도 쓰지 않는다(전부 아니면 전무) | 400 INVALID_INPUT 5행 SKU, 쓰기 0건 | 400 INVALID_INPUT 5행 SKU, 쓰기 0건 | `docker compose exec -T backend pytest tests/test_import_products.py::test_apply_with_any_row_error_applies_nothing_and_stores_no_key` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 적용 도중 서비스가 실패하면 앞서 만든 행까지 모두 되돌아가 0건이고 실패는 키에 저장되지 않는다 | 400, 만든 뒤 중단, 쓰기 0건, 같은 키 재시도 201 | 400, 만든 뒤 중단, 쓰기 0건, 같은 키 재시도 201 | `docker compose exec -T backend pytest tests/test_import_products.py::test_an_error_midway_through_the_apply_rolls_back_every_row` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 검증과 반영 사이에 같은 SKU가 등록되면 가져오기 전체가 저장되는 409 IMPORT_CONFLICT이고 아무것도 반영하지 않으며 같은 키는 같은 409를 재생한다 | 409 IMPORT_CONFLICT, 가져온 행 0개, 재생 409 | 409 IMPORT_CONFLICT, 가져온 행 0개, 재생 409 | `docker compose exec -T backend pytest tests/test_import_products.py::test_a_manual_registration_during_the_import_is_a_stored_import_conflict` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 양식 받기는 머리글만 있는 xlsx이고 같은 머리글로 채운 파일이 그대로 검증을 통과한다 | 200 xlsx, 머리글 SKU·상품명·기본 판매가·기본 매입가·안전재고, 채운 파일 오류 0 | 200 xlsx, 머리글 SKU·상품명·기본 판매가·기본 매입가·안전재고, 채운 파일 오류 0 | `docker compose exec -T backend pytest tests/test_import_products.py::test_template_is_an_xlsx_with_the_fixed_headers_and_downloads_with_a_korean_name` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 수식 칸과 =, +, -, @로 시작하는 문자열 칸은 계산하지 않고 그 행의 오류로 거절한다(앞 공백이 있어도) | 정상 1행만 통과, 오류 행 8개 | 정상 1행만 통과, 오류 행 8개 | `docker compose exec -T backend pytest tests/test_import_products.py::test_formula_cells_and_formula_looking_text_are_row_errors_and_nothing_is_calculated` | [test_import_products.py](backend/tests/test_import_products.py) |
| I9 | 압축하면 작지만 풀면 15MB인 xlsx(압축 폭탄)는 openpyxl에 넘기기 전에 400으로 거절한다 | 400 INVALID_INPUT /file, 상품 0개 | 400 INVALID_INPUT /file, 상품 0개 | `docker compose exec -T backend pytest tests/test_import_security.py::test_a_member_that_unpacks_past_the_per_entry_cap_is_refused_before_openpyxl` | [test_import_security.py](backend/tests/test_import_security.py) |
| I9 | 외부 엔티티(file:///etc/passwd)를 선언한 xlsx는 400으로 거절하고 응답에 파일 내용이 없다 | 400 INVALID_INPUT /file, root: 없음, 상품 0개 | 400 INVALID_INPUT /file, root: 없음, 상품 0개 | `docker compose exec -T backend pytest tests/test_import_security.py::test_an_external_entity_in_a_workbook_part_is_refused_and_its_target_never_leaks` | [test_import_security.py](backend/tests/test_import_security.py) |
| I10 | 주문 내보내기는 주문의 품목마다 한 행이고 상태는 화면의 이름, 출고와 반품은 품목의 수량이며 행 순서는 목록의 주문 순서다 | 주문 5건에서 7행, 열 10개(단가·금액 포함), 일부 출고 주문의 출고 2, 반품 주문의 반품 1 | 주문 5건에서 7행, 열 10개(단가·금액 포함), 일부 출고 주문의 출고 2, 반품 주문의 반품 1 | `docker compose exec -T backend pytest tests/test_export_orders.py::test_one_row_per_order_line_with_status_labels_and_shipped_and_returned_quantities` | [test_export_orders.py](backend/tests/test_export_orders.py) |
| I10 | 주문 내보내기는 목록과 같은 필터 코드(상태 여러 값, 주문 번호·SKU·거래처·원본 주문번호 검색)로 고르므로 파일의 주문이 목록을 쪽마다 넘겨 모은 주문과 같다 | 필터 12개 모두 목록과 같은 주문 순서 | 필터 12개 모두 목록과 같은 주문 순서 | `docker compose exec -T backend pytest tests/test_export_orders.py::test_every_filter_selects_the_orders_the_list_pages_through` | [test_export_orders.py](backend/tests/test_export_orders.py) |
| I10 | 단가·금액 열은 ADMIN과 SALES에게만 있다: WAREHOUSE의 파일은 같은 행에서 열 자체가 없고 단가·금액 값이 파일 어디에도 없다(xlsx) | ADMIN 10열, WAREHOUSE 8열(단가·금액 없음), 값 7777·23331 없음, 행 7개 동일 | ADMIN 10열, WAREHOUSE 8열(단가·금액 없음), 값 7777·23331 없음, 행 7개 동일 | `docker compose exec -T backend pytest tests/test_export_orders.py::test_warehouse_file_has_the_same_rows_as_the_admin_file_without_the_price_columns` | [test_export_orders.py](backend/tests/test_export_orders.py) |
| I10 | 주문 내보내기의 행 상한은 주문 수가 아니라 품목 행 수에 건다: 주문 5건 7행은 상한 7에서 통과하고 상한 6에서 400이다 | 상한 7 200, 상한 6 400 EXPORT_TOO_MANY_ROWS(row_count 7) | 상한 7 200, 상한 6 400 EXPORT_TOO_MANY_ROWS(row_count 7) | `docker compose exec -T backend pytest tests/test_export_orders.py::test_the_limit_counts_order_lines_not_orders` | [test_export_orders.py](backend/tests/test_export_orders.py) |
| I10 | 재고 내보내기 파일은 첫 줄에 기준 시각(한국 시간), 둘째 줄에 여섯 열 머리글이 있고 상품마다 한 행이다 | 200, 기준 시각 줄, SKU·상품명·실재고·예약·판매 가능·안전재고, 6행 | 200, 기준 시각 줄, SKU·상품명·실재고·예약·판매 가능·안전재고, 6행 | `docker compose exec -T backend pytest tests/test_export_stock.py::test_the_file_says_when_it_was_read_and_has_the_six_stock_columns` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | 내보내기 응답은 첨부 파일이고 한글 파일 이름은 RFC 5987 filename*로, ASCII 대체 이름은 filename으로 함께 주며 저장하지 못하게 no-store다 | attachment, ASCII 대체 이름 stock-balances_…, filename*=UTF-8 재고_…, no-store | attachment, ASCII 대체 이름 stock-balances_…, filename*=UTF-8 재고_…, no-store | `docker compose exec -T backend pytest tests/test_export_stock.py::test_response_headers_are_a_download_with_a_korean_name_and_an_ascii_fallback` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | 재고 내보내기는 목록과 같은 필터 코드(검색, 재고 상태, 부족, 사용 안 함 포함)로 고르므로 파일의 행이 목록을 쪽마다 넘겨 모은 행과 같다 | 필터 11개 모두 목록과 같은 SKU 순서 | 필터 11개 모두 목록과 같은 SKU 순서 | `docker compose exec -T backend pytest tests/test_export_stock.py::test_every_filter_selects_the_rows_the_list_pages_through` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | 내보낼 행이 상한(10,000행; 시험은 6행으로 낮춰 확인)을 넘으면 400 INVALID_INPUT이고 행 수와 상한을 알리며, 상한과 같으면 통과한다 | 6행 200, 5행 상한에 6행 400 EXPORT_TOO_MANY_ROWS(row_count 6, row_limit 5), 필터로 좁히면 200 | 6행 200, 5행 상한에 6행 400 EXPORT_TOO_MANY_ROWS(row_count 6, row_limit 5), 필터로 좁히면 200 | `docker compose exec -T backend pytest tests/test_export_stock.py::test_rows_over_the_limit_are_a_400_and_exactly_the_limit_passes` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | CSV 내보내기는 =, +, -, @, 탭, 캐리지 리턴으로 시작하는 문자열 칸 앞에 '를 붙이고 숫자 칸은 그대로 둔다 | 위험한 이름 6개 모두 앞에 ', 위험하지 않은 이름과 숫자 칸 불변 | 위험한 이름 6개 모두 앞에 ', 위험하지 않은 이름과 숫자 칸 불변 | `docker compose exec -T backend pytest tests/test_export_stock.py::test_csv_puts_a_quote_before_a_name_that_starts_with_a_formula_character` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | xlsx 내보내기는 같은 값을 문자열 칸(data_type s)으로 써서 시트 XML에 수식(<f>)이 하나도 없다 | 위험한 이름 6개 모두 값 그대로의 문자열 칸, 시트의 <f> 0개 | 위험한 이름 6개 모두 값 그대로의 문자열 칸, 시트의 <f> 0개 | `docker compose exec -T backend pytest tests/test_export_stock.py::test_xlsx_writes_the_same_names_as_string_cells_never_as_formulas` | [test_export_stock.py](backend/tests/test_export_stock.py) |
| I10 | 재고 1만 행과 주문 품목 1만 행은 xlsx와 CSV 모두 15초(서버 요청 한도 30초의 절반) 안에 끝나고 파이썬 힙 정점이 120MB 미만이며, 1만 1행은 400이다 | 4개 조합 모두 1만 행·15초 미만·120MB 미만, 1만 1행 400 | 4개 조합 모두 1만 행·15초 미만·120MB 미만, 1만 1행 400 | `docker compose exec -T backend pytest tests/test_export_scale.py::test_ten_thousand_rows_finish_inside_the_time_and_memory_limits_and_one_more_is_a_400` | [test_export_scale.py](backend/tests/test_export_scale.py) |
| I10 | 파일의 모든 행은 한 스냅숏(REPEATABLE READ)이라 건수를 센 뒤 다른 연결이 커밋한 수량 변경은 그 파일에 들어가지 않는다 | 파일 실재고 50(커밋 뒤 새 읽기는 999) | 파일 실재고 50(커밋 뒤 새 읽기는 999) | `docker compose exec -T backend pytest tests/test_export_stock.py::test_a_write_committed_while_the_file_is_being_made_does_not_reach_the_file` | [test_export_stock.py](backend/tests/test_export_stock.py) |
<!-- evidence:end -->

표를 다시 만들려면 다음 명령을 실행합니다. 전체 백엔드 테스트를 실행한 뒤 위 구간을 다시 씁니다. 테스트가 하나라도 실패하면 표를 쓰지 않고 0이 아닌 코드로 끝나므로 CI는 이 단계 하나로 테스트 통과와 표의 최신 여부를 함께 확인합니다.

```sh
docker compose --profile evidence run --rm evidence
```

이 명령은 테스트를 두 묶음으로 나눠 돌립니다(`backend/scripts/run_tests.sh`). 병렬 묶음은 `serial` 마커가 없는 테스트를 pytest-xdist 워커 4개가 나눠 돌리고(워커마다 테스트 DB `test_<이름>_gw0`…를 따로 만듭니다), 직렬 묶음은 `serial` 마커가 붙은 테스트를 혼자 돌립니다. 마커는 1,000행 가져오기 2초 문턱처럼 시간 문턱을 단언해 병렬 부하에서 흔들리는 테스트에 붙입니다. 두 묶음의 junit은 `render_evidence.py`가 합치며, 표의 순서는 증거 ID, 테스트 파일, 줄 번호로 정해서 실행 순서와 무관합니다. 워커 수는 `PYTEST_WORKERS`로 바꿉니다(기본 4: GitHub 러너가 4 vCPU이고 PostgreSQL이 같은 기계에서 돌아 더 늘려도 빨라지지 않습니다).

## 로컬 실행

Docker Desktop 또는 Docker Engine과 Compose v2를 준비하고 `SmartFlow ERP` 폴더에서 실행합니다. 처음 실행할 때 `.env.example`을 `.env`로 복사합니다. 예제 자격 증명은 로컬 가상 데이터에만 사용합니다.

**Windows PowerShell**

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose config --quiet
docker compose up --build --detach --wait --wait-timeout 120
docker compose ps -a
```

**macOS / Linux**

```sh
[ -f .env ] || cp .env.example .env
docker compose config --quiet
docker compose up --build --detach --wait --wait-timeout 120
docker compose ps -a
```

`db`가 연결을 받을 수 있게 되면 `migrate`가 스키마를 적용하고 종료합니다. `backend`는 마이그레이션에 성공한 뒤 시작합니다. `gateway`는 Django의 DB 준비 확인과 Next.js 헬스 체크를 모두 통과하면 시작합니다. 성공하면 `migrate`는 `Exited (0)`, 나머지 네 서비스는 `healthy`로 표시됩니다.

브라우저에서 `http://localhost:3000` 또는 `http://127.0.0.1:3000`을 엽니다. 포트가 사용 중이면 `.env`의 `SMARTFLOW_PORT`를 바꾸고 같은 `docker compose up` 명령을 실행합니다. 로그인부터 로그아웃까지 처음 고른 주소를 계속 사용합니다. 브라우저는 Nginx의 같은 오리진을 통해 UI와 `/api/v1/`에 접근합니다. PostgreSQL은 Compose 내부 네트워크에서 백엔드와 마이그레이션 서비스에 연결됩니다.

테마는 다크와 라이트 두 가지입니다. 처음에는 기기의 밝은/어두운 설정을 따르고, 로그인·조직 선택 화면 오른쪽 위의 테마 버튼이나 업무 화면의 사용자 메뉴에서 시스템 · 다크 · 라이트를 고릅니다. 고른 값은 쿠키 `theme`(`light` 또는 `dark`, 1년)에 서버 응답(Set-Cookie)이 저장하고, 서버가 첫 HTML의 `<html data-theme>`에 그대로 그리므로 새로고침해도 깜빡이지 않습니다. 「시스템」은 쿠키를 지웁니다. 계정에는 저장하지 않아 브라우저마다 따로입니다. 운영(HTTPS)에서는 `Secure`가 붙고, 로컬 Compose(http)에서는 붙지 않습니다.

## 가상 계정 만들기

초기 데이터베이스에는 스키마만 들어 있습니다. 데모 로그인에 필요한 가상 조직과 계정을 명시적으로 생성합니다.

```sh
docker compose exec -T backend python manage.py seed_demo
```

계정을 처음 만들 때 `.env`의 `DEMO_PASSWORD`를 공통 비밀번호로 사용합니다. 새 비밀번호를 지정하려면 첫 시드 전에 값을 바꾸고 Compose를 다시 올립니다.

| 계정 | 화면에서 확인할 내용 |
| --- | --- |
| `admin-a` | 첫 번째 조직에 관리자 역할로 진입 |
| `sales-a` | 첫 번째 조직에 영업 역할로 진입 |
| `warehouse-a` | 첫 번째 조직에 창고 역할로 진입하고 창고 기본 필터 확인 |
| `admin-b` | 두 번째 조직에 관리자 역할로 진입 |
| `multi` | 두 조직 중 활성 조직을 선택 |
| `no-org` | 접속할 수 있는 조직이 없다는 안내 표시 |

같은 데이터베이스에서 시드를 다시 실행하면 기존 계정, 비밀번호, 조직 및 멤버십을 보존합니다. `docker compose down`으로 서비스를 종료하면 PostgreSQL 볼륨에 데이터가 남습니다. 가상 데이터를 모두 지우고 빈 DB에서 다시 시작하려면 `docker compose down --volumes`로 볼륨을 삭제한 뒤 로컬 실행과 시드 절차를 다시 수행합니다.

## 공개 데모

운영 서버(`erp` 하위 도메인)는 누구나 써 볼 수 있는 데모로 공개합니다. 데이터는 모두 가상이고, 데모 계정과 비밀번호는 공개돼 있습니다(2026-12-09 사용자 결정). 비밀번호는 저장소에 없고 포트폴리오 메인 페이지에 적혀 있습니다. 서버의 `.env`에는 `DEMO_PASSWORD`로만 있습니다.

| 계정 | 조직과 역할 | 할 수 있는 일 |
| --- | --- | --- |
| `admin-a` | 새봄유통, 관리자 | 모두 할 수 있습니다. 주문 작성, 수정, 확정, 출고와 입고 |
| `sales-a` | 새봄유통, 영업 | 주문 작성, 수정, 확정. 출고와 입고는 거절됩니다(403) |
| `warehouse-a` | 새봄유통, 창고 | 입고와 출고(단건, 일괄). 주문 작성과 확정은 거절됩니다(403) |

조회(주문, 상품, 재고 잔고, 재고 이력)는 세 계정 모두 할 수 있습니다. `admin-b`(한빛유통 관리자), `multi`(두 조직), `no-org`(조직 없음) 계정도 있습니다.

매일 04:00 KST(19:00 UTC)에 [Demo reset 워크플로](.github/workflows/demo-reset.yml)가 서버에서 `reset_demo`를 실행해 두 조직을 고정 시나리오로 되돌립니다. 방문자가 만든 주문, 입고, 재고 변경은 그때 모두 사라집니다. 데모 계정의 로그인 세션도 지워지므로 그 시각에는 다시 로그인해야 합니다. 시나리오:

| 조직 | 주문 | 입고 | 재고 |
| --- | --- | --- | --- |
| 새봄유통 | 6건: 출고 2, 확정 2, 초안 2 | 5건 | 상품 6개, 판매 가능 수량이 0인 상품 1개(`RUG-120-NV`), 많이 예약된 상품 `BSK-RTN-M`(10개 중 8개 예약) |
| 한빛유통 | 3건: 출고 1, 확정 1, 초안 1 | 2건 | 상품 3개, 재고 없는 상품 1개(`MAT-6090-GR`) |

시각은 최근 7일에 퍼져 있고, 입고, 확정, 출고는 실제 도메인 서비스로 만들어 상품별 원장 합계가 잔고와 맞습니다. 두 번 실행해도 건수와 잔고가 같습니다. 데모 조직이 아닌 조직의 데이터는 건드리지 않습니다.

운영자가 바로 되돌리려면 GitHub Actions에서 Demo reset 워크플로를 `main`으로 수동 실행하거나, SSM 세션에서 아래 명령을 실행합니다(`--yes`가 없으면 거절됩니다). 로컬 개발 환경에서는 `docker compose exec -T backend python manage.py reset_demo --yes`입니다. 로컬에서 쓰던 가상 주문도 지워지므로 개발 중인 데이터가 있으면 실행하지 않습니다.

```sh
cd /opt/smartflow/app
sudo flock --timeout 600 /opt/smartflow/state/deploy.lock sh -c 'SMARTFLOW_TAG=$(cat /opt/smartflow/state/LAST_GOOD) docker compose run --rm backend python manage.py reset_demo --yes'
```

`flock`은 배포(`deploy/deploy.sh`)와 같은 잠금 파일을 써서 배포 중에는 기다립니다. 자세한 내용은 [deploy/README.md](deploy/README.md)에 있습니다.

## 스모크 확인

기본 포트로 실행한 경우 Windows에서는 다음 명령을 사용합니다. macOS와 Linux에서는 `curl.exe` 대신 `curl`을 사용합니다. 포트를 바꿨다면 URL에도 반영합니다.

```powershell
curl.exe --fail --silent --show-error http://localhost:3000/healthz
curl.exe --fail --silent --show-error http://localhost:3000/api/v1/health/live/
curl.exe --fail --silent --show-error http://localhost:3000/api/v1/health/ready/
curl.exe -i -X POST -H 'Content-Type: application/json' --data '{}' http://localhost:3000/api/v1/auth/login/
```

헬스 체크 세 건은 각각 HTTP `200`으로 응답합니다. CSRF 토큰 없이 보낸 로그인 요청은 HTTP `403`과 `CSRF_FAILED`로 응답합니다.

1. `admin-a`로 로그인한 다음 주문 화면을 새로고침하고 세션과 현재 조직이 유지되는지 확인합니다. 이 주소를 복사해 둡니다.
2. 로그아웃한 뒤 주문 화면 주소를 열어 로그인으로 돌아가는지 확인합니다.
3. `admin-b`로 로그인한 뒤 첫 번째 조직의 주문 주소를 직접 열어 일반 404 화면을 확인합니다.
4. `multi`, `no-org`, `warehouse-a`로 각각 로그인해 조직 선택, 조직 없음 안내, 창고 기본 필터를 확인합니다. 브라우저의 390px 뷰포트에서도 로그인과 조직 선택을 확인합니다.

## 테스트 및 로그

```sh
docker compose exec -T backend python manage.py makemigrations --check --dry-run
docker compose exec -T backend pytest
docker compose exec -T backend pytest -n 4 -m "not serial"
docker compose exec -T backend pytest -m serial
docker compose logs --tail 100 db migrate backend frontend gateway
```

`pytest`만 실행하면 전체가 한 프로세스에서 차례로 돕니다. 아래 두 줄은 병렬 묶음과 직렬 묶음을 따로 돌리는 명령이고 증거 표를 만들 때(위 `evidence`)와 CI가 쓰는 방식입니다.

프론트엔드는 Node.js와 npm을 사용할 수 있는 환경에서 검사합니다.

```sh
cd frontend
npm ci
npm test
npm run typecheck
npm run build
```

### 브라우저 E2E (Playwright)

화면 흐름은 Chromium으로 실제 브라우저를 띄워 검사합니다. 실행 중인 Compose 스택에 붙으므로 스택을 먼저 올리고 가상 계정을 시드합니다(위 "로컬 실행"과 "가상 계정 만들기").

```sh
docker compose up --build --detach --wait --wait-timeout 180
docker compose exec -T backend python manage.py seed_demo
cd frontend
npm ci
npx playwright install chromium   # 처음 한 번. Linux CI는 --with-deps를 붙입니다.
npm run test:e2e
```

- 테스트는 `frontend/tests/e2e/`에 있고 설정은 `frontend/playwright.config.ts`입니다. 첫 흐름은 `a1-order-flow.spec.ts`로, 입고 1건 → 주문 초안 → 확정 → 창고 계정 출고를 화면으로 진행하며 실재고/예약/판매 가능이 1/0/1 → 1/1/0 → 0/0/0이 되는지와 주문 이력, 재고 이력을 확인합니다(테스트 계획 A1).
- 나머지 스펙: `a10-batch-ship.spec.ts`(일괄 출고: 키보드만으로 선택부터 기록까지, 409, 390px와 영업 계정의 선택 UI 없음, 20건 한도, 테스트 계획 A10), `a6-screen-states.spec.ts`(390px와 1440px의 SKU 선택 모달 키보드 선택, 수량 오류, 검색 0건, 이력만 실패, 포커스 진입과 복원, 재고 부족 후 수정과 새 키 확정, 응답 유실 후 같은 키·본문 확인, A6), `a5-session-org.spec.ts`(로그아웃, 세션 만료, CSRF 실패 구분, 조직 전환과 늦은 응답, A5). `a17-theme.spec.ts`(라이트 테마: 고르면 새로고침 없이 바뀌고 쿠키 `theme`이 Max-Age 1년으로 저장됨, 새로고침한 첫 응답 HTML에 `data-theme`, 스크립트를 꺼도 첫 그림이 같은 색, 시스템은 쿠키 삭제, 쿠키 없이 기기의 밝은 설정이면 속성 없이 라이트 색, 알 수 없는 쿠키 값 무시, 이슈 #43). `keyset-pagination.spec.ts`(키셋 페이지네이션: 다음과 이전이 쪽을 오가고 새로고침해도 같은 쪽, 필터를 바꾸면 cursor가 빠짐, 읽을 수 없는 cursor는 오류 없이 첫 쪽, 390px 버튼 44px, 이슈 #41. 한 쪽이 50행이라 초안 주문 51건이 필요해서 모자란 만큼만 API로 만들고 이미 있으면 만들지 않습니다). 응답 유실과 이력 실패는 `page.route`로 만듭니다.
- 주소는 `E2E_BASE_URL`(기본 `http://127.0.0.1:3000`), 계정 비밀번호는 `E2E_DEMO_PASSWORD`, 없으면 `DEMO_PASSWORD`, 없으면 저장소 루트 `.env`의 `DEMO_PASSWORD`를 읽습니다.
- 테스트는 서로 순서에 기대지 않습니다. 각자 실재고와 예약이 0인 상품 하나를 받아 쓰고 끝나면 0으로 돌려놓습니다. 중간에 실패해도 뒷정리가 남은 예약과 재고를 비웁니다. 그래도 "0인 상품이 없다"는 오류가 나면 `docker compose down --volumes` 뒤 다시 올리고 시드합니다.
- 실패하면 `frontend/playwright-report/`(HTML 리포트)와 `frontend/test-results/`(트레이스, 스크린샷)가 남습니다. `npx playwright show-report`와 `npx playwright show-trace <trace.zip>`으로 엽니다. CI의 `브라우저 E2E` 작업은 같은 명령을 돌리고 실패하면 두 폴더를 `playwright-report` 아티팩트로 올립니다.
- 새 스펙은 `tests/e2e/fixtures.ts`의 `test`를 가져다 씁니다: `pageAs(역할)`은 역할 계정으로 로그인한 새 브라우저 페이지, `apiAs(역할)`은 같은 계정의 API 클라이언트(`helpers/api.ts`로 입고, 주문 초안, 확정, 출고를 화면 없이 만듭니다), `idleProducts(n)`은 빈 상품입니다.

### 온보딩 확인 (A7)

빈 상태에서 처음 띄우는 사람이 막힘 없이 쓸 수 있는지를 스크립트 하나로 확인합니다(테스트 계획 A7). Git Bash와 Linux의 bash에서 같은 명령으로 돌고, CI의 `온보딩(A7)` 작업도 같은 스크립트를 실행합니다.

```sh
bash scripts/a7-onboarding.sh
```

- 개발 중인 기본 스택과 데이터는 건드리지 않습니다. 스크립트는 별도 Compose 프로젝트 `smartflow-a7`(컨테이너, 네트워크, 볼륨이 모두 따로입니다)과 포트 3100을 쓰고, `docker compose down -v`도 그 프로젝트에만 적용합니다. 기본 스택 이름 `smartflow-erp`를 `A7_PROJECT`로 주면 실행을 거부합니다. 기본 스택이 포트 3000에서 돌고 있어도 함께 실행할 수 있습니다.
- 단계: 정리(`down -v`), 이미지 빌드, 1 DB 준비, 2 마이그레이션, 3 API, 4 UI(프런트엔드와 게이트웨이), 5 `seed_demo`, 6 인증 조회(로그인 전 403, 로그인 뒤 200과 `TWL-4080-GY` 1건), 7 거래(입고 5, 주문 초안 2, 확정 → 실재고 5, 예약 2, 판매 가능 3, 이력 2행), 8 `seed_demo` 재실행. 재실행 뒤에는 잔고, 이력, 주문 목록, 주문 상세 응답 본문이 재실행 전과 글자 그대로 같아야 하고 새로 만든 상품과 잔고는 0이어야 통과합니다.
- 단계가 실패하면 `A7 실패: 단계 '<이름>'에서 멈췄습니다.`와 함께 `docker compose ps -a`와 서비스 로그 끝부분을 출력하고 0이 아닌 값으로 끝납니다. 예를 들어 포트 3100을 다른 프로세스가 쓰고 있으면 `4. UI(frontend, gateway)`에서 멈춥니다(`A7_PORT`로 바꿉니다).
- 환경 변수: `A7_PROJECT`(프로젝트 이름), `A7_PORT`(게이트웨이 포트), `A7_KEEP=1`(끝난 뒤 스택을 지우지 않음. 다음 실행이 처음에 다시 비웁니다), `A7_WAIT`(단계별 대기 한도, 초), `A7_PREBUILT=1`(이미지 빌드 단계를 건너뜀. CI가 buildx 캐시로 `smartflow-a7-backend:local`과 `smartflow-a7-frontend`를 미리 만들어 둘 때 씁니다). `.env`가 없으면 `.env.example`을 읽습니다.
- 스크립트가 만든 이미지 `smartflow-a7-backend:local`과 `smartflow-a7-frontend`는 남습니다. 지우려면 `docker image rm smartflow-a7-backend:local smartflow-a7-frontend`를 실행합니다.
- 처음 실행 시간(2026-12-09, Windows 11 Docker Desktop, 도커 이미지 계층 캐시가 있는 상태, 빈 DB): DB 준비 7s, 마이그레이션 3s, API 9s, UI 13s, 시드 3s로 **빈 프로젝트에서 사용 가능까지 약 35초**입니다(인증 조회, 거래, 재실행 확인까지 합쳐 약 48초). 이 프로젝트 이름의 이미지를 처음 빌드한 첫 실행에서는 빌드가 약 91초 걸렸고(프런트엔드 이미지 포함), 이어서 다시 실행하면 3초입니다. 기계, 디스크, 네트워크에 따라 달라지는 값이고 CI는 이미지를 처음부터 내려받습니다.

시작에 실패하면 `docker compose ps -a`와 해당 서비스 로그에서 중단 지점을 확인합니다. Nginx 액세스 로그에는 HTTP 메서드, 응답 상태, 처리 시간과 Django가 반환한 요청 ID를 기록합니다. 진단 내용을 공유할 때는 `.env`, 요청 본문, 비밀번호, 쿠키 및 CSRF 토큰을 제외합니다.

현재 로컬 작업공간의 설계 문서를 참고할 수 있습니다. [시스템 아키텍처](<Docs/시스템 아키텍처.md>) · [API 명세서](<Docs/API 명세서.md>)

### 성능 측정 (A9)

1만 SKU 규모에서 핵심 목록의 웜 응답 시간과 같은 SKU의 10배 경합을 재서 한계를 기록합니다(테스트 계획 A9). 스크립트 하나가 별도 Compose 프로젝트에서 데이터 생성부터 측정, 정리까지 합니다. 아래 숫자는 이 문서의 "측정 결과"에 적은 환경에서 나온 값이고 기계와 설정에 따라 달라집니다.

```sh
bash scripts/a9-perf.sh
```

- 기본 스택(프로젝트 `smartflow-erp`, 포트 3000)과 데모, E2E 데이터는 건드리지 않습니다. 프로젝트 `smartflow-a9`(포트 3200)에 새 DB를 만들고, 그 안에서도 가상 조직 `성능측정유통`(`a9000000-0000-4000-8000-0000000000a9`)과 계정 `perf-admin`(비밀번호는 `DEMO_PASSWORD`)만 씁니다. 기본 스택 이름을 `A9_PROJECT`로 주면 거부합니다. 끝나면 `down -v`로 지웁니다(`A9_KEEP=1`이면 남김). 환경 변수는 `scripts/a9-perf.sh` 머리말에 있습니다(`A9_REPS` 반복 수, `A9_ROUNDS` 경합 라운드, `A9_SKUS`, `A9_ORDERS`, `A9_PORT`).
- 도구는 `backend/perf/`에 있고 운영 이미지(`prod`)에는 들어가지 않습니다. 백엔드 컨테이너의 `/app`에서 `python -m perf.<이름>`으로 실행합니다. 스크립트가 실행하는 순서와 같습니다.

| 단계 | 명령(Compose 프로젝트 안, `docker compose exec -T -e DEMO_PASSWORD backend ...`) | 하는 일 |
| --- | --- | --- |
| 데이터 | `python -m perf.seed_perf` | 상품 10,000개, 잔고 10,000행, 입고 10,000건, 주문 6,000건(초안·확정·출고 1/3씩), 품목 12,014행, 원장 22,084행을 만듭니다. 고정 난수 씨앗과 결정적 UUID라 같은 데이터가 나오고, 시작할 때 이 조직의 행만 지우고 다시 만들어 여러 번 실행해도 같습니다(스크립트가 두 번 돌려 행 수가 같은지 확인합니다). 끝에 `VACUUM (ANALYZE)`로 통계를 갱신합니다. |
| 목록 | `python -m perf.measure --base http://gateway:80 --host-header localhost --explain` | 세션 로그인 뒤 게이트웨이를 거쳐 `stock-balances`, `orders`, `stock-movements`(각 50행)를 잽니다. |
| 재고 부족 | `python -m perf.measure_low_stock --base http://gateway:80 --host-header localhost` | 2.0 I-2의 재고 부족 쿼리(`low_stock=1` 목록, 대시보드 영역 `low_stock`)를 같은 방식으로 잽니다. 스크립트 `a9-perf.sh`에는 들어 있지 않고 같은 프로젝트에서 따로 실행합니다. |
| 경합 | `python -m perf.contention --base http://backend:8000 --host-header backend --rounds 20` | 같은 SKU 10건 동시 확정을 두 시나리오로 시험합니다. |

측정 방법

- 시간은 실행 중인 스택에 보내는 HTTP 요청(세션 쿠키)을 요청 전송부터 본문 수신까지 `perf_counter`로 잰 값입니다. 클라이언트가 같은 컨테이너 네트워크 안에 있으므로 외부 네트워크 지연은 들어 있지 않습니다. 서버는 `compose.yaml`의 개발 서버(`runserver --noreload`, 요청마다 스레드, `DEBUG=0`)이고 gunicorn이 아닙니다.
- 깊은 cursor: 측정 전에 `next_cursor`를 `page_size=100`으로 끝까지 따라가 마지막 요청에 쓴 cursor를 얻고(측정 시간에는 넣지 않습니다), 그 cursor로 `page_size=50`을 잽니다. 끝에서 약 100행 앞이라 건너뛰는 행이 가장 많은 자리입니다. 같은 요청의 `EXPLAIN (ANALYZE, BUFFERS)`로 쪽의 키 쿼리가 인덱스 범위 탐색인지도 확인합니다.
- 첫 배치(cold): 백엔드를 다시 시작한 직후 워밍업 없이 보낸 첫 100회입니다. 웜: 워밍업 20회를 버린 뒤 100회를 5번 반복하고(표본 500) 합쳐서 p50, p95를 냅니다(순위 방식, 100개면 95번째로 작은 값). 같은 URL을 반복하므로 PostgreSQL 공유 버퍼가 데워진 상태입니다.
- 쿼리 수는 같은 URL을 Django 테스트 클라이언트로 호출하고 `CaptureQueriesContext`가 센 DB 쿼리 개수입니다(HTTP 측정과 별개 호출이라 서버 로그나 헤더를 바꾸지 않습니다). 두 번 호출해 수가 같음을 확인합니다. 첫 쪽은 6개(세션·사용자·멤버십 3, count, 쪽의 키, 쪽의 행)이고 cursor가 있으면 반대쪽에 행이 남았는지 보는 1개가 더해져 7개입니다. 운영 요청에서는 네 읽기를 같은 스냅숏으로 묶는 `SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY` 1개가 더해져 7개와 8개입니다(위 표의 쿼리 수 열은 이 문장을 더하기 전 측정이고 쪽 크기와 깊이에 따라 늘지 않는 점은 같습니다). 쪽의 행 수와 깊이에 따라 늘지 않습니다(주문 요약은 쪽의 행 쿼리의 상관 서브쿼리, 이력은 쪽의 행 쿼리의 `select_related`라 N+1이 없습니다).
- 경합: 라운드마다 새 상품 하나와 초안 주문 10건(각 수량 1)을 만들고, 10개 스레드가 각자 TCP 연결(서버가 연결마다 스레드와 DB 연결을 따로 씁니다)로 `Barrier`에서 동시에 출발해 확정을 보냅니다. 모든 요청이 같은 잔고 행을 `FOR UPDATE`로 잠그므로 줄을 서야 합니다. 잠금 대기는 별도 연결이 `pg_stat_activity`에서 `wait_event_type = 'Lock'`을 약 1ms 간격으로 폴링해 대기 시작부터 풀릴 때까지를 잰 값이고(해상도는 폴링 간격, 폴링 자체가 부하를 조금 더합니다) 순차 기준에는 폴링이 없습니다. 시나리오 A는 재고 10(10건 모두 200이어야 함), B는 재고 5(정확히 200 5건과 409 `INSUFFICIENT_STOCK` 5건이어야 함)이고 둘 다 20라운드(200요청)입니다. 라운드마다 응답 수, 잔고(실재고와 예약), RESERVE 원장 행 수, 주문 상태가 기대와 다르면 스크립트가 중단합니다. 실패율은 기대한 응답(200, 409 `INSUFFICIENT_STOCK`) 밖의 응답(5xx, 교착 등) 비율입니다. 같은 정합성은 `backend/tests/test_confirm_contention.py`가 pytest(증거 행 A9 두 개)로도 확인합니다.

측정 결과(2026-12-09, 목록은 키셋 페이지네이션 적용 뒤 스크립트 3회 실행 가운데 마지막 값이고 회차 사이 p95 차이는 최대 약 8ms, 경합은 키셋과 무관해 이전 2회 실행 값)

| 항목 | 값 |
| --- | --- |
| 호스트 | AMD Ryzen 9 3900X 12코어 24스레드, RAM 31.9 GiB, Windows 11 Education 10.0.26300 |
| 컨테이너 | Docker Desktop(WSL2 VM, CPU 24개 표시, 메모리 15.6 GiB), 커널 6.6.87.2-microsoft-standard-WSL2 |
| DB | PostgreSQL 16.16(`postgres:16-alpine`), `shared_buffers` 128MB, `work_mem` 4MB, `max_connections` 100, 설정 변경 없음 |
| 앱 | Python 3.12.16, Django 5.2.20, 개발 서버(`runserver --noreload`) |
| 데이터 | 상품 10,000, 잔고 10,000, 입고 10,000, 주문 6,000(DRAFT 2,000 / CONFIRMED 2,000 / SHIPPED 2,000), 품목 12,014, 원장 22,084(RECEIPT 10,000 / RESERVE 8,039 / SHIP 4,045) |
| 반복 | 웜 100회 x 5반복(표본 500), 첫 배치 100회, 워밍업 20회, 전체 스크립트 목록 3회·경합 2회 실행 |

목록(50행, 게이트웨이 경유, 요청 전체 시간)

| 목록 | 쿼리 수 | 첫 요청 | cold p50 / p95 | 웜 p50 | 웜 p95 | 웜 max | 500ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| stock-balances (10,000행) | 6 | 42ms | 39 / 42ms | 42ms | 51ms | 76ms | 통과 |
| orders (6,000건) | 6 | 40ms | 42 / 46ms | 42ms | 47ms | 75ms | 통과 |
| stock-movements (22,084행) | 6 | 49ms | 49 / 54ms | 48ms | 58ms | 108ms | 통과 |
| stock-balances 깊은 cursor(끝에서 약 100행 앞) | 7 | - | - | 40ms | 46ms | 69ms | 통과 |
| orders 깊은 cursor(끝에서 약 100건 앞) | 7 | - | - | 45ms | 53ms | 79ms | 통과 |
| stock-movements 깊은 cursor(끝에서 약 100행 앞) | 7 | - | - | 50ms | 55ms | 87ms | 통과 |

같은 SKU 10건 동시 확정(백엔드 직접, 20라운드)

| 시나리오 | 요청 | 기대 밖 실패 | 지연 p50 | 지연 p95 | 지연 max | 잠금 대기 p95 | 잠금 대기 max | 동시 대기 최대 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 순차 확정(경합 없음, 기준) | 200 | 0 | 55ms | 63ms | 72ms | - | - | - |
| A 재고 10(200 x 10, 모두 성공) | 200 | 0 (0.0%) | 243ms | 330ms | 373ms | 143ms | 165ms | 9 |
| B 재고 5(200 5건 + 409 5건) | 200 | 0 (0.0%) | 218ms | 258ms | 276ms | 83ms | 101ms | 9 |

- 모든 라운드에서 성공 수가 재고와 정확히 같았고(A 200건 모두 200, B 200 100건과 409 100건), 예약이 실재고를 넘은 적이 없고, 5xx와 교착은 0입니다. B의 409는 기대한 업무 거절이라 실패율에 넣지 않았습니다. 한 라운드는 10건이 한 잔고 행 앞에 줄을 서므로 마지막 요청은 앞선 요청이 끝나길 기다립니다(라운드 전체 p95 A 368ms, B 268ms).
- 목록 p95는 모두 500ms 아래이고 첫 쪽은 약 40~60ms입니다. 깊은 cursor도 첫 쪽과 같은 수준입니다(키셋 적용 전 같은 자리의 offset 쪽은 orders p95 174ms, stock-movements 159ms였습니다). 첫 배치와 웜의 차이는 거의 없습니다(데이터가 PostgreSQL 캐시에 이미 있고 백엔드 재시작 직후 첫 요청도 약 40~50ms). 느린 쿼리는 없어 인덱스를 바꾸지 않았습니다.

한계와 10만 SKU 기록(10만 SKU는 측정하지 않았고 아래는 계획에서 나온 추정과 구조 설명입니다)

- 모든 목록이 키셋(cursor) 페이지네이션입니다(이슈 #41). 쪽의 키 쿼리는 `(updated_at, id)` 같은 정렬 키 조건과 `LIMIT`뿐이고 OFFSET이 없으며, 앞 키의 경계를 `AND`로 한 번 더 걸어 인덱스 시작 위치로 씁니다. 요약 서브쿼리나 조인은 돌려주는 50행에만 붙습니다. 깊은 cursor의 `EXPLAIN`은 `orders`와 `stock-movements`가 `Index Only Scan`(`sales_order_org_upd_idx`, `stock_mv_org_time_idx`)에서 0.1ms 안팎이고 읽는 행이 첫 쪽과 같습니다. 그래서 깊이에 따라 비용이 늘지 않고, 누적 이력이 늘어도 마지막 쪽이 첫 쪽만큼 빠를 것으로 보입니다(10만 건은 측정하지 않았습니다).
- `stock-balances`의 키 조회는 정렬 키가 `product.sku`라 조인을 거칩니다. 첫 쪽은 조직의 모든 잔고를 해시 조인해 top-N 정렬하고(10,000행 약 6ms), 깊은 cursor는 상품을 SKU 조건으로 거른 뒤 정렬합니다(약 1ms, 상품 테이블을 훑으므로 행 수에는 여전히 선형이지만 계수가 작습니다). 10만 SKU와 누적 이력은 `A9_SKUS=100000`으로 같은 스크립트를 돌려 확인할 수 있습니다(실측하지 않았습니다).
- 경합: 같은 잔고 행에 대한 쓰기는 직렬화되므로 10건이 한 번에 몰리면 요청 p95가 순차 기준(약 63ms)의 약 5배(약 330ms)로 늘고, 라운드 전체는 약 300~370ms입니다. 라운드 전체가 열 건에 약 300ms라서 요청당 직렬 구간을 약 30ms로 보면, 한 SKU에 동시에 몰리는 확정이 약 15건을 넘을 때 p95가 500ms를 넘을 수 있습니다(추정이고 실측하지 않았습니다). 조치 후보: 같은 SKU의 연속 확정을 짧게 유지(트랜잭션 안에서 외부 호출 금지, 현재 그렇게 되어 있음), 필요하면 요청 큐잉이나 낙관적 재시도. 지금은 조치 없이 기록합니다.
- 측정은 한 사용자, 한 호스트, 루프백에 가까운 네트워크, 개발 서버(운영은 gunicorn)입니다. 운영 환경과 같은 값이 아니라 상대 비교와 회귀 탐지에 씁니다.

재고 부족 쿼리(2.0 I-2, 이슈 #93, Eng Review E2-28)

`perf.seed_perf`는 상품의 약 39%(3,944개)에 안전재고를 정합니다(60% 사용 안 함, 30% 판매 가능의 절반, 10% 판매 가능보다 큰 값이라 부족 955개). 기존 데이터를 바꾸지 않도록 따로 만든 난수를 씁니다. 같은 1만 SKU 데이터, 같은 방법(웜 100회 x 5반복, 게이트웨이 경유)으로 잰 값입니다(2026-12-12, 개발 서버).

| 항목 | 값 | 문턱 |
| --- | --- | --- |
| 대시보드 영역 `low_stock`(영역 함수, 프로세스 안 100회, 쿼리 둘) | p50 15.6ms, p95 17.3ms, max 17.8ms (쿼리 7.0ms와 6.0ms) | 100ms 이내, 통과 |
| `stock-balances?low_stock=1` 목록 p95 | 52.5ms (기준 목록 p95 53.5ms의 0.98배) | 기준의 1.5배 이내, 통과 |
| `stock-balances?low_stock=1&stock_state=AVAILABLE` 목록 p95 | 53.1ms (0.99배) | 1.5배 이내, 통과 |
| 대시보드 응답 전체 | p50 91.6ms, p95 101.4ms, 쿼리 34개 | 참고(문턱 없음) |

계획은 조직으로 좁힌 조인 쿼리(`StockBalance`와 `Product`, `on_hand - reserved < safety_stock`)이고 인덱스와 복제 열은 두지 않았습니다. 두 쿼리 모두 해시 조인과 순차 스캔이고 조직 잔고 10,000행을 모두 읽어도 6ms 안팎이라 문턱까지 한참 남습니다. 문턱을 넘으면 `Product.safety_stock`을 `StockBalance`에 복제하는 방안(E2-28 b)으로 갑니다.

## 운영 구성

`backend/Dockerfile`에는 타깃이 두 개 있습니다.

| 타깃 | 용도 | 실행 방식 |
| --- | --- | --- |
| `dev` | 로컬 실행과 테스트 | Django 개발 서버, 개발 의존성 포함 |
| `prod` | 운영 | gunicorn, root가 아닌 사용자, pytest와 테스트 코드 없음 |

`compose.yaml`은 `dev`를 씁니다. 타깃을 지정하지 않고 `docker build backend`를 실행하면 마지막 스테이지인 `prod`가 만들어집니다. 운영 구성은 `compose.prod.yaml`을 겹쳐서 올립니다. 게이트웨이가 HTTPS로 응답하므로 호스트 이름과 인증서가 필요합니다. 로컬에서는 가상 호스트 이름 `smartflow.test`와 자체 서명 인증서로 올리고, 확인 스크립트 두 개를 실행합니다. 아래 명령은 Git Bash 기준입니다.

```sh
export COMPOSE_FILE="compose.yaml;compose.prod.yaml"   # Linux와 macOS는 ; 대신 :
export SMARTFLOW_HOST=smartflow.test SMARTFLOW_HTTP_PORT=8080 SMARTFLOW_HTTPS_PORT=8443
export DJANGO_ALLOWED_HOSTS=smartflow.test,127.0.0.1,backend DJANGO_SECURE_COOKIES=1 DJANGO_HSTS_SECONDS=300

docker network create portfolio-edge   # 게이트웨이가 붙는 공용 외부 네트워크. 이미 있으면 이 줄은 건너뜁니다.
deploy/dev-cert.sh smartflow.test
docker compose up --build --detach --wait --wait-timeout 180
docker compose exec -T backend python - < deploy/check_prod_image.py

SMOKE_HTTP_CONNECT=127.0.0.1:8080 SMOKE_HTTPS_CONNECT=127.0.0.1:8443 \
SMOKE_CACERT=deploy/.state/letsencrypt/live/smartflow.test/fullchain.pem \
deploy/smoke.sh smartflow.test
```

`deploy/smoke.sh`는 HTTP가 HTTPS로 301 리다이렉트되는지, 모르는 Host를 거부하는지, 백엔드가 준비됐는지, 화면 서버가 백엔드에서 세션을 읽는지, 쿠키에 `Secure; HttpOnly; SameSite=Lax`가 붙는지, HTTPS에서 CSRF 검증이 통과하는지 확인합니다. EC2 배포 절차와 되돌리기는 [deploy/README.md](deploy/README.md)에 있습니다.

확인 스크립트는 프로세스가 root가 아닌지, 컨테이너의 첫 프로세스가 gunicorn인지, pytest와 테스트 코드가 없는지 검사합니다. 모두 맞으면 통과 문구를 출력하고 0으로 끝납니다. CI도 운영 구성으로 스택을 올린 뒤 같은 확인 스크립트 두 개를 실행합니다.

gunicorn 워커 수는 `WEB_CONCURRENCY` 환경 변수로 바꿉니다. `compose.prod.yaml`의 기본값 2는 성능을 측정하기 전의 임시값입니다. 이 변수 없이 이미지만 실행하면 워커는 1개입니다. 운영 이미지에는 pytest가 없으므로, 테스트를 실행하려면 위 환경 변수를 지운 새 셸에서 `docker compose up --build --detach --wait`로 로컬 구성을 다시 올립니다.
