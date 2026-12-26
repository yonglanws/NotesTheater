//! High-throughput frame pipe (in-process session + CLI stdin) & atomic remux/transcode engine.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ChildStderr;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::JoinHandle;
use std::time::Instant;

use serde::{Deserialize, Serialize};

use crate::color;
use crate::hardware::{Codec, EncoderSpec, resolve_encoder};

const QUEUED_FRAMES: usize = 8;

enum PipeBuf {
    Owned(Vec<u8>),
    Shared { data: Arc<Vec<u8>>, offset: usize },
}

impl PipeBuf {
    fn as_slice(&self) -> &[u8] {
        match self {
            Self::Owned(v) => v.as_slice(),
            Self::Shared { data, offset } => &data[*offset..],
        }
    }
}

pub fn partial_output_path(output: &Path) -> PathBuf {
    match output.extension() {
        Some(ext) => output.with_extension(format!("partial.{}", ext.to_string_lossy())),
        None => output.with_extension("partial"),
    }
}

pub fn audio_truncation_args(frame_count: Option<u32>, fps: u32) -> Vec<String> {
    if let Some(frames) = frame_count.filter(|&f| f > 0)
        && fps > 0
    {
        return vec![
            "-t".to_owned(),
            format!("{:.6}", f64::from(frames) / f64::from(fps)),
        ];
    }
    Vec::new()
}

