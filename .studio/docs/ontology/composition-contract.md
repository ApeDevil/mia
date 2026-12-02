# Mia composition contract

A Pattern is reusable musical material in local quarter-note beats. Its opaque ID identifies the definition, and its positive integer revision identifies an immutable version. It has an explicit extent, including leading and trailing silence. A Pattern has no arrangement position, Track, instrument or bus.

An Event identifies one occurrence in the definition. It has local onset, positive gate, MIDI-compatible key and velocity. A note's key describes pitched intent. A trigger's key addresses the engine and asserts no acoustic pitch. IDs are unique across Pattern families in a project. Versions of the same family preserve surviving Event IDs, and duplicates get new IDs. A placed occurrence is addressed by Clip ID plus Event ID.

A Pattern Clip has its own opaque identity and refers to an exact Pattern revision, destination Track, arrangement start and source window. Multiple Clips can reuse one revision. Track owns instrument, gain, pan, effects, expression and routing. Section is a named arrangement span and can be crossed by a Clip. Existing Work, Arrangement and Production identities remain distinct. The renderer continues to interpret quarter-note time at the manifest's constant tempo, with the existing compiler rounding MIDI to 960 ticks per beat. Tempo maps and implicit looping or stretching are outside this contract.

An Audio Clip places a pinned interval of recorded sound on an Audio Track. Its unit of extraction is a source frame. Placement is an arrangement beat. Gain, fades and explicit repetition are authored on the Clip. An Audio Track applies production mixing to those placements and has no MIDI events. See the [recorded audio contract](../architecture/recorded-audio.md).

Projection is pure. It sorts by onset, then preserves Clip list and Event list order at ties. It rejects missing references, duplicate IDs, windows beyond the Pattern, Clips beyond the arrangement, sustained events intersecting a trim, and overlapping equal keys on one Track. Equal-key back-to-back gates are allowed. Native-speed sampler tracks accept triggers and chromatic sampler tracks accept notes. Other engine assignments retain their existing MIDI-compatible controls and do not infer pitch from audio.

See [composition foundations](composition-foundations.md) for the roles of rhythm, melody, harmony, motif, phrase, rest, layer and performance.
