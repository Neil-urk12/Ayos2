"""Ayos Cloud Functions (Python).

- on_report_created (FR-15): when a new report's first photo is saved, embeds it with a
  pretrained MobileNetV2, compares it with nearby open issue groups, and saves the photo
  similarity to each one as imageScores on the report. The staff dashboard combines it with
  distance and time gap to decide what to suggest. imageAnalysis.status on the report says
  how it went (pending, done, failed); a failed or stuck check shows staff "Needs manual check".
- notify_reporters (FR-12, FR-20): sends status-change and LGU-update notifications to
  everyone who filed or joined a report, through Firebase Cloud Messaging.

An issue group is a lead report plus the reports merged into it (mergedInto == lead id),
the same model the staff dashboard uses.

Deploying needs the Blaze plan. Test locally with the emulators (see functions/README.md).
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from firebase_admin import firestore, initialize_app
from firebase_functions import firestore_fn, options
from google.cloud.firestore_v1 import FieldFilter

import embedding
import notify
import scoring

# Must match the Firestore database location (asia-southeast1) for Firestore triggers.
options.set_global_options(region="asia-southeast1", max_instances=10)

initialize_app()

log = logging.getLogger("ayos")

REPORTS = "reports"
PHOTOS = "photos"
SUPPORTERS = "supporters"
USERS = "users"
EMBEDDINGS = "embeddings"

# The dashboard treats an analysis still 'pending' after this long as timed out; keep it above
# on_report_created's timeout. Must match ANALYSIS_TIMEOUT_MS in apps/web reports.svelte.ts.
ANALYSIS_TIMEOUT_SEC = 300

def _db():
    return firestore.client()


def _data(snap: Any) -> dict[str, Any]:
    """A snapshot's fields; {} when there is no document (e.g. `before` on a create)."""
    return (snap.to_dict() or {}) if snap is not None and snap.exists else {}


def _settings() -> scoring.DuplicateSettings:
    snap = _db().collection("settings").document("priority").get()
    return scoring.parse_settings(snap.to_dict() if snap.exists else None)


# ---------------------------------------------------------------------------------------------
# FR-15: duplicate detection
# ---------------------------------------------------------------------------------------------


def _group_embeddings(group_ids: list[str]) -> dict[str, list[list[float]]]:
    """Embeddings of every report in each group (the lead and its merged reports)."""
    db = _db()
    member_ids: dict[str, list[str]] = {gid: [gid] for gid in group_ids}
    for gid in group_ids:
        children = db.collection(REPORTS).where(filter=FieldFilter("mergedInto", "==", gid)).stream()
        member_ids[gid].extend(child.id for child in children)

    all_ids = sorted({mid for ids in member_ids.values() for mid in ids})
    refs = [db.collection(EMBEDDINGS).document(mid) for mid in all_ids]
    vectors = {snap.id: snap.get("vector") for snap in db.get_all(refs) if snap.exists}
    return {gid: [vectors[mid] for mid in ids if mid in vectors] for gid, ids in member_ids.items()}


