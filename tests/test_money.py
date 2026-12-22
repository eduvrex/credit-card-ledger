"""Money stays exact: cents do not drift, and an undo always returns the balance to where it was."""

from __future__ import annotations

import unittest

from tests.support import DatabaseTestCase
import server


class ExactCentsTests(DatabaseTestCase):
    def test_many_small_fees_add_up_exactly(self):
        card = self.make_card(balance=0, minimumPayment=0, creditLimit=None, apr=None)
        for _ in range(10):
            server.add_fee({"cardId": card["id"], "amount": 0.10, "date": "2026-06-01", "type": "other"})
        self.assertEqual(self.balance_of(card["id"]), 1.0)

    def test_many_small_payments_clear_the_balance_exactly(self):
        card = self.make_card(balance=0.3, minimumPayment=0, creditLimit=None, apr=None)
        for _ in range(3):
            server.add_payment({"cardId": card["id"], "amount": 0.10, "date": "2026-06-01"})
        self.assertEqual(self.balance_of(card["id"]), 0.0)

    def test_stored_balance_matches_the_entered_decimal(self):
        # Entered as exact text, so no binary floating-point noise can creep in.
        card = self.make_card(balance="0.30")
        self.assertEqual(self.balance_of(card["id"]), 0.3)

    def test_binary_noise_is_refused_rather_than_stored(self):
        # 0.1 + 0.2 arrives as 0.30000000000000004; that is not a cent amount, so it is rejected.
        with self.assertRaises(ValueError):
            self.make_card(balance=0.1 + 0.2)

    def test_undo_restores_the_exact_balance_after_many_operations(self):
        card = self.make_card(balance=1234.56)
        server.add_payment({"cardId": card["id"], "amount": 0.07, "date": "2026-06-01"})
        server.add_fee({"cardId": card["id"], "amount": 0.03, "date": "2026-06-02", "type": "interest"})
        payment_id = server.read_state()["payments"][0]["id"]

        server.delete_payment(payment_id)

        self.assertEqual(self.balance_of(card["id"]), 1234.59)


class OverpaymentTests(DatabaseTestCase):
    """A payment larger than the balance used to be recorded in full while the balance stopped at zero.
    Undoing it then added the whole amount back, so the balance grew above what it was before."""

    def test_payment_larger_than_balance_is_rejected(self):
        card = self.make_card(balance=100)
        with self.assertRaises(ValueError) as context:
            server.add_payment({"cardId": card["id"], "amount": 150, "date": "2026-06-01"})
        self.assertIn("more than the current balance", str(context.exception))
        self.assertEqual(self.balance_of(card["id"]), 100)
        self.assertEqual(server.read_state()["payments"], [])

    def test_payment_equal_to_balance_is_accepted_and_undo_restores_it(self):
        card = self.make_card(balance=100)
        server.add_payment({"cardId": card["id"], "amount": 100, "date": "2026-06-01"})
        self.assertEqual(self.balance_of(card["id"]), 0)

        server.delete_payment(server.read_state()["payments"][0]["id"])
        self.assertEqual(self.balance_of(card["id"]), 100)

    def test_payment_on_a_zero_balance_card_is_rejected(self):
        card = self.make_card(balance=0)
        with self.assertRaises(ValueError):
            server.add_payment({"cardId": card["id"], "amount": 10, "date": "2026-06-01"})


if __name__ == "__main__":
    unittest.main()
