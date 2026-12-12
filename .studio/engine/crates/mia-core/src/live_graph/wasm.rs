// SPDX-License-Identifier: GPL-3.0-or-later
//! The WASM interface of the live graph DSP (#92), used by mia-ui/live-graph-dsp.js `liveEngine`.
//!
//! The module imports nothing and exports plain functions over its own memory: the page writes an encoded program
//! into a buffer it allocates here, creates a voice from it, then per block writes the note signal into the voice's
//! `gv` buffer, calls `live_voice_render` and reads the output buffers. Pointers stay valid for the voice's life.
//! Native `cargo test` calls the same functions.

use super::{operation_names, Voice, BLOCK, MAX_NODES, VERSION};

/// The operation names as one static string, so reading it allocates nothing (equal to `operation_names()`, tested).
const NAMES: &str = "pitch,gate,velocity,expression,adsr,trigger-ad,sine,saw,triangle,pulse,pm-sine,noise,lfo,multiply,\
ring,amplitude,gain,mix,soft-clip,one-pole-low,one-pole-high,svf-low,svf-high,svf-band,svf-tracked,pan,join,left,right,\
to-mono,stereo-mix,stereo-gain,balance,width,stereo-svf-low,pass,constant";

fn names() -> &'static str {
    NAMES
}

/// The program format version.
#[unsafe(no_mangle)]
pub extern "C" fn live_version() -> f64 {
    VERSION
}

/// Frames per render call at most.
#[unsafe(no_mangle)]
pub extern "C" fn live_block() -> u32 {
    BLOCK as u32
}

/// Nodes per program at most.
#[unsafe(no_mangle)]
pub extern "C" fn live_max_nodes() -> u32 {
    MAX_NODES as u32
}

/// The operation table's names, comma-separated (UTF-8 at `live_operations()`, `live_operations_len()` bytes).
#[unsafe(no_mangle)]
pub extern "C" fn live_operations() -> *const u8 {
    names().as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn live_operations_len() -> u32 {
    names().len() as u32
}

/// A buffer of `len` doubles for an encoded program; give it back with `live_program_free`.
#[unsafe(no_mangle)]
pub extern "C" fn live_program_alloc(len: u32) -> *mut f64 {
    let mut buffer = vec![0.0f64; len as usize].into_boxed_slice();
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// # Safety
/// `pointer` and `len` must come from one `live_program_alloc` call, freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_program_free(pointer: *mut f64, len: u32) {
    if !pointer.is_null() {
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, len as usize)) });
    }
}

/// A voice of the encoded program at `hz` and `sample_rate`, or null when the program is refused.
///
/// # Safety
/// `program` must point to `len` initialized doubles.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_new(program: *const f64, len: u32, hz: f64, sample_rate: f64) -> *mut Voice {
    if program.is_null() {
        return std::ptr::null_mut();
    }
    let data = unsafe { std::slice::from_raw_parts(program, len as usize) };
    match Voice::new(data, hz, sample_rate) {
        Ok(voice) => Box::into_raw(Box::new(voice)),
        Err(_) => std::ptr::null_mut(),
    }
}

/// The voice's note signal buffer ([`BLOCK`] doubles), written before each render.
///
/// # Safety
/// `voice` must be a live voice from `live_voice_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_gv(voice: *mut Voice) -> *mut f64 {
    unsafe { (*voice).gv.as_mut_ptr() }
}

/// The left output buffer ([`BLOCK`] doubles).
///
/// # Safety
/// `voice` must be a live voice from `live_voice_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_left(voice: *const Voice) -> *const f64 {
    unsafe { (*voice).left().as_ptr() }
}

/// The right output buffer (the left one for a mono program).
///
/// # Safety
/// `voice` must be a live voice from `live_voice_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_right(voice: *const Voice) -> *const f64 {
    unsafe { (*voice).right().as_ptr() }
}

/// Renders `n` frames (at most [`BLOCK`]).
///
/// # Safety
/// `voice` must be a live voice from `live_voice_new`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_render(voice: *mut Voice, n: u32) {
    unsafe { (*voice).render(n as usize) }
}

/// # Safety
/// `voice` must come from `live_voice_new` and be freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn live_voice_free(voice: *mut Voice) {
    if !voice.is_null() {
        drop(unsafe { Box::from_raw(voice) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_interface_creates_renders_and_frees_a_voice() {
        let program = [VERSION, BLOCK as f64, 2.0, 1.0, 1.0, 0.0, 0.0, 0.0, 36.0, 0.0, 0.25, 0.0];
        unsafe {
            let buffer = live_program_alloc(program.len() as u32);
            std::slice::from_raw_parts_mut(buffer, program.len()).copy_from_slice(&program);
            let voice = live_voice_new(buffer, program.len() as u32, 440.0, 48000.0);
            live_program_free(buffer, program.len() as u32);
            assert!(!voice.is_null());
            std::slice::from_raw_parts_mut(live_voice_gv(voice), BLOCK).fill(1.0);
            live_voice_render(voice, 16);
            let left = std::slice::from_raw_parts(live_voice_left(voice), BLOCK);
            assert!(left[..16].iter().all(|&x| x == 0.25));
            assert_eq!(live_voice_left(voice), live_voice_right(voice));
            live_voice_free(voice);
        }
        let text = unsafe { std::slice::from_raw_parts(live_operations(), live_operations_len() as usize) };
        assert_eq!(std::str::from_utf8(text).unwrap(), operation_names());
    }
}
