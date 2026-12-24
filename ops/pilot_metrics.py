"""Offline P7 pilot report. No DB, network, customer identifiers or telemetry."""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from uuid import UUID

PATHS = ("inquiry", "order")
MODES = ("live", "demo", "test")
DEADLINES = ("cash_reservation", "transfer", "receipt_review", "offer_validity",
             "individual_payment", "pickup")
BOT_KINDS = ("new", "existing")
STAGES = ("setup_started", "panel_entered", "product_saved", "inquiry_form_saved",
          "opened")
BOT_STAGES = ("bot_started", "bot_confirmed", "bot_opened", "bot_tested")
EXERCISES = ("first_sample", "test", "change_setting")
ARMS = ("A", "B", "unassigned")
DEADLINE_STAGES = ("deadline_started", "deadline_finished", "late_payment",
                   "reservation_expired", "review_failed", "deadline_extended")
SERVICES = ("cash", "transfer", "click", "telegram", "pickup", "delivery")
SERVICE_STAGES = ("service_attempted", "service_succeeded", "service_uncertain",
                  "service_reconciled", "service_retried")
MODULES = ("catalog", "inventory", "reservations", "messages", "delivery",
           "orders", "finance", "settings")
HELP_STAGES = ("setup", "catalog", "bot", "checkout", "payment", "delivery",
               "settings", "offer", "other")
CODES = ("unavailable", "invalid", "denied", "timeout", "uncertain", "other")
BASE = frozenset(("event_id", "store_id", "at", "mode", "path", "kind"))
SUBJECT = frozenset(("subject_id",))
FIELDS = {kind: frozenset() for kind in STAGES}
FIELDS["setup_started"] = {"arm"}
FIELDS.update({kind: SUBJECT | {"bot_kind"} for kind in BOT_STAGES})
FIELDS.update({kind: SUBJECT | {"deadline"} for kind in DEADLINE_STAGES})
FIELDS.update({kind: SUBJECT | {"service"} for kind in SERVICE_STAGES})
FIELDS.update({kind: SUBJECT for kind in (
    "inquiry_received", "inquiry_answered", "offer_sent", "offer_accepted",
    "cart_started", "cart_abandoned", "order_received", "order_completed")})
FIELDS["payment_confirmed"] = SUBJECT | {"amount_minor"}
FIELDS["exercise_completed"] = {"exercise", "unaided"}
FIELDS["help_requested"] = {"stage"}
FIELDS["module_disabled"] = {"module"}
FIELDS["module_missing"] = {"module"}
FIELDS["service_error"] = SUBJECT | {"service", "error_code"}
# Linking conversion between stages is possible only with the same opaque
# correlation UUID, not a person's identity, username or chat content.
FIELDS["inquiry_to_offer"] = SUBJECT
FIELDS["offer_to_order"] = SUBJECT
FIELDS["cart_to_order"] = SUBJECT


class InvalidEvent(ValueError):
    """Deliberately does not echo input or untrusted field names."""


def timestamp(value: object) -> datetime:
    if not isinstance(value, str) or len(value) > 40:
        raise InvalidEvent("invalid timestamp")
    try:
        result = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if result.tzinfo is None or result.utcoffset() is None:
            raise ValueError
        return result.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise InvalidEvent("invalid timestamp") from None


def opaque(value: object) -> str:
    if not isinstance(value, str) or len(value) != 36:
        raise InvalidEvent("invalid opaque ID")
    try:
        result = UUID(value)
    except ValueError:
        raise InvalidEvent("invalid opaque ID") from None
    if result.int == 0 or str(result) != value:
        raise InvalidEvent("invalid opaque ID")
    return value


def enum(value: object, options: tuple[str, ...]) -> str:
    if not isinstance(value, str) or value not in options:
        raise InvalidEvent("invalid enumerated value")
    return value


