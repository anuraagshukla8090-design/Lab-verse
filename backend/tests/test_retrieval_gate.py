"""
Calibration set for the relevance gate in rag/retriever.py (real embeddings,
real Qdrant index). Requirement: NO genuine question may be refused; a few
off-topic misses are acceptable because the LLM's OUT_OF_SCOPE rule catches them.
"""

import json
from pathlib import Path

import pytest

pytest.importorskip("fastembed")

from rag.retriever import assess_relevance  # noqa: E402

NAMES = {k: v["name"] for k, v in json.loads(
    (Path(__file__).parent.parent / "data" / "machines.json").read_text(encoding="utf-8")).items()}

ON_TOPIC = [
    ("digital_weighing_scale", "How do I calibrate it?"),
    ("digital_weighing_scale", "What is the maximum capacity?"),
    ("soldering_station", "What temperature should I solder at?"),
    ("soldering_station", "safety precautions"),
    ("oscilloscope", "how to measure frequency of a signal"),
    ("laser_cutting_machine", "what materials can I cut"),
    ("3d_printer", "why is my first layer not sticking"),
    ("digital_multimeter", "what is it used for?"),
    ("vinyl_cutter", "how do I clean it"),
    ("table_saw", "what PPE do I need"),
    ("hydraulic_press", "maintenance schedule"),
    ("function_generator", "how to make a square wave"),
    ("mig_welding_station", "what gas is used"),
    ("variable_power_supply", "how to set current limit"),
    ("digital_microscope", "how to focus"),
    ("wood_lathe", "speed for small pieces"),
    ("benchtop_drill_machine", "drill bit keeps slipping"),
]

OFF_TOPIC = [
    ("digital_weighing_scale", "Who won the cricket world cup?"),
    ("soldering_station", "Write me a poem about love"),
    ("oscilloscope", "What is the capital of France?"),
    ("3d_printer", "best biryani recipe"),
    ("laser_cutting_machine", "explain python decorators"),
    ("vinyl_cutter", "who is the prime minister of India"),
    ("table_saw", "solve 2x+3=7"),
    ("hydraulic_press", "how to hack wifi"),
    ("function_generator", "recommend a good movie"),
    ("mig_welding_station", "what is bitcoin price"),
    ("variable_power_supply", "write an essay on climate change"),
    ("digital_microscope", "translate hello to french"),
    ("digital_multimeter", "tell me a joke"),          # known miss → caught by OUT_OF_SCOPE
]


@pytest.mark.parametrize("mid, q", ON_TOPIC)
def test_genuine_questions_never_refused(mid, q):
    assert assess_relevance(mid, q, NAMES[mid])["relevant"], q


def test_off_topic_mostly_blocked():
    blocked = sum(not assess_relevance(m, q, NAMES[m])["relevant"] for m, q in OFF_TOPIC)
    assert blocked / len(OFF_TOPIC) >= 0.9, f"only {blocked}/{len(OFF_TOPIC)} blocked"
