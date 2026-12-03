# SPDX-License-Identifier: GPL-3.0-or-later
"""Pitch-class set descriptors (Forte 1973; Rahn 1980 packing for prime form)."""


def normal_order(classes):
    """Most compact ascending rotation; ties are broken by packing toward the first element (Rahn)."""
    values = sorted(set(c % 12 for c in classes))
    if not values:
        return []
    rotations = [values[i:] + [v + 12 for v in values[:i]] for i in range(len(values))]

    def packing(rotation):
        return [rotation[-1] - rotation[0]] + [rotation[k] - rotation[0] for k in range(len(rotation) - 2, 0, -1)]

    best = min(rotations, key=packing)
    return [v % 12 for v in best]


def prime_form(classes):
    """Transposition- and inversion-equivalent representative starting on 0."""
    order = normal_order(classes)
    if not order:
        return []
    candidates = []
    for form in (order, normal_order([-c for c in order])):
        candidates.append([(c - form[0]) % 12 for c in form])
    return min(candidates, key=lambda form: [form[-1]] + list(reversed(form[1:-1])) + form)


def interval_vector(classes):
    """Counts of interval classes 1..6 among all unordered pairs."""
    values = sorted(set(c % 12 for c in classes))
    vector = [0] * 6
    for i, a in enumerate(values):
        for b in values[i + 1:]:
            d = (b - a) % 12
            vector[min(d, 12 - d) - 1] += 1
    return vector