@firestore_fn.on_document_created(
    document="reports/{reportId}/photos/{photoId}",
    memory=options.MemoryOption.GB_1,
    timeout_sec=120,
)
def on_report_created(event: firestore_fn.Event[firestore_fn.DocumentSnapshot | None]) -> None:
    """Runs once per new report: the app saves the reporter's photos right after the report."""
    if event.data is None:
        return
    report_id = event.params["reportId"]
    db = _db()
    report_snap = db.collection(REPORTS).document(report_id).get()
    if not report_snap.exists:
        return
    report = report_snap.to_dict()
    # Only the reporter's first photo starts the check; joiners' photos and later angles don't.
    if event.params["photoId"] != f"{report.get('reporterId')}_0":
        return

    report_ref = db.collection(REPORTS).document(report_id)
    # Written first, so a run that crashes or times out is left 'pending' and the dashboard
    # flags it once ANALYSIS_TIMEOUT_SEC has passed.
    report_ref.update({"imageAnalysis": _analysis("pending")})

    vector: list[float] | None = None
    try:
        vector = embedding.embed(embedding.decode_data_uri(event.data.get("data"))).tolist()
        db.collection(EMBEDDINGS).document(report_id).set(
            {
                "vector": vector,
                "model": embedding.MODEL_NAME,
                "createdAt": firestore.SERVER_TIMESTAMP,
            }
        )
    except Exception:  # Bad image or missing model: the report stays, staff check it by eye.
        log.exception("Could not embed the photo for %s", report_id)
        report_ref.update({"imageAnalysis": _analysis("failed", "Couldn't analyse the photo")})
        return

    try:
        settings = _settings()
        # Only reports inside the time window can match, so don't read older ones. The extra day
        # covers the dashboard's gap rounding down; the dashboard applies the exact window.
        oldest = report["createdAt"] - timedelta(days=settings.window_days + 1)
        candidates = [
            (snap.id, snap.to_dict())
            for snap in db.collection(REPORTS)
            .where(filter=FieldFilter("category", "==", report.get("category")))
            .where(filter=FieldFilter("createdAt", ">=", oldest))
            # Only what's read below; skips the thumbnails (up to 60 KB each).
            .select(["location", "map", "mergedInto", "status"])
            .stream()
        ]
        nearby_ids = [
            gid
            for gid, group in candidates
            if gid != report_id
            and not group.get("mergedInto")
            # Staff removed it as invalid, so it's no longer an issue group to match.
            and group.get("status") != "removed"
            and scoring.report_distance(report, group) <= settings.radius_meters
        ]
        group_vectors = _group_embeddings(nearby_ids) if nearby_ids else {}
        # Every compared group, not just matches, so a low score can rule a match out too.
        scores = {
            gid: round(max(embedding.similarity(vector, v) for v in vectors), 4)
            for gid, vectors in group_vectors.items()
            if vectors
        }
    except Exception:
        log.exception("Could not compare %s with nearby groups", report_id)
        report_ref.update(
            {"imageAnalysis": _analysis("failed", "Couldn't compare with nearby reports")}
        )
        return
    update: dict[str, Any] = {"imageAnalysis": _analysis("done")}
    if scores:
        update["imageScores"] = scores
    report_ref.update(update)
    log.info("Compared %s with %d nearby groups", report_id, len(scores))


def _analysis(status: str, error: str | None = None) -> dict[str, Any]:
    """reports/{id}.imageAnalysis: how the photo check went, for the staff dashboard."""
    value: dict[str, Any] = {"status": status, "updatedAt": firestore.SERVER_TIMESTAMP}
    if error:
        value["error"] = error
    return value


# ---------------------------------------------------------------------------------------------
# FR-12, FR-20: notifications
# ---------------------------------------------------------------------------------------------


@firestore_fn.on_document_updated_with_auth_context(document="reports/{reportId}")
def notify_reporters(event: firestore_fn.AuthEvent[firestore_fn.Change | None]) -> None:
    if event.data is None:
        return
    before, after = _data(event.data.before), _data(event.data.after)
    notice = notify.describe_change(before, after)
    if notice is None:
        return

    report_id = event.params["reportId"]
    db = _db()
    report_ref = db.collection(REPORTS).document(report_id)
    supporter_ids = [s.id for s in report_ref.collection(SUPPORTERS).stream()]
    # Don't notify the person who made the change (a resident reopening their own report).
    actor = event.auth_id if event.auth_type == "app_user" else None
    uids = notify.recipients(after.get("reporterId"), supporter_ids, actor)
    if not uids:
        return

    users = db.get_all([db.collection(USERS).document(uid) for uid in uids])
    tokens = {u.id: list(u.get("fcmTokens") or []) for u in users if u.exists}
    tokens = {uid: t for uid, t in tokens.items() if t}
    if not tokens:
        log.info("No devices to notify for %s", report_id)
        return

    stale = notify.send(report_id, notice, tokens)
    for uid, bad in stale.items():
        db.collection(USERS).document(uid).update({"fcmTokens": firestore.ArrayRemove(bad)})
    log.info("Notified %d users about %s: %s", len(tokens), report_id, notice.title)

