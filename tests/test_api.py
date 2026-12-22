"""HTTP API: success paths, bad JSON and missing fields, for every endpoint."""

from __future__ import annotations

import datetime
import unittest

from tests.support import ServerTestCase


class StateEndpointTests(ServerTestCase):
    def test_empty_state_has_all_collections(self):
        status, state = self.call("GET", "/api/state")
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"], [])
        self.assertEqual(state["payments"], [])
        self.assertEqual(state["fees"], [])
        self.assertTrue(state["dbPath"].endswith(".sqlite3"))
        self.assertNotIn("/", state["dbPath"], "only the file name is exposed, not the full path")

    def test_state_uses_camel_case_keys(self):
        card = self.post_card(creditLimit=None, apr=None)
        self.assertEqual(card["minimumPayment"], 40)
        self.assertEqual(card["dueDay"], 18)
        self.assertIn("overdueClearedThrough", card)
        self.assertIsNone(card["creditLimit"])
        self.assertEqual(card["addedOn"], datetime.date.today().isoformat())


class CardEndpointTests(ServerTestCase):
    def test_create_card_returns_full_state(self):
        status, state = self.call("POST", "/api/cards", {
            "name": "Everyday", "issuer": "Bank", "balance": 300, "minimumPayment": 25,
            "dueDay": 9, "creditLimit": 2000, "apr": 19.5,
        })
        self.assertEqual(status, 200)
        self.assertEqual([card["name"] for card in state["cards"]], ["Everyday"])
        self.assertEqual(state["cards"][0]["apr"], 19.5)

    def test_posting_an_existing_id_updates_the_card(self):
        card = self.post_card(balance=100)
        status, state = self.call("POST", "/api/cards", {
            "id": card["id"], "name": "Renamed", "issuer": "Bank", "balance": 80,
            "minimumPayment": 10, "dueDay": 3, "creditLimit": None, "apr": None,
        })
        self.assertEqual(status, 200)
        self.assertEqual(len(state["cards"]), 1)
        self.assertEqual(state["cards"][0]["name"], "Renamed")
        self.assertEqual(state["cards"][0]["balance"], 80)

    def test_card_with_missing_name_is_rejected(self):
        status, body = self.call("POST", "/api/cards", {"issuer": "Bank", "balance": 1, "minimumPayment": 1, "dueDay": 1})
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_card_with_bad_json_is_rejected(self):
        status, body = self.call("POST", "/api/cards", raw=b"{not json",
                                 headers={"Content-Type": "application/json"})
        self.assertEqual(status, 400)
        self.assertEqual(body, {"error": "Invalid JSON payload."})

    def test_delete_card_removes_it(self):
        card = self.post_card()
        status, state = self.call("DELETE", f"/api/cards/{card['id']}")
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"], [])

    def test_clear_overdue_succeeds_for_existing_card(self):
        card = self.post_card()
        status, state = self.call("POST", f"/api/cards/{card['id']}/clear-overdue")
        self.assertEqual(status, 200)
        self.assertIsNotNone(state["cards"][0]["overdueClearedThrough"])


class PaymentEndpointTests(ServerTestCase):
    def test_add_payment_lowers_balance(self):
        card = self.post_card(balance=600)
        status, state = self.call("POST", "/api/payments", {
            "cardId": card["id"], "amount": 150, "date": "2026-04-10", "note": "Autopay",
        })
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["balance"], 450)
        self.assertEqual(state["payments"][0]["note"], "Autopay")

    def test_delete_payment_restores_balance(self):
        card = self.post_card(balance=600)
        _, state = self.call("POST", "/api/payments", {"cardId": card["id"], "amount": 150, "date": "2026-04-10"})
        payment_id = state["payments"][0]["id"]

        status, state = self.call("DELETE", f"/api/payments/{payment_id}")
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["balance"], 600)
        self.assertEqual(state["payments"], [])

    def test_payment_with_bad_json_is_rejected(self):
        status, body = self.call("POST", "/api/payments", raw=b"[oops",
                                 headers={"Content-Type": "application/json"})
        self.assertEqual(status, 400)
        self.assertEqual(body, {"error": "Invalid JSON payload."})

    def test_payment_missing_card_is_rejected(self):
        status, body = self.call("POST", "/api/payments", {"amount": 20, "date": "2026-04-10"})
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_payment_missing_date_is_rejected(self):
        card = self.post_card()
        status, body = self.call("POST", "/api/payments", {"cardId": card["id"], "amount": 20})
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_zero_payment_is_rejected(self):
        card = self.post_card()
        status, body = self.call("POST", "/api/payments", {"cardId": card["id"], "amount": 0, "date": "2026-04-10"})
        self.assertEqual(status, 400)
        self.assertIn("error", body)


class FeeEndpointTests(ServerTestCase):
    def test_add_fee_adjusts_balance_by_default_and_can_be_removed(self):
        card = self.post_card(balance=200)
        status, state = self.call("POST", "/api/fees", {
            "cardId": card["id"], "amount": 30, "date": "2026-05-08", "type": "late_fee", "note": "Demo",
        })
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["balance"], 230)

        fee_id = state["fees"][0]["id"]
        status, state = self.call("DELETE", f"/api/fees/{fee_id}")
        self.assertEqual(status, 200)
        self.assertEqual(state["cards"][0]["balance"], 200)
        self.assertEqual(state["fees"], [])

    def test_fee_with_empty_body_is_rejected(self):
        status, body = self.call("POST", "/api/fees", raw=b"", headers={"Content-Length": "0"})
        self.assertEqual(status, 400)
        self.assertIn("error", body)

    def test_fee_missing_amount_is_rejected(self):
        card = self.post_card()
        status, body = self.call("POST", "/api/fees", {"cardId": card["id"], "date": "2026-05-08", "type": "other"})
        self.assertEqual(status, 400)
        self.assertIn("error", body)


class OtherRouteTests(ServerTestCase):
    def test_demo_endpoint_loads_demo_data(self):
        status, state = self.call("POST", "/api/demo")
        self.assertEqual(status, 200)
        self.assertEqual(len(state["cards"]), 3)

    def test_unknown_post_route_returns_json_404(self):
        status, body = self.call("POST", "/api/nope", {})
        self.assertEqual(status, 404)
        self.assertEqual(body, {"error": "Route not found."})


if __name__ == "__main__":
    unittest.main()
