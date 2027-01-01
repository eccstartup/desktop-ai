//! tinyasr-helper: 本机转写插件使用的命令行助手。
//!
//! 只做三件事：报告 API 版本、用 tinylid 检测语种、用 tinyasr 的整段文件接口转写
//! 已经转换为 16 kHz 单声道 IEEE float 的 WAV。输出为逐行 JSON，日志只写 stderr。

use std::env;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom, Write};
use std::process::exit;
use std::time::{Duration, Instant};
use tinyasr::{lid, Models, Transcription, Word};

fn json_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn emit(line: &str) {
    let mut stdout = std::io::stdout();
    let _ = writeln!(stdout, "{line}");
    let _ = stdout.flush();
}

fn fail(message: &str) -> ! {
    emit(&format!(
        "{{\"ok\":false,\"error\":\"{}\"}}",
        json_escape(message)
    ));
    eprintln!("tinyasr-helper: {message}");
    exit(1)
}

struct Args {
    values: Vec<(String, String)>,
}

impl Args {
    fn parse() -> Self {
        let mut values = Vec::new();
        let mut iter = env::args().skip(2);
        while let Some(key) = iter.next() {
            if !key.starts_with("--") {
                fail(&format!("不认识的参数：{key}"));
            }
            let Some(value) = iter.next() else {
                fail(&format!("参数 {key} 缺少值"));
            };
            values.push((key, value));
        }
        Self { values }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    fn required(&self, key: &str) -> &str {
        match self.get(key) {
            Some(value) if !value.is_empty() => value,
            _ => fail(&format!("缺少必填参数 {key}")),
        }
    }

    fn number(&self, key: &str, fallback: u32) -> u32 {
        match self.get(key) {
            None => fallback,
            Some(value) => match value.parse::<u32>() {
                Ok(n) => n,
                Err(_) => fail(&format!("参数 {key} 不是非负整数")),
            },
        }
    }
}

struct WavInfo {
    data_offset: u64,
    data_len: u64,
    format: u16,
    bits: u16,
    channels: u16,
    sample_rate: u32,
}

impl WavInfo {
    fn bytes_per_frame(&self) -> u64 {
        (self.bits as u64 / 8) * self.channels as u64
    }

    fn total_samples(&self) -> u64 {
        if self.bytes_per_frame() == 0 {
            0
        } else {
            self.data_len / self.bytes_per_frame()
        }
    }

    fn duration_seconds(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.total_samples() as f64 / self.sample_rate as f64
        }
    }
}

fn read_wav_info(path: &str) -> Result<WavInfo, String> {
    let file = File::open(path).map_err(|e| format!("无法打开 WAV 文件：{e}"))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("无法读取 WAV 文件信息：{e}"))?
        .len();
    let mut reader = BufReader::new(file);
    let mut header = [0u8; 12];
    reader
        .read_exact(&mut header)
        .map_err(|_| "WAV 文件头不完整".to_string())?;
    if &header[0..4] != b"RIFF" || &header[8..12] != b"WAVE" {
        return Err("不是 RIFF/WAVE 文件".to_string());
    }

    let mut format: Option<u16> = None;
    let mut channels: u16 = 0;
    let mut sample_rate: u32 = 0;
    let mut bits: u16 = 0;

    loop {
        let mut chunk_header = [0u8; 8];
        if reader.read_exact(&mut chunk_header).is_err() {
            return Err("WAV 中没有找到音频数据块".to_string());
        }
        let id = &chunk_header[0..4];
        let size = u32::from_le_bytes([
            chunk_header[4],
            chunk_header[5],
            chunk_header[6],
            chunk_header[7],
        ]) as u64;
        let payload_start = reader
            .stream_position()
            .map_err(|e| format!("WAV 定位失败：{e}"))?;

        if id == b"fmt " {
            if size < 16 {
                return Err("WAV fmt 块过短".to_string());
            }
            let mut fmt = vec![0u8; size as usize];
            reader
                .read_exact(&mut fmt)
                .map_err(|e| format!("读取 WAV fmt 块失败：{e}"))?;
            format = Some(u16::from_le_bytes([fmt[0], fmt[1]]));
            channels = u16::from_le_bytes([fmt[2], fmt[3]]);
            sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
            bits = u16::from_le_bytes([fmt[14], fmt[15]]);
            // 块对齐到偶数长度。
            if size % 2 == 1 {
                let _ = reader.seek(SeekFrom::Current(1));
            }
        } else if id == b"data" {
            let available = file_len.saturating_sub(payload_start);
            let data_len = if size == 0 || size == u32::MAX as u64 || size > available {
                available
            } else {
                size
            };
            let Some(fmt) = format else {
                return Err("WAV data 块出现在 fmt 块之前".to_string());
            };
            return Ok(WavInfo {
                data_offset: payload_start,
                data_len,
                format: fmt,
                bits,
                channels,
                sample_rate,
            });
        } else {
            let skip = (size + (size & 1)) as i64;
            reader
                .seek(SeekFrom::Current(skip))
                .map_err(|e| format!("跳过 WAV 数据块失败：{e}"))?;
        }
    }
}

