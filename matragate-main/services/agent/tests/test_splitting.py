from agent.splitting import must_not_split


def test_capsules_and_slow_release_tablets_must_not_be_split() -> None:
    for name in ["Pantosec D SR", "Pantolup DSR", "Omez Capsule", "Ecosprin 75 EC", "Glycomet XR 500", "Nifedipine Retard"]:
        assert must_not_split(name, "tablet"), name


def test_ordinary_tablets_may_be_halved() -> None:
    for name in ["Dolo 650", "Calpol 650", "Crocin Advance", "Saridon", "Cetirizine 10"]:
        assert not must_not_split(name, "tablet"), name


def test_cut_strip_is_never_split() -> None:
    assert must_not_split("Dolo 650", "cut_blister")
