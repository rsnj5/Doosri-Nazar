"""MATRAGATE FDC Ingredient Graph & Composition-First Salt Resolver."""

from .graph import (
    CATALOG_PATH,
    canonicalize_salt,
    get_product_by_id,
    list_products,
    load_catalog,
    match_product,
    resolve_ingredients,
    search_products,
)

__all__ = [
    "CATALOG_PATH",
    "canonicalize_salt",
    "get_product_by_id",
    "list_products",
    "load_catalog",
    "match_product",
    "resolve_ingredients",
    "search_products",
]
