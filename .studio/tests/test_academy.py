# SPDX-License-Identifier: GPL-3.0-or-later
"""Academy (#108, #109, #110, #111): the boundary of the browser-only lesson modules, on the checkout itself.

Lessons run entirely in the browser (mia-ui/academy*.js, qualified by tests/browser/verify-academy-model.mjs and
verify-academy.cjs) and need no project. These tests pin what the Core side can see: the modules are served, the model
and the lessons are pure, nothing in the Academy makes a request besides the app's one read of the scale collection,
nothing touches a composition, the Keyboard's saved settings stay the Keyboard's, and the app loads the Academy only
when it is visited. The shared playable surface stays free of requests and storage."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"
NAMES = ("academy.js", "academy-model.js", "academy-lessons.js", "academy-practice.js", "keyboard-surface.js", "tonal-axis.js")


def code(name):
    """The module without its comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_academy_modules_are_served():
    for name in NAMES:
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()


def test_the_model_and_the_lessons_are_pure_data_and_logic():
    for name in ("academy-model.js", "academy-lessons.js", "academy-practice.js", "tonal-axis.js"):
        source = code(name)
        assert set(re.findall(r"^\s*import\b[^'\"]*['\"]([^'\"]+)['\"]", source, re.M)) <= {"./pitch-shape.js"}, name
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage|document|window|AudioContext)\b", source), name
    lessons = code("academy-lessons.js")
    assert "mia-academy-lesson/1" in lessons and "export const LESSONS" in lessons
    # Targets are musical: no switch id, host key code or Vial keycode is named in a lesson.
    assert not re.search(r"'(?:Ri|Rm|Rr|Rp|Li|Lm|Lr|Lp)\d'|Key[A-Z]\b|KC_", lessons)


def test_playing_makes_no_request_and_writes_no_project():
    for name in NAMES:
        source = code(name)
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b", source), name
        assert not re.search(r"composition_|project_id|localStorage", source), name
    academy = code("academy.js")
    assert set(re.findall(r"op\('([a-z_]+)'", academy)) == {"knowledge_scales"}
    # Progress goes through the app's browser-local preferences, under the Academy's own key; the Keyboard's saved
    # settings are never written (calibration is only read: it describes the hardware).
    assert set(re.findall(r"remember\('([a-z-]+)'", academy)) == {"academy-progress"}
    assert "preference('keyboard-settings'" not in academy
    assert "preference('keyboard-calibration'" in academy
    surface = code("keyboard-surface.js")
    assert not re.search(r"\b(op|preference|remember)\(", surface)


def test_the_academy_reuses_the_keyboard_and_loads_lazily():
    academy = code("academy.js")
    for module in ("/keyboard-model.js", "/keyboard-surface.js", "/keyboard-audition.js", "/lynx-v4-layout.js"):
        assert f"from '{module}'" in academy
    # One playable surface: the Keyboard workspace draws and reads keys through the shared module too.
    panel = code("keyboard-panel.js")
    assert "from '/keyboard-surface.js'" in panel and "keyDiagram(" in panel and "musicalKey(" in panel
    assert "mapLayout(" not in panel and "mapLayout(" not in academy
    app = (UI / "app.js").read_text()
    assert not re.search(r"^import .*academy", app, re.M)
    assert "import('/academy.js')" in app and "['Academy','academy']" in app


