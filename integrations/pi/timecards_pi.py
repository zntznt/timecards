#!/usr/bin/env python3
"""timecards — Raspberry Pi driver.

Turns a Pi into the physical "device": one button is the big button, an LED
shows state, and (optionally) a PN532 NFC reader runs a card's timer when you tap it.

This script is pure GLUE. It never reimplements timer logic — it shells out to
the timecards CLI and reads one line of JSON back. The CLI + ~/.timecards/data.db
remain the single source of truth, so the Pi can never disagree with the app.

  Button (tap)      -> timecards press     (start / pause / resume / repeat)
  Button (hold 1.5s)-> timecards stop      (save the session)
  NFC tag tapped    -> timecards tap --nfc <uid>   (start / pause / resume that card)
  LED               <- timecards status --json   (running=on, paused=blink slow,
                                                  finished=blink fast, else off)

Setup, wiring, and autostart: see README.md in this folder.
"""

import json
import subprocess
import sys
import time
from pathlib import Path

# ── Config (edit these) ─────────────────────────────────────────────
# How to invoke the CLI. Node 22+ runs the .ts directly. Point this at your clone.
TIMECARDS_REPO = Path.home() / "timecards"
CLI = ["node", str(TIMECARDS_REPO / "cli" / "timecards.ts")]

BUTTON_PIN = 17          # BCM pin for the big button (to GND, internal pull-up)
LED_PIN = 27             # BCM pin for the status LED (through a resistor to GND)
HOLD_SECONDS = 1.5       # button hold time that means "stop"
POLL_SECONDS = 0.25      # how often to refresh the LED from CLI state
NFC_POLL_SECONDS = 0.3   # how often to scan for an NFC tag
REARM_SECONDS = 0.6      # a tag must be gone this long before it can tap again

# ── CLI bridge ──────────────────────────────────────────────────────
_complaints = set()
def complain(msg):
    """Say each problem once: the status poll repeats several times a second."""
    if msg not in _complaints:
        _complaints.add(msg)
        print(f"[timecards] {msg}", file=sys.stderr)


def cli(*args, want_json=False):
    """Run a timecards command. Returns parsed JSON (if want_json) or None.
    Never raises on a non-zero exit — hardware loops must not crash on a hiccup."""
    cmd = CLI + list(args)
    if want_json:
        cmd.append("--json")
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
    except Exception as e:                       # pragma: no cover - hardware path
        print(f"[timecards] CLI error: {e}", file=sys.stderr)
        return None
    if getattr(out, "returncode", 0):        # a tap that did nothing must not look like one that worked
        why = (out.stderr or out.stdout or "").strip().splitlines()
        why = next((l for l in why if "rror" in l), why[-1] if why else "no output")
        complain(f"`{' '.join(args)}` failed: {why.strip()}")
    if want_json:
        # The CLI prints one JSON line on stdout; ignore the zoxide-style shell noise.
        for line in reversed(out.stdout.splitlines()):
            line = line.strip()
            if line.startswith("{"):
                try:
                    return json.loads(line)
                except json.JSONDecodeError:
                    continue
        return None
    return None


def status():
    """Current SlotView dict, or {} if unavailable."""
    return cli("status", want_json=True) or {}


# ── LED policy: map device state -> LED behavior ────────────────────
# Returns (on_fraction_of_cycle, cycle_seconds). Steady on = (1, x); off = (0, x).
def led_pattern(state: str):
    return {
        "running":  (1.0, 1.0),   # solid on
        "paused":   (0.5, 1.2),   # slow blink
        "finished": (0.5, 0.3),   # fast blink (alarm)
        "ready":    (0.08, 2.0),  # brief heartbeat — card in, idle
    }.get(state, (0.0, 1.0))      # empty/unknown -> off


# ── Tap gate: one touch = one tap ───────────────────────────────────
# A tap toggles the timer, so a resting tag or a glitched read must not count twice.
def tap_gate(gate, uid, now):
    """Feed one reader poll; returns (gate, fire). Start with gate=None.
    The same tag re-arms after at least two misses in a row spanning REARM_SECONDS.
    Time alone won't do: each poll runs Node, so on a slow Pi one miss can look long."""
    held, gone_since, misses = gate or (None, None, 0)
    if uid is None:
        return (held, now if misses == 0 else gone_since, misses + 1), False
    lifted = misses >= 2 and now - gone_since >= REARM_SECONDS
    return (uid, None, 0), uid != held or lifted


# ── Main loop ───────────────────────────────────────────────────────
def main():
    # GPIO is imported here so the module can be unit-tested off-Pi.
    from gpiozero import Button, LED

    button = Button(BUTTON_PIN, pull_up=True, hold_time=HOLD_SECONDS)
    led = LED(LED_PIN)

    # Button: tap = press, hold = stop. gpiozero fires when_held during the press,
    # so we suppress the release-tap that would otherwise also fire.
    held = {"flag": False}

    def on_held():
        held["flag"] = True
        print("[timecards] hold -> stop")
        cli("stop")

    def on_released():
        if held["flag"]:
            held["flag"] = False             # this release ends a hold; not a tap
            return
        print("[timecards] tap -> press")
        cli("press")

    button.when_held = on_held
    button.when_released = on_released

    nfc = try_init_nfc()
    if nfc:
        print("[timecards] NFC reader ready — tap a tag to run its card")
    else:
        print("[timecards] no NFC reader — button + LED only")

    print(f"[timecards] driving CLI: {' '.join(CLI)}")
    print("[timecards] running. Ctrl-C to quit.")

    gate = None
    last_nfc_scan = 0.0
    blink_phase = 0.0
    try:
        while True:
            # LED reflects current state.
            st = status().get("state", "empty")
            on_frac, cycle = led_pattern(st)
            # software PWM-ish blink without extra threads
            blink_phase = (blink_phase + POLL_SECONDS) % cycle if cycle else 0
            led.value = 1 if (cycle and blink_phase < on_frac * cycle) else 0

            # NFC scan (rate-limited; the gate turns polls into single taps).
            now = time.monotonic()
            if nfc and now - last_nfc_scan >= NFC_POLL_SECONDS:
                last_nfc_scan = now
                uid = read_nfc_uid(nfc)
                gate, fire = tap_gate(gate, uid, now)
                if fire:
                    print(f"[timecards] tag {uid} -> tap")
                    cli("tap", "--nfc", uid)

            time.sleep(POLL_SECONDS)
    except KeyboardInterrupt:
        led.off()
        print("\n[timecards] bye")


# ── NFC (PN532 over I2C) — optional ─────────────────────────────────
def try_init_nfc():
    """Return a PN532 handle, or None if no reader / libraries absent.
    Kept optional so the script runs button-only on a bare Pi."""
    try:
        import board, busio                      # type: ignore
        from adafruit_pn532.i2c import PN532_I2C  # type: ignore
    except ImportError:
        return None
    try:
        i2c = busio.I2C(board.SCL, board.SDA)
        pn = PN532_I2C(i2c, debug=False)
        pn.SAM_configuration()                   # ready to read passive tags
        return pn
    except Exception as e:                        # pragma: no cover - hardware path
        print(f"[timecards] NFC init failed ({e}); continuing without it", file=sys.stderr)
        return None


def read_nfc_uid(pn):
    """Return an NFC tag UID like '04:A2:B1:C3', or None if no tag present."""
    try:
        raw = pn.read_passive_target(timeout=0.1)
    except Exception:                             # pragma: no cover - hardware path
        return None
    if not raw:
        return None
    return ":".join(f"{b:02X}" for b in raw)


if __name__ == "__main__":
    main()
