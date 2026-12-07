use crate::{AppState, SoneError};
use id3::{Tag, TagLike};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::State;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LocalFile {
    path: PathBuf,
    metadata: LocalMetadata,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMetadata {
    id: i64,
    title: String,
    artist: Option<String>,
    album: Option<String>,
    duration: u32,
    has_cover: bool,
    #[serde(skip_deserializing, default)]
    available: bool,
}

fn inspect(path: PathBuf) -> Result<LocalFile, SoneError> {
    let path = path.canonicalize()?;
    if !path.is_file()
        || !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("mp3"))
    {
        return Err(SoneError::Io("Select an MP3 file".into()));
    }
    let duration = mp3_duration::from_path(&path).map_err(|e| SoneError::Audio(e.to_string()))?;
    if duration.is_zero() {
        return Err(SoneError::Audio("No MP3 audio found".into()));
    }
    let tag = Tag::read_from_path(&path).unwrap_or_default();
    // Negative, JS-safe queue IDs are disjoint from unsigned TIDAL IDs.
    let id = -((uuid::Uuid::new_v4().as_u128() >> 80) as i64 + 1);
    let metadata = LocalMetadata {
        id,
        title: tag.title().map(str::to_owned).unwrap_or_else(|| {
            path.file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        }),
        artist: tag.artist().map(str::to_owned),
        album: tag.album().map(str::to_owned),
        duration: duration.as_secs_f64().round().max(1.0) as u32,
        has_cover: tag.pictures().next().is_some(),
        available: true,
    };
    Ok(LocalFile { path, metadata })
}

pub fn registered_path(state: &AppState, id: i64) -> Result<PathBuf, SoneError> {
    state
        .read_settings()?
        .unwrap_or_default()
        .local_files
        .into_iter()
        .find(|f| f.metadata.id == id && f.path.is_file())
        .map(|f| f.path)
        .ok_or_else(|| {
            SoneError::LocalFileUnavailable(
                "Local file is missing. Locate it in Local files.".into(),
            )
        })
}

pub fn cover(state: &AppState, id: i64) -> Result<Vec<u8>, SoneError> {
    let tag = Tag::read_from_path(registered_path(state, id)?)
        .map_err(|e| SoneError::Io(e.to_string()))?;
    let artwork = tag.pictures().next().map(|p| p.data.clone());
    artwork.ok_or_else(|| SoneError::Io("No embedded artwork".into()))
}

#[tauri::command]
pub async fn list_local_files(state: State<'_, AppState>) -> Result<Vec<LocalMetadata>, SoneError> {
    Ok(state
        .read_settings()?
        .unwrap_or_default()
        .local_files
        .into_iter()
        .map(|f| {
            let mut metadata = f.metadata;
            metadata.available = f.path.is_file();
            metadata
        })
        .collect())
}

#[cfg(target_os = "linux")]
async fn choose(window: tauri::WebviewWindow, multiple: bool) -> Result<Vec<PathBuf>, SoneError> {
    use gtk::prelude::*;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = window.clone();
    window
        .run_on_main_thread(move || {
            let parent = handle.gtk_window().ok();
            let dialog = gtk::FileChooserNative::new(
                Some("Select MP3 files"),
                parent.as_ref(),
                gtk::FileChooserAction::Open,
                Some("Select"),
                Some("Cancel"),
            );
            dialog.set_select_multiple(multiple);
            let filter = gtk::FileFilter::new();
            filter.set_name(Some("MP3 audio"));
            filter.add_mime_type("audio/mpeg");
            for pattern in ["*.mp3", "*.MP3", "*.Mp3", "*.mP3"] {
                filter.add_pattern(pattern);
            }
            dialog.add_filter(filter);
            let paths = if dialog.run() == gtk::ResponseType::Accept {
                dialog.filenames()
            } else {
                Vec::new()
            };
            let _ = tx.send(paths);
        })
        .map_err(|e| SoneError::Io(e.to_string()))?;
    rx.await.map_err(|e| SoneError::Io(e.to_string()))
}

#[cfg(not(target_os = "linux"))]
async fn choose(_window: tauri::WebviewWindow, _multiple: bool) -> Result<Vec<PathBuf>, SoneError> {
    Err(SoneError::Io("The local file picker requires Linux".into()))
}

#[derive(Serialize)]
pub struct ImportResult {
    ids: Vec<i64>,
    errors: Vec<String>,
}

fn inspect_files(paths: Vec<PathBuf>) -> (Vec<LocalFile>, Vec<String>) {
    let mut errors = Vec::new();
    let mut files = Vec::new();
    for path in paths {
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        match inspect(path) {
            Ok(file) => files.push(file),
            Err(err) => errors.push(format!("{name}: {err}")),
        }
    }
    (files, errors)
}

