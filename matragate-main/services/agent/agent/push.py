"""Reminder and "partner logged a dose" push notifications (REQ-16).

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


def _amount_text(amount: Any, unit: Any, language: str) -> str:
    if not isinstance(amount, (int, float)) or not unit:
        return ""
    if language == "hi":
        return f"{amount:g} गोली" if unit == "tablet" else f"{amount:g} मि.ली."
    if unit == "tablet":
        return f"{amount:g} tablet" if amount == 1 else f"{amount:g} tablets"
    return f"{amount:g} ml"


def reminder_message(reminder: dict[str, Any], language: str = "en") -> dict[str, Any]:
    amount_text = _amount_text(reminder.get("proposedAmount"), reminder.get("proposedUnit"), language)
    if language == "hi":
        what = f"{reminder.get('displayName', 'दवा')} {amount_text}".strip()
        title, body = "अगली खुराक का समय", f"{what} देने का समय है। देने से पहले ऐप खोलें।"
    else:
        what = f"{reminder.get('displayName', 'Medicine')} {amount_text}".strip()
        title, body = "Next dose reminder", f"{what} is due. Open Doosri Nazar before you give it."
    return {"title": title, "body": body, "tag": f"reminder-{reminder['reminderId']}", "url": "/"}


def dose_logged_message(dose: dict[str, Any], language: str = "en") -> dict[str, Any]:
    amount_text = _amount_text(dose.get("proposedAmount"), dose.get("proposedUnit"), language)
    caregiver = str(dose.get("caregiverId") or "")
    if language == "hi":
        who = {"Mom": "माँ", "Dad": "पापा"}.get(caregiver, caregiver or "आपके साथी")
        what = f"{dose.get('displayName', 'एक दवा')} {amount_text}".strip()
        title, body = "खुराक दर्ज हुई", f"{who} ने अभी {what} दर्ज की। कोई और दवा देने से पहले दूसरी नज़र में देखें।"
    else:
        who = caregiver or "Your partner"
        what = f"{dose.get('displayName', 'a medicine')} {amount_text}".strip()
        title, body = "Dose logged", f"{who} just logged {what}. Check Doosri Nazar before giving any other medicine."
    return {"title": title, "body": body, "tag": f"dose-{dose['doseId']}", "url": "/"}


def notify_dose_logged(
    family_id: str, child_id: str, dose_id: str, by_user_id: str, *, client: Any = None
) -> bool:
    """Best-effort async invoke of the push sender; the dose is already logged either way."""
    target = os.getenv("REMINDER_SENDER_ARN", "").strip()
    if not target:
        return False
    try:
        if client is None:
            import boto3

            client = boto3.client("lambda", region_name=os.getenv("AWS_REGION", "ap-south-1"))
        client.invoke(
            FunctionName=target,
            InvocationType="Event",
            Payload=json.dumps(
                {
                    "type": "dose_logged",
                    "familyId": family_id,
                    "childId": child_id,
                    "doseId": dose_id,
                    "byUserId": by_user_id,
                }
            ).encode("utf-8"),
        )
        return True
    except Exception:  # noqa: BLE001
        logger.exception("Could not queue the dose-logged notification")
        return False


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


def _send_to(
    ledger_client: Any,
    family_id: str,
    message: Callable[[str], dict[str, Any]],
    send: Callable[[dict[str, Any], dict[str, Any]], None],
    *,
    skip_user_id: str | None = None,
) -> dict[str, Any]:
    """Sends to every subscribed phone, each in the language that phone chose."""
    sent = failed = removed = 0
    for sub in ledger_client.list_push_subscriptions(family_id):
        if skip_user_id and sub.get("userId") == skip_user_id:
            continue
        try:
            send(sub, message("hi" if sub.get("language") == "hi" else "en"))
            sent += 1
        except PushGone:
            ledger_client.delete_push_subscription(family_id, sub["subscriptionId"])
            removed += 1
        except Exception:  # noqa: BLE001 - one bad phone must not stop the others
            logger.exception("Push delivery failed")
            failed += 1
    return {"sent": sent, "failed": failed, "removedExpired": removed}


def deliver_dose_logged(
    ledger_client: Any,
    family_id: str,
    child_id: str,
    dose_id: str,
    by_user_id: str,
    send: Callable[[dict[str, Any], dict[str, Any]], None],
    *,
    now_epoch_sec: int | None = None,
) -> dict[str, Any]:
    """Tell the other parent's phones; never the phones of the parent who logged it."""
    from . import deps

    ledger = deps.ledger_get_child_ledger(ledger_client, family_id, child_id, now_epoch_sec=now_epoch_sec)
    dose = next((d for d in ledger.get("doses") or [] if d.get("doseId") == dose_id), None)
    if dose is None:
        return {"sent": 0, "skipped": "NOT_FOUND"}
    return _send_to(
        ledger_client, family_id, lambda lang: dose_logged_message(dose, lang), send, skip_user_id=by_user_id
    )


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
    return _send_to(ledger_client, family_id, lambda lang: reminder_message(reminder, lang), send)


def sender_handler(event: dict[str, Any], context: Any = None) -> dict[str, Any]:
    """Lambda entrypoint: reminders (EventBridge Scheduler) and dose-logged events (async invoke)."""
    from . import deps

    family_id = str(event["familyId"])
    child_id = str(event["childId"])
    ledger_client = deps.create_default_ledger_client()
    subject = os.getenv("VAPID_SUBJECT", "mailto:alerts@example.invalid")
    send = webpush_sender(_vapid_private_key(), subject)
    if event.get("type") == "dose_logged":
        result = deliver_dose_logged(
            ledger_client, family_id, child_id, str(event["doseId"]), str(event.get("byUserId") or ""), send
        )
    else:
        result = deliver_reminder(ledger_client, family_id, child_id, str(event["reminderId"]), send)
    logger.info("Reminder push result: %s", result)
    return result
