// SPDX-License-Identifier: GPL-3.0-or-later
//! WAV read and write with libsndfile's sample conversions, so decoded PCM and its identity equal what
//! Python's `soundfile` gives (`sf.read(..., dtype="float32")`, `sf.write(..., subtype=...)`).
//!
//! Reading covers RIFF/WAVE PCM (8, 16, 24 and 32 bit), IEEE float (32 and 64 bit) and their
//! WAVE_FORMAT_EXTENSIBLE forms. Writing covers the formats Mia writes: 32-bit float and 24-bit PCM, plus
//! 16-bit PCM. Anything else (RF64, compressed formats, irregular headers) is `Unsupported`, and the caller
//! uses libsndfile instead.

use std::io::Write as _;
use std::path::Path;

/// Decoded audio: interleaved float samples.
#[derive(Clone, Debug, PartialEq)]
pub struct Audio {
    pub samples: Vec<f32>,
    pub channels: usize,
    pub sample_rate: u32,
}

impl Audio {
    pub fn frames(&self) -> usize {
        self.samples.len() / self.channels
    }
}

/// A sample encoding Mia writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Subtype {
    Float,
    Pcm24,
    Pcm16,
}

impl Subtype {
    /// The libsndfile subtype name (`FLOAT`, `PCM_24`, `PCM_16`).
    pub fn parse(name: &str) -> Option<Subtype> {
        match name {
            "FLOAT" => Some(Subtype::Float),
            "PCM_24" => Some(Subtype::Pcm24),
            "PCM_16" => Some(Subtype::Pcm16),
            _ => None,
        }
    }
}

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    /// The file or request is outside what this module reproduces exactly.
    Unsupported(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(error) => write!(f, "{error}"),
            Error::Unsupported(reason) => write!(f, "unsupported WAV: {reason}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Io(error)
    }
}

fn unsupported<T>(reason: impl Into<String>) -> Result<T, Error> {
    Err(Error::Unsupported(reason.into()))
}

const FORMAT_PCM: u16 = 1;
const FORMAT_FLOAT: u16 = 3;
const FORMAT_EXTENSIBLE: u16 = 0xFFFE;
/// The tail of the KSDATAFORMAT_SUBTYPE GUIDs; their first two bytes are the plain format tag.
const SUBFORMAT_TAIL: [u8; 14] = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xAA, 0, 0x38, 0x9B, 0x71];

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

/// The sample layout of a WAV file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Format {
    tag: u16,
    pub channels: usize,
    pub sample_rate: u32,
    bits: usize,
}

/// Reads and decodes a WAV file.
pub fn read(path: &Path) -> Result<Audio, Error> {
    decode(&std::fs::read(path)?)
}

/// Decodes WAV bytes.
pub fn decode(bytes: &[u8]) -> Result<Audio, Error> {
    let (format, data) = parse(bytes)?;
    let mut decoded = vec![0u8; data.len() / (format.bits / 8) * 4];
    decode_le(format, data, &mut decoded);
    let samples = decoded.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect();
    Ok(Audio { samples, channels: format.channels, sample_rate: format.sample_rate })
}

/// The decoded sample count of a WAV file's data.
pub fn sample_count(format: Format, data: &[u8]) -> usize {
    data.len() / (format.bits / 8)
}

/// Decodes `data` into float32 little-endian bytes (`out` holds 4 bytes per sample).
pub fn decode_le(format: Format, data: &[u8], out: &mut [u8]) {
    let width = format.bits / 8;
    debug_assert_eq!(out.len(), data.len() / width * 4);
    if (format.tag, format.bits) == (FORMAT_FLOAT, 32) {
        out.copy_from_slice(data);
        return;
    }
    for (sample, target) in data.chunks_exact(width).zip(out.chunks_exact_mut(4)) {
        target.copy_from_slice(&convert(format.tag, format.bits, sample).to_le_bytes());
    }
}