struct PcmReader {
    reader: BufReader<File>,
    info: WavInfo,
    remaining_samples: u64,
}

impl PcmReader {
    fn new(path: &str) -> Result<Self, String> {
        let info = read_wav_info(path)?;
        if info.channels != 1 {
            return Err(format!(
                "WAV 必须是单声道（当前 {} 声道）。请先转换为 16 kHz 单声道。",
                info.channels
            ));
        }
        if info.sample_rate != 16_000 {
            return Err(format!(
                "WAV 采样率必须是 16 kHz（当前 {} Hz）。请先转换。",
                info.sample_rate
            ));
        }
        let supported = (info.format == 3 && info.bits == 32)
            || (info.format == 1 && matches!(info.bits, 8 | 16));
        if !supported {
            return Err(format!(
                "不支持的 WAV 编码（format {} / {} bit）。需要 32 位 float 或 16 位 PCM。",
                info.format, info.bits
            ));
        }
        let file = File::open(path).map_err(|e| format!("无法打开 WAV 文件：{e}"))?;
        let mut reader = BufReader::new(file);
        reader
            .seek(SeekFrom::Start(info.data_offset))
            .map_err(|e| format!("WAV 定位失败：{e}"))?;
        let remaining_samples = info.total_samples();
        Ok(Self {
            reader,
            info,
            remaining_samples,
        })
    }

    fn duration_seconds(&self) -> f64 {
        self.info.duration_seconds()
    }

    /// 读取最多 max_samples 个采样，转换为 [-1, 1] 的 f32。
    fn read_samples(&mut self, max_samples: usize) -> Result<Vec<f32>, String> {
        let count = (self.remaining_samples as usize).min(max_samples);
        if count == 0 {
            return Ok(Vec::new());
        }
        let bytes_per_sample = self.info.bits as usize / 8;
        let mut buffer = vec![0u8; count * bytes_per_sample];
        self.reader
            .read_exact(&mut buffer)
            .map_err(|e| format!("读取 WAV 音频失败：{e}"))?;
        self.remaining_samples -= count as u64;

        let mut samples = Vec::with_capacity(count);
        if self.info.format == 3 {
            for chunk in buffer.chunks_exact(4) {
                samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
        } else if self.info.bits == 16 {
            for chunk in buffer.chunks_exact(2) {
                let value = i16::from_le_bytes([chunk[0], chunk[1]]) as f32;
                samples.push(value / 32768.0);
            }
        } else {
            // 8 位 PCM 是无符号的。
            for byte in buffer.iter() {
                samples.push((*byte as f32 - 128.0) / 128.0);
            }
        }
        Ok(samples)
    }
}

struct Segment {
    text: String,
    start: f32,
    end: f32,
}

fn is_sentence_end(text: &str) -> bool {
    text.chars()
        .last()
        .is_some_and(|c| "。！？.!?；;…".contains(c))
}

/// 把一批词按句子或时长切成适合逐字稿和字幕的片段。
fn split_words(words: &[Word]) -> Vec<Segment> {
    let mut out = Vec::new();
    let mut text = String::new();
    let mut start: Option<f32> = None;
    let mut end = 0.0f32;

    for (index, word) in words.iter().enumerate() {
        if start.is_none() {
            start = Some(word.start);
        } else if !word.join {
            text.push(' ');
        }
        text.push_str(&word.text);
        end = word.end;

        let too_long = end - start.unwrap_or(end) > 15.0 || text.chars().count() > 220;
        let last = index + 1 == words.len();
        if is_sentence_end(&word.text) || too_long || last {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                out.push(Segment {
                    text: trimmed.to_string(),
                    start: start.unwrap_or(word.start),
                    end: end.max(start.unwrap_or(word.start)),
                });
            }
            text.clear();
            start = None;
        }
    }
    out
}

fn emit_segments(words: &[Word], count: &mut u64) {
    let segments = split_words(words);
    if segments.is_empty() {
        return;
    }
    let mut items = Vec::with_capacity(segments.len());
    for segment in &segments {
        items.push(format!(
            "{{\"text\":\"{}\",\"start\":{:.2},\"end\":{:.2}}}",
            json_escape(&segment.text),
            segment.start,
            segment.end
        ));
    }
    *count += segments.len() as u64;
    emit(&format!(
        "{{\"type\":\"segments\",\"segments\":[{}]}}",
        items.join(",")
    ));
}

fn cmd_version() {
    emit(&format!(
        "{{\"ok\":true,\"api\":{}}}",
        tinyasr::version()
    ));
}

fn cmd_inspect(args: &Args) {
    let models = Models::load_file(args.required("--model"), args.required("--vad"))
        .unwrap_or_else(|e| fail(&format!("加载识别模型失败：{e}")));
    let languages: Vec<String> = models
        .langs()
        .into_iter()
        .map(|lang| format!("\"{}\"", json_escape(lang)))
        .collect();
    emit(&format!(
        "{{\"ok\":true,\"api\":{},\"languages\":[{}]}}",
        tinyasr::version(),
        languages.join(",")
    ));
}

