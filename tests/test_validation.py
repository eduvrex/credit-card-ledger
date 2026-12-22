"""Input validation: bad numbers, dates, ids, text lengths and types are rejected with a clear 400."""

from __future__ import annotations

import json
import unittest

from tests.support import ServerTestCase


class AssertRejectedMixin:
    def assert_rejected(self, status, body, *fragments):
        self.assertEqual(status, 400, body)
        self.assertIsInstance(body, dict)
        self.assertIn("error", body)
        for fragment in fragments:
            self.assertIn(fragment, body["error"])


class CardValidationTests(AssertRejectedMixin, ServerTestCase):
    def card_payload(self, **overrides):
        payload = {
            "name": "Everyday", "issuer": "Bank", "balance": 300, "minimumPayment": 25,
            "dueDay": 9, "creditLimit": 2000, "apr": 19.5,
        }
        payload.update(overrides)
        return payload

    def test_negative_balance_is_rejected(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(balance=-1))
        self.assert_rejected(status, body, "Balance")

    def test_non_numeric_balance_names_the_field(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(balance="lots"))
        self.assert_rejected(status, body, "Balance", "number")

    def test_nan_and_infinity_given_as_text_are_rejected(self):
        for value in ["NaN", "Infinity", "-inf", "1e400"]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/cards", self.card_payload(balance=value))
                self.assert_rejected(status, body, "Balance")

    def test_boolean_is_not_a_number(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(balance=True))
        self.assert_rejected(status, body, "Balance")

    def test_amounts_with_more_than_two_decimals_are_rejected_not_rounded(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(balance=10.005))
        self.assert_rejected(status, body, "two decimal places")

    def test_minimum_payment_must_not_be_negative(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(minimumPayment=-5))
        self.assert_rejected(status, body, "Minimum")

    def test_due_day_must_be_a_whole_day_in_range(self):
        for value in [0, 32, -1, 7.5, "abc", True, None]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/cards", self.card_payload(dueDay=value))
                self.assert_rejected(status, body, "Due day")

    def test_due_day_accepts_whole_number_as_text(self):
        status, state = self.call("POST", "/api/cards", self.card_payload(dueDay="31"))
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["dueDay"], 31)

    def test_missing_name_is_rejected_with_field_name(self):
        payload = self.card_payload()
        del payload["name"]
        status, body = self.call("POST", "/api/cards", payload)
        self.assert_rejected(status, body, "Card name")

    def test_null_name_is_rejected_instead_of_being_stored_as_none(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(name=None))
        self.assert_rejected(status, body, "Card name")
        self.assertEqual(self.call("GET", "/api/state")[1]["cards"], [])

    def test_numeric_name_is_rejected(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(name=12345))
        self.assert_rejected(status, body, "Card name")

    def test_overlong_name_and_issuer_are_rejected(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(name="N" * 81))
        self.assert_rejected(status, body, "Card name", "80")
        status, body = self.call("POST", "/api/cards", self.card_payload(issuer="I" * 81))
        self.assert_rejected(status, body, "Issuer", "80")

    def test_credit_limit_must_be_positive_when_given(self):
        for value in [0, -100]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/cards", self.card_payload(creditLimit=value))
                self.assert_rejected(status, body, "Credit limit")

    def test_credit_limit_must_be_a_number(self):
        status, body = self.call("POST", "/api/cards", self.card_payload(creditLimit="plenty"))
        self.assert_rejected(status, body, "Credit limit", "number")

    def test_apr_must_be_between_zero_and_one_hundred(self):
        for value in [-0.5, 100.01, 1000]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/cards", self.card_payload(apr=value))
                self.assert_rejected(status, body, "APR")

    def test_zero_apr_is_accepted(self):
        status, state = self.call("POST", "/api/cards", self.card_payload(apr=0))
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["apr"], 0)

    def test_card_id_must_be_a_safe_identifier(self):
        for value in ["<script>", 'x" onmouseover="alert(1)', "a/b", 42, {"x": 1}]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/cards", self.card_payload(id=value))
                self.assert_rejected(status, body, "Card id")