/// The PCM identity of WAV bytes, hashed while decoding (no decoded copy of the file).
pub fn pcm_identity(bytes: &[u8]) -> Result<crate::pcm::Identity, Error> {
    let (format, data) = parse(bytes)?;
    let identity_error = |error: crate::pcm::Error| Error::Unsupported(error.to_string());
    if (format.tag, format.bits) == (FORMAT_FLOAT, 32) {
        return crate::pcm::identity_le_bytes(data, format.channels, format.sample_rate).map_err(identity_error);
    }
    let mut hasher = crate::pcm::Hasher::new(format.channels, format.sample_rate);
    let width = format.bits / 8;
    let mut block = vec![0u8; 4 * 4096];
    for chunk in data.chunks(width * 4096) {
        let out = &mut block[..chunk.len() / width * 4];
        decode_le(format, chunk, out);
        hasher.update(out).map_err(identity_error)?;
    }
    hasher.finish().map_err(identity_error)
}

/// The format and the whole-frame data of WAV bytes.
pub fn parse(bytes: &[u8]) -> Result<(Format, &[u8]), Error> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return unsupported("not a RIFF/WAVE file");
    }
    let mut at = 12;
    let mut format: Option<(u16, usize, u32, usize)> = None; // tag, channels, rate, bits
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32_at(bytes, at + 4) as usize;
        let body = at + 8;
        if id == b"fmt " {
            if size < 16 || body + size > bytes.len() {
                return unsupported("short fmt chunk");
            }
            let fmt = &bytes[body..body + size];
            let mut tag = u16_at(fmt, 0);
            let channels = u16_at(fmt, 2) as usize;
            let rate = u32_at(fmt, 4);
            let block_align = u16_at(fmt, 12) as usize;
            let bits = u16_at(fmt, 14) as usize;
            if tag == FORMAT_EXTENSIBLE {
                if size < 40 || fmt[26..40] != SUBFORMAT_TAIL {
                    return unsupported("unknown extensible subformat");
                }
                tag = u16_at(fmt, 24);
            }
            let valid = match tag {
                FORMAT_PCM => matches!(bits, 8 | 16 | 24 | 32),
                FORMAT_FLOAT => matches!(bits, 32 | 64),
                _ => false,
            };
            if !valid || channels == 0 || rate == 0 {
                return unsupported(format!("format tag {tag} with {bits} bits"));
            }
            if block_align != channels * bits / 8 {
                return unsupported("irregular block alignment");
            }
            format = Some((tag, channels, rate, bits));
        } else if id == b"data" {
            let Some((tag, channels, sample_rate, bits)) = format else {
                return unsupported("data before fmt");
            };
            let available = bytes.len() - body;
            if size == 0 && available > 0 {
                return unsupported("streamed data chunk without a size");
            }
            // libsndfile reads a truncated file up to its end, in whole frames.
            let frame_bytes = channels * bits / 8;
            let frames = size.min(available) / frame_bytes;
            let data = &bytes[body..body + frames * frame_bytes];
            return Ok((Format { tag, channels, sample_rate, bits }, data));
        } else if id == b"ds64" {
            return unsupported("RF64");
        }
        at = body + size + (size & 1);
    }
    unsupported("no data chunk")
}

/// libsndfile's normalised conversion of one sample to float.
fn convert(tag: u16, bits: usize, b: &[u8]) -> f32 {
    match (tag, bits) {
        (FORMAT_FLOAT, 32) => f32::from_le_bytes(b.try_into().unwrap()),
        (FORMAT_FLOAT, _) => f64::from_le_bytes(b.try_into().unwrap()) as f32,
        (_, 8) => (b[0] as i32 - 128) as f32 * (1.0 / 128.0),
        (_, 16) => i16::from_le_bytes([b[0], b[1]]) as f32 * (1.0 / 32768.0),
        (_, 24) => i32::from_le_bytes([0, b[0], b[1], b[2]]) as f32 * (1.0 / 2_147_483_648.0),
        _ => i32::from_le_bytes(b.try_into().unwrap()) as f32 * (1.0 / 2_147_483_648.0),
    }
}

