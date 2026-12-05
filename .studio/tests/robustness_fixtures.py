# SPDX-License-Identifier: GPL-3.0-or-later
"""Original synthetic material for the Acoustic Intelligence robustness investigation (after Mia 0.11).

Two disjoint sets cover four known weaknesses: low-register bass, octave errors, fast notes and
tempo. DEVELOPMENT is what causes are investigated and corrections tuned on; QUALIFICATION uses other seeds, keys,
timbres, tempi and rhythms and is only used to accept or reject a correction. Everything is generated here (CC0 test
signal, GPL-3.0-or-later code); nothing is recorded material.
"""
import numpy as np

from acoustic_fixtures import RATE, hz


def _voice(frequency, partials, attack, release, rate=RATE, decay=0.0):
    phase = 2 * np.pi * np.cumsum(frequency) / rate
    y = sum(a * np.sin((k + 1) * phase) for k, a in enumerate(partials) if a)
    n = len(y)
    envelope = np.ones(n)
    a, r = min(n, int(attack * rate)), min(n, int(release * rate))
    envelope[:a] = np.linspace(0, 1, a)
    envelope[n - r:] = np.minimum(envelope[n - r:], np.linspace(1, 0, r))
    if decay:
        envelope *= np.exp(-decay * np.arange(n) / rate)
    return y * envelope / max(1e-9, sum(abs(p) for p in partials))


def render(notes, partials, *, attack=.008, release=.04, decay=0.0, tail=.5, level=.4, noise=0.0, seed=0, legato=0.0):
    """notes: (onset s, duration s, midi). Returns float32 mono audio and the reference notes."""
    length = int((max(o + d for o, d, _ in notes) + tail) * RATE)
    y = np.zeros(length)
    for onset, duration, key in notes:
        n = int((duration + legato) * RATE)
        s = int(onset * RATE)
        y[s:s + n] += _voice(np.full(n, hz(key)), partials, attack, release, decay=decay)[:length - s]
    if noise:
        y += noise * np.random.default_rng(seed).standard_normal(length)
    return (level * y).astype(np.float32), [(o, d, k) for o, d, k in notes]


SAW = tuple(1 / k for k in range(1, 13))                  # a bright bass: every harmonic, falling 1/k
SQUARE = tuple(1 / k if k % 2 else 0 for k in range(1, 14))  # odd harmonics only
SUB = (1.0, .08, .03)                                       # an almost pure sub-bass sine
WEAK = (.12, 1.0, .7, .45, .3, .2, .1)                      # weak fundamental, dominant second harmonic
MISSING = (0.0, 1.0, .8, .5, .3, .2)                        # missing fundamental
NASAL = (.3, .5, 1.0, .6, .4, .3, .2, .1)                   # dominant third harmonic


def _partials_line(notes, ratios, level=.4, tail=.5):
    """notes with free partial ratios [(ratio, amplitude)] of the authored frequency."""
    length = int((max(o + d for o, d, _ in notes) + tail) * RATE)
    y = np.zeros(length)
    for onset, duration, key in notes:
        n, s = int(duration * RATE), int(onset * RATE)
        t = np.arange(n) / RATE
        tone = sum(a * np.sin(2 * np.pi * r * hz(key) * t) for r, a in ratios) / sum(a for _, a in ratios)
        envelope = np.minimum(1, np.minimum(t / .008, (duration - t) / .04))
        y[s:s + n] += (tone * envelope)[:length - s]
    return (level * y).astype(np.float32), list(notes)


def _line(keys, start, ioi, gate):
    return [(start + i * ioi, ioi * gate, k) for i, k in enumerate(keys)]


def _sequence(rng, low, high, count, step=4):
    keys, key = [], int(rng.integers(low, high))
    for _ in range(count):
        key = int(np.clip(key + rng.integers(-step, step + 1), low, high))
        keys.append(key)
    return keys