#[tauri::command]
pub async fn select_local_files(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    replace_id: Option<i64>,
) -> Result<ImportResult, SoneError> {
    let paths = choose(window, replace_id.is_none()).await?;
    let (files, mut errors) = tokio::task::spawn_blocking(move || inspect_files(paths))
        .await
        .map_err(|e| SoneError::Io(e.to_string()))?;
    if files.is_empty() {
        return Ok(ImportResult {
            ids: vec![],
            errors,
        });
    }
    state.update_settings(|settings| {
        let mut ids = Vec::new();
        for mut file in files {
            if let Some(existing) = settings
                .local_files
                .iter_mut()
                .find(|f| f.path == file.path)
            {
                if replace_id.is_some_and(|id| existing.metadata.id != id) {
                    errors.push("That file already belongs to another library entry".into());
                    continue;
                }
                file.metadata.id = existing.metadata.id;
                ids.push(file.metadata.id);
                *existing = file;
                continue;
            }
            if let Some(id) = replace_id {
                if let Some(entry) = settings
                    .local_files
                    .iter_mut()
                    .find(|f| f.metadata.id == id)
                {
                    file.metadata.id = id;
                    *entry = file;
                    ids.push(id);
                }
            } else {
                ids.push(file.metadata.id);
                settings.local_files.push(file);
            }
        }
        ImportResult { ids, errors }
    })
}

#[tauri::command]
pub async fn forget_local_file(state: State<'_, AppState>, id: i64) -> Result<(), SoneError> {
    state.update_settings(|s| s.local_files.retain(|f| f.metadata.id != id))
}

pub fn file_uri(state: &AppState, id: i64) -> Result<String, SoneError> {
    gstreamer::glib::filename_to_uri(registered_path(state, id)?, None)
        .map(|uri| uri.into())
        .map_err(|e| SoneError::Io(e.to_string()))
}

#[tauri::command]
pub async fn play_local_file(state: State<'_, AppState>, track_id: i64) -> Result<(), SoneError> {
    let uri = file_uri(&state, track_id)?;
    let player = state.audio_player.clone();
    use std::sync::atomic::Ordering;
    state
        .last_replay_gain
        .store(f64::NAN.to_bits(), Ordering::Relaxed);
    state
        .last_peak_amplitude
        .store(f64::NAN.to_bits(), Ordering::Relaxed);
    tokio::task::spawn_blocking(move || {
        player.set_normalization_gain(1.0)?;
        player.play_url(&uri, None)
    })
    .await
    .map_err(|e| SoneError::Audio(e.to_string()))?
    .map_err(SoneError::Audio)
}

#[cfg(test)]
mod tests {
    use super::*;
    use gst::prelude::*;
    use gstreamer as gst;

    fn decode_file(path: PathBuf) -> LocalMetadata {
        let file = inspect(path).expect("read local MP3");
        let uri = gst::glib::filename_to_uri(&file.path, None).unwrap();
        let decode = crate::audio::make_stream_decodebin(&uri).unwrap();
        let sink = gst::ElementFactory::make("fakesink").build().unwrap();
        let pipeline = gst::Pipeline::new();
        pipeline.add_many([&decode, &sink]).unwrap();
        let input = sink.static_pad("sink").unwrap();
        decode.connect_pad_added(move |_, pad| {
            pad.link(&input).unwrap();
        });
        pipeline.set_state(gst::State::Paused).unwrap();
        assert_eq!(
            pipeline.state(gst::ClockTime::from_seconds(5)).1,
            gst::State::Paused
        );
        pipeline
            .seek_simple(gst::SeekFlags::FLUSH, gst::ClockTime::from_mseconds(100))
            .unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        let msg = pipeline.bus().unwrap().timed_pop_filtered(
            gst::ClockTime::from_seconds(10),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        pipeline.set_state(gst::State::Null).unwrap();
        assert!(matches!(msg.unwrap().view(), gst::MessageView::Eos(_)));
        file.metadata
    }

    #[test]
    fn plays_and_seeks_an_untagged_mp3_with_a_unicode_filename() {
        gst::init().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Test canción.mp3");
        let encoder = gst::parse::launch(
            "audiotestsrc num-buffers=90 ! audioconvert ! lamemp3enc ! filesink name=output",
        )
        .unwrap();
        encoder
            .downcast_ref::<gst::Bin>()
            .unwrap()
            .by_name("output")
            .unwrap()
            .set_property("location", &path);
        encoder.set_state(gst::State::Playing).unwrap();
        let msg = encoder
            .bus()
            .unwrap()
            .timed_pop_filtered(
                gst::ClockTime::from_seconds(10),
                &[gst::MessageType::Eos, gst::MessageType::Error],
            )
            .unwrap();
        encoder.set_state(gst::State::Null).unwrap();
        assert!(matches!(msg.view(), gst::MessageView::Eos(_)));
        let metadata = decode_file(path);
        assert_eq!(metadata.title, "Test canción");
        assert!(metadata.id < 0 && metadata.duration >= 2);
    }
}
