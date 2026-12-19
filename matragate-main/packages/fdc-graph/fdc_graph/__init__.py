"""MATRAGATE FDC Ingredient Graph & Composition-First Salt Resolver."""

from .graph import (
    CATALOG_PATH,
    canonicalize_salt,
    get_product_by_id,
    load_catalog,
    match_product,
    resolve_ingredients,
)

__all__ = [
    "CATALOG_PATH",
    "canonicalize_salt",
    "get_product_by_id",
    "load_catalog",
    "match_product",
    "resolve_ingredients",
]