@dataclass(frozen=True)
class Event:
    event_id: str
    store_id: str
    at: datetime
    mode: str
    path: str
    kind: str
    subject_id: str = ""
    dimension: str = ""
    amount_minor: int = 0
    unaided: bool = False

    @classmethod
    def parse(cls, raw: object) -> Event:
        if not isinstance(raw, dict):
            raise InvalidEvent("event must be an object")
        kind = raw.get("kind")
        if not isinstance(kind, str) or kind not in FIELDS:
            raise InvalidEvent("unknown event kind")
        if set(raw) != BASE | FIELDS[kind]:
            raise InvalidEvent("unexpected or missing event field")
        dimension = ""
        for field, choices in (
            ("bot_kind", BOT_KINDS), ("deadline", DEADLINES), ("service", SERVICES),
            ("exercise", EXERCISES), ("stage", HELP_STAGES), ("module", MODULES),
            ("arm", ARMS),
        ):
            if field in raw:
                dimension = enum(raw[field], choices)
        if "error_code" in raw:
            # Only fixed operational codes are accepted; no provider strings.
            dimension += ":" + enum(raw["error_code"], CODES)
        amount = raw.get("amount_minor", 0)
        if "amount_minor" in raw and (type(amount) is not int or not 0 < amount <= 10**15):
            raise InvalidEvent("invalid UZS minor receipt amount")
        if "unaided" in raw and type(raw["unaided"]) is not bool:
            raise InvalidEvent("invalid exercise result")
        return cls(opaque(raw["event_id"]), opaque(raw["store_id"]),
                   timestamp(raw["at"]), enum(raw["mode"], MODES),
                   enum(raw["path"], PATHS), kind,
                   opaque(raw["subject_id"]) if "subject_id" in raw else "",
                   dimension, amount, raw.get("unaided", False))


def ratio(numerator: int, denominator: int) -> dict:
    return {"numerator": numerator, "denominator": denominator,
            "rate": round(numerator / denominator, 6) if denominator else None}


