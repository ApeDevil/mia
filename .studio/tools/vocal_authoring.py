# SPDX-License-Identifier: GPL-3.0-or-later
"""Vocal mutations participate in the composition transaction and its undo journal."""
from copy import deepcopy

from . import vocal
from .performance import NEUTRAL
from .timemap import TimeMap, synthesis_tempo

PART_OPERATIONS = {"vocal_part_create", "vocal_voice_assign"}
PHRASE_OPERATIONS = {"vocal_phrase_add", "vocal_phrase_edit", "vocal_phrase_duplicate", "vocal_phrase_remove",
                     "vocal_note_add", "vocal_note_edit", "vocal_note_remove"}


def project_voice(value, profile_id, new_id):
    from .voice_library import entries

    profile = next((entry for entry in entries() if entry["id"] == profile_id), None)
    if profile is None:
        raise ValueError("Unknown Voice Library profile")
    for voice in value["voices"]:
        if (voice["renderer"], voice["profile"]) == (profile["engine"], profile["profile"]):
            return voice["id"]
    voice = {"id": new_id(), "renderer": profile["engine"], "profile": profile["profile"], "name": profile["name"]}
    value["voices"].append(voice)
    return voice["id"]


def edit(value, action, args, *, new_id, one, fields):
    phrase_fields = ("start", "duration", "language", "text", "delivery", "words_per_minute",
                     "melody", "lyrics", "pronunciation")
    tracks = value["vocal_tracks"]
    if action == "vocal_part_create":
        voice = project_voice(value, args["voice_profile"], new_id)
        phrase = {"id": new_id(), **fields(args["phrase"], phrase_fields)}
        part = {"id": new_id(), "name": args["name"], "voice": voice, "phrases": [phrase],
                "bus": args.get("bus", "classical"), "gain_db": args.get("gain_db", -6), "pan": args.get("pan", 0)}
        tracks.append(part)
        return part
    part = one(tracks, args["track_id"], "vocal track")
    if action == "vocal_voice_assign":
        part["voice"] = project_voice(value, args["voice_profile"], new_id)
        return part
    phrases = part["phrases"]
    if action == "vocal_phrase_add":
        phrase = {"id": new_id(), **fields(args["phrase"], phrase_fields)}
        phrases.append(phrase)
        return phrase
    phrase = one(phrases, args["phrase_id"], "vocal phrase")
    if action == "vocal_phrase_remove":
        if len(phrases) == 1:
            raise ValueError("A vocal track needs a phrase. Remove the track to remove its last phrase.")
        phrases.remove(phrase)
    elif action == "vocal_phrase_edit":
        phrase.update(fields(args["changes"], phrase_fields))
    elif action == "vocal_phrase_duplicate":
        phrase = deepcopy(phrase)
        phrase.update(id=new_id(), start=args["start"])
        phrase.pop("retained_take", None)
        if melody := phrase.get("melody"):
            # Shared lyric identities are references. Inline syllables belong to the copied phrase.
            identities = {syllable["id"]: new_id() for syllable in melody["syllables"]}
            for syllable in melody["syllables"]:
                syllable["id"] = identities[syllable["id"]]
            for note in melody["notes"]:
                note.update(id=new_id(), syllable=identities.get(note["syllable"], note["syllable"]))
        phrases.append(phrase)
    else:
        melody = phrase.get("melody")
        if melody is None:
            raise ValueError("Only a singing phrase has vocal notes")
        notes = melody["notes"]
        note_fields = ("beat", "duration", "pitch", "syllable")
        if action == "vocal_note_add":
            note = {"id": new_id(), **fields(args["note"], note_fields)}
            if args.get("new_syllable") is not None:
                if phrase.get("lyrics"):
                    raise ValueError("Create syllables in the shared lyric first")
                syllable = {"id": new_id(), **fields(args["new_syllable"], ("text", "ipa"))}
                note["syllable"] = syllable["id"]
                preceding = {item["syllable"] for item in notes if item["beat"] < note["beat"]}
                melody["syllables"].insert(len(preceding), syllable)
            notes.append(note)
        else:
            note = one(notes, args["note_id"], "vocal note")
            if action == "vocal_note_remove":
                notes.remove(note)
                if args.get("drop_syllable") is True and not phrase.get("lyrics"):
                    if any(item["syllable"] == note["syllable"] for item in notes):
                        raise ValueError("Other notes are still assigned to the syllable")
                    melody["syllables"] = [item for item in melody["syllables"] if item["id"] != note["syllable"]]
            elif action == "vocal_note_edit":
                note.update(fields(args["changes"], note_fields))
        notes.sort(key=lambda note: note["beat"])
    return phrase


