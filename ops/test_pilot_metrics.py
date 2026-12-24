"""Synthetic P7 measurements; no seller or user observation is represented."""
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from pilot_metrics import DEADLINES, EXERCISES, InvalidEvent, report, times

START = datetime(2026, 12, 20, 9, tzinfo=timezone.utc)
CUTOFF = START + timedelta(days=9)


def ident(n):
    return str(UUID(int=n))


class Synthetic:
    def __init__(self):
        self.events = []

    def add(self, *, store=1, path="order", hours=0, mode="test",
            kind, subject=None, **fields):
        event = dict(event_id=ident(1000 + len(self.events)), store_id=ident(store),
                     at=(START + timedelta(hours=hours)).isoformat(),
                     mode=mode, kind=kind, path=path, **fields)
        if subject is not None:
            event["subject_id"] = ident(subject)
        self.events.append(event)
        return event

    def results(self, mode="test"):
        return report(self.events, mode, CUTOFF)


class PilotMetrics(unittest.TestCase):
    def test_cohort_maturity_and_exercises(self):
        s = Synthetic()
        # Five hypothetical stores; the fifth joined less than 24h ago.
        for store, arm in enumerate(("A", "A", "B", "B", "B"), 1):
            start = 210 if store == 5 else 0
            s.add(store=store, kind="setup_started", arm=arm, hours=start)
            s.add(store=store, kind="panel_entered", hours=start + 1)
            s.add(store=store, kind="product_saved", hours=start + store)
            for exercise in EXERCISES:
                s.add(store=store, kind="exercise_completed", exercise=exercise,
                      unaided=True, hours=start + store)
        s.add(store=1, kind="opened", hours=2)
        s.add(store=2, kind="opened", hours=25)
        s.add(store=3, kind="opened", hours=1)
        s.add(store=4, kind="opened", hours=100)
        s.add(store=5, kind="opened", hours=213)
        s.add(store=1, kind="order_received", subject=91, hours=12)
        s.add(store=2, kind="order_received", subject=92, hours=194)  # after 7d
        s.add(store=3, kind="order_received", subject=93, hours=0)  # before opening
        s.add(store=4, kind="order_received", subject=94, hours=102)  # immature 7d
        s.add(store=5, kind="order_received", subject=95, hours=214)
        s.add(store=1, kind="help_requested", stage="settings", hours=3)
        s.add(store=1, kind="help_requested", stage="settings", hours=4)
        s.add(store=2, kind="module_disabled", module="messages", hours=4)
        s.add(store=3, kind="module_missing", module="delivery", hours=169)
        out = s.results()
        order = out["paths"]["order"]
        self.assertTrue(out["synthetic"])
        self.assertEqual(order["cohort_stores"], 5)
        self.assertEqual(order["panel_reached"]["rate"], 1)
        self.assertEqual(order["opened_within_24h"], dict(numerator=2, denominator=4, rate=.5))
        self.assertEqual(order["used_within_7d"], dict(numerator=1, denominator=3, rate=.333333))
        self.assertEqual(order["first_useful_result"], dict(count=5, median_seconds=10800, p90_seconds=18000))
        self.assertEqual(order["unaided_exercises"]["all_three_stores"], 5)
        self.assertEqual(order["help_first_week_stores"], {"settings": 1})
        self.assertEqual(order["disabled_modules_first_week_stores"], {"messages": 1})
        self.assertEqual(order["missing_modules_first_week_stores"], {})
        self.assertEqual(order["hypothesis_arms"]["A"]["opened_within_24h"]["rate"], .5)
        self.assertEqual(order["hypothesis_arms"]["B"]["opened_within_24h"]["denominator"], 2)
        self.assertIsNone(out["paths"]["inquiry"]["opened_within_24h"]["rate"])
        self.assertEqual(s.results("live")["accepted_events"], 0)

    def test_business_counts_dedup_cutoff_and_mode(self):
        s = Synthetic()
        for n in range(10):
            s.add(kind="inquiry_received", path="inquiry", subject=100+n, hours=1)
        for n in range(3):
            s.add(kind="order_received", subject=200+n, hours=2)
        payment = s.add(kind="payment_confirmed", subject=301, amount_minor=450000, hours=3)
        s.add(kind="payment_confirmed", subject=302, amount_minor=550000, hours=3)
        s.events.append(payment.copy())  # identical event ID
        s.add(kind="payment_confirmed", subject=301, amount_minor=450000, hours=4)
        s.add(kind="order_received", subject=203, mode="demo")
        s.add(kind="order_received", subject=204, mode="live")
        s.add(kind="order_received", subject=205, hours=217)
        s.add(kind="order_completed", subject=200, hours=3)
        out = s.results()
        self.assertEqual(out["paths"]["inquiry"]["business"]["inquiry_received"], 10)
        money = out["paths"]["order"]["business"]
        self.assertEqual(money["order_received"], 3)
        self.assertEqual(money["payment_confirmed"], 2)
        self.assertEqual(money["gross_confirmed_receipts_uzs_minor"], 1000000)
        self.assertEqual(money["order_completion_time"]["median_seconds"], 3600)
        self.assertEqual(out["excluded"], dict(duplicate_event_ids=1, logical_replays=1,
                                               other_modes=2, after_cutoff=1))
        self.assertEqual(s.results("live")["paths"]["order"]["business"]["order_received"], 1)
        s.add(kind="payment_confirmed", subject=301, amount_minor=1, hours=5)
        with self.assertRaises(InvalidEvent):
            s.results()

    def test_flow_is_sorted_and_not_linked_across_store_or_attempt(self):
        s = Synthetic()
        stages = ("bot_started", "bot_confirmed", "bot_opened", "bot_tested")
        for i, kind in enumerate(stages):
            s.add(kind=kind, bot_kind="existing", subject=300, hours=i)
        s.add(kind="bot_started", bot_kind="new", subject=301)
        s.add(kind="bot_tested", bot_kind="new", subject=301, hours=1)  # skip confirmation
        s.add(kind="bot_confirmed", bot_kind="new", subject=301, store=2, hours=1)
        s.add(kind="bot_opened", bot_kind="new", subject=302, hours=2)
        s.add(kind="bot_confirmed", bot_kind="new", subject=301, hours=-1)
        s.add(kind="inquiry_received", subject=900)
        s.add(kind="inquiry_to_offer", subject=900, hours=1)
        s.add(kind="offer_sent", subject=901, hours=2)
        s.add(kind="offer_to_order", subject=901, store=2, hours=3)
        s.add(kind="cart_started", subject=902)
        s.add(kind="cart_to_order", subject=902, hours=1)
        s.events.reverse()
        out = s.results()["paths"]["order"]
        self.assertEqual(out["bot_funnel"]["existing"]["completion"]["rate"], 1)
        self.assertEqual(out["bot_funnel"]["new"]["attempts"],
                         dict(bot_started=1, bot_confirmed=0, bot_opened=0, bot_tested=0))
        self.assertEqual(out["conversion"]["inquiry_to_offer"]["rate"], 1)
        self.assertEqual(out["conversion"]["offer_to_order"]["rate"], 0)
        self.assertEqual(out["conversion"]["cart_to_order"]["rate"], 1)

    def test_six_deadlines_and_service_uncertainty(self):
        s = Synthetic()
        for i, deadline in enumerate(DEADLINES):
            s.add(kind="deadline_started", deadline=deadline, subject=400+i)
            if i != 5:
                s.add(kind="deadline_finished", deadline=deadline, subject=400+i, hours=i+1)
        s.add(kind="deadline_extended", deadline=DEADLINES[0], subject=400, hours=.5)
        s.add(kind="deadline_extended", deadline=DEADLINES[0], subject=400, hours=.7)
        s.add(kind="late_payment", deadline=DEADLINES[1], subject=401, hours=5)
        s.add(kind="review_failed", deadline=DEADLINES[2], subject=402, hours=2)
        s.add(kind="reservation_expired", deadline=DEADLINES[0], subject=499, hours=10)
        for k, hour in (("service_attempted", 0), ("service_uncertain", 1),
                        ("service_retried", 2), ("service_retried", 3),
                        ("service_reconciled", 4), ("service_succeeded", 5)):
            s.add(kind=k, service="click", subject=700, hours=hour)
        s.add(kind="service_error", service="click", error_code="uncertain", subject=700)
        s.add(kind="service_attempted", service="transfer", subject=701)
        s.add(kind="service_uncertain", service="transfer", subject=701, hours=1)
        out = s.results()["paths"]["order"]
        self.assertEqual(set(out["deadlines"]), set(DEADLINES))
        self.assertEqual(out["deadlines"]["cash_reservation"]["event_counts"]["deadline_extended"], 2)
        self.assertEqual(out["deadlines"]["cash_reservation"]["affected_subjects"]["deadline_extended"], 1)
        self.assertEqual(out["deadlines"]["cash_reservation"]["orphan_subjects"], 1)
        self.assertEqual(out["deadlines"]["transfer"]["affected_subjects"]["late_payment"], 1)
        self.assertEqual(out["deadlines"]["receipt_review"]["affected_subjects"]["review_failed"], 1)
        self.assertEqual(out["deadlines"]["pickup"]["waiting"], 1)
        self.assertIsNone(out["deadlines"]["pickup"]["completed_wait"]["median_seconds"])
        self.assertEqual(out["services"]["click"]["resolution_time"]["median_seconds"], 10800)
        self.assertEqual(out["services"]["click"]["retry_events"], 2)
        self.assertEqual(out["services"]["transfer"]["unresolved_uncertain"], 1)
        self.assertEqual(out["services"]["click"]["unresolved_uncertain"], 0)
        self.assertEqual(out["services"]["click"]["error_events"]["uncertain"], 1)

    def test_strict_fields_conflicts_timezone_and_no_raw_error(self):
        s = Synthetic()
        sample = s.add(kind="setup_started", arm="A")
        for changes in (
            {"phone": "+998901234567"}, {"chat": "private"}, {"token": "secret"},
            {"store_id": "phone"}, {"at": "2026-12-20T09:00:00"},
            {"mode": "unknown"}, {"kind": "untrusted"},
            {"arm": "private name"},
        ):
            with self.subTest(changes=list(changes)), self.assertRaises(InvalidEvent):
                report([{**sample, **changes}], "test", CUTOFF)
        with self.assertRaises(InvalidEvent):
            report([sample, {**sample, "arm": "B"}], "test", CUTOFF)
        with self.assertRaises(InvalidEvent):
            report([sample], "test", CUTOFF.replace(tzinfo=None))
        with self.assertRaises(InvalidEvent):
            report([sample, {**sample, "event_id": ident(999), "arm": "B"}],
                   "test", CUTOFF)
        s.add(kind="payment_confirmed", subject=250, amount_minor=1)
        s.add(kind="payment_confirmed", path="inquiry", subject=250, amount_minor=1)
        with self.assertRaises(InvalidEvent):
            s.results()
        script = Path(__file__).with_name("pilot_metrics.py")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/"fixture.jsonl"
            path.write_text(json.dumps({**sample, "phone": "never-print-me"}))
            result = subprocess.run([sys.executable, str(script), "--mode", "test",
                                     "--cutoff", CUTOFF.isoformat(), str(path)],
                                    capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 2)
            self.assertNotIn("never-print-me", result.stderr+result.stdout)
            path.write_text('{"event_id":"one","event_id":"two"}')
            result = subprocess.run([sys.executable, str(script), "--mode", "test",
                                     "--cutoff", CUTOFF.isoformat(), str(path)],
                                    capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 2)
            path.write_text(json.dumps(sample)+"\n")
            result = subprocess.run([sys.executable, str(script), "--mode", "test",
                                     "--cutoff", CUTOFF.isoformat(), str(path)],
                                    capture_output=True, text=True, check=False)
            self.assertEqual(result.returncode, 0)
            self.assertEqual(json.loads(result.stdout)["accepted_events"], 1)

    def test_median_and_nearest_rank(self):
        self.assertEqual(times([])["count"], 0)
        self.assertEqual(times([4, 1, 3, 2]), dict(count=4, median_seconds=2.5, p90_seconds=4))


if __name__ == "__main__":
    unittest.main()