def pitch_cases(kind):
    """Monophonic cases: name -> (audio, reference notes, category)."""
    dev = kind == "development"
    rng = np.random.default_rng(101 if dev else 707)
    cases = {}
    # Low register: E1 (28) to G2 (43) bright and sub-bass lines, the bass's usual 0.25–0.75 s notes.
    for name, partials, low, high in (("bass-bright", SAW if dev else SQUARE, 28, 45),
                                      ("bass-sub", SUB, 24 if dev else 26, 40 if dev else 38)):
        keys = _sequence(rng, low, high, 14)
        ioi = .5 if dev else .42
        cases[name] = (*render(_line(keys, .2, ioi, .85), partials, decay=1.5 if dev else 0.8), "low-register")
    # Octave: weak, missing and dominant-third fundamentals in the bass and baritone range.
    for name, partials, low, high in (("weak-fundamental", WEAK if dev else NASAL, 40, 57 if dev else 55),
                                      ("missing-fundamental", MISSING, 43 if dev else 41, 60 if dev else 58)):
        keys = _sequence(rng, low, high, 12)
        cases[name] = (*render(_line(keys, .15, .45 if dev else .38, .9), partials), "octave")
    # Octave ambiguity: partials at f, 3f/2, 2f and 3f (no energy at f/2). They are
    # harmonics 2, 3, 4 and 6 of f/2, so a period estimator reads an octave low; the method must say the octave is uncertain.
    keys = _sequence(np.random.default_rng(131 if dev else 737), 50, 62 if dev else 60, 10)
    fifth = [(1.0, 1.0), (1.5, .47 if dev else .55), (2.0, .33 if dev else .4), (3.0, .2)]
    cases["sub-octave-partial"] = (*_partials_line(_line(keys, .15, .5 if dev else .44, .9), fifth), "octave")
    # Fast notes: sixteenths at 140 (dev) or 156 (qualification) BPM, legato and detached, in the middle register.
    for tempo, gate, name in ((140 if dev else 156, 1.0, "fast-legato"), (132 if dev else 150, .6, "fast-detached")):
        ioi = 60 / tempo / 4
        keys = _sequence(rng, 60 if dev else 62, 76 if dev else 79, 32, step=3)
        cases[name] = (*render(_line(keys, .2, ioi, gate), SAW[:8] if dev else NASAL, attack=.004, legato=.01 if gate == 1 else 0), "fast")
    # Fast repeated notes: the same key re-struck in eighths and sixteenths.
    keys = [64, 64, 64, 64, 67, 67, 62, 62] * 2 if dev else [65, 65, 69, 69, 69, 69, 60, 60] * 2
    ioi = 60 / (132 if dev else 116) / 4
    cases["fast-repeated"] = (*render(_line(keys, .2, ioi, .8), SAW[:8], attack=.003), "fast")
    return cases


def _hit(kind, rng, rate=RATE):
    n = int((.12 if kind == "kick" else .06 if kind == "snare" else .03) * rate)
    t = np.arange(n) / rate
    if kind == "kick":
        return np.sin(2 * np.pi * (55 + 90 * np.exp(-t * 30)) * t) * np.exp(-t * 18)
    noise = rng.standard_normal(n)
    return noise * np.exp(-t * (40 if kind == "snare" else 120)) * (.7 if kind == "snare" else .25)


def drums(bpm, bars, pattern, seed, swing=0.0, start=.3, drift=0.0):
    """pattern: per sixteenth step, a string of instruments ('k', 's', 'h'). drift: total relative tempo change."""
    rng = np.random.default_rng(seed)
    step = 60 / bpm / 4
    steps = bars * 16
    times, t = [], start
    for i in range(steps):
        times.append(t + (swing * step if i % 2 else 0))
        t += step * (1 + drift * i / steps)
    y = np.zeros(int((times[-1] + 1.0) * RATE))
    for i, at in enumerate(times):
        for kind in pattern[i % len(pattern)]:
            hit = _hit({"k": "kick", "s": "snare", "h": "hat"}[kind], rng)
            s = int(at * RATE)
            y[s:s + len(hit)] += hit[:len(y) - s]
    return (.35 * y / max(1e-9, np.max(np.abs(y)))).astype(np.float32)