/// Encodes interleaved float samples as WAV bytes (see `write_le`).
pub fn encode(samples: &[f32], channels: usize, sample_rate: u32, subtype: Subtype) -> Result<Vec<u8>, Error> {
    let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
    let mut out = Vec::new();
    write_le(&mut out, &bytes, channels, sample_rate, subtype)?;
    Ok(out)
}

/// Writes float32 little-endian interleaved samples as a WAV file (replacing it).
pub fn write(path: &Path, samples_le: &[u8], channels: usize, sample_rate: u32, subtype: Subtype) -> Result<(), Error> {
    let mut file = std::io::BufWriter::with_capacity(1 << 16, std::fs::File::create(path)?);
    write_le(&mut file, samples_le, channels, sample_rate, subtype)?;
    file.flush()?;
    Ok(())
}

/// Writes float32 little-endian interleaved samples as WAV: a canonical RIFF header (`fmt ` plus `fact` for
/// float) and the data. Integer subtypes convert as libsndfile does with clipping enabled, which is how
/// python-soundfile opens files for writing: scale by 2^31, saturate, round half to even, then keep the top
/// `bits` bits (an arithmetic shift).
pub fn write_le(out: &mut impl std::io::Write, samples_le: &[u8], channels: usize, sample_rate: u32, subtype: Subtype) -> Result<(), Error> {
    if channels == 0 || channels > u16::MAX as usize || samples_le.len() % (4 * channels) != 0 || sample_rate == 0 {
        return unsupported("invalid layout");
    }
    let sample = |b: &[u8]| f32::from_le_bytes(b.try_into().unwrap());
    if !samples_le.chunks_exact(4).all(|b| sample(b).is_finite()) {
        return unsupported("non-finite samples");
    }
    let count = samples_le.len() / 4;
    let (tag, bits) = match subtype {
        Subtype::Float => (FORMAT_FLOAT, 32usize),
        Subtype::Pcm24 => (FORMAT_PCM, 24),
        Subtype::Pcm16 => (FORMAT_PCM, 16),
    };
    let block_align = channels * bits / 8;
    let data_size = count * bits / 8;
    let fmt_size: usize = if tag == FORMAT_FLOAT { 18 } else { 16 };
    let fact_size: usize = if tag == FORMAT_FLOAT { 12 } else { 0 };
    let riff_size = 4 + 8 + fmt_size + fact_size + 8 + data_size + (data_size & 1);
    if riff_size > u32::MAX as usize {
        return unsupported("larger than 4 GiB");
    }
    let mut header = Vec::with_capacity(64);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(riff_size as u32).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&(fmt_size as u32).to_le_bytes());
    header.extend_from_slice(&tag.to_le_bytes());
    header.extend_from_slice(&(channels as u16).to_le_bytes());
    header.extend_from_slice(&sample_rate.to_le_bytes());
    header.extend_from_slice(&((sample_rate as u64 * block_align as u64) as u32).to_le_bytes());
    header.extend_from_slice(&(block_align as u16).to_le_bytes());
    header.extend_from_slice(&(bits as u16).to_le_bytes());
    if tag == FORMAT_FLOAT {
        header.extend_from_slice(&0u16.to_le_bytes());
        header.extend_from_slice(b"fact");
        header.extend_from_slice(&4u32.to_le_bytes());
        header.extend_from_slice(&((count / channels) as u32).to_le_bytes());
    }
    header.extend_from_slice(b"data");
    header.extend_from_slice(&(data_size as u32).to_le_bytes());
    out.write_all(&header)?;
    if subtype == Subtype::Float {
        out.write_all(samples_le)?;
    } else {
        let width = bits / 8;
        let shift = 32 - bits as u32;
        let mut block = Vec::with_capacity(4096 * width);
        for chunk in samples_le.chunks(4 * 4096) {
            block.clear();
            for b in chunk.chunks_exact(4) {
                block.extend_from_slice(&(clipped(sample(b)) >> shift).to_le_bytes()[..width]);
            }
            out.write_all(&block)?;
        }
    }
    if data_size & 1 == 1 {
        out.write_all(&[0])?;
    }
    Ok(())
}