pub fn write_output_atomically<T>(
    output: &Path,
    write_fn: impl FnOnce(&Path) -> Result<T, String>,
) -> Result<T, String> {
    if let Some(parent) = output.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create output dir: {e}"))?;
    }
    let partial = partial_output_path(output);
    let _ = std::fs::remove_file(&partial);
    match write_fn(&partial) {
        Ok(val) => {
            if !partial.exists() {
                return Err(format!(
                    "encoder reported success but wrote no output: {}",
                    partial.display()
                ));
            }
            if output.exists() {
                let _ = std::fs::remove_file(output);
            }
            std::fs::rename(&partial, output)
                .map_err(|e| format!("failed to rename partial output: {e}"))?;
            Ok(val)
        }
        Err(err) => {
            let _ = std::fs::remove_file(&partial);
            Err(err)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeFormat {
    Yuv420p,
    Nv12,
    Rgba,
    Mjpeg,
}

impl PipeFormat {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "yuv420p" | "rawvideo" | "i420" => Some(Self::Yuv420p),
            "nv12" => Some(Self::Nv12),
            "rgba" => Some(Self::Rgba),
            "mjpeg" | "jpeg" => Some(Self::Mjpeg),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct PipeEncodeOptions {
    pub ffmpeg: PathBuf,
    pub output: PathBuf,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub format: PipeFormat,
    pub codec: Codec,
    pub encoder_choice: String,
    pub crf: u32,
    pub preset: Option<String>,
    pub gop: Option<u32>,
    pub faststart: bool,
    pub rust_yuv_convert: bool,
    pub low_power: bool,
    pub dedup: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipeEncodeResult {
    pub ok: bool,
    pub output_path: String,
    pub frames: u64,
    pub deduped_frames: u64,
    pub file_size: u64,
    pub encoder: String,
    pub elapsed_ms: u128,
}

fn write_frames_loop(
    mut pipe: impl Write,
    rx: mpsc::Receiver<PipeBuf>,
    recycle_tx: mpsc::SyncSender<Vec<u8>>,
) -> io::Result<u64> {
    let mut written_chunks: u64 = 0;
    for buf in rx {
        pipe.write_all(buf.as_slice())?;
        written_chunks += 1;
        // Recycle Owned buffers and solely-owned Shared buffers into the bounded pool
        // (`try_send` drops excess immediately when full, eliminating multi-MB mmap churn without leaking).
        match buf {
            PipeBuf::Owned(mut v) => {
                v.clear();
                let _ = recycle_tx.try_send(v);
            }
            PipeBuf::Shared { data, .. } => {
                if let Ok(mut v) = Arc::try_unwrap(data) {
                    v.clear();
                    let _ = recycle_tx.try_send(v);
                }
            }
        }
    }
    pipe.flush()?;
    Ok(written_chunks)
}

const STDERR_TAIL_CAP: usize = 64 * 1024;

/// Continuously drain ffmpeg stderr on its own thread so the OS pipe buffer can never fill up mid-render and
/// deadlock the writer thread. Keeps only a bounded 64 KiB tail ring for error diagnostics; returns the tail on EOF.
fn spawn_stderr_drain(mut stderr: ChildStderr) -> io::Result<JoinHandle<Vec<u8>>> {
    std::thread::Builder::new()
        .name("ournotes-export-stderr".into())
        .spawn(move || {
            let mut tail: Vec<u8> = Vec::with_capacity(STDERR_TAIL_CAP);
            let mut chunk = [0u8; 8192];
            loop {
                match stderr.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(n) => {
                        tail.extend_from_slice(&chunk[..n]);
                        if tail.len() > STDERR_TAIL_CAP {
                            let excess = tail.len() - STDERR_TAIL_CAP;
                            tail = tail.split_off(excess);
                        }
                    }
                    Err(ref e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            tail
        })
}

#[derive(Clone)]
pub struct PipeAbortHandle {
    child: Arc<Mutex<Option<Child>>>,
    aborted: Arc<AtomicBool>,
}

impl PipeAbortHandle {
    pub fn for_test(aborted: Arc<AtomicBool>) -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            aborted,
        }
    }

    pub fn abort_now(&self) {
        self.aborted.store(true, Ordering::Release);
        if let Ok(mut guard) = self.child.lock()
            && let Some(ref mut child) = *guard
        {
            let _ = child.kill();
        }
    }

    pub fn is_aborted(&self) -> bool {
        self.aborted.load(Ordering::Acquire)
    }
}

/// Reusable in-process FFmpeg streaming pipe session with bounded ring-buffer recycling,
/// rayon RGBA->BT.709 conversion, and zero-conversion duplicate/static-frame repeat.
pub struct PipeSession {
    output: PathBuf,
    partial: PathBuf,
    format: PipeFormat,
    width: u32,
    height: u32,
    convert_in_rust: bool,
    dedup_default: bool,
    encoder_label: String,
    started: Instant,
    child: Arc<Mutex<Option<Child>>>,
    aborted: Arc<AtomicBool>,
    tx: Option<mpsc::SyncSender<PipeBuf>>,
    recycle_rx: mpsc::Receiver<Vec<u8>>,
    spare: Vec<Vec<u8>>,
    writer: Option<JoinHandle<io::Result<u64>>>,
    stderr_thread: Option<JoinHandle<Vec<u8>>>,
    frames: u64,
    deduped_frames: u64,
    last_in_hash: Option<u64>,
    last_in_frame: Vec<u8>,
    last_out_frame: Vec<u8>,
    last_out_shared: Option<PipeBuf>,
}

impl PipeSession {
    pub fn open(opts: &PipeEncodeOptions) -> Result<Self, String> {
        color::check_encode_size(opts.width, opts.height)?;
        let started = Instant::now();
        let gop = opts.gop.or(Some(opts.fps.saturating_mul(4)));
        let spec = resolve_encoder(
            &opts.ffmpeg,
            &opts.encoder_choice,
            opts.codec,
            opts.crf,
            opts.preset.as_deref(),
            gop,
            opts.low_power,
        );

        let convert_in_rust = opts.format == PipeFormat::Rgba && opts.rust_yuv_convert;
        let ffmpeg_receives_yuv =
            opts.format == PipeFormat::Yuv420p || opts.format == PipeFormat::Nv12 || convert_in_rust;
        let input_pix_fmt = if opts.format == PipeFormat::Nv12 {
            Some("nv12")
        } else {
            None
        };
        let filters = spec.filter_chain_for_input(input_pix_fmt, !ffmpeg_receives_yuv, None);

        if let Some(parent) = opts.output.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create output dir: {e}"))?;
        }
        let partial = partial_output_path(&opts.output);
        let _ = std::fs::remove_file(&partial);

        let mut cmd = Command::new(&opts.ffmpeg);
        cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-y"])
            .args(spec.global_args());

        match opts.format {
            PipeFormat::Yuv420p => {
                cmd.args([
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "yuv420p",
                    "-s",
                    &format!("{}x{}", opts.width, opts.height),
                ])
                .args(color::tag_args())
                .args(["-r", &opts.fps.to_string(), "-i", "pipe:0"]);
            }
            PipeFormat::Nv12 => {
                cmd.args([
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "nv12",
                    "-s",
                    &format!("{}x{}", opts.width, opts.height),
                ])
                .args(color::tag_args())
                .args(["-r", &opts.fps.to_string(), "-i", "pipe:0"]);
            }
            PipeFormat::Rgba if convert_in_rust => {
                cmd.args([
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "yuv420p",
                    "-s",
                    &format!("{}x{}", opts.width, opts.height),
                ])
                .args(color::tag_args())
                .args(["-r", &opts.fps.to_string(), "-i", "pipe:0"]);
            }
            PipeFormat::Rgba => {
                cmd.args([
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "rgba",
                    "-s",
                    &format!("{}x{}", opts.width, opts.height),
                    "-r",
                    &opts.fps.to_string(),
                    "-i",
                    "pipe:0",
                ]);
            }
            PipeFormat::Mjpeg => {
                cmd.args([
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "mjpeg",
                    "-framerate",
                    &opts.fps.to_string(),
                    "-i",
                    "pipe:0",
                ]);
            }
        }

        cmd.args(spec.output_args(&filters));
        if opts.faststart {
            cmd.args(["-movflags", "+faststart"]);
        }
        cmd.arg(&partial)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn ffmpeg pipe encoder: {e}"))?;
        let child_stdin = match child.stdin.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ffmpeg child stdin unavailable".to_owned());
            }
        };
        let child_stderr = match child.stderr.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ffmpeg child stderr unavailable".to_owned());
            }
        };
        let stderr_thread = match spawn_stderr_drain(child_stderr) {
            Ok(h) => h,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("failed to spawn stderr drain thread: {e}"));
            }
        };

        let (tx, rx) = mpsc::sync_channel::<PipeBuf>(QUEUED_FRAMES);
        let (recycle_tx, recycle_rx) = mpsc::sync_channel::<Vec<u8>>(QUEUED_FRAMES + 2);
        let writer = match std::thread::Builder::new()
            .name("ournotes-export-writer".into())
            .spawn(move || write_frames_loop(child_stdin, rx, recycle_tx))
        {
            Ok(w) => w,
            Err(e) => {
                drop(tx);
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_thread.join();
                return Err(format!("failed to spawn writer thread: {e}"));
            }
        };

        Ok(Self {
            output: opts.output.clone(),
            partial,
            format: opts.format,
            width: opts.width,
            height: opts.height,
            convert_in_rust,
            dedup_default: opts.dedup,
            encoder_label: spec.label(),
            started,
            child: Arc::new(Mutex::new(Some(child))),
            aborted: Arc::new(AtomicBool::new(false)),
            tx: Some(tx),
            recycle_rx,
            spare: Vec::with_capacity(QUEUED_FRAMES + 2),
            writer: Some(writer),
            stderr_thread: Some(stderr_thread),
            frames: 0,
            deduped_frames: 0,
            last_in_hash: None,
            last_in_frame: Vec::new(),
            last_out_frame: Vec::new(),
            last_out_shared: None,
        })
    }

    pub fn abort_handle(&self) -> PipeAbortHandle {
        PipeAbortHandle {
            child: Arc::clone(&self.child),
            aborted: Arc::clone(&self.aborted),
        }
    }

    pub fn frame_count(&self) -> u64 {
        self.frames
    }

    pub fn deduped_frame_count(&self) -> u64 {
        self.deduped_frames
    }

    fn take_recycled_buf(&mut self) -> Vec<u8> {
        while let Ok(b) = self.recycle_rx.try_recv() {
            if self.spare.len() < QUEUED_FRAMES + 2 {
                self.spare.push(b);
            }
        }
        self.spare.pop().unwrap_or_default()
    }

    pub fn take_frame_buf(&mut self, capacity: usize) -> Vec<u8> {
        let mut buf = self.take_recycled_buf();
        buf.clear();
        if buf.capacity() < capacity {
            buf.reserve(capacity - buf.capacity());
        }
        buf
    }

    fn return_shared_if_unique(&mut self, prev: Option<PipeBuf>) {
        if let Some(PipeBuf::Shared { data, .. }) = prev
            && let Ok(mut v) = Arc::try_unwrap(data)
            && self.spare.len() < QUEUED_FRAMES + 2
        {
            v.clear();
            self.spare.push(v);
        }
    }

    fn enqueue_out_buf(&mut self, buf: PipeBuf) -> Result<(), String> {
        if self.aborted.load(Ordering::Acquire) {
            return Err("pipe session aborted".to_owned());
        }
        let tx = self
            .tx
            .as_ref()
            .ok_or_else(|| "pipe session already finished".to_owned())?;
        tx.send(buf)
            .map_err(|_| "ffmpeg pipe writer closed unexpectedly".to_owned())
    }

    pub fn repeat_last_frame(&mut self, count: u32) -> Result<(), String> {
        if self.aborted.load(Ordering::Acquire) {
            return Err("pipe session aborted".to_owned());
        }
        if count == 0 {
            return Ok(());
        }
        if let Some(PipeBuf::Shared { data, offset }) = self.last_out_shared.as_ref() {
            let data = Arc::clone(data);
            let offset = *offset;
            for _ in 0..count {
                self.enqueue_out_buf(PipeBuf::Shared {
                    data: Arc::clone(&data),
                    offset,
                })?;
                self.frames += 1;
                self.deduped_frames += 1;
            }
            return Ok(());
        }
        if self.last_out_frame.is_empty() {
            return Err("cannot repeat_last_frame before any frame was written".into());
        }
        for _ in 0..count {
            let mut buf = self.take_recycled_buf();
            buf.clear();
            buf.extend_from_slice(&self.last_out_frame);
            self.enqueue_out_buf(PipeBuf::Owned(buf))?;
            self.frames += 1;
            self.deduped_frames += 1;
        }
        Ok(())
    }

    /// Zero-copy handoff for an owned frame buffer (e.g. incoming WebSocket binary packet with a header prefix).
    pub fn write_chunk_owned(
        &mut self,
        data: Vec<u8>,
        header_offset: usize,
        frames_in_chunk: Option<u32>,
        repeat_count: u32,
        dedup_override: Option<bool>,
    ) -> Result<(), String> {
        if self.aborted.load(Ordering::Acquire) {
            return Err("pipe session aborted".to_owned());
        }
        if header_offset >= data.len() {
            return Ok(());
        }
        if matches!(self.format, PipeFormat::Yuv420p | PipeFormat::Nv12) {
            let payload_len = data.len() - header_offset;
            let frame_bytes = (self.width as usize * self.height as usize * 3) / 2;
            if payload_len % frame_bytes != 0 {
                return Err(format!(
                    "Invalid {:?} chunk: {} bytes is not a multiple of {frame_bytes}",
                    self.format, payload_len
                ));
            }
            let n_frames = (payload_len / frame_bytes) as u64;
            let repeat = repeat_count.max(1);
            let shared = Arc::new(data);
            let last_offset = shared.len() - frame_bytes;
            self.last_out_frame.clear();
            let prev = self.last_out_shared.replace(PipeBuf::Shared {
                data: Arc::clone(&shared),
                offset: last_offset,
            });
            self.return_shared_if_unique(prev);
            for r in 0..repeat {
                self.enqueue_out_buf(PipeBuf::Shared {
                    data: Arc::clone(&shared),
                    offset: header_offset,
                })?;
                self.frames += n_frames;
                if r > 0 {
                    self.deduped_frames += n_frames;
                }
            }
            return Ok(());
        }
        self.write_chunk(
            &data[header_offset..],
            frames_in_chunk,
            repeat_count,
            dedup_override,
        )
    }

    pub fn write_chunk(
        &mut self,
        data: &[u8],
        frames_in_chunk: Option<u32>,
        repeat_count: u32,
        dedup_override: Option<bool>,
    ) -> Result<(), String> {
        if self.aborted.load(Ordering::Acquire) {
            return Err("pipe session aborted".to_owned());
        }
        if data.is_empty() {
            return Ok(());
        }
        let repeat = repeat_count.max(1);
        let dedup = dedup_override.unwrap_or(self.dedup_default);

        match self.format {
            PipeFormat::Yuv420p | PipeFormat::Nv12 => {
                let frame_bytes = (self.width as usize * self.height as usize * 3) / 2;
                if data.len() % frame_bytes != 0 {
                    return Err(format!(
                        "Invalid {:?} chunk: {} bytes is not a multiple of {frame_bytes}",
                        self.format,
                        data.len()
                    ));
                }
                let n_frames = (data.len() / frame_bytes) as u64;
                // Always retain ONLY the last single frame so a subsequent `repeat_last_frame`
                // after a multi-frame rawvideo batch repeats only the final frame, not the whole batch.
                let prev = self.last_out_shared.take();
                self.return_shared_if_unique(prev);
                let last_frame = &data[data.len() - frame_bytes..];
                self.last_out_frame.clear();
                self.last_out_frame.extend_from_slice(last_frame);
                for r in 0..repeat {
                    let mut buf = self.take_recycled_buf();
                    buf.clear();
                    buf.extend_from_slice(data);
                    self.enqueue_out_buf(PipeBuf::Owned(buf))?;
                    self.frames += n_frames;
                    if r > 0 {
                        self.deduped_frames += n_frames;
                    }
                }
                Ok(())
            }
            PipeFormat::Rgba => {
                let rgba_bytes = self.width as usize * self.height as usize * 4;
                if data.len() % rgba_bytes != 0 {
                    return Err(format!(
                        "Invalid rgba chunk: {} bytes is not a multiple of {rgba_bytes}",
                        data.len()
                    ));
                }
                for frame_slice in data.chunks_exact(rgba_bytes) {
                    if self.convert_in_rust {
                        let hash = if dedup {
                            Some(color::fast_frame_hash(frame_slice))
                        } else {
                            None
                        };
                        let is_dup = dedup
                            && hash == self.last_in_hash
                            && !self.last_out_frame.is_empty()
                            && self.last_in_frame == frame_slice;

                        if is_dup {
                            for _ in 0..repeat {
                                let mut buf = self.take_recycled_buf();
                                buf.clear();
                                buf.extend_from_slice(&self.last_out_frame);
                                self.enqueue_out_buf(PipeBuf::Owned(buf))?;
                                self.frames += 1;
                                self.deduped_frames += 1;
                            }
                            continue;
                        }

                        let mut out_buf = self.take_recycled_buf();
                        color::rgba_to_yuv420p_bt709_tv(
                            frame_slice,
                            self.width,
                            self.height,
                            &mut out_buf,
                        )?;
                        let prev = self.last_out_shared.take();
                        self.return_shared_if_unique(prev);
                        self.last_out_frame.clear();
                        self.last_out_frame.extend_from_slice(&out_buf);
                        if dedup {
                            self.last_in_hash = hash;
                            self.last_in_frame.clear();
                            self.last_in_frame.extend_from_slice(frame_slice);
                        }
                        self.enqueue_out_buf(PipeBuf::Owned(out_buf))?;
                        self.frames += 1;
                        if repeat > 1 {
                            self.repeat_last_frame(repeat - 1)?;
                        }
                    } else {
                        let prev = self.last_out_shared.take();
                        self.return_shared_if_unique(prev);
                        self.last_out_frame.clear();
                        self.last_out_frame.extend_from_slice(frame_slice);
                        for r in 0..repeat {
                            let mut buf = self.take_recycled_buf();
                            buf.clear();
                            buf.extend_from_slice(frame_slice);
                            self.enqueue_out_buf(PipeBuf::Owned(buf))?;
                            self.frames += 1;
                            if r > 0 {
                                self.deduped_frames += 1;
                            }
                        }
                    }
                }
                Ok(())
            }
            PipeFormat::Mjpeg => {
                let n = u64::from(frames_in_chunk.unwrap_or(1));
                if n == 1 || repeat > 1 || dedup {
                    let prev = self.last_out_shared.take();
                    self.return_shared_if_unique(prev);
                    self.last_out_frame.clear();
                    self.last_out_frame.extend_from_slice(data);
                }
                for r in 0..repeat {
                    let mut buf = self.take_recycled_buf();
                    buf.clear();
                    buf.extend_from_slice(data);
                    self.enqueue_out_buf(PipeBuf::Owned(buf))?;
                    self.frames += n;
                    if r > 0 {
                        self.deduped_frames += n;
                    }
                }
                Ok(())
            }
        }
    }

    pub fn finish(mut self) -> Result<PipeEncodeResult, String> {
        self.tx.take();
        let writer_res = self
            .writer
            .take()
            .map(|w| {
                w.join()
                    .unwrap_or_else(|_| Err(io::Error::other("writer thread panicked")))
            })
            .unwrap_or(Ok(0));

        let mut child = self
            .child
            .lock()
            .ok()
            .and_then(|mut g| g.take())
            .ok_or_else(|| "ffmpeg child missing".to_owned())?;
        if self.aborted.load(Ordering::Acquire) || writer_res.is_err() {
            let _ = child.kill();
        }
        // stderr is already being drained concurrently by stderr_thread, so wait() (never wait_with_output,
        // which would try to read already-taken pipes) followed by joining the drain thread is deadlock-free.
        let status = match child.wait() {
            Ok(s) => s,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = self.stderr_thread.take() {
                    let _ = h.join();
                }
                return Err(format!("failed to wait on ffmpeg: {e}"));
            }
        };
        let stderr_bytes = self
            .stderr_thread
            .take()
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        if self.aborted.load(Ordering::Acquire) {
            let _ = std::fs::remove_file(&self.partial);
            return Err("pipe session aborted".to_owned());
        }

        if let Err(e) = writer_res {
            let _ = std::fs::remove_file(&self.partial);
            return Err(format!("ffmpeg stdin write error: {e}"));
        }
        if !status.success() {
            let _ = std::fs::remove_file(&self.partial);
            let stderr = String::from_utf8_lossy(&stderr_bytes);
            return Err(format!(
                "ffmpeg pipe-encode exited with {}: {}",
                status,
                stderr.trim()
            ));
        }
        if !self.partial.exists() {
            return Err(format!(
                "encoder reported success but wrote no output: {}",
                self.partial.display()
            ));
        }
        if self.output.exists() {
            let _ = std::fs::remove_file(&self.output);
        }
        std::fs::rename(&self.partial, &self.output)
            .map_err(|e| format!("failed to rename partial output: {e}"))?;

        let file_size = std::fs::metadata(&self.output)
            .map(|m| m.len())
            .map_err(|e| format!("failed to stat output: {e}"))?;
        Ok(PipeEncodeResult {
            ok: true,
            output_path: self.output.to_string_lossy().into_owned(),
            frames: self.frames,
            deduped_frames: self.deduped_frames,
            file_size,
            encoder: self.encoder_label.clone(),
            elapsed_ms: self.started.elapsed().as_millis(),
        })
    }

    pub fn abort(mut self) {
        self.aborted.store(true, Ordering::Release);
        self.tx.take();
        if let Some(mut child) = self.child.lock().ok().and_then(|mut g| g.take()) {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(w) = self.writer.take() {
            let _ = w.join();
        }
        if let Some(h) = self.stderr_thread.take() {
            let _ = h.join();
        }
        let _ = std::fs::remove_file(&self.partial);
        let _ = std::fs::remove_file(&self.output);
    }
}

