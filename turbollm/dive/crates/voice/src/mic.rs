//! The microphone Windows uses by default, in whatever format it has.

use crate::clip::mono;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{
    Error, ErrorKind, FromSample, SampleFormat, SizedSample, Stream, SupportedStreamConfig,
};

/// Dropping it releases the microphone.
pub struct Mic {
    _stream: Stream,
    /// Samples a second.
    pub rate: usize,
}

impl Mic {
    /// Opens the microphone. Both functions are called on the sound system's
    /// own thread, which must not be kept waiting. After `ended`, no more
    /// sound comes.
    pub fn open(
        sound: impl FnMut(Vec<f32>) + Send + 'static,
        ended: impl Fn(Error) + Send + 'static,
    ) -> Result<Mic, Error> {
        let device = cpal::default_host()
            .default_input_device()
            .ok_or(ErrorKind::DeviceNotAvailable)?;
        let config = device.default_input_config()?;
        let ended = move |e: Error| {
            // After these the sound goes on.
            if !matches!(
                e.kind(),
                ErrorKind::Xrun | ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied
            ) {
                ended(e);
            }
        };
        let stream = match config.sample_format() {
            SampleFormat::F32 => stream::<f32>(&device, config, sound, ended),
            SampleFormat::F64 => stream::<f64>(&device, config, sound, ended),
            SampleFormat::I8 => stream::<i8>(&device, config, sound, ended),
            SampleFormat::I16 => stream::<i16>(&device, config, sound, ended),
            SampleFormat::I24 => stream::<cpal::I24>(&device, config, sound, ended),
            SampleFormat::I32 => stream::<i32>(&device, config, sound, ended),
            SampleFormat::U8 => stream::<u8>(&device, config, sound, ended),
            SampleFormat::U16 => stream::<u16>(&device, config, sound, ended),
            SampleFormat::U32 => stream::<u32>(&device, config, sound, ended),
            _ => Err(ErrorKind::UnsupportedConfig.into()),
        }?;
        stream.play()?;
        Ok(Mic {
            _stream: stream,
            rate: config.sample_rate() as usize,
        })
    }
}

fn stream<T: SizedSample>(
    device: &cpal::Device,
    config: SupportedStreamConfig,
    mut sound: impl FnMut(Vec<f32>) + Send + 'static,
    ended: impl FnMut(Error) + Send + 'static,
) -> Result<Stream, Error>
where
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels());
    device.build_input_stream(
        config.into(),
        move |data: &[T], _: &_| sound(mono(data.iter().map(|&s| f32::from_sample_(s)), channels)),
        ended,
        None,
    )
}

/// What to tell the user.
pub fn plain(e: &Error) -> String {
    let said = e.to_string();
    // Windows' "access denied", which cpal does not name.
    let denied = e.kind() == ErrorKind::PermissionDenied
        || ["-2147024891", "os error 5)"]
            .iter()
            .any(|code| said.contains(code));
    if denied {
        return "Windows does not let apps use the microphone. Turn on \"Microphone access\" and \"Let desktop apps access your microphone\" in Settings, Privacy & security, Microphone.".into();
    }
    match e.kind() {
        ErrorKind::DeviceNotAvailable => {
            "No microphone was found. Connect one and try again.".into()
        }
        ErrorKind::DeviceBusy => {
            "Another program is using the microphone. Close it and try again.".into()
        }
        ErrorKind::HostUnavailable => {
            "The sound service of this PC is not running, so the microphone cannot be used.".into()
        }
        _ => format!("The microphone could not be used: {said}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microphone_errors_are_said_plainly() {
        let off = Error::with_message(
            ErrorKind::BackendError,
            "Failed to activate: Zugriff verweigert (os error -2147024891)",
        );
        assert!(plain(&off).contains("Let desktop apps access your microphone"));
        assert!(plain(&ErrorKind::DeviceNotAvailable.into()).starts_with("No microphone"));
    }
}
