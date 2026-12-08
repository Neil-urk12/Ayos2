"""Distance between reports and the duplicate settings. Pure functions, no Firebase calls, so
they're unit-tested.

Settings defaults match apps/web/src/lib/state/settings.svelte.ts (DEFAULT_SETTINGS).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping

# Metres covered by the full width/height of the mobile app's neighbourhood map
# (apps/mobile/src/data/reports.ts MAP_SPAN_METRES). Report positions are map fractions.
MAP_SPAN_METRES = 3000


@dataclass(frozen=True)
class DuplicateSettings:
    """The part of settings/priority.duplicates the photo check needs to pick nearby groups."""

    radius_meters: float = 30
    window_days: float = 30


def _num(value: Any, fallback: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return fallback
    return float(value)


def parse_settings(data: Mapping[str, Any] | None) -> DuplicateSettings:
    """settings/priority, with any missing or invalid field falling back to the default."""
    d = (data or {}).get("duplicates") or {}
    dd = DuplicateSettings()
    return DuplicateSettings(
        radius_meters=_num(d.get("radiusMeters"), dd.radius_meters),
        window_days=_num(d.get("windowDays"), dd.window_days),
    )


def map_distance(a: Mapping[str, Any] | None, b: Mapping[str, Any] | None) -> float:
    """Metres between two map positions ({x, y} fractions of the map)."""
    a = a or {"x": 0.5, "y": 0.5}
    b = b or {"x": 0.5, "y": 0.5}
    return math.hypot(float(a["x"]) - float(b["x"]), float(a["y"]) - float(b["y"])) * MAP_SPAN_METRES


EARTH_RADIUS_METRES = 6_371_000


def _lat_lng(value: Any) -> tuple[float, float] | None:
    """(lat, lng) from a Firestore GeoPoint or a {latitude, longitude} mapping."""
    if value is None:
        return None
    if isinstance(value, Mapping):
        lat, lng = value.get("latitude"), value.get("longitude")
    else:
        lat, lng = getattr(value, "latitude", None), getattr(value, "longitude", None)
    if lat is None or lng is None:
        return None
    return float(lat), float(lng)


def gps_distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Metres between two (lat, lng) points (haversine), same as geofire-common in the app."""
    lat1, lng1, lat2, lng2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(
        (lng2 - lng1) / 2
    ) ** 2
    return 2 * EARTH_RADIUS_METRES * math.asin(math.sqrt(h))


def report_distance(a: Mapping[str, Any], b: Mapping[str, Any]) -> float:
    """Metres between two reports: GPS (FR-04) when both have it, else their map positions."""
    pa, pb = _lat_lng(a.get("location")), _lat_lng(b.get("location"))
    if pa and pb:
        return gps_distance(pa, pb)
    return map_distance(a.get("map"), b.get("map"))
