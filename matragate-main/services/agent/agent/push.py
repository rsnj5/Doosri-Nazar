"""Reminder push notifications (REQ-16).

When a parent sets a next-dose reminder, the API creates a one-time
EventBridge Scheduler schedule that invokes the push sender Lambda at the due
time. The sender re-reads the reminder: if a parent already marked it Given or
Not given, nothing is sent. Otherwise every phone subscribed for that family
gets a Web Push notification. The notification only says the reminder is due;
the dose is checked again in the app before it can be logged.
"""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime, timezone
from typing import Any, Callable

logger = logging.getLogger(__name__)

PUSH_TTL_SECONDS = 30 * 60  # a reminder that cannot be delivered within 30 minutes is stale


def schedule_name(reminder_id: str) -> str:
    return f"rem-{reminder_id}"[:64]


def _scheduler_config() -> tuple[str, str, str] | None:
    group = os.getenv("REMINDER_SCHEDULE_GROUP", "").strip()
    target = os.getenv("REMINDER_SENDER_ARN", "").strip()
    role = os.getenv("REMINDER_SCHEDULER_ROLE_ARN", "").strip()
    return (group, target, role) if group and target and role else None


def _scheduler_client() -> Any:
    import boto3

    return boto3.client("scheduler", region_name=os.getenv("AWS_REGION", "ap-south-1"))


def schedule_reminder_push(
    family_id: str, child_id: str, reminder: dict[str, Any], *, client: Any = None
) -> bool:
    """Best-effort: returns False (reminder still shows in the app) if scheduling is off or fails."""
    config = _scheduler_config()
    if config is None:
        return False
    group, target, role = config
    due = datetime.fromtimestamp(int(reminder["dueEpochSec"]), tz=timezone.utc)
    try:
        (client or _scheduler_client()).create_schedule(
            Name=schedule_name(reminder["reminderId"]),
            GroupName=group,
            ScheduleExpression=f"at({due.strftime('%Y-%m-%dT%H:%M:%S')})",
            ScheduleExpressionTimezone="UTC",
            FlexibleTimeWindow={"Mode": "OFF"},
            ActionAfterCompletion="DELETE",
            Target={
                "Arn": target,
                "RoleArn": role,
                "Input": json.dumps(
                    {"familyId": family_id, "childId": child_id, "reminderId": reminder["reminderId"]}
                ),
                "RetryPolicy": {"MaximumRetryAttempts": 2, "MaximumEventAgeInSeconds": PUSH_TTL_SECONDS},
            },
        )
        return True
    except Exception:  # noqa: BLE001 - the in-app reminder still works without a push
        logger.exception("Could not schedule reminder push")
        return False


def cancel_reminder_push(reminder_id: str, *, client: Any = None) -> None:
    """Best-effort: the sender also skips reminders that are no longer pending."""
    config = _scheduler_config()
    if config is None:
        return
    try:
        (client or _scheduler_client()).delete_schedule(Name=schedule_name(reminder_id), GroupName=config[0])
    except Exception:  # noqa: BLE001
        logger.info("Reminder schedule already gone or not deletable: %s", reminder_id)


def reminder_message(reminder: dict[str, Any]) -> dict[str, Any]:
    amount = reminder.get("proposedAmount")
    unit = reminder.get("proposedUnit")
    amount_text = f"{amount:g} {unit}" if isinstance(amount, (int, float)) and unit else ""
    body = f"{reminder.get('displayName', 'Medicine')} {amount_text}".strip()
    return {
        "title": "Next dose reminder",
        "body": f"{body} is due. Open MatraGate: it checks the dose again before you log it.",
        "tag": f"reminder-{reminder['reminderId']}",
        "url": "/",
    }


class PushGone(Exception):
    """The push service says this subscription no longer exists (HTTP 404/410)."""


def _vapid_private_key() -> str:
    import boto3

    name = os.environ["VAPID_PRIVATE_KEY_PARAM"]
    ssm = boto3.client("ssm", region_name=os.getenv("AWS_REGION", "ap-south-1"))
    return ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"].strip()


def webpush_sender(private_key: str, subject: str) -> Callable[[dict[str, Any], dict[str, Any]], None]:
    from pywebpush import WebPushException, webpush

    def send(subscription: dict[str, Any], message: dict[str, Any]) -> None:
        try:
            webpush(
                subscription_info={
                    "endpoint": subscription["endpoint"],
                    "keys": {"p256dh": subscription["p256dh"], "auth": subscription["auth"]},
                },
                data=json.dumps(message),
                vapid_private_key=private_key,
                vapid_claims={"sub": subject},
                ttl=PUSH_TTL_SECONDS,
                timeout=10,
            )
        except WebPushException as exc:
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status in (404, 410):
                raise PushGone(subscription["subscriptionId"]) from exc
            raise

    return send


def deliver_reminder(
    ledger_client: Any,
    family_id: str,
    child_id: str,
    reminder_id: str,
    send: Callable[[dict[str, Any], dict[str, Any]], None],
) -> dict[str, Any]:
    reminder = ledger_client.get_reminder(family_id, child_id, reminder_id)
    if reminder is None:
        return {"sent": 0, "skipped": "NOT_FOUND"}
    if reminder.get("status") != "pending":
        return {"sent": 0, "skipped": "ALREADY_RESOLVED"}
    message = reminder_message(reminder)
    sent = failed = removed = 0
    for sub in ledger_client.list_push_subscriptions(family_id):
        try:
            send(sub, message)
            sent += 1
        except PushGone:
            ledger_client.delete_push_subscription(family_id, sub["subscriptionId"])
            removed += 1
        except Exception:  # noqa: BLE001 - one bad phone must not stop the others
            logger.exception("Push delivery failed")
            failed += 1
    return {"sent": sent, "failed": failed, "removedExpired": removed}


def sender_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Lambda entrypoint invoked by EventBridge Scheduler."""
    from . import deps

    family_id = str(event["familyId"])
    child_id = str(event["childId"])
    reminder_id = str(event["reminderId"])
    ledger_client = deps.create_default_ledger_client()
    subject = os.getenv("VAPID_SUBJECT", "mailto:alerts@example.invalid")
    result = deliver_reminder(
        ledger_client, family_id, child_id, reminder_id, webpush_sender(_vapid_private_key(), subject)
    )
    logger.info("Reminder push result: %s", result)
    return result
