"""The 3D floor plan must stay consistent with the scene graph and itself."""

import json
from pathlib import Path

import pytest

DATA = Path(__file__).resolve().parent.parent / "data"


def load(name):
    path = DATA / name
    if not path.exists():
        pytest.skip(f"{name} is missing")
    return json.loads(path.read_text(encoding="utf-8"))


def in_a_zone(layout, x, z):
    return any(r[0] <= x <= r[2] and r[1] <= z <= r[3] for r in (zn["rect"] for zn in layout["zones"]))


def test_everything_is_inside_a_room():
    layout = load("lab_layout_3d.json")
    for item in layout["fixtures"] + layout["machines"] + layout["racks"]:
        assert in_a_zone(layout, *item["pos"]), item


def test_nodes_exist_in_scene_graph():
    layout, config = load("lab_layout_3d.json"), load("lab_config.json")
    assert set(layout["nodes"]) <= set(config["scenes"])
    for node, pos in layout["nodes"].items():
        assert in_a_zone(layout, *pos), node
    for zone in layout["zones"]:
        assert zone["start"] in layout["nodes"]


def test_machines_are_known_or_named():
    """A machine without a machines.json entry must carry its own display name."""
    layout, machines = load("lab_layout_3d.json"), load("machines.json")
    for m in layout["machines"]:
        assert m["machine_id"] in machines or m.get("name"), m["machine_id"]
