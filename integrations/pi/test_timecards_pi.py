#!/usr/bin/env python3
"""Off-Pi self-check for the glue logic: `python3 test_timecards_pi.py`.
No GPIO / NFC hardware needed — those imports live inside main(), so importing
this module is safe anywhere. We test the parts that silently misbehave:
JSON extraction from noisy CLI output, the LED policy, and UID formatting."""

import io
import sys
import timecards_pi as tp


def test_cli_json_ignores_shell_noise():
    # The real CLI output is preceded by zoxide-style banner lines on this user's
    # shell. cli() must find the JSON line and ignore the noise.
    fake_stdout = (
        "zoxide: detected a possible configuration issue.\n"
        "Disable this message by setting _ZO_DOCTOR=0.\n"
        '{"state":"running","remainingMs":1499999,"locked":false}\n'
    )

    class FakeRun:
        stdout = fake_stdout

    orig = tp.subprocess.run
    tp.subprocess.run = lambda *a, **k: FakeRun()
    try:
        data = tp.cli("status", want_json=True)
    finally:
        tp.subprocess.run = orig
    assert data == {"state": "running", "remainingMs": 1499999, "locked": False}, data


def test_cli_json_handles_no_json():
    class FakeRun:
        stdout = "zoxide noise only\nno json here\n"

    orig = tp.subprocess.run
    tp.subprocess.run = lambda *a, **k: FakeRun()
    try:
        assert tp.cli("status", want_json=True) is None
    finally:
        tp.subprocess.run = orig


def test_cli_never_raises_on_subprocess_error():
    orig = tp.subprocess.run
    def boom(*a, **k):
        raise OSError("node not found")
    tp.subprocess.run = boom
    try:
        assert tp.cli("press") is None              # must swallow, not crash the loop
        assert tp.cli("status", want_json=True) is None
    finally:
        tp.subprocess.run = orig


def test_cli_reports_a_failed_command_once():
    class FakeRun:
        stdout, stderr, returncode = "", "node:internal\nError: database is locked\n", 1

    orig, err = tp.subprocess.run, sys.stderr
    tp.subprocess.run = lambda *a, **k: FakeRun()
    sys.stderr = io.StringIO()
    try:
        tp.cli("tap"); tp.cli("tap")
        said = sys.stderr.getvalue()
    finally:
        tp.subprocess.run, sys.stderr = orig, err
    assert said.count("`tap` failed: Error: database is locked") == 1, said


def test_led_pattern_per_state():
    assert tp.led_pattern("running") == (1.0, 1.0)      # solid
    assert tp.led_pattern("paused")[0] == 0.5           # blink
    assert tp.led_pattern("finished")[1] < 0.5          # fast cycle
    assert tp.led_pattern("empty") == (0.0, 1.0)        # off
    assert tp.led_pattern("garbage") == (0.0, 1.0)      # unknown -> off


def test_read_nfc_uid_formats_bytes():
    class FakePN:
        def read_passive_target(self, timeout=0.1):
            return bytes([0x04, 0xA2, 0xB1, 0xC3])
    assert tp.read_nfc_uid(FakePN()) == "04:A2:B1:C3"

    class NoTag:
        def read_passive_target(self, timeout=0.1):
            return None
    assert tp.read_nfc_uid(NoTag()) is None


def taps(reads):
    """Feed (seconds, uid) reads through the gate; return the times that fired."""
    gate, fired = None, []
    for now, uid in reads:
        gate, fire = tp.tap_gate(gate, uid, now)
        if fire:
            fired.append(now)
    return fired


def test_tap_gate_resting_tag_fires_once():
    assert taps([(i * 0.3, "A") for i in range(50)]) == [0]
    assert taps([(float(i), "A") for i in range(50)]) == [0]    # slow polls: each one runs Node


def test_tap_gate_ignores_a_missed_read():
    assert taps([(0, "A"), (0.3, None), (0.6, "A"), (0.9, "A")]) == [0]
    assert taps([(0, "A"), (1, None), (2, "A")]) == [0]         # slow polls: one miss is no lift
    assert taps([(0, "A"), (0.3, None), (0.6, "A"), (0.9, None), (1.2, "A")]) == [0]
    assert taps([(0, "A"), (0.1, None), (0.2, None), (0.3, "A")]) == [0]   # two misses, too brief


def test_tap_gate_lift_and_return_fires_again():
    assert taps([(0, "A"), (0.3, None), (0.6, None), (0.9, "A"), (1.2, "A")]) == [0, 0.9]


def test_tap_gate_different_tag_fires_at_once():
    assert taps([(0, "A"), (0.3, "B"), (0.6, "B"), (0.9, "A")]) == [0, 0.3, 0.9]


def test_try_init_nfc_returns_none_without_libs():
    # adafruit_pn532 isn't installed off-Pi → must return None, not raise.
    assert tp.try_init_nfc() is None


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_")]
    for t in tests:
        t()
        print(f"  ok  {t.__name__}")
    print(f"\n{len(tests)} pi-glue checks passed.")