# Sixteenth-step patterns: rock, half-time, syncopated, sparse; each string is one step.
ROCK = ["kh", "", "h", "", "sh", "", "h", "", "kh", "", "kh", "", "sh", "", "h", ""]
HALF = ["kh", "", "h", "", "h", "", "h", "", "sh", "", "h", "", "h", "", "kh", ""]
SYNC = ["k", "", "h", "k", "", "h", "s", "", "h", "k", "", "h", "s", "", "", "h"]
SPARSE = ["k", "", "", "", "", "", "s", "", "", "", "k", "", "", "", "s", ""]
DENSE = ["kh", "h", "h", "h", "sh", "h", "h", "h", "kh", "h", "kh", "h", "sh", "h", "h", "h"]


def tempo_cases(kind):
    """Tempo cases: name -> (audio, true BPM, acceptable metrical alternatives)."""
    dev = kind == "development"
    cases = {}
    plan = ([("rock", 120, ROCK), ("half-time", 76, HALF), ("syncopated", 96, SYNC), ("sparse", 140, SPARSE), ("dense", 88, DENSE)]
            if dev else
            [("rock", 104, ROCK), ("half-time", 68, HALF), ("syncopated", 112, SYNC), ("sparse", 128, SPARSE), ("dense", 150, DENSE)])
    for i, (name, bpm, pattern) in enumerate(plan):
        cases[f"drums-{name}"] = (drums(bpm, 8, pattern, seed=(11 if dev else 77) + i), bpm)
    swung = 100 if dev else 84
    cases["drums-swing"] = (drums(swung, 8, ROCK, seed=21 if dev else 91, swing=.33), swung)
    drifting = 110 if dev else 92
    cases["drums-drift"] = (drums(drifting, 8, ROCK, seed=23 if dev else 93, drift=.04), drifting)
    # A melodic line alone: eighths and quarters with rests, as a bass or lead stem would be.
    rng = np.random.default_rng(31 if dev else 97)
    bpm = 76 if dev else 120
    beat = 60 / bpm
    notes, t = [], .25
    durations = [1, .5, .5, 1, 1, .5, .5, 2] if dev else [.5, .5, 1, .5, .5, 1, 1.5, .5]
    for bar in range(6):
        for d in durations:
            if rng.random() > .12:
                notes.append((t, d * beat * .9, int(rng.integers(45, 64))))
            t += d * beat
    y, _ = render(notes, SAW[:8], attack=.006)
    cases["melodic-line"] = (y, bpm)
    return cases


def metrical_matches(bpm, truth, tolerance=.04):
    """Whether a BPM is the true tempo or a simple metrical relative of it (double, half, triple, third)."""
    for factor, name in ((1, "same"), (2, "double"), (.5, "half"), (3, "triple"), (1 / 3, "third")):
        if abs(bpm - truth * factor) / (truth * factor) < tolerance:
            return name
    return None


def tempo_negatives(kind):
    """Material without a steady pulse, on which tempo-candidates must abstain: name -> audio."""
    dev = kind == "development"
    rng = np.random.default_rng(41 if dev else 83)
    cases = {}
    # Drum hits at random (Poisson) times, as dense as a groove.
    y = np.zeros(int(12 * RATE))
    for at in np.cumsum(rng.exponential(.22 if dev else .17, 70)):
        if at < 11.5:
            hit = _hit(("kick", "snare", "hat")[int(rng.integers(3))], rng)
            s = int(at * RATE)
            y[s:s + len(hit)] += hit[:len(y) - s]
    cases["random-hits"] = (.35 * y / np.max(np.abs(y))).astype(np.float32)
    # A long rubato line: inter-onset intervals vary freely between 0.2 and 0.9 s.
    notes, t = [], .2
    for _ in range(36):
        d = float(rng.uniform(.2, .9))
        notes.append((t, d * .9, int(rng.integers(55, 72))))
        t += d
    cases["rubato-line"] = render(notes, SAW[:8], attack=.006)[0]
    # A pulse that speeds up by a third over the excerpt (an accelerando, not a steady tempo).
    cases["accelerando"] = drums(90 if dev else 100, 6, ROCK, seed=43 if dev else 87, drift=-.33)
    return cases
