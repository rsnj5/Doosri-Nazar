"""MATRAGATE Deterministic Fixed-Point PK Engine."""

from .calculator import (
    DEFAULT_NO_PRIOR_PCM_HOURS_X10,
    PCM_24H_CAP_MG_PER_KG,
    PCM_SINGLE_CAP_MG_PER_KG,
    ROLLING_WINDOW_SECONDS,
    ceil_mg_per_kg_x100,
    compute_pk_and_context,
    floor_hours_x10,
)

__all__ = [
    "DEFAULT_NO_PRIOR_PCM_HOURS_X10",
    "PCM_24H_CAP_MG_PER_KG",
    "PCM_SINGLE_CAP_MG_PER_KG",
    "ROLLING_WINDOW_SECONDS",
    "ceil_mg_per_kg_x100",
    "compute_pk_and_context",
    "floor_hours_x10",
]
