# SPDX-License-Identifier: GPL-3.0-or-later
"""Isolated eSpeak NG synchronous C API process. No playback or network."""
import ctypes as c
import io
import json
import sys
import wave


def main():
    library, data = sys.argv[1:]
    request = json.load(sys.stdin)
    lib = c.CDLL(library)

    def bind(name, result, *arguments):
        function = getattr(lib, "espeak_" + name)
        function.restype, function.argtypes = result, arguments
        return function

    # AUDIO_OUTPUT_SYNCHRONOUS and espeakINITIALIZE_DONT_EXIT.
    rate = bind("Initialize", c.c_int, c.c_int, c.c_int, c.c_char_p, c.c_int)(2, 0, data.encode(), 0x8000)
    if rate <= 0:
        raise RuntimeError("Could not initialize eSpeak NG voice data")
    try:
        if request is None:
            version = bind("Info", c.c_char_p, c.POINTER(c.c_char_p))(None)
            print(json.dumps({"version": version.decode(), "native_sample_rate": rate}))
            return
        select = bind("SetVoiceByName", c.c_int, c.c_char_p)
        if select(request["language"].encode()) != 0:
            raise RuntimeError("Requested language is missing from eSpeak NG data")
        set_param = bind("SetParameter", c.c_int, c.c_int, c.c_int, c.c_int)
        for param, value in ((1,request["words_per_minute"]), (3,request["pitch_setting"])):
            if set_param(param, value, 0) != 0:
                raise RuntimeError("Could not set eSpeak NG performance parameter")
        callback_type = c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
        pcm = bytearray()
        truncated = False

        @callback_type
        def callback(samples, count, _events):
            nonlocal truncated
            if len(pcm) + 2*count > rate * 120 * 2:
                truncated = True
                return 1
            if samples and count:
                pcm.extend(c.string_at(samples, count * 2))
            return 0

        bind("SetSynthCallback", None, callback_type)(callback)
        text = request["text"].encode("utf-8") + b"\0"
        synth = bind("Synth", c.c_int, c.c_char_p, c.c_size_t, c.c_uint, c.c_int,
                     c.c_uint, c.c_uint, c.POINTER(c.c_uint), c.c_void_p)
        # UTF-8 plain text, with no SSML or phoneme-input flag.
        if synth(text, len(text), 0, 1, 0, 1, None, None) != 0 or not pcm or truncated:
            raise RuntimeError("eSpeak NG produced no usable speech")
        output = io.BytesIO()
        with wave.open(output, "wb") as audio:
            audio.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            audio.writeframes(pcm)
        sys.stdout.buffer.write(output.getvalue())
    finally:
        bind("Terminate", c.c_int)()


if __name__ == "__main__":
    main()