impl Drop for PipeSession {
    fn drop(&mut self) {
        self.tx.take();
        if let Some(mut child) = self.child.lock().ok().and_then(|mut g| g.take()) {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(w) = self.writer.take() {
            let _ = w.join();
        }
        if let Some(h) = self.stderr_thread.take() {
            let _ = h.join();
        }
        // `finish()` already renamed `partial` -> `output`; if `partial` still exists here,
        // the session ended without finishing cleanly, so always clean up the temp file.
        let _ = std::fs::remove_file(&self.partial);
        if self.aborted.load(Ordering::Acquire) {
            let _ = std::fs::remove_file(&self.output);
        }
    }
}

pub fn run_pipe_encode(opts: &PipeEncodeOptions) -> Result<PipeEncodeResult, String> {
    let mut session = PipeSession::open(opts)?;
    let mut stdin = io::stdin().lock();

    let read_res: Result<(), String> = match opts.format {
        PipeFormat::Yuv420p | PipeFormat::Nv12 => {
            let frame_bytes = (opts.width as usize * opts.height as usize * 3) / 2;
            let mut buf = vec![0u8; frame_bytes];
            loop {
                let n = read_exact_or_eof(&mut stdin, &mut buf)
                    .map_err(|e| format!("stdin read error: {e}"))?;
                if n == 0 {
                    break;
                }
                if n != frame_bytes {
                    return Err(format!(
                        "truncated rawvideo {:?} frame: got {n} bytes, expected {frame_bytes}",
                        opts.format
                    ));
                }
                session.write_chunk(&buf, Some(1), 1, None)?;
            }
            Ok(())
        }
        PipeFormat::Rgba => {
            let rgba_bytes = opts.width as usize * opts.height as usize * 4;
            let mut buf = vec![0u8; rgba_bytes];
            loop {
                let n = read_exact_or_eof(&mut stdin, &mut buf)
                    .map_err(|e| format!("stdin read error: {e}"))?;
                if n == 0 {
                    break;
                }
                if n != rgba_bytes {
                    return Err(format!(
                        "truncated rawvideo rgba frame: got {n} bytes, expected {rgba_bytes}"
                    ));
                }
                session.write_chunk(&buf, Some(1), 1, None)?;
            }
            Ok(())
        }
        PipeFormat::Mjpeg => {
            let mut buf = vec![0u8; 256 * 1024];
            loop {
                let n = stdin
                    .read(&mut buf)
                    .map_err(|e| format!("stdin read error: {e}"))?;
                if n == 0 {
                    break;
                }
                session.write_chunk(&buf[..n], Some(1), 1, Some(false))?;
            }
            Ok(())
        }
    };

    if let Err(err) = read_res {
        session.abort();
        return Err(err);
    }
    session.finish()
}

fn read_exact_or_eof(reader: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match reader.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

pub fn bt709_vui_bsf(codec: Codec) -> &'static str {
    match codec {
        Codec::H264 => {
            "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0"
        }
        Codec::Hevc => {
            "hevc_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0"
        }
    }
}

pub fn detect_video_codec(ffmpeg: &Path, video: &Path) -> Option<Codec> {
    let out = Command::new(ffmpeg)
        .args(["-hide_banner", "-i"])
        .arg(video)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .ok()?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    for line in stderr.lines() {
        if let Some(pos) = line.find("Video:") {
            let after = line[pos + 6..].trim_start().to_ascii_lowercase();
            if after.starts_with("hevc") || after.starts_with("h265") {
                return Some(Codec::Hevc);
            }
            if after.starts_with("h264") || after.starts_with("avc") {
                return Some(Codec::H264);
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
pub struct RemuxOptions {
    pub ffmpeg: PathBuf,
    pub video: PathBuf,
    pub audio: Option<PathBuf>,
    pub output: PathBuf,
    pub audio_bitrate: String,
    pub frame_count: Option<u32>,
    pub fps: u32,
    pub start_frame: u32,
    pub transcode: bool,
    pub codec: Codec,
    pub input_codec: Option<Codec>,
    pub encoder_choice: String,
    pub crf: u32,
    pub preset: Option<String>,
    pub width: u32,
    pub height: u32,
    pub input_width: u32,
    pub input_height: u32,
    pub gop: Option<u32>,
    pub max_mbps: f64,
    pub low_power: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemuxResult {
    pub ok: bool,
    pub output_path: String,
    pub file_size: u64,
    pub transcoded: bool,
    pub encoder: String,
    pub elapsed_ms: u128,
}

pub fn run_remux(opts: &RemuxOptions) -> Result<RemuxResult, String> {
    let started = Instant::now();
    let input_bytes = std::fs::metadata(&opts.video)
        .map(|m| m.len())
        .map_err(|e| format!("input video unreadable: {e}"))?;

    let mut need_transcode = opts.transcode;
    if !need_transcode
        && opts.max_mbps > 0.0
        && let Some(frames) = opts.frame_count.filter(|&f| f > 0)
        && opts.fps > 0
    {
        let duration_sec = f64::from(frames) / f64::from(opts.fps);
        if duration_sec >= 2.0 {
            let actual_mbps = (input_bytes as f64 * 8.0) / (duration_sec * 1_000_000.0);
            if actual_mbps > opts.max_mbps {
                need_transcode = true;
            }
        }
    }

    let has_audio = opts.audio.as_ref().is_some_and(|p| p.exists());
    let truncation = audio_truncation_args(opts.frame_count, opts.fps);
    let mut used_encoder = "copy".to_owned();

    if !need_transcode {
        let detected_codec = opts
            .input_codec
            .or_else(|| detect_video_codec(&opts.ffmpeg, &opts.video));
        let run_copy = |with_bsf: bool, partial: &Path| -> Result<(), String> {
            let mut cmd = Command::new(&opts.ffmpeg);
            cmd.args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error"])
                .arg("-i")
                .arg(&opts.video);
            if let Some(audio_path) = opts.audio.as_ref().filter(|_| has_audio) {
                if opts.start_frame > 0 && opts.fps > 0 {
                    cmd.args([
                        "-ss",
                        &format!("{:.6}", f64::from(opts.start_frame) / f64::from(opts.fps)),
                    ]);
                }
                cmd.arg("-i").arg(audio_path);
                cmd.args(["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy"]);
                if with_bsf && let Some(stream_codec) = detected_codec {
                    cmd.args(["-bsf:v", bt709_vui_bsf(stream_codec)]);
                    if stream_codec == Codec::Hevc {
                        cmd.args(["-tag:v", "hvc1"]);
                    }
                }
                cmd.args(["-c:a", "aac", "-b:a", &opts.audio_bitrate]);
            } else {
                cmd.args(["-c:v", "copy"]);
                if with_bsf && let Some(stream_codec) = detected_codec {
                    cmd.args(["-bsf:v", bt709_vui_bsf(stream_codec)]);
                    if stream_codec == Codec::Hevc {
                        cmd.args(["-tag:v", "hvc1"]);
                    }
                }
            }
            cmd.args(&truncation)
                .args(["-movflags", "+faststart"])
                .arg(partial);
            let out = cmd
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("failed to spawn ffmpeg remux: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!(
                    "ffmpeg remux exited with {}: {}",
                    out.status,
                    err.trim()
                ));
            }
            Ok(())
        };

        write_output_atomically(&opts.output, |partial| {
            if detected_codec.is_some() {
                match run_copy(true, partial) {
                    Ok(()) => {
                        used_encoder = "copy+bt709".to_owned();
                        Ok(())
                    }
                    Err(_) => {
                        let _ = std::fs::remove_file(partial);
                        run_copy(false, partial)
                    }
                }
            } else {
                run_copy(false, partial)
            }
        })?;
    } else {
        color::check_encode_size(opts.width, opts.height)?;
        let gop = opts.gop.or(Some(opts.fps.saturating_mul(4)));
        let primary = resolve_encoder(
            &opts.ffmpeg,
            &opts.encoder_choice,
            opts.codec,
            opts.crf,
            opts.preset.as_deref(),
            gop,
            opts.low_power,
        );
        let resize = if opts.input_width != opts.width || opts.input_height != opts.height {
            Some((opts.width, opts.height))
        } else {
            None
        };

        let run_once = |spec: &EncoderSpec, partial: &Path| -> Result<(), String> {
            let filters = spec.filter_chain(true, resize);
            let mut cmd = Command::new(&opts.ffmpeg);
            cmd.args(["-hide_banner", "-nostdin", "-y", "-loglevel", "error"])
                .args(spec.global_args())
                .arg("-i")
                .arg(&opts.video);
            if let Some(audio_path) = opts.audio.as_ref().filter(|_| has_audio) {
                if opts.start_frame > 0 && opts.fps > 0 {
                    cmd.args([
                        "-ss",
                        &format!("{:.6}", f64::from(opts.start_frame) / f64::from(opts.fps)),
                    ]);
                }
                cmd.arg("-i").arg(audio_path);
            }
            cmd.args(spec.output_args(&filters));
            if has_audio {
                cmd.args([
                    "-c:a",
                    "aac",
                    "-b:a",
                    &opts.audio_bitrate,
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                ]);
            }
            cmd.args(["-r", &opts.fps.to_string()])
                .args(&truncation)
                .args(["-movflags", "+faststart"])
                .arg(partial);

            let out = cmd
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("failed to spawn ffmpeg transcode: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(format!(
                    "ffmpeg transcode ({}) exited with {}: {}",
                    spec.label(),
                    out.status,
                    err.trim()
                ));
            }
            Ok(())
        };

        write_output_atomically(&opts.output, |partial| match run_once(&primary, partial) {
            Ok(()) => {
                used_encoder = primary.label();
                Ok(())
            }
            Err(first_err) => {
                let second = primary.fallback_spec();
                let sw = primary.fallback_software();
                if second != primary && second != sw && run_once(&second, partial).is_ok() {
                    used_encoder = second.label();
                    return Ok(());
                }
                if sw != primary {
                    run_once(&sw, partial)?;
                    used_encoder = sw.label();
                    return Ok(());
                }
                Err(first_err)
            }
        })?;
    }

    let file_size = std::fs::metadata(&opts.output)
        .map(|m| m.len())
        .map_err(|e| format!("failed to stat output: {e}"))?;
    Ok(RemuxResult {
        ok: true,
        output_path: opts.output.to_string_lossy().into_owned(),
        file_size,
        transcoded: need_transcode,
        encoder: used_encoder,
        elapsed_ms: started.elapsed().as_millis(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writer_loop_preserves_order_and_recycles_buffers() {
        let (tx, rx) = mpsc::sync_channel(4);
        let (rtx, rrx) = mpsc::sync_channel(4);
        tx.send(PipeBuf::Owned(vec![1u8, 2])).unwrap();
        tx.send(PipeBuf::Owned(vec![3u8, 4])).unwrap();
        tx.send(PipeBuf::Shared {
            data: Arc::new(vec![9u8, 5, 6]),
            offset: 1,
        })
        .unwrap();
        drop(tx);
        let mut sink = Vec::new();
        let count = write_frames_loop(&mut sink, rx, rtx).unwrap();
        assert_eq!(count, 3);
        assert_eq!(sink, vec![1, 2, 3, 4, 5, 6]);
        let recycled: Vec<Vec<u8>> = rrx.iter().collect();
        // Recycled buffers are cleared and bounded; solely-owned Shared buffer is also pooled.
        assert_eq!(recycled.len(), 3);
        assert!(recycled.iter().all(Vec::is_empty));
    }

    #[test]
    fn bt709_vui_bsf_matches_h264_and_hevc() {
        assert_eq!(
            bt709_vui_bsf(Codec::H264),
            "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0"
        );
        assert_eq!(
            bt709_vui_bsf(Codec::Hevc),
            "hevc_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0"
        );
    }

    #[test]
    fn non_qsv_lp_fallback_spec_equals_fallback_software_avoiding_duplicate_pass() {
        use crate::hardware::{Backend, EncoderSpec};
        let nvenc = EncoderSpec::Hardware {
            backend: Backend::Nvenc,
            codec: Codec::H264,
            crf: 23,
            gop: Some(60),
            low_power: true,
        };
        assert_eq!(nvenc.fallback_spec(), nvenc.fallback_software());

        let qsv_lp = EncoderSpec::Hardware {
            backend: Backend::Qsv,
            codec: Codec::Hevc,
            crf: 27,
            gop: Some(120),
            low_power: true,
        };
        assert_ne!(qsv_lp.fallback_spec(), qsv_lp.fallback_software());
    }

    #[test]
    fn abort_handle_marks_aborted_without_blocking() {
        let flag = Arc::new(AtomicBool::new(false));
        let handle = PipeAbortHandle::for_test(Arc::clone(&flag));
        assert!(!handle.is_aborted());
        handle.abort_now();
        assert!(handle.is_aborted());
        assert!(flag.load(Ordering::Acquire));
    }

    #[test]
    fn yuv420p_batch_repeat_repeats_only_last_single_frame() {
        let width = 4u32;
        let height = 4u32;
        let frame_bytes = (width as usize * height as usize * 3) / 2; // 24 bytes
        let (tx, rx) = mpsc::sync_channel::<PipeBuf>(8);
        let (recycle_tx, recycle_rx) = mpsc::sync_channel::<Vec<u8>>(10);
        let written = Arc::new(Mutex::new(Vec::<u8>::new()));
        let written_bg = Arc::clone(&written);
        let writer = std::thread::spawn(move || {
            let mut local = Vec::new();
            let res = write_frames_loop(&mut local, rx, recycle_tx);
            *written_bg.lock().unwrap() = local;
            res
        });

        let mut session = PipeSession {
            output: PathBuf::from("test.mp4"),
            partial: PathBuf::from("test.partial.mp4"),
            format: PipeFormat::Yuv420p,
            width,
            height,
            convert_in_rust: false,
            dedup_default: false,
            encoder_label: "test".into(),
            started: Instant::now(),
            child: Arc::new(Mutex::new(None)),
            aborted: Arc::new(AtomicBool::new(false)),
            tx: Some(tx),
            recycle_rx,
            spare: Vec::new(),
            writer: Some(writer),
            stderr_thread: None,
            frames: 0,
            deduped_frames: 0,
            last_in_hash: None,
            last_in_frame: Vec::new(),
            last_out_frame: Vec::new(),
            last_out_shared: None,
        };

        // Repeat before any frame must fail.
        assert!(session.repeat_last_frame(1).is_err());
        // Repeat 0 is always a no-op.
        assert!(session.repeat_last_frame(0).is_ok());

        // Write a 2-frame batch: frame A (0x11) + frame B (0x22).
        let mut batch = vec![0x11u8; frame_bytes];
        batch.extend(std::iter::repeat_n(0x22u8, frame_bytes));
        session.write_chunk(&batch, Some(2), 1, Some(false)).unwrap();
        assert_eq!(session.frame_count(), 2);
        assert_eq!(session.last_out_frame.len(), frame_bytes);
        assert!(session.last_out_frame.iter().all(|&b| b == 0x22));

        // Repeat 3 times -> must emit ONLY frame B (0x22), never [A, B].
        session.repeat_last_frame(3).unwrap();
        assert_eq!(session.frame_count(), 5);
        assert_eq!(session.deduped_frame_count(), 3);

        // Close writer cleanly before drop.
        session.tx.take();
        session.writer.take().unwrap().join().unwrap().unwrap();

        let bytes = written.lock().unwrap();
        assert_eq!(bytes.len(), frame_bytes * 5);
        let first_bytes: Vec<u8> = bytes.chunks_exact(frame_bytes).map(|c| c[0]).collect();
        assert_eq!(first_bytes, vec![0x11, 0x22, 0x22, 0x22, 0x22]);
    }

    #[test]
    fn rgba_rust_convert_repeat_works_even_with_dedup_disabled() {
        let width = 4u32;
        let height = 4u32;
        let yuv_bytes = (width as usize * height as usize * 3) / 2;
        let (tx, rx) = mpsc::sync_channel::<PipeBuf>(8);
        let (recycle_tx, recycle_rx) = mpsc::sync_channel::<Vec<u8>>(10);
        let written = Arc::new(Mutex::new(Vec::<u8>::new()));
        let written_bg = Arc::clone(&written);
        let writer = std::thread::spawn(move || {
            let mut local = Vec::new();
            let res = write_frames_loop(&mut local, rx, recycle_tx);
            *written_bg.lock().unwrap() = local;
            res
        });

        let mut session = PipeSession {
            output: PathBuf::from("rgba.mp4"),
            partial: PathBuf::from("rgba.partial.mp4"),
            format: PipeFormat::Rgba,
            width,
            height,
            convert_in_rust: true,
            dedup_default: false,
            encoder_label: "test".into(),
            started: Instant::now(),
            child: Arc::new(Mutex::new(None)),
            aborted: Arc::new(AtomicBool::new(false)),
            tx: Some(tx),
            recycle_rx,
            spare: Vec::new(),
            writer: Some(writer),
            stderr_thread: None,
            frames: 0,
            deduped_frames: 0,
            last_in_hash: None,
            last_in_frame: Vec::new(),
            last_out_frame: Vec::new(),
            last_out_shared: None,
        };

        let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
        for _ in 0..(width * height) {
            rgba.extend_from_slice(&[255, 255, 255, 255]);
        }
        session.write_chunk(&rgba, Some(1), 1, Some(false)).unwrap();
        session.repeat_last_frame(2).unwrap();
        assert_eq!(session.frame_count(), 3);
        assert_eq!(session.deduped_frame_count(), 2);

        session.tx.take();
        session.writer.take().unwrap().join().unwrap().unwrap();
        let bytes = written.lock().unwrap();
        assert_eq!(bytes.len(), yuv_bytes * 3);
        // White pixel BT.709 limited-range Y == 235 on all 3 frames.
        for frame in bytes.chunks_exact(yuv_bytes) {
            assert_eq!(frame[0], 235);
        }
    }

    #[test]
    fn nv12_write_chunk_owned_and_repeat_zero_copy() {
        let width = 4u32;
        let height = 4u32;
        let frame_bytes = (width as usize * height as usize * 3) / 2;
        let (tx, rx) = mpsc::sync_channel::<PipeBuf>(8);
        let (recycle_tx, recycle_rx) = mpsc::sync_channel::<Vec<u8>>(10);
        let written = Arc::new(Mutex::new(Vec::<u8>::new()));
        let written_bg = Arc::clone(&written);
        let writer = std::thread::spawn(move || {
            let mut local = Vec::new();
            let res = write_frames_loop(&mut local, rx, recycle_tx);
            *written_bg.lock().unwrap() = local;
            res
        });

        let mut session = PipeSession {
            output: PathBuf::from("nv12.mp4"),
            partial: PathBuf::from("nv12.partial.mp4"),
            format: PipeFormat::Nv12,
            width,
            height,
            convert_in_rust: false,
            dedup_default: true,
            encoder_label: "test".into(),
            started: Instant::now(),
            child: Arc::new(Mutex::new(None)),
            aborted: Arc::new(AtomicBool::new(false)),
            tx: Some(tx),
            recycle_rx,
            spare: Vec::new(),
            writer: Some(writer),
            stderr_thread: None,
            frames: 0,
            deduped_frames: 0,
            last_in_hash: None,
            last_in_frame: Vec::new(),
            last_out_frame: Vec::new(),
            last_out_shared: None,
        };

        let mut pkt = vec![0xAAu8; 16];
        pkt.extend(std::iter::repeat_n(0x33u8, frame_bytes));
        pkt.extend(std::iter::repeat_n(0x44u8, frame_bytes));
        session
            .write_chunk_owned(pkt, 16, Some(2), 1, Some(true))
            .unwrap();
        session.repeat_last_frame(2).unwrap();
        assert_eq!(session.frame_count(), 4);
        assert_eq!(session.deduped_frame_count(), 2);

        session.tx.take();
        session.writer.take().unwrap().join().unwrap().unwrap();
        let bytes = written.lock().unwrap();
        let first_bytes: Vec<u8> = bytes.chunks_exact(frame_bytes).map(|c| c[0]).collect();
        assert_eq!(first_bytes, vec![0x33, 0x44, 0x44, 0x44]);
    }

    struct TempTestDir(PathBuf);

    impl Drop for TempTestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn node_exe_for_test() -> PathBuf {
        if let Ok(p) = std::env::var("NODE")
            && !p.trim().is_empty()
        {
            return PathBuf::from(p);
        }
        let exe_name = if cfg!(windows) { "node.exe" } else { "node" };
        if let Some(paths) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&paths) {
                let candidate = dir.join(exe_name);
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
        PathBuf::from(exe_name)
    }

    /// Writes a fake `ffmpeg` wrapper (`.cmd` on Windows, executable `.sh` on Unix) that forwards its arguments to
    /// a Node script. ffmpeg-specific args are simply ignored by the script; the last arg is the output `.partial`.
    fn make_fake_ffmpeg(script_js: &str) -> (TempTestDir, PathBuf) {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "ournotes-fake-ffmpeg-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let guard = TempTestDir(dir.clone());
        std::fs::write(dir.join("fake_enc.js"), script_js).unwrap();
        let node = node_exe_for_test();
        let wrapper = if cfg!(windows) {
            let p = dir.join("fake-ffmpeg.cmd");
            std::fs::write(
                &p,
                format!(
                    "@echo off\r\n\"{}\" \"%~dp0fake_enc.js\" %*\r\n",
                    node.display()
                ),
            )
            .unwrap();
            p
        } else {
            let p = dir.join("fake-ffmpeg.sh");
            std::fs::write(
                &p,
                format!(
                    "#!/bin/sh\nexec \"{}\" \"$(dirname \"$0\")/fake_enc.js\" \"$@\"\n",
                    node.display()
                ),
            )
            .unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            p
        };
        (guard, wrapper)
    }

    fn fake_encode_opts(ffmpeg: PathBuf, output: PathBuf) -> PipeEncodeOptions {
        PipeEncodeOptions {
            ffmpeg,
            output,
            width: 64,
            height: 64,
            fps: 30,
            format: PipeFormat::Yuv420p,
            codec: Codec::H264,
            // Explicit software choice avoids resolve_encoder hardware probe spawns on the fake wrapper.
            encoder_choice: "libx264".to_owned(),
            crf: 20,
            preset: None,
            gop: None,
            faststart: false,
            rust_yuv_convert: false,
            low_power: false,
            dedup: false,
        }
    }

    fn run_with_timeout<T, F>(label: &str, f: F) -> T
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(f());
        });
        match rx.recv_timeout(std::time::Duration::from_secs(45)) {
            Ok(v) => v,
            Err(e) => panic!("{label} timed out (likely ffmpeg pipe deadlock): {e}"),
        }
    }

    #[test]
    fn pipe_session_drains_over_5mb_stderr_before_stdin_without_deadlock() {
        // Writes 6.25 MiB synchronously to stderr (fd 2) BEFORE reading any stdin byte: without a concurrent stderr
        // drain thread the OS pipe buffer fills and both sides deadlock. Then consumes stdin and writes output.
        let js = r#"
const fs = require('node:fs');
const out = process.argv[process.argv.length - 1];
const chunk = Buffer.alloc(8192, 0x61);
for (let i = 0; i < 800; i++) fs.writeSync(2, chunk);
let bytes = 0;
process.stdin.on('data', (b) => { bytes += b.length; });
process.stdin.on('end', () => {
  fs.writeSync(2, Buffer.from('FAKE_STDERR_TAIL_MARKER stdin=' + bytes + '\n'));
  fs.writeFileSync(out, Buffer.from('fake-mp4-bytes'));
  process.exit(0);
});
process.stdin.resume();
"#;
        let (dir_guard, ffmpeg) = make_fake_ffmpeg(js);
        let output = dir_guard.0.join("out.mp4");
        let partial = partial_output_path(&output);
        let output_in = output.clone();

        let (ok, frames, size) = run_with_timeout("heavy stderr pipe session", move || {
            let mut session = PipeSession::open(&fake_encode_opts(ffmpeg, output_in)).unwrap();
            let frame = vec![0x42u8; 64 * 64 * 3 / 2];
            for _ in 0..100 {
                session
                    .write_chunk(&frame, Some(1), 1, Some(false))
                    .unwrap();
            }
            let res = session.finish().unwrap();
            (res.ok, res.frames, res.file_size)
        });
        assert!(ok);
        assert_eq!(frames, 100);
        assert_eq!(size, b"fake-mp4-bytes".len() as u64);
        assert_eq!(std::fs::read(&output).unwrap(), b"fake-mp4-bytes");
        assert!(!partial.exists());
    }

    #[test]
    fn pipe_session_failed_finish_uses_bounded_stderr_tail_and_removes_partial() {
        let js = r#"
const fs = require('node:fs');
const out = process.argv[process.argv.length - 1];
const chunk = Buffer.alloc(8192, 0x62);
for (let i = 0; i < 800; i++) fs.writeSync(2, chunk);
fs.writeSync(2, Buffer.from('\nFINAL_DIAGNOSTIC_LINE_42\n'));
process.stdin.on('data', () => {});
process.stdin.on('end', () => {
  fs.writeFileSync(out, Buffer.from('partial-garbage'));
  process.exit(3);
});
process.stdin.resume();
"#;
        let (dir_guard, ffmpeg) = make_fake_ffmpeg(js);
        let output = dir_guard.0.join("fail.mp4");
        let partial = partial_output_path(&output);
        let output_in = output.clone();

        let err = run_with_timeout("failing heavy stderr pipe session", move || {
            let mut session = PipeSession::open(&fake_encode_opts(ffmpeg, output_in)).unwrap();
            let frame = vec![0x11u8; 64 * 64 * 3 / 2];
            for _ in 0..100 {
                session
                    .write_chunk(&frame, Some(1), 1, Some(false))
                    .unwrap();
            }
            session.finish().unwrap_err()
        });
        assert!(
            err.contains("FINAL_DIAGNOSTIC_LINE_42"),
            "error should include stderr tail marker, got: {err}"
        );
        assert!(
            err.trim_end().ends_with("FINAL_DIAGNOSTIC_LINE_42"),
            "tail marker must be the end of stderr: {}",
            err.len()
        );
        assert!(
            err.len() < 80 * 1024,
            "stderr summary must stay bounded (~64 KiB), got {} bytes",
            err.len()
        );
        assert!(
            !partial.exists(),
            ".partial must be removed on failed finish"
        );
        assert!(
            !output.exists(),
            "failed finish must not rename partial into final output"
        );
    }

    #[test]
    fn pipe_session_drop_removes_partial_when_encoder_never_finishes() {
        let js = r#"
const fs = require('node:fs');
const out = process.argv[process.argv.length - 1];
fs.writeFileSync(out, Buffer.from('partial-in-progress'));
process.stdin.on('data', () => {});
process.stdin.on('end', () => { setInterval(() => {}, 1000); });
process.stdin.resume();
"#;
        let (dir_guard, ffmpeg) = make_fake_ffmpeg(js);
        let output = dir_guard.0.join("dropped.mp4");
        let partial = partial_output_path(&output);
        let output_in = output.clone();
        let partial_in = partial.clone();

        let (partial_left, output_left) =
            run_with_timeout("drop of unfinished pipe session", move || {
                let mut session = PipeSession::open(&fake_encode_opts(ffmpeg, output_in)).unwrap();
                let frame = vec![0x33u8; 64 * 64 * 3 / 2];
                for _ in 0..3 {
                    session
                        .write_chunk(&frame, Some(1), 1, Some(false))
                        .unwrap();
                }
                drop(session);
                (partial_in.exists(), output.exists())
            });
        assert!(!partial_left, ".partial must be removed by Drop");
        assert!(
            !output_left,
            "output must not exist for dropped unfinished session"
        );
    }
}