fn cmd_detect(args: &Args) {
    let vad_bytes = std::fs::read(args.required("--vad"))
        .unwrap_or_else(|e| fail(&format!("无法读取 VAD 模型：{e}")));
    let mut model = lid::Model::from_file(args.required("--lid"))
        .unwrap_or_else(|e| fail(&format!("加载语种识别模型失败：{e}")));
    if let Err(e) = model.set_vad(&vad_bytes) {
        fail(&format!("加载 VAD 模型失败：{e}"));
    }
    let threads = args.number("--threads", 0);
    if threads > 0 {
        model.set_threads(threads as usize);
    }

    let mut pcm = PcmReader::new(args.required("--wav")).unwrap_or_else(|e| fail(&e));
    let mut audio = Vec::new();
    let target = 60_000usize; // 最多听前 60 秒；tinylid 只使用前 30 秒语音。
    while audio.len() < target {
        let chunk = pcm
            .read_samples((target - audio.len()).min(16_000))
            .unwrap_or_else(|e| fail(&e));
        if chunk.is_empty() {
            break;
        }
        audio.extend_from_slice(&chunk);
    }
    if audio.is_empty() {
        fail("音频为空，无法检测语种");
    }

    let candidates_text = args.required("--candidates");
    let candidates: Vec<&str> = candidates_text
        .split(',')
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .collect();
    match model.detect(&audio, &candidates) {
        Some((language, probability)) => emit(&format!(
            "{{\"ok\":true,\"speech\":true,\"language\":\"{}\",\"probability\":{:.4}}}",
            json_escape(&language),
            probability
        )),
        None => emit("{\"ok\":true,\"speech\":false,\"language\":\"\",\"probability\":0}"),
    }
}

fn cmd_transcribe(args: &Args) {
    let mut models = Models::load_file(args.required("--model"), args.required("--vad"))
        .unwrap_or_else(|e| fail(&format!("加载识别模型失败：{e}")));
    let threads = args.number("--threads", 0);
    if threads > 0 {
        models.set_threads(threads as usize);
    }
    if let Some(para) = args.get("--para") {
        models
            .set_para_file(Some(std::path::Path::new(para)))
            .unwrap_or_else(|e| fail(&format!("加载分段模型失败：{e}")));
    }

    let language = args.required("--lang");
    let beam = args.number("--beam", 0);
    let beam = if beam == 0 { tinyasr::DEFAULT_BEAM } else { beam as usize };
    let mut transcription = Transcription::new(&models, language, beam)
        .unwrap_or_else(|e| fail(&format!("创建识别任务失败：{e}")));

    let title = args.get("--title").unwrap_or("").trim();
    let description = args.get("--description").unwrap_or("").trim();
    let mut sources: Vec<(&str, f32)> = Vec::new();
    if !title.is_empty() {
        sources.push((title, 2.0));
    }
    if !description.is_empty() {
        sources.push((description, 1.0));
    }
    if !sources.is_empty() {
        transcription.set_context(&sources, 0.0);
    }

    let mut pcm = PcmReader::new(args.required("--wav")).unwrap_or_else(|e| fail(&e));
    let duration = pcm.duration_seconds();
    let mut segments = 0u64;
    let mut last_progress = Instant::now() - Duration::from_secs(1);

    loop {
        let chunk = pcm.read_samples(16_000).unwrap_or_else(|e| fail(&e));
        if chunk.is_empty() {
            break;
        }
        transcription.push(&chunk);
        while let Some(words) = transcription.next() {
            emit_segments(&words, &mut segments);
        }
        if last_progress.elapsed() >= Duration::from_millis(500) {
            let position = transcription.position() as f64;
            let progress = if duration > 0.0 {
                (position / duration).clamp(0.0, 1.0)
            } else {
                0.0
            };
            emit(&format!(
                "{{\"type\":\"progress\",\"progress\":{:.4},\"position\":{:.2},\"duration\":{:.2},\"segments\":{segments}}}",
                progress, position, duration
            ));
            last_progress = Instant::now();
        }
    }

    transcription.finish();
    while let Some(words) = transcription.next() {
        emit_segments(&words, &mut segments);
    }
    let detected = transcription.lang().to_string();
    emit(&format!(
        "{{\"type\":\"done\",\"segments\":{segments},\"duration\":{:.2},\"language\":\"{}\"}}",
        duration,
        json_escape(&detected)
    ));
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let Some(command) = args.get(1) else {
        fail("用法：tinyasr-helper <version|inspect|detect|transcribe> [选项]");
    };
    if command == "version" {
        cmd_version();
        return;
    }
    let options = Args::parse();
    match command.as_str() {
        "inspect" => cmd_inspect(&options),
        "detect" => cmd_detect(&options),
        "transcribe" => cmd_transcribe(&options),
        _ => fail(&format!("不认识的命令：{command}")),
    }
}
