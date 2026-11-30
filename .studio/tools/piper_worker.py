# SPDX-License-Identifier: GPL-3.0-or-later
"""Piper runs only in an explicitly provisioned optional CPU environment."""
import hashlib
import importlib.metadata
import io
import json
from pathlib import Path
import sys
import wave

import numpy
import piper
from piper import PiperVoice, SynthesisConfig


def main():
    if importlib.metadata.version("piper-tts") != "1.8.0":
        raise ValueError("Install the benchmarked piper-tts==1.8.0 in the optional environment")
    if len(sys.argv) == 1:
        package = Path(piper.__file__).parent
        fingerprints = hashlib.sha256()
        files = [*package.glob("*.so"), *package.joinpath("espeak-ng-data").rglob("*")]
        for path in sorted(path for path in files if path.is_file()):
            fingerprints.update(path.relative_to(package).as_posix().encode() + b"\0")
            fingerprints.update(hashlib.sha256(path.read_bytes()).digest())
        print(json.dumps({"version": "1.8.0", "onnxruntime": importlib.metadata.version("onnxruntime"),
                          "phonemizer_sha256": fingerprints.hexdigest()}))
        return

    request = json.load(sys.stdin)
    voice = PiperVoice.load(sys.argv[1], use_cuda=False)
    config = SynthesisConfig(length_scale=request["length_scale"], noise_scale=request["noise_scale"],
                             noise_w_scale=request["noise_w_scale"])
    chunks = list(voice.synthesize(request["text"], config))
    if not chunks:
        raise ValueError("Piper produced no speech")
    samples = numpy.concatenate([chunk.audio_int16_array for chunk in chunks])
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setparams((1, 2, chunks[0].sample_rate, 0, "NONE", "not compressed"))
        audio.writeframes(samples.astype("<i2", copy=False).tobytes())
    sys.stdout.buffer.write(output.getvalue())


if __name__ == "__main__":
    main()