def times(values: list[float]) -> dict:
    """Nearest-rank p90, ordinary median; values are seconds, no missing=0."""
    data = sorted(values)
    n = len(data)
    if not n:
        return {"count": 0, "median_seconds": None, "p90_seconds": None}
    return {"count": n, "median_seconds": round((data[(n - 1)//2] + data[n//2])/2, 3),
            "p90_seconds": round(data[math.ceil(.9*n)-1], 3)}


def first(rows: list[Event], kinds: tuple[str, ...], after: datetime,
          until: datetime) -> datetime | None:
    return next((e.at for e in rows if e.kind in kinds and after <= e.at <= until), None)


def unique_events(raw: list[object], mode: str, cutoff: datetime) -> tuple[list[Event], dict]:
    seen: dict[str, Event] = {}
    # Same logical operation may be redelivered using another event ID. Keep
    # its earliest timestamp, but reject contradictory monetary evidence.
    logical: dict[tuple, Event] = {}
    exclusions = {"duplicate_event_ids": 0, "logical_replays": 0,
                  "other_modes": 0, "after_cutoff": 0}
    receipt_paths: dict[tuple[str, str], str] = {}
    setup_arms: dict[tuple[str, str], str] = {}
    bot_kinds: dict[tuple[str, str, str], str] = {}
    for item in raw:
        e = Event.parse(item)
        prior = seen.get(e.event_id)
        if prior is not None:
            if prior != e:
                raise InvalidEvent("conflicting duplicate event ID")
            exclusions["duplicate_event_ids"] += 1
            continue
        seen[e.event_id] = e
        if e.mode != mode:
            exclusions["other_modes"] += 1
            continue
        if e.at > cutoff:
            exclusions["after_cutoff"] += 1
            continue
        if e.kind == "setup_started":
            key = (e.store_id, e.path)
            if key in setup_arms and setup_arms[key] != e.dimension:
                raise InvalidEvent("conflicting setup cohort")
            setup_arms[key] = e.dimension
        if e.kind in BOT_STAGES:
            key = (e.store_id, e.path, e.subject_id)
            if key in bot_kinds and bot_kinds[key] != e.dimension:
                raise InvalidEvent("conflicting bot attempt type")
            bot_kinds[key] = e.dimension
        if e.kind == "payment_confirmed":
            receipt = (e.store_id, e.subject_id)
            if receipt in receipt_paths and receipt_paths[receipt] != e.path:
                raise InvalidEvent("conflicting receipt path")
            receipt_paths[receipt] = e.path
        # Store/path/subject are the tenant and operation boundary.
        # Extensions and retries are distinct events, not just a status.
        repeated_actions = ("deadline_extended", "service_retried", "service_error")
        if e.subject_id and e.kind not in repeated_actions:
            key = (e.store_id, e.path, e.subject_id, e.kind, e.dimension)
            prior = logical.get(key)
            if prior:
                if prior.amount_minor != e.amount_minor:
                    raise InvalidEvent("conflicting receipt replay")
                exclusions["logical_replays"] += 1
                if prior.at <= e.at:
                    continue
            logical[key] = e
        else:
            logical[(e.event_id,)] = e
    return sorted(logical.values(), key=lambda e: (e.at, e.event_id)), exclusions


def linked(rows: list[Event], kinds: tuple[str, ...], after: datetime,
           cutoff: datetime) -> list[datetime]:
    dates = []
    for kind in kinds:
        value = first(rows, (kind,), after, cutoff)
        if value is None:
            break
        dates.append(value)
        after = value
    return dates


def report(raw: list[object], mode: str, cutoff: datetime) -> dict:
    enum(mode, MODES)
    if cutoff.tzinfo is None or cutoff.utcoffset() is None:
        raise InvalidEvent("cutoff needs a timezone")
    cutoff = cutoff.astimezone(timezone.utc)
    events, excluded = unique_events(raw, mode, cutoff)
    stores: dict[tuple[str, str], list[Event]] = defaultdict(list)
    for event in events:
        stores[(event.store_id, event.path)].append(event)
    day, week = timedelta(hours=24), timedelta(days=7)
    result = {"mode": mode, "synthetic": mode != "live",
              "cutoff": cutoff.isoformat(), "input_count": len(raw),
              "accepted_events": len(events), "distinct_stores": len({e.store_id for e in events}),
              "excluded": excluded, "paths": {}}
    for path in PATHS:
        cohort = {store: rows for (store, p), rows in stores.items() if p == path}
        starts, panels, mature24, opened24, mature7, used7 = 0, 0, 0, 0, 0, 0
        first_times: list[float] = []
        exercise_stores = 0
        exercise_counts = Counter()
        help_stages, disabled, missing = Counter(), Counter(), Counter()
        unlinked = 0
        arm_counts: dict[str, Counter] = {arm: Counter() for arm in ARMS}
        for rows in cohort.values():
            setup = first(rows, ("setup_started",), datetime.min.replace(tzinfo=timezone.utc), cutoff)
            if setup is None:
                unlinked += 1
                continue
            starts += 1
            # Cohort arm is assigned at the first setup; retries cannot move
            # an existing shop to another arm.
            arm = next(e.dimension for e in rows if e.kind == "setup_started")
            counts = arm_counts[arm]
            counts["stores"] += 1
            if first(rows, ("panel_entered",), setup, cutoff):
                panels += 1
            useful = first(rows, ("product_saved", "inquiry_form_saved"), setup, cutoff)
            if useful:
                first_times.append((useful - setup).total_seconds())
            opened = first(rows, ("opened",), setup, cutoff)
            if setup + day <= cutoff:
                mature24 += 1
                counts["mature24"] += 1
                if opened and opened <= setup + day:
                    opened24 += 1
                    counts["opened24"] += 1
            if opened and opened + week <= cutoff:
                mature7 += 1
                counts["mature7"] += 1
                use = ("inquiry_answered",) if path == "inquiry" else ("order_received",)
                if first(rows, use, opened, opened + week):
                    used7 += 1
                    counts["used7"] += 1
            exercises = {e.dimension for e in rows if e.kind == "exercise_completed"
                         and e.unaided and setup <= e.at <= cutoff}
            exercise_counts.update(exercises)
            if set(EXERCISES) <= exercises:
                exercise_stores += 1
            # Count stores (not taps) for each first-week help/module outcome.
            for kind, counts in (("help_requested", help_stages),
                                 ("module_disabled", disabled), ("module_missing", missing)):
                counts.update({e.dimension for e in rows if e.kind == kind
                               and setup <= e.at <= min(cutoff, setup + week)})
        path_events = [e for e in events if e.path == path]
        subjects: dict[tuple[str, str], list[Event]] = defaultdict(list)
        for e in path_events:
            if e.subject_id:
                subjects[(e.store_id, e.subject_id)].append(e)
        bots = {}
        for bot in BOT_KINDS:
            counts: Counter = Counter()
            stages_by_store: dict[str, int] = defaultdict(int)
            for (store, _), rows in subjects.items():
                selected = [e for e in rows if e.kind in BOT_STAGES and e.dimension == bot]
                if not selected:
                    continue
                reached = linked(selected, BOT_STAGES,
                                 datetime.min.replace(tzinfo=timezone.utc), cutoff)
                for stage in BOT_STAGES[:len(reached)]:
                    counts[stage] += 1
                stages_by_store[store] = max(stages_by_store[store], len(reached))
            bots[bot] = {
                "attempts": {stage: counts[stage] for stage in BOT_STAGES},
                "stores": {stage: sum(n > i for n in stages_by_store.values())
                           for i, stage in enumerate(BOT_STAGES)},
                "completion": ratio(counts["bot_tested"], counts["bot_started"]),
            }
        deadlines = {}
        for deadline in DEADLINES:
            started, completed, waits, pending_ages = 0, 0, [], []
            outcomes, outcome_events = Counter(), Counter()
            for rows in subjects.values():
                selected = [e for e in rows if e.dimension == deadline
                            and e.kind in DEADLINE_STAGES]
                start = first(selected, ("deadline_started",),
                              datetime.min.replace(tzinfo=timezone.utc), cutoff)
                if start is None:
                    if selected:
                        outcomes["orphan_subjects"] += 1
                    continue
                started += 1
                finish = first(selected, ("deadline_finished",), start, cutoff)
                if finish:
                    completed += 1
                    waits.append((finish - start).total_seconds())
                else:
                    pending_ages.append((cutoff - start).total_seconds())
                for kind in DEADLINE_STAGES[2:]:
                    n = sum(e.kind == kind and start <= e.at <= cutoff for e in selected)
                    if n:
                        outcomes[kind] += 1
                        outcome_events[kind] += n
            deadlines[deadline] = {
                "started": started, "completed": completed, "waiting": started-completed,
                "completed_wait": times(waits), "open_age": times(pending_ages),
                "affected_subjects": {k: outcomes[k] for k in DEADLINE_STAGES[2:]},
                "event_counts": {k: outcome_events[k] for k in DEADLINE_STAGES[2:]},
                "orphan_subjects": outcomes["orphan_subjects"],
            }
        services = {}
        for service in SERVICES:
            counter, reconciled = Counter(), []
            for rows in subjects.values():
                selected = [e for e in rows if e.dimension == service
                            and e.kind in SERVICE_STAGES]
                begin = first(selected, ("service_attempted",),
                              datetime.min.replace(tzinfo=timezone.utc), cutoff)
                if begin is None:
                    continue
                counter["service_attempted"] += 1
                for kind in SERVICE_STAGES[1:]:
                    if first(selected, (kind,), begin, cutoff):
                        counter[kind] += 1
                counter["retry_events"] += sum(e.kind == "service_retried" and e.at >= begin
                                               for e in selected)
                unknown = first(selected, ("service_uncertain",), begin, cutoff)
                if unknown:
                    resolved = first(selected, ("service_reconciled",), unknown, cutoff)
                    if resolved:
                        reconciled.append((resolved - unknown).total_seconds())
                    else:
                        counter["unresolved_uncertain"] += 1
            services[service] = {**{k: counter[k] for k in SERVICE_STAGES},
                                 "retry_events": counter["retry_events"],
                                 "unresolved_uncertain": counter["unresolved_uncertain"],
                                 "resolution_time": times(reconciled),
                                 "error_events": {code: sum(
                                     e.kind == "service_error" and
                                     e.dimension == service + ":" + code
                                     for e in path_events) for code in CODES}}
        conversion = {}
        for start_kind, end_kind in (("inquiry_received", "inquiry_to_offer"),
                                     ("offer_sent", "offer_to_order"),
                                     ("cart_started", "cart_to_order")):
            started, converted = 0, 0
            for rows in subjects.values():
                reached = linked(rows, (start_kind, end_kind),
                                 datetime.min.replace(tzinfo=timezone.utc), cutoff)
                started += bool(reached)
                converted += len(reached) == 2
            conversion[end_kind] = ratio(converted, started)
        business = {kind: sum(e.kind == kind for e in path_events) for kind in (
            "inquiry_received", "inquiry_answered", "offer_sent", "offer_accepted",
            "cart_started", "cart_abandoned", "order_received", "order_completed",
            "payment_confirmed")}
        business["gross_confirmed_receipts_uzs_minor"] = sum(
            e.amount_minor for e in path_events if e.kind == "payment_confirmed")
        complete_times = []
        for rows in subjects.values():
            reached = linked(rows, ("order_received", "order_completed"),
                             datetime.min.replace(tzinfo=timezone.utc), cutoff)
            if len(reached) == 2:
                complete_times.append((reached[1]-reached[0]).total_seconds())
        business["order_completion_time"] = times(complete_times)
        result["paths"][path] = {
            "cohort_stores": starts, "stores_without_setup_start": unlinked,
            "hypothesis_arms": {arm: {
                "stores": c["stores"],
                "opened_within_24h": ratio(c["opened24"], c["mature24"]),
                "used_within_7d": ratio(c["used7"], c["mature7"]),
            } for arm, c in arm_counts.items()},
            "panel_reached": ratio(panels, starts), "first_useful_result": times(first_times),
            "opened_within_24h": ratio(opened24, mature24),
            "used_within_7d": ratio(used7, mature7),
            "unaided_exercises": {"all_three_stores": exercise_stores,
                                   "per_exercise_stores": dict(exercise_counts)},
            "help_first_week_stores": dict(help_stages),
            "disabled_modules_first_week_stores": dict(disabled),
            "missing_modules_first_week_stores": dict(missing),
            "bot_funnel": bots, "deadlines": deadlines,
            "services": services, "conversion": conversion, "business": business,
        }
    return result


def strict_object(pairs: list[tuple]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise InvalidEvent("duplicate JSON key")
        result[key] = value
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=MODES, required=True)
    parser.add_argument("--cutoff", required=True, help="ISO 8601 timestamp with offset")
    parser.add_argument("input", help="local JSONL file; no stdin or remote URLs")
    args = parser.parse_args()
    try:
        cutoff = timestamp(args.cutoff)
        with open(args.input, encoding="utf-8") as stream:
            data = []
            for line in stream:
                if len(line) > 16384 or len(data) >= 100000:
                    raise InvalidEvent("input limit exceeded")
                if line.strip():
                    data.append(json.loads(line, object_pairs_hook=strict_object))
        result = report(data, args.mode, cutoff)
    except (OSError, UnicodeError, ValueError, OverflowError, RecursionError):
        # No file paths, PII or raw provider error content emitted.
        print("Invalid pilot input: check the documented schema and cutoff.", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
