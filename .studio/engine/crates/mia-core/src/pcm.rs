// SPDX-License-Identifier: GPL-3.0-or-later
//! Decoded PCM identity (tools/pcm.py): the SHA-256 of the samples as 32-bit IEEE float, little-endian,
//! interleaved frames, channels in file order, stated beside the sample rate, channel count and frame count.

use sha2::{Digest, Sha256};

/// The identity layout, as recorded beside every digest.
pub const FORMAT: &str = "float32le-interleaved";

/// The identity of decoded audio.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Identity {
    pub channels: usize,
    pub sample_rate: u32,
    pub frames: usize,
    pub sha256: String,
}

/// Audio that has no PCM identity.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    NonFinite,
    Layout,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::NonFinite => "Audio contains non-finite samples",
            Error::Layout => "Interleaved samples are not a whole number of frames",
        })
    }
}

impl std::error::Error for Error {}

/// Incremental PCM identity over float32 little-endian interleaved bytes.
pub struct Hasher {
    sha: Sha256,
    channels: usize,
    sample_rate: u32,
    samples: usize,
}

impl Hasher {
    pub fn new(channels: usize, sample_rate: u32) -> Hasher {
        Hasher { sha: Sha256::new(), channels, sample_rate, samples: 0 }
    }

    /// Adds whole samples (4 bytes each); fails on a non-finite sample.
    pub fn update(&mut self, bytes: &[u8]) -> Result<(), Error> {
        if bytes.len() % 4 != 0 {
            return Err(Error::Layout);
        }
        if !bytes.chunks_exact(4).all(|b| f32::from_le_bytes(b.try_into().unwrap()).is_finite()) {
            return Err(Error::NonFinite);
        }
        self.sha.update(bytes);
        self.samples += bytes.len() / 4;
        Ok(())
    }

    pub fn finish(self) -> Result<Identity, Error> {
        if self.channels == 0 || self.samples % self.channels != 0 {
            return Err(Error::Layout);
        }
        Ok(Identity {
            channels: self.channels,
            sample_rate: self.sample_rate,
            frames: self.samples / self.channels,
            sha256: crate::canonical::hex(&self.sha.finalize()),
        })
    }
}

/// The identity of interleaved float samples.
pub fn identity(samples: &[f32], channels: usize, sample_rate: u32) -> Result<Identity, Error> {
    if channels == 0 || samples.len() % channels != 0 {
        return Err(Error::Layout);
    }
    let mut hasher = Sha256::new();
    let mut block = [0u8; 4 * 4096];
    for chunk in samples.chunks(4096) {
        if !chunk.iter().all(|sample| sample.is_finite()) {
            return Err(Error::NonFinite);
        }
        for (bytes, sample) in block.chunks_exact_mut(4).zip(chunk) {
            bytes.copy_from_slice(&sample.to_le_bytes());
        }
        hasher.update(&block[..chunk.len() * 4]);
    }
    Ok(Identity {
        channels,
        sample_rate,
        frames: samples.len() / channels,
        sha256: crate::canonical::hex(&hasher.finalize()),
    })
}

/// The identity of samples already laid out as float32 little-endian interleaved bytes: their digest is the
/// SHA-256 of those bytes, once every sample is known to be finite.
pub fn identity_le_bytes(bytes: &[u8], channels: usize, sample_rate: u32) -> Result<Identity, Error> {
    if channels == 0 || bytes.len() % (4 * channels) != 0 {
        return Err(Error::Layout);
    }
    if !bytes.chunks_exact(4).all(|b| f32::from_le_bytes(b.try_into().unwrap()).is_finite()) {
        return Err(Error::NonFinite);
    }
    Ok(Identity {
        channels,
        sample_rate,
        frames: bytes.len() / 4 / channels,
        sha256: crate::canonical::sha256_hex(bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_hashes_little_endian_float_frames() {
        let samples = [0.0f32, -1.0, 0.5, 0.25];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let id = identity(&samples, 2, 48_000).unwrap();
        assert_eq!((id.channels, id.frames, id.sample_rate), (2, 2, 48_000));
        assert_eq!(id.sha256, crate::canonical::sha256_hex(&bytes));
    }

    #[test]
    fn non_finite_and_ragged_audio_have_no_identity() {
        assert_eq!(identity(&[0.0, f32::NAN], 1, 1), Err(Error::NonFinite));
        assert_eq!(identity(&[0.0, 1.0, 0.0], 2, 1), Err(Error::Layout));
    }

    #[test]
    fn long_audio_is_hashed_across_blocks() {
        let samples: Vec<f32> = (0..10_001).map(|i| (i as f32 * 0.001).sin()).collect();
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        assert_eq!(identity(&samples, 1, 44_100).unwrap().sha256, crate::canonical::sha256_hex(&bytes));
    }
}
