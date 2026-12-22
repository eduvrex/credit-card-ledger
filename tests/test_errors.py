"""Status codes for unknown ids, and robustness when a request is malformed or the server fails."""

from __future__ import annotations

import contextlib
import io
import socket
import unittest
from unittest import mock

from tests.support import ServerTestCase
import server


class UnknownIdTests(ServerTestCase):
    def test_unknown_card_path_ids_return_404(self):
        for method, path in [
            ("DELETE", "/api/cards/does-not-exist"),
            ("POST", "/api/cards/does-not-exist/clear-overdue"),
        ]:
            with self.subTest(method=method, path=path):
                status, body = self.call(method, path)
                self.assertEqual(status, 404)
                self.assertEqual(body, {"error": "Card not found."})

    def test_unknown_payment_and_fee_ids_return_404(self):
        status, body = self.call("DELETE", "/api/payments/nope")
        self.assertEqual((status, body), (404, {"error": "Payment not found."}))
        status, body = self.call("DELETE", "/api/fees/nope")
        self.assertEqual((status, body), (404, {"error": "Fee not found."}))

    def test_payment_for_unknown_card_returns_404(self):
        status, body = self.call("POST", "/api/payments", {"cardId": "ghost", "amount": 10, "date": "2026-06-01"})
        self.assertEqual(status, 404)
        self.assertIn("Card not found", body["error"])

    def test_fee_for_unknown_card_returns_404(self):
        status, body = self.call("POST", "/api/fees", {"cardId": "ghost", "amount": 10, "date": "2026-06-01",
                                                       "type": "other"})
        self.assertEqual(status, 404)
        self.assertIn("Card not found", body["error"])

    def test_unknown_delete_route_returns_json_404(self):
        status, body = self.call("DELETE", "/api/unknown/thing")
        self.assertEqual(status, 404)
        self.assertEqual(body, {"error": "Route not found."})

    def test_unknown_api_get_returns_json_404(self):
        status, body = self.call("GET", "/api/cards")
        self.assertEqual(status, 404)
        self.assertIn("error", body)


class UnexpectedFailureTests(ServerTestCase):
    def test_unexpected_exception_returns_json_500_not_a_dropped_connection(self):
        with mock.patch.object(server, "add_payment", side_effect=RuntimeError("disk on fire")), \
                contextlib.redirect_stderr(io.StringIO()):
            status, body = self.call("POST", "/api/payments", {"cardId": "x", "amount": 5, "date": "2026-06-01"})
        self.assertEqual(status, 500)
        self.assertIn("error", body)
        self.assertNotIn("disk on fire", body["error"], "internal details stay in the server log")

    def test_database_error_returns_json_500(self):
        import sqlite3

        with mock.patch.object(server, "read_state", side_effect=sqlite3.OperationalError("locked")), \
                contextlib.redirect_stderr(io.StringIO()):
            status, body = self.call("GET", "/api/state")
        self.assertEqual(status, 500)
        self.assertIn("error", body)


class RawRequestTests(ServerTestCase):
    def raw_exchange(self, data: bytes, timeout: float = 2.0) -> bytes:
        """Send raw bytes and return whatever comes back before the server closes or the timeout expires."""
        chunks = []
        with socket.create_connection(("127.0.0.1", self.port), timeout=timeout) as connection:
            connection.sendall(data)
            try:
                while True:
                    chunk = connection.recv(65536)
                    if not chunk:
                        break
                    chunks.append(chunk)
            except socket.timeout:
                pass
        return b"".join(chunks)

    def test_negative_content_length_is_rejected_instead_of_hanging(self):
        request = (b"POST /api/cards HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n"
                   b"Content-Length: -1\r\n\r\n{\"name\": \"A\"}")
        response = self.raw_exchange(request)
        self.assertTrue(response.startswith(b"HTTP/1.0 400") or response.startswith(b"HTTP/1.1 400"),
                        f"expected a prompt 400, got: {response[:80]!r}")

    def test_server_survives_a_malformed_request_and_keeps_serving(self):
        self.raw_exchange(b"GARBAGE\r\n\r\n")
        status, _ = self.call("GET", "/api/state")
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()


class StartupTests(unittest.TestCase):
    def test_binding_the_port_does_not_look_up_the_machine_name(self):
        # http.server calls socket.getfqdn() on every bind. On some networks that reverse-DNS lookup
        # takes about 30 seconds, so the server looked hung before printing its address.
        with mock.patch("socket.getfqdn", side_effect=AssertionError("reverse DNS lookup")):
            httpd = server.LedgerHTTPServer(("127.0.0.1", 0), server.FinanceHandler)
        try:
            self.assertEqual(httpd.server_address[0], "127.0.0.1")
            self.assertEqual(httpd.server_name, "127.0.0.1")
        finally:
            httpd.server_close()
