// SPDX-License-Identifier: GPL-3.0-or-later
// libfaust (LLVM JIT) host shim for mia_faust: compiles Faust programs and renders them exactly as DawDreamer 0.9.0's
// FaustProcessor does, so a realization moved here keeps its PCM (docs/architecture/faust-host.md).
//
// Mono programs: instance from the factory, APIUI built, init(sr), then DawDreamer's reset (instanceClear and every
// exposed parameter set to its value), computed in fixed blocks. Polyphonic programs: Faust's own mydsp_poly
// (poly-llvm-dsp.h, dynamic voices, grouped voice control), keyOn/keyOff at exact frames and one frame per compute,
// as FaustProcessor::processBlock does. Everything numeric happens in libfaust's JIT code and in Faust's
// headers; this file only sequences the calls.
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <mutex>
#include <string>
#include <vector>

#include "faust/dsp/llvm-dsp.h"
#include "faust/dsp/poly-llvm-dsp.h"
#include "faust/gui/APIUI.h"

// The definitions Faust's GUI.h leaves to the program that uses it.
std::list<GUI*> GUI::fGuiList;
ztimedmap GUI::gTimedZoneMap;

namespace {

std::mutex compile_lock;  // libfaust compilation and instance creation are not reentrant
std::mutex gui_lock;      // GUI::fGuiList is process-global: every UI constructor, destructor and updateAllGuis

const char* NAME = "dawdreamer";  // DawDreamer's factory name (no effect on the generated code's arithmetic)

void copy_error(const std::string& text, char* error, size_t length) {
    if (!error || !length) return;
    size_t n = std::min(text.size(), length - 1);
    std::memcpy(error, text.data(), n);
    error[n] = 0;
}

bool ends_with(const std::string& text, const char* end) {
    size_t n = std::strlen(end);
    return text.size() >= n && text.compare(text.size() - n, n, end) == 0;
}

// FaustProcessor::createParameterLayout: the parameters DawDreamer exposes (and therefore resets before a render).
bool exposed(const std::string& address, bool poly) {
    if (ends_with(address, "/Panic")) return false;
    if (poly && (ends_with(address, "/freq") || ends_with(address, "/note") || ends_with(address, "/gain") ||
                 ends_with(address, "/gate") || ends_with(address, "/vel") || ends_with(address, "/velocity")))
        return false;
    return true;
}

struct Program {
    bool poly;
    llvm_dsp_factory* mono;
    llvm_dsp_poly_factory* polyphonic;
};

// DawDreamer's reset(): the exposed parameters take their value (a set value, else the initial one), as float.
bool apply_parameters(APIUI& ui, bool poly, const char* const* names, const float* values, int count, char* error,
                      size_t length) {
    std::vector<int> used(count, 0);
    for (int i = 0; i < ui.getParamsCount(); i++) {
        std::string address = ui.getParamAddress(i);
        if (!exposed(address, poly)) continue;
        float value = float(ui.getParamInit(i));
        for (int k = 0; k < count; k++) {
            if (address == names[k]) {
                value = values[k];
                used[k] = 1;
            }
        }
        ui.setParamValue(i, value);
    }
    for (int k = 0; k < count; k++) {
        if (!used[k]) {
            copy_error(std::string("Failed to set parameter: ") + names[k], error, length);
            return false;
        }
    }
    return true;
}

}  // namespace