/// libsndfile's `f2i` with clipping: the sample scaled to the full 32-bit range.
fn clipped(sample: f32) -> i32 {
    let scaled = sample * 2_147_483_648.0f32;
    if scaled as f64 >= 2_147_483_647.0 {
        i32::MAX
    } else if scaled as f64 <= -2_147_483_648.0 {
        i32::MIN
    } else {
        scaled.round_ties_even() as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn float_round_trips_exactly() {
        let samples = vec![0.0f32, -1.0, 0.5, 1.5, -0.0, f32::MIN_POSITIVE, 0.123_456_79, -2.0];
        let bytes = encode(&samples, 2, 48_000, Subtype::Float).unwrap();
        let audio = decode(&bytes).unwrap();
        assert_eq!((audio.channels, audio.sample_rate, audio.frames()), (2, 48_000, 4));
        assert_eq!(
            audio.samples.iter().map(|s| s.to_bits()).collect::<Vec<_>>(),
            samples.iter().map(|s| s.to_bits()).collect::<Vec<_>>()
        );
    }

    #[test]
    fn pcm24_uses_libsndfile_scaling() {
        let samples = vec![1.0f32, -1.0, 0.0, 0.5, 1.5, -2.0, 0.5 / 8_388_607.0, 1.5 / 8_388_607.0];
        let audio = decode(&encode(&samples, 1, 44_100, Subtype::Pcm24).unwrap()).unwrap();
        let top = 8_388_607.0 / 8_388_608.0;
        assert_eq!(audio.samples, vec![top, -1.0, 0.0, 0.5, top, -1.0, 0.0, 1.0 / 8_388_608.0]);
    }

    #[test]
    fn odd_sized_chunks_are_padded_and_skipped() {
        let mut bytes = encode(&[0.25f32, -0.25], 1, 8_000, Subtype::Pcm16).unwrap();
        // Insert an odd-sized LIST chunk before data, as other writers do.
        let data_at = bytes.windows(4).position(|w| w == b"data").unwrap();
        bytes.splice(data_at..data_at, b"LIST\x03\x00\x00\x00abc\x00".iter().copied());
        let audio = decode(&bytes).unwrap();
        assert_eq!(audio.samples, vec![8192.0 / 32768.0, -8192.0 / 32768.0]);
    }

    #[test]
    fn streamed_identity_equals_the_identity_of_decoded_samples() {
        let samples: Vec<f32> = (0..20_001).map(|i| ((i as f32) * 0.37).sin() * 1.2).collect();
        for subtype in [Subtype::Float, Subtype::Pcm24, Subtype::Pcm16] {
            let bytes = encode(&samples, 1, 48_000, subtype).unwrap();
            let audio = decode(&bytes).unwrap();
            let expected = crate::pcm::identity(&audio.samples, 1, 48_000).unwrap();
            assert_eq!(pcm_identity(&bytes).unwrap(), expected);
        }
    }

    #[test]
    fn unknown_formats_are_unsupported() {
        let mut bytes = encode(&[0.0f32], 1, 8_000, Subtype::Pcm16).unwrap();
        bytes[20] = 2; // ADPCM
        assert!(matches!(decode(&bytes), Err(Error::Unsupported(_))));
        assert!(matches!(decode(b"RIFX\0\0\0\0WAVE"), Err(Error::Unsupported(_))));
    }
}
