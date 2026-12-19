

def test_full_small_drops_bottle_is_not_low_stock():
    from ledger.client import compute_cabinet_hazards

    full_drops = {
        "productId": "calpol_paediatric_drops_100",
        "displayName": "Calpol Drops",
        "formulation": "drops",
        "ingredients": [{"name": "paracetamol", "mgPerMl": 100}],
        "packSize": 15,
        "quantityRemaining": 15,
        "quantityUnit": "ml",
    }
    codes = {h["code"] for h in compute_cabinet_hazards([full_drops], now_epoch_sec=1_800_000_000)}
    assert "LOW_STOCK" not in codes
    nearly_empty = {**full_drops, "quantityRemaining": 3}
    codes = {h["code"] for h in compute_cabinet_hazards([nearly_empty], now_epoch_sec=1_800_000_000)}
    assert "LOW_STOCK" in codes