extern "C" {

const char* mia_faust_version() { return getCLibFaustVersion(); }

// Writes the machine target into `out`; returns its length.
size_t mia_faust_machine_target(char* out, size_t length) {
    std::string target = getDSPMachineTarget();
    copy_error(target, out, length);
    return target.size();
}

void* mia_faust_compile(const char* code, int argc, const char* const* argv, int poly, int opt_level, char* error,
                        size_t length) {
    std::lock_guard<std::mutex> guard(compile_lock);
    std::string message;
    Program* program = new Program{poly != 0, nullptr, nullptr};
    if (program->poly) {
        program->polyphonic = createPolyDSPFactoryFromString(NAME, code, argc, const_cast<const char**>(argv), "",
                                                             message, opt_level);
    } else {
        program->mono = createDSPFactoryFromString(NAME, code, argc, const_cast<const char**>(argv), "", message,
                                                   opt_level);
    }
    if (!message.empty() || (!program->mono && !program->polyphonic)) {
        copy_error(message.empty() ? std::string("Faust could not create the program (no message)") : message, error,
                   length);
        if (program->polyphonic) delete program->polyphonic;
        if (program->mono) deleteDSPFactory(program->mono);
        delete program;
        return nullptr;
    }
    return program;
}

void mia_faust_release(void* handle) {
    std::lock_guard<std::mutex> guard(compile_lock);
    Program* program = static_cast<Program*>(handle);
    if (program->polyphonic) delete program->polyphonic;
    if (program->mono) deleteDSPFactory(program->mono);
    delete program;
}

struct Mono {
    dsp* instance;
    APIUI* ui;
};

// A mono instance after DawDreamer's compile (APIUI, init) and reset (instanceClear, parameters).
void* mia_faust_mono_new(void* handle, int sample_rate, const char* const* names, const float* values, int count,
                         int* inputs, int* outputs, char* error, size_t length) {
    Program* program = static_cast<Program*>(handle);
    if (program->poly) {
        copy_error("polyphonic program used as mono", error, length);
        return nullptr;
    }
    dsp* instance;
    {
        std::lock_guard<std::mutex> guard(compile_lock);
        instance = program->mono->createDSPInstance();
    }
    if (!instance) {
        copy_error("Cannot create DSP instance", error, length);
        return nullptr;
    }
    APIUI* ui;
    {
        std::lock_guard<std::mutex> guard(gui_lock);
        ui = new APIUI();
    }
    instance->buildUserInterface(ui);
    instance->init(sample_rate);
    instance->instanceClear();
    if (!apply_parameters(*ui, false, names, values, count, error, length)) {
        std::lock_guard<std::mutex> guard(gui_lock);
        delete ui;
        delete instance;
        return nullptr;
    }
    *inputs = instance->getNumInputs();
    *outputs = instance->getNumOutputs();
    return new Mono{instance, ui};
}

void mia_faust_mono_compute(void* handle, int count, float** inputs, float** outputs) {
    static_cast<Mono*>(handle)->instance->compute(count, inputs, outputs);
}

void mia_faust_mono_free(void* handle) {
    Mono* mono = static_cast<Mono*>(handle);
    std::lock_guard<std::mutex> guard(gui_lock);
    delete mono->ui;
    delete mono->instance;
    delete mono;
}

// Renders `frames` frames of a polyphonic program into `out` (outputs x frames, channel-major) with DawDreamer's
// FaustProcessor semantics. Events are (frame, kind, pitch, velocity) in DawDreamer's buffer order (by frame, then
// insertion); kind 1 = note-on, 0 = note-off. Returns the number of outputs, or -1 with `error`.
int mia_faust_poly_render(void* handle, int voices, int sample_rate, const char* const* names, const float* values,
                          int count, const int64_t* frames_of, const uint8_t* kinds, const uint8_t* pitches,
                          const uint8_t* velocities, int64_t events, int64_t frames, float* out, int out_channels,
                          const volatile int* cancel, char* error, size_t length) {
    Program* program = static_cast<Program*>(handle);
    if (!program->poly) {
        copy_error("mono program used as polyphonic", error, length);
        return -1;
    }
    dsp_poly* instance;
    APIUI* ui;
    {
        std::lock_guard<std::mutex> guard(compile_lock);
        std::lock_guard<std::mutex> gui(gui_lock);
        instance = program->polyphonic->createPolyDSPInstance(voices, true, true);
        ui = instance ? new APIUI() : nullptr;
    }
    if (!instance) {
        copy_error("Cannot create Poly DSP instance", error, length);
        return -1;
    }
    auto release = [&]() {
        std::lock_guard<std::mutex> gui(gui_lock);
        delete ui;
        delete instance;
    };
    {
        std::lock_guard<std::mutex> gui(gui_lock);
        instance->buildUserInterface(ui);
    }
    instance->init(sample_rate);
    int inputs = instance->getNumInputs();
    int outputs = instance->getNumOutputs();
    if (inputs != 0) {
        copy_error("A polyphonic Faust Instrument must have no audio inputs", error, length);
        release();
        return -1;
    }
    if (outputs != out_channels) {
        release();
        return outputs;  // the caller allocates for this many and calls again
    }
    instance->instanceClear();
    if (!apply_parameters(*ui, true, names, values, count, error, length)) {
        release();
        return -1;
    }
    {
        std::lock_guard<std::mutex> gui(gui_lock);
        GUI::updateAllGuis();
    }
    std::vector<float> sample(std::max(outputs, 1), 0.0f);
    std::vector<float*> pointers(std::max(outputs, 1));
    for (int c = 0; c < outputs; c++) pointers[c] = &sample[c];
    int64_t next = 0;
    for (int64_t i = 0; i < frames; i++) {
        while (next < events && frames_of[next] == i) {
            int pitch = pitches[next] & 127;
            int velocity = std::min<int>(velocities[next], 127);
            if (kinds[next] && velocity > 0) {
                instance->keyOn(0, pitch, velocity);
            } else {
                instance->keyOff(0, pitch, velocity);
            }
            next++;
        }
        instance->compute(1, nullptr, pointers.data());
        for (int c = 0; c < outputs; c++) out[c * frames + i] = sample[c];
        if (cancel && (i & 0xFFFF) == 0 && *cancel) {
            copy_error("cancelled", error, length);
            release();
            return -1;
        }
    }
    release();
    return outputs;
}

}  // extern "C"