class PaymentValidationTests(AssertRejectedMixin, ServerTestCase):
    def setUp(self):
        super().setUp()
        self.card = self.post_card(balance=500)

    def payment(self, **overrides):
        payload = {"cardId": self.card["id"], "amount": 20, "date": "2026-06-10", "note": ""}
        payload.update(overrides)
        return payload

    def test_non_numeric_amount_names_the_field(self):
        status, body = self.call("POST", "/api/payments", self.payment(amount="twenty"))
        self.assert_rejected(status, body, "Amount", "number")

    def test_nan_amount_is_rejected(self):
        status, body = self.call("POST", "/api/payments", self.payment(amount="NaN"))
        self.assert_rejected(status, body, "Amount", "number")

    def test_amount_with_three_decimals_is_rejected(self):
        status, body = self.call("POST", "/api/payments", self.payment(amount=10.001))
        self.assert_rejected(status, body, "two decimal places")

    def test_negative_amount_is_rejected(self):
        status, body = self.call("POST", "/api/payments", self.payment(amount=-5))
        self.assert_rejected(status, body, "greater than zero")

    def test_invalid_calendar_dates_are_rejected(self):
        for value in ["2026-02-30", "2026-13-01", "not-a-date", "2026-1-5", "10/06/2026", "", 20260610]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/payments", self.payment(date=value))
                self.assert_rejected(status, body, "date")

    def test_leap_day_is_accepted_only_in_leap_years(self):
        status, _ = self.call("POST", "/api/payments", self.payment(date="2028-02-29"))
        self.assertEqual(status, 200)
        status, body = self.call("POST", "/api/payments", self.payment(date="2027-02-29"))
        self.assert_rejected(status, body, "date")

    def test_overlong_note_is_rejected(self):
        status, body = self.call("POST", "/api/payments", self.payment(note="n" * 61))
        self.assert_rejected(status, body, "Note", "60")

    def test_non_text_note_is_rejected(self):
        status, body = self.call("POST", "/api/payments", self.payment(note=["a"]))
        self.assert_rejected(status, body, "Note")


class FeeValidationTests(AssertRejectedMixin, ServerTestCase):
    def setUp(self):
        super().setUp()
        self.card = self.post_card(balance=500)

    def fee(self, **overrides):
        payload = {"cardId": self.card["id"], "amount": 39, "date": "2026-06-10", "type": "late_fee",
                   "note": "", "adjustBalance": True}
        payload.update(overrides)
        return payload

    def test_unknown_fee_type_is_rejected(self):
        for value in ["bogus", "", "constructor", "__proto__"]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/fees", self.fee(type=value))
                self.assert_rejected(status, body, "Fee type")

    def test_adjust_balance_must_be_a_real_boolean(self):
        # The string "false" is truthy in Python, so it used to increase the balance.
        for value in ["false", 0, None, "yes"]:
            with self.subTest(value=value):
                status, body = self.call("POST", "/api/fees", self.fee(adjustBalance=value))
                self.assert_rejected(status, body, "adjustBalance")
        self.assertEqual(self.balance_now(), 500)

    def test_fee_date_must_be_a_real_date(self):
        status, body = self.call("POST", "/api/fees", self.fee(date="2026-02-31"))
        self.assert_rejected(status, body, "date")

    def test_fee_amount_must_be_positive_and_exact(self):
        status, body = self.call("POST", "/api/fees", self.fee(amount=0))
        self.assert_rejected(status, body, "greater than zero")
        status, body = self.call("POST", "/api/fees", self.fee(amount=1.234))
        self.assert_rejected(status, body, "two decimal places")

    def test_overlong_fee_note_is_rejected(self):
        status, body = self.call("POST", "/api/fees", self.fee(note="x" * 61))
        self.assert_rejected(status, body, "Note")

    def test_missing_type_is_rejected(self):
        payload = self.fee()
        del payload["type"]
        status, body = self.call("POST", "/api/fees", payload)
        self.assert_rejected(status, body, "Fee type")

    def balance_now(self):
        return self.call("GET", "/api/state")[1]["cards"][0]["balance"]


class BodyValidationTests(AssertRejectedMixin, ServerTestCase):
    def test_json_array_body_is_rejected_with_400(self):
        status, body = self.call("POST", "/api/cards", raw=b"[1, 2]", headers={"Content-Type": "application/json"})
        self.assert_rejected(status, body, "JSON object")

    def test_json_scalar_body_is_rejected_with_400(self):
        status, body = self.call("POST", "/api/payments", raw=b'"hello"',
                                 headers={"Content-Type": "application/json"})
        self.assert_rejected(status, body, "JSON object")

    def test_invalid_utf8_body_is_reported_as_invalid_json(self):
        status, body = self.call("POST", "/api/cards", raw=b'{"name":"\xff"}',
                                 headers={"Content-Type": "application/json"})
        self.assertEqual(body, {"error": "Invalid JSON payload."})
        self.assertEqual(status, 400)

    def test_nan_literal_in_json_is_invalid_json(self):
        status, body = self.call("POST", "/api/cards", raw=b'{"name":"A","balance":NaN}',
                                 headers={"Content-Type": "application/json"})
        self.assertEqual(status, 400)
        self.assertEqual(body, {"error": "Invalid JSON payload."})

    def test_oversized_body_is_rejected_with_413(self):
        big = json.dumps({"name": "A" * (2 * 1024 * 1024), "issuer": "B"}).encode()
        status, body = self.call("POST", "/api/cards", raw=big, headers={"Content-Type": "application/json"})
        self.assertEqual(status, 413)
        self.assertIn("error", body)

    def test_non_numeric_content_length_is_rejected_with_a_clear_message(self):
        status, body = self.call("POST", "/api/cards", raw=b"{}",
                                 headers={"Content-Type": "application/json", "Content-Length": "abc"})
        self.assert_rejected(status, body, "Content-Length")


if __name__ == "__main__":
    unittest.main()