def test_the_orientation_lessons_follow_the_introductory_lesson():
    # Musical orientation (#109): four lessons after the introductory one, each requiring the one before it,
    # qualified by tests/browser/verify-academy-orientation.mjs and .cjs.
    lessons = code("academy-lessons.js")
    ids = re.findall(r"format: FORMAT, id: '([a-z-]+)'", lessons)
    assert ids[:5] == ["sound-and-keys", "higher-and-lower", "steps-and-names", "octaves-and-registers", "first-intervals"]
    path = ids[:11]
    for before, after in zip(path, path[1:]):
        assert re.search(rf"id: '{after}'[^\n]*requires: \['{before}'\]", lessons), after
    for name in ("verify-academy-orientation.mjs", "verify-academy-orientation.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_the_combinations_lessons_follow_the_orientation_lessons():
    # Musical combinations (#110): scales, intervals, chords and progressions after the orientation, each requiring the
    # one before it, qualified by tests/browser/verify-academy-combinations.mjs and .cjs. A step may play in its own key
    # and a chord target names its match rule; neither adds a request or a stored setting.
    lessons = code("academy-lessons.js")
    ids = re.findall(r"format: FORMAT, id: '([a-z-]+)'", lessons)
    assert ids[5:11] == ["major-and-minor-scales", "every-interval", "building-chords", "major-and-minor-chords",
                       "chords-on-every-degree", "chord-progressions"]
    assert "const MINOR = {scale: 'natural-minor'}" in lessons and "tonal: MINOR" in lessons and "match: 'chord'" in lessons and "match: 'root-position'" in lessons
    model = code("academy-model.js")
    assert "export const MATCHES = Object.freeze(['pitch', 'chord', 'root-position'])" in model
    assert "mapFor" in model and "export const stepSettings" in model
    for name in ("verify-academy-combinations.mjs", "verify-academy-combinations.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_adaptive_practice_is_local_and_deterministic():
    # Adaptive practice (#111): a pure scheduler over the lessons' own steps, qualified by
    # tests/browser/verify-academy-practice.mjs and .cjs. It reads no clock and no randomness (the view supplies the
    # day), names no accuracy or reward, and its record lives in the same browser-local progress as the lessons.
    practice = code("academy-practice.js")
    assert not re.search(r"Date\.now|Math\.random|new Date\(\)", practice)
    assert not re.search(r"accuracy|probabil|streak|badge|points", practice, re.I)
    assert "export const GAPS = Object.freeze([1, 3, 7, 14, 30])" in practice
    assert "export function planSession" in practice and "export function sessionLesson" in practice
    academy = code("academy.js")
    assert "from '/academy-practice.js'" in academy
    # Export goes through the browser's own download and import through a chosen file: no request, nothing on a server.
    assert "URL.createObjectURL" in academy and "data-ac-import-file" in academy
    model = code("academy-model.js")
    assert "skills" in model and "first: state.first === true" in model
    for name in ("verify-academy-practice.mjs", "verify-academy-practice.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_the_tonal_axis_shows_the_lesson_state_in_pitch_space():
    # The Tonal Axis (#128): a pure pitch line drawn above the Academy keyboard from the same mapping and lesson state,
    # qualified by tests/browser/verify-tonal-axis.mjs and .cjs. It adds no request, storage or second mapping.
    axis = code("tonal-axis.js")
    assert "export function tonalAxis" in axis and "export function tonalAxisView" in axis
    assert not re.search(r"Date\.now|Math\.random", axis)
    academy = code("academy.js")
    assert "playableKeys({diagram: diagram()" in academy and "axisAttrs: 'data-ac-axis'" in academy
    assert "paintTonalAxis(host, {mapped, settings" in academy and "expected(run)" in academy
    for name in ("verify-tonal-axis.mjs", "verify-tonal-axis.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


# A tool's Input whose keys play Parts, not pitches, has no scale to show.
UNPITCHED_SURFACES = ("tool-input.js",)


def test_every_lynxtone_surface_draws_the_tonal_axis_above_its_keys():
    # Issue 140: the axis is part of the shared keyboard frame, ahead of the diagram, and every LYNXtone surface (Studio
    # Keyboard, which the Arrangement dock mounts, and the Academy) draws its keys through it; none draws the axis itself.
    surface = code("keyboard-surface.js")
    assert "from '/tonal-axis.js'" in surface
    frame = surface[surface.index("export const playableKeys"):]
    assert frame.index("data-kb-axis") < frame.index("${diagram}")
    callers = [name for name in ("keyboard-panel.js", "academy.js") if "playableKeys({diagram: diagram()" in code(name)]
    assert callers == ["keyboard-panel.js", "academy.js"]
    for path in UI.glob("*.js"):
        if path.name not in ("keyboard-surface.js", "tonal-axis.js"):
            assert "from '/tonal-axis.js'" not in code(path.name), path.name
            assert "keyDiagram(" not in code(path.name) or path.name in (*callers, *UNPITCHED_SURFACES), path.name
    assert (studio.STUDIO / "tests" / "browser" / "verify-tonal-axis-surfaces.cjs").is_file()


SOUND_NAMES = ("academy-sound.js", "academy-sound-model.js", "academy-sound-lessons.js", "sound-sketch-model.js", "sound-sketch-voice.js",
               "sound-pictures.js", "kept-sounds.js", "kept-sounds-view.js", "academy-loop.js", "academy-loop-model.js", "kept-collection.js")
SOUND_PURE = ("academy-sound-model.js", "academy-sound-lessons.js", "sound-sketch-model.js", "sound-pictures.js", "kept-sounds.js",
              "academy-loop-model.js", "kept-collection.js")
RHYTHM_NAMES = ("academy-rhythm.js", "academy-rhythm-model.js", "academy-rhythm-lessons.js", "lesson-beat.js", "lesson-beat-player.js",
                "rhythm-surface.js", "rhythm-pictures.js", "kept-beats.js")
PIECE_NAMES = ("academy-piece.js", "academy-piece-model.js", "academy-piece-lessons.js", "lesson-piece.js", "lesson-piece-player.js", "piece-pictures.js",
               "kept-pieces.js", "sketch-loop-player.js", "lesson-playback.js", "academy-path.js")
PIECE_PURE = ("academy-piece-model.js", "academy-piece-lessons.js", "lesson-piece.js", "piece-pictures.js", "kept-pieces.js", "academy-path.js")
KEYS_NAMES = ("pitch-shape.js", "pitch-shape-pictures.js", "lesson-phrase.js", "kept-phrases.js", "phrase-player.js")
KEYS_PURE = ("pitch-shape.js", "pitch-shape-pictures.js", "lesson-phrase.js", "kept-phrases.js")
RHYTHM_PURE = ("academy-rhythm-model.js", "academy-rhythm-lessons.js", "lesson-beat.js", "rhythm-surface.js", "rhythm-pictures.js", "kept-beats.js")


def test_the_sound_lessons_are_served_and_stay_in_the_browser():
    for name in (*SOUND_NAMES, *RHYTHM_NAMES, *PIECE_NAMES, *KEYS_NAMES):
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()
        source = code(name)
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b|/api/", source), name
        assert not re.search(r"composition|project_id", source), name
    for name in (*SOUND_PURE, *RHYTHM_PURE, *PIECE_PURE, *KEYS_PURE):
        source = code(name)
        assert not re.search(r"\b(localStorage|AudioContext)\b|\bdocument\.|\bwindow\.|Date\.now|Math\.random", source), name
        assert all(target.startswith("./") for target in re.findall(r"^\s*import\b[^'\"]*['\"]([^'\"]+)['\"]", source, re.M)), name
    for name in ("verify-academy-sound.mjs", "verify-academy-sound.cjs", "verify-academy-rhythm.mjs", "verify-academy-rhythm.cjs",
                 "verify-academy-piece.mjs", "verify-academy-piece.cjs", "verify-academy-keys.mjs", "verify-academy-keys.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_the_sound_lessons_teach_without_rewards_and_keep_sounds_for_the_lab():
    lessons = code("academy-sound-lessons.js")
    assert "export const SOUND_LESSONS" in lessons and lessons.count("format: SOUND_LESSON_FORMAT") == 5
    for name in SOUND_NAMES:
        assert not re.search(r"streak|trophy|reward|level up|\bscore\b", code(name), re.I), name
    model = code("academy-loop-model.js")
    assert "export const LESSON_KINDS = Object.freeze(['hear', 'predict', 'move', 'name', 'match', 'make'])" in model
    assert "export const SEEING = Object.freeze(['shown', 'after', 'hidden'])" in model
    assert "is already matched by the starting ${surface.thing}" in model
    kept = code("kept-sounds.js")
    assert "export const KEPT_FORMAT = 'mia-kept-sounds/1'" in kept
    assert "origin: {lesson: lesson.id, title: lesson.title, step}" in code("kept-collection.js")
    academy = code("academy.js")
    assert "from '/academy-sound.js'" in academy
    app = code("app.js")
    assert "import('/kept-sounds-view.js')" in app and "from '/kept-sounds-view.js'" not in app and "from '/academy-sound.js'" not in app


def test_the_rhythm_lessons_share_the_beat_makers_ring_and_the_lesson_loop():
    lessons = code("academy-rhythm-lessons.js")
    assert "export const RHYTHM_LESSONS" in lessons and lessons.count("format: RHYTHM_LESSON_FORMAT") == 7
    for name in RHYTHM_NAMES:
        assert not re.search(r"streak|trophy|reward|level up|\bscore\b", code(name), re.I), name
    for host in ("beat-maker.js", "academy-rhythm.js"):
        source = code(host)
        assert "from '/rhythm-surface.js'" in source and "circleMarkup({" in source and "paintCircleFrame(" in source, host
        assert "viewBox=" not in source, host
    assert "createBeatPlayer({" in code("sketch-loop-player.js")
    for player in ("lesson-beat-player.js", "lesson-piece-player.js"):
        assert "createSketchLoopPlayer({" in code(player), player
    for strand in ("academy-sound.js", "academy-rhythm.js", "academy-piece.js"):
        assert "createLessonStrand({" in code(strand), strand
    assert "export const KEPT_BEATS_FORMAT = 'mia-kept-beats/1'" in code("kept-beats.js")
    academy = code("academy.js")
    assert "from '/academy-rhythm.js'" in academy


def test_the_path_owns_the_order_and_numbers_of_all_lessons():
    path, academy = code("academy-path.js"), code("academy.js")
    assert "from '/academy-path.js'" in academy and "data-ac-stage" in academy
    listed = [name for lessons in re.findall(r"\[('[a-z-]+'(?:, '[a-z-]+')*)\]", path) for name in re.findall(r"'([a-z-]+)'", lessons)]
    written = [name for lessons in ("academy-lessons.js", "academy-sound-lessons.js", "academy-rhythm-lessons.js", "academy-piece-lessons.js")
               for name in re.findall(r"format: [^,]+, id: '([a-z0-9-]+)'", code(lessons))]
    assert listed[0] == "inside-a-piece"
    assert len(listed) == len(set(listed)) and sorted(listed) == sorted(written)


def test_the_keyboard_lessons_guess_move_name_and_keep():
    lessons, model, academy = code("academy-lessons.js"), code("academy-model.js"), code("academy.js")
    assert "export const KINDS = Object.freeze(['listen', 'predict', 'move', 'name', 'imitate', 'by-ear', 'choose', 'make'])" in model
    assert lessons.count("format: FORMAT") == 11
    for kind in ("predict", "move", "name", "make"):
        assert lessons.count(f"{{kind: '{kind}'") >= 11, kind
    assert "KEPT_PHRASES" in academy and "KEPT_PHRASES" in code("kept-sounds-view.js")
    assert "KEPT_PHRASES_FORMAT = 'mia-kept-phrases/1'" in code("kept-phrases.js")
    for name in (*KEYS_NAMES, "academy.js", "academy-lessons.js"):
        assert not re.search(r"streak|trophy|reward|level up|\bscore\b", code(name), re.I), name


def test_the_piece_lessons_teach_without_rewards():
    lessons = code("academy-piece-lessons.js")
    assert "export const PIECE_LESSONS" in lessons and lessons.count("format: PIECE_LESSON_FORMAT") == 7
    for name in PIECE_NAMES:
        assert not re.search(r"streak|trophy|reward|level up|\bscore\b", code(name), re.I), name