def clear_changed_selections(previous, updated):
    """Unselect incompatible takes, leaving every retained file in History."""
    from .composition import execution

    def intents(project):
        voices = {voice.id: voice for voice in getattr(project, "voices", ())}
        result = {}
        for track in project.tracks:
            for phrase in getattr(track, "phrases", ()):
                if phrase.retained_take is None:
                    continue
                voice = voices[track.voice]
                request = vocal.renderer(voice).settings(voice, phrase, tempo=synthesis_tempo(project))
                result[phrase.id] = (phrase.retained_take, vocal.performance_intent(voice, request))
        return result

    # Retained takes belong to the authored phrases: Performance edits never unselect them.
    old, new = intents(execution(previous, NEUTRAL)), intents(execution(updated, NEUTRAL))
    invalidated = []
    for track in updated.vocal_tracks:
        for phrase in track.phrases:
            if phrase.id in old and phrase.id in new and old[phrase.id][0] == new[phrase.id][0] and old[phrase.id] != new[phrase.id]:
                phrase.retained_take = None
                invalidated.append(phrase.id)
    return invalidated


def audition_phrase(project_id, revision, phrase_id, *, new_take=False, retain=False):
    """Render a disposable audition and optionally preserve its exact audio."""
    from . import mia_review, paths, vocal_takes
    from .composition import execution, read_project
    from .composition_ops import assert_editable, checksum
    from .voice_library import preview_path

    if type(new_take) is not bool or type(retain) is not bool:
        raise ValueError("Performance options must be booleans")
    source = paths.locate(project_id)
    raw = source.read_bytes()
    if checksum(raw) != revision:
        raise ValueError("Project changed. Reload the phrase before auditioning.")
    authored = read_project(raw)
    if retain:
        assert_editable(authored)
    # Audition and retain what the selected Performance sings; an expressive take is retained for its effective
    # intent (0.10). Retaining never selects.
    project = execution(authored)
    track, voice, phrase = mia_review.vocal_performance(project, phrase_id)
    if new_take:
        phrase = phrase.model_copy(update={"retained_take": None})
    rendered, info = vocal.synthesize(voice, phrase, tempo=synthesis_tempo(project), project=project, refresh=new_take)
    retained = None
    if phrase.retained_take is not None and "retained_take_bypassed" not in info:
        audio = {"project": project.id, "take": phrase.id, "performance": phrase.retained_take}
    else:
        wav = vocal_takes.cache_path(info["cache_key"]).read_bytes()
        if vocal_takes.digest(wav) != info["wav_sha256"]:
            raise ValueError("The rendered phrase changed before audition.")
        if retain:
            if source.read_bytes() != raw:
                raise ValueError("Project changed during rendering. Reload before retaining this performance.")
            provenance = {"phrase": phrase.id}
            if info.get("performance_directives"):
                from .performance import SELECTED, find
                chosen = find(authored, SELECTED)
                provenance.update(performance=chosen.id if chosen else None, directives=sorted(info["performance_directives"]))
            retained = vocal_takes.retain(project, info, info["wav_sha256"], source_revision=revision, settings={
                "delivery": phrase.delivery, "language": phrase.language, "tempo": project.tempo,
                "words_per_minute": phrase.words_per_minute if phrase.delivery != "sung" else None,
            }, provenance=provenance)
        vocal_takes.put(preview_path(info["wav_sha256"]), wav)
        audio = {"voice_preview": info["wav_sha256"]}
    seconds = len(rendered) / vocal.RATE
    window = TimeMap.of(project).duration_seconds(phrase.start, phrase.duration)
    return {"name": track.name, "audio": audio, "voice": voice.name, "seconds": seconds,
            "window_seconds": window, "fits": seconds <= window, "retained": retained}


def inspect_take(project_id, phrase_id, take):
    """Describe a take's stored provenance without invoking the synthesis engine."""
    import soundfile as sf
    from . import mia_review, paths, studio, vocal_takes

    project = studio.load(project_id)
    _, voice, phrase = mia_review.vocal_performance(project, phrase_id)
    meta = vocal_takes.metadata(project, take)
    # Compatible means sung for the phrase's effective intent under the selected Performance (0.10).
    from .composition import effective_intent
    intent = effective_intent(voice, phrase, synthesis_tempo(project))
    try:
        wav = paths.resolve(vocal_takes.reference(meta["wav_sha256"], "wav"), project)
        duration = sf.info(wav).duration
    except (KeyError, sf.LibsndfileError) as error:
        raise ValueError("The retained audio is unavailable.") from error
    return {"id": take, "selected": phrase.retained_take == take,
            "compatible": intent == meta["intent_sha256"], "provenance": meta.get("provenance"),
            "duration": duration, "source_revision": meta.get("source_revision"),
            "intent_sha256": meta["intent_sha256"], "wav_sha256": meta["wav_sha256"],
            "renderer": meta["renderer"], "settings": meta.get("settings")}
