"""yt-dlp 정보조회·다운로드·파일·폴더열기 라우트."""

import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from flask import Blueprint, abort, jsonify, request, send_file

import common
from common import (
    ABR,
    ABR_LABEL,
    ApiError,
    BROWSERS,
    Canceled,
    ENV,
    FF_KV_RE,
    FF_TIME_RE,
    KINDS,
    MEDIA_EXT,
    MODES,
    NOWIN,
    PRESETS,
    PROGRAMS,
    PROG_RE,
    PROG_TEMPLATE,
    StepFailed,
    YT_WORK,
    clock,
    cwd,
    decode_line,
    fmt_eta,
    fmt_speed,
    kill_tree,
    num,
    open_folder_response,
    parse_time,
    resolve_tools,
    tool_status,
    unique_path,
    yt_out_dir,
)

yt_bp = Blueprint("yt", __name__)


# ───────────────────────── yt-dlp 파트 ─────────────────────────
YT_JOBS = {}
YT_JOBS_LOCK = threading.Lock()
YT_DB = YT_WORK / "yt_jobs.sqlite3"
YT_DB_LOCK = threading.Lock()
YT_GLOBAL_SEMAPHORE = threading.BoundedSemaphore(5)
YT_RECOVERY_STARTED = False


def init_yt_storage():
    """다운로드 작업 상태를 SQLite에 보존한다."""
    with sqlite3.connect(YT_DB) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, created REAL NOT NULL, status TEXT NOT NULL,
            payload TEXT NOT NULL
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS idx_yt_jobs_created ON jobs(created)")
        db.commit()


def persist_yt_job(job):
    """작업 상태/설정/로그를 원자적으로 저장한다."""
    record = {
        "id": job.id, "url": job.url, "out_dir": job.out_dir,
        "height": job.height, "mode": job.mode, "browser": job.browser,
        "crf": job.crf, "preset": job.preset, "title": job.title,
        "start": job.start, "end": job.end, "exact": job.exact,
        "kind": job.kind, "abr": job.abr, "embed": job.embed,
        "status": job.status, "steps": job.steps, "phase": job.phase,
        "percent": job.percent, "speed": job.speed, "eta": job.eta,
        "message": job.message, "note": job.note, "file": job.file,
        "logs": job.logs[-200:], "created": job.created,
        "batch_id": job.batch_id, "batch_title": job.batch_title,
        "batch_total": job.batch_total, "concurrency": job.concurrency,
    }
    try:
        with YT_DB_LOCK, sqlite3.connect(YT_DB, timeout=10) as db:
            db.execute(
                "INSERT INTO jobs(id,created,status,payload) VALUES(?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET created=excluded.created, "
                "status=excluded.status, payload=excluded.payload",
                (job.id, job.created, job.status, json.dumps(record, ensure_ascii=False)),
            )
            db.commit()
    except Exception as exc:
        print(f"[yt] 작업 상태 저장 실패 ({job.id}): {exc}")


def restore_yt_jobs():
    """서버 재시작 시 미완료 작업을 복원하고 이어받기 대기열에 넣는다."""
    global YT_RECOVERY_STARTED
    if YT_RECOVERY_STARTED:
        return
    init_yt_storage()
    with YT_DB_LOCK, sqlite3.connect(YT_DB, timeout=10) as db:
        rows = db.execute("SELECT payload FROM jobs ORDER BY created DESC LIMIT 500").fetchall()
    recovered = []
    for (payload,) in rows:
        try:
            data = json.loads(payload)
            opts = dict(data)
            job = YTJob(data["url"], opts)
            job.id = data["id"]
            job.created = data.get("created", time.time())
            for key in ("title", "status", "steps", "phase", "percent", "speed", "eta", "message", "note", "file", "logs", "batch_id", "batch_title", "batch_total", "concurrency"):
                if key in data:
                    setattr(job, key, data[key])
            if job.status in ("queued", "running", "paused"):
                job.status = "queued"
                job.phase = "서버 재시작 후 이어받기 대기"
                job.speed = job.eta = ""
                job.message = ""
                job.proc = None
                job.canceled = False
                for key, value in job.steps.items():
                    if value == "active":
                        job.steps[key] = "idle"
                recovered.append(job)
            with YT_JOBS_LOCK:
                YT_JOBS[job.id] = job
            persist_yt_job(job)
        except Exception as exc:
            print(f"[yt] 작업 복원 실패: {exc}")
    if recovered:
        groups = {}
        singles = []
        for job in recovered:
            if job.batch_id:
                groups.setdefault(job.batch_id, []).append(job)
            else:
                singles.append(job)
        for job in singles:
            threading.Thread(target=yt_worker, args=(job,), daemon=True).start()
        for group in groups.values():
            concurrency = max(1, min(5, int(group[0].concurrency or 2)))
            threading.Thread(target=yt_playlist_worker, args=(group, concurrency), daemon=True).start()
        print(f"[yt] 미완료 작업 {len(recovered)}개를 복원했습니다.")
    YT_RECOVERY_STARTED = True


# Blueprint가 WSGI 서버에서 import되는 경우에도 DB 스키마를 준비한다.
init_yt_storage()


def cookies_args(browser):
    return ["--cookies-from-browser", browser] if browser else []


def probe_media(path: Path):
    r = subprocess.run(
        [
            PROGRAMS["ffprobe"], "-v", "error",
            "-show_entries", "stream=codec_type,codec_name:format=duration",
            "-of", "json", str(path),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=NOWIN,
    )
    d = json.loads(r.stdout or "{}")
    v = a = None
    for s in d.get("streams", []):
        if s.get("codec_type") == "video" and v is None:
            v = s.get("codec_name")
        elif s.get("codec_type") == "audio" and a is None:
            a = s.get("codec_name")
    return {"v": v, "a": a, "duration": num((d.get("format") or {}).get("duration"))}


def find_media(folder: Path, exts=None):
    files = [
        p for p in folder.iterdir()
        if p.is_file() and p.suffix.lower() in (exts or MEDIA_EXT)
    ]
    return max(files, key=lambda p: p.stat().st_mtime) if files else None


def resolve_yt_dir(raw_dir):
        val = (raw_dir or "").strip()
        if not val:
            return yt_out_dir()
        candidate = Path(val).expanduser()
        if not candidate.is_absolute():
            candidate = cwd() / candidate
        try:
            resolved = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            raise ApiError("저장 폴더가 존재하지 않거나 접근할 수 없습니다.")
        if not resolved.is_dir():
            raise ApiError("저장 경로는 폴더여야 합니다.")
        return resolved


class YTJob:
    def __init__(self, url, opts):
        self.id = opts.get("id") or uuid.uuid4().hex[:8]
        self.url = url
        self.out_dir = opts["out_dir"]
        self.height = opts["height"]
        self.mode = opts["mode"]
        self.browser = opts["browser"]
        self.crf = opts["crf"]
        self.preset = opts["preset"]
        self.title = opts.get("title") or ""
        self.start = opts.get("start")
        self.end = opts.get("end")
        self.exact = opts.get("exact", True)
        self.kind = opts.get("kind", "video")
        self.abr = opts.get("abr", "320")
        self.embed = opts.get("embed", True)
        self.status = "queued"
        self.steps = {"native": "idle", "convert": "idle"}
        self.phase = "대기 중"
        self.percent = 0.0
        self.speed = ""
        self.eta = ""
        self.message = ""
        self.note = ""
        self.file = ""
        self.logs = []
        self.proc = None
        self.canceled = False
        self.created = time.time()
        self.batch_id = opts.get("batch_id") or ""
        self.batch_title = opts.get("batch_title") or ""
        self.batch_total = int(opts.get("batch_total") or 0)
        self.concurrency = max(1, min(5, int(opts.get("concurrency") or 2)))

    def log(self, line):
        self.logs.append(line)
        del self.logs[:-300]

    @property
    def has_section(self):
        return self.start is not None or self.end is not None

    @property
    def section_label(self):
        if not self.has_section:
            return ""
        return f"{clock(self.start or 0)} – {clock(self.end) if self.end is not None else '끝'}"

    @property
    def section_suffix(self):
        s = int(self.start or 0)
        e = f"{int(self.end):d}s" if self.end is not None else "end"
        return f" [구간 {s}s-{e}]"

    def view(self):
        return {
            "section": self.section_label,
            "kind": self.kind,
            "id": self.id,
            "url": self.url,
            "title": self.title,
            "status": self.status,
            "steps": self.steps,
            "phase": self.phase,
            "percent": round(self.percent, 1),
            "speed": self.speed,
            "eta": self.eta,
            "message": self.message,
            "note": self.note,
            "file": self.file,
            "out_dir": self.out_dir,
            "mode": self.mode,
            "batch_id": self.batch_id,
            "batch_title": self.batch_title,
            "batch_total": self.batch_total,
            "concurrency": self.concurrency,
            "logs": self.logs[-200:],
        }

    def cancel(self):
        self.canceled = True
        if self.proc:
            kill_tree(self.proc)

    def reset_progress(self):
        self.percent, self.speed, self.eta = 0.0, "", ""


def run_yt_process(job, cmd, on_line):
    if job.canceled:
        raise Canceled()
    job.log("$ " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
    p = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=ENV,
        creationflags=NOWIN,
        start_new_session=(os.name != "nt"),
    )
    job.proc = p
    try:
        for raw in iter(p.stdout.readline, b""):
            line = decode_line(raw).rstrip()
            if line:
                on_line(line)
        p.wait()
    finally:
        job.proc = None
    if job.canceled:
        raise Canceled()
    return p.returncode


def ytdlp_download(job, folder: Path, fmt: str, merge=None, extra=()):
    # 재생목록 모드는 API 단계에서 개별 영상 작업으로 분리한다.
    # 각 작업은 기존 단일 영상 파이프라인을 그대로 사용한다.
    cmd = [
        common.YTDLP, "--no-playlist", "--newline", "--progress", "--no-colors",
        "--retries", "0", "--fragment-retries", "0",
        "--windows-filenames", "--no-mtime", "--progress-template", PROG_TEMPLATE,
        "-f", fmt, "-o", str(folder / "%(title).120B [%(id)s].%(ext)s"),
    ]
    if merge:
        cmd += ["--merge-output-format", merge]
    ff = shutil.which(PROGRAMS["ffmpeg"], path=ENV.get("PATH")) or PROGRAMS["ffmpeg"]
    if ff and Path(ff).parent != Path("."):
        cmd += ["--ffmpeg-location", str(Path(ff).parent)]
    tfile = folder / ".title.txt"
    cmd += ["--print-to-file", "pre_process:%(title)s", str(tfile), "--no-simulate"]
    cmd += list(extra)
    cmd += cookies_args(job.browser)
    if job.has_section:
        end = "inf" if job.end is None else f"{job.end:g}"
        cmd += ["--download-sections", f"*{job.start or 0:g}-{end}"]
        if job.exact:
            cmd.append("--force-keyframes-at-cuts")
    cmd.append(job.url)

    def on_line(line):
        m = PROG_RE.match(line)
        if m:
            done, total, est, speed, eta = (num(g) for g in m.groups())
            size = total or est
            if size and done is not None:
                job.percent = min(100.0, done / size * 100)
            job.speed = fmt_speed(speed)
            job.eta = fmt_eta(eta)
            persist_yt_job(job)
            return
        job.log(line)
        if line.startswith("ERROR:"):
            job.message = line[6:].strip()
        persist_yt_job(job)
        if line.startswith("[download] Destination:"):
            job.reset_progress()
            if not job.title:
                try:
                    job.title = tfile.read_text(encoding="utf-8").splitlines()[0].strip()
                except Exception:
                    pass
        elif line.startswith("[Merger]") or line.startswith("[VideoRemuxer]"):
            job.phase = "스트림 병합 중"
            job.percent, job.speed, job.eta = 100.0, "", ""
        elif line.startswith("[ExtractAudio]"):
            job.phase = "yt-dlp 내장 기능으로 MP3 변환 중"
            job.percent, job.speed, job.eta = 100.0, "", ""

    return run_yt_process(job, cmd, on_line)


def ff_yt_handler(job, duration):
    def on_line(line):
        m = FF_TIME_RE.match(line)
        if m:
            if duration:
                job.percent = min(100.0, int(m.group(1)) / 1e6 / duration * 100)
            return
        if line.startswith("speed="):
            job.speed = line.split("=", 1)[1].strip()
            return
        if not FF_KV_RE.match(line):
            job.log(line)
    return on_line


def attempt_native(job, wd: Path):
    h = f"[height<={job.height}]" if job.height else ""
    fmt = f"bv[vcodec^=avc1]{h}+ba[acodec^=mp4a]/b[vcodec^=avc1][acodec^=mp4a]{h}"
    job.phase = "원본 H.264 + AAC 스트림 받는 중"
    rc = ytdlp_download(job, wd, fmt, "mp4")
    f = find_media(wd)
    if rc != 0 or not f:
        job.log("→ H.264 + AAC 원본 조합을 받을 수 없습니다.")
        return None
    info = probe_media(f)
    if info["v"] == "h264" and info["a"] == "aac":
        return f
    job.log(f"→ 받은 파일 코덱이 H.264 + AAC 가 아닙니다 (video={info['v']}, audio={info['a']}).")
    return None


def attempt_convert(job, wd: Path):
    h = f"[height<={job.height}]" if job.height else ""
    fmt = f"bv*{h}+ba/b{h}/b"
    job.phase = "원본 받는 중 (변환 대상)"
    rc = ytdlp_download(job, wd, fmt, "mkv")
    src = find_media(wd)
    if rc != 0 or not src:
        raise StepFailed(job.message or "다운로드에 실패했습니다.")

    info = probe_media(src)
    if not info["v"]:
        raise StepFailed("영상 스트림을 찾지 못했습니다.")
    v_copy = info["v"] == "h264"
    a_copy = info["a"] in ("aac", None)
    job.log(f"원본 코덱: video={info['v']}, audio={info['a']}")

    out_dir = wd / "out"
    out_dir.mkdir(exist_ok=True)
    out = out_dir / (src.stem + ".mp4")

    cmd = [
        PROGRAMS["ffmpeg"], "-hide_banner", "-y", "-loglevel", "warning",
        "-i", str(src), "-map", "0:v:0", "-map", "0:a:0?",
    ]
    if v_copy:
        cmd += ["-c:v", "copy"]
    else:
        cmd += ["-c:v", "libx264", "-preset", job.preset, "-crf", str(job.crf), "-pix_fmt", "yuv420p"]
    cmd += ["-c:a", "copy"] if a_copy else ["-c:a", "aac", "-b:a", "192k"]
    cmd += ["-movflags", "+faststart", "-progress", "pipe:1", "-nostats", str(out)]

    video_txt = "영상 복사" if v_copy else f"영상 H.264 재인코딩(CRF {job.crf}, {job.preset})"
    audio_txt = "오디오 복사" if a_copy else "오디오 AAC 192k 재인코딩"
    job.phase = f"FFmpeg 변환 중 — {video_txt} · {audio_txt}"
    job.reset_progress()
    rc = run_yt_process(job, cmd, ff_yt_handler(job, info["duration"]))
    if rc != 0 or not out.exists():
        raise StepFailed("FFmpeg 변환에 실패했습니다.")
    job.note = f"FFmpeg 변환: {video_txt} · {audio_txt}"
    return out


def attempt_audio_native(job, wd: Path):
    extra = ["-x", "--audio-format", "mp3", "--audio-quality", ABR[job.abr]]
    if job.embed:
        extra += ["--embed-metadata", "--embed-thumbnail", "--convert-thumbnails", "jpg"]
    job.phase = "오디오 받는 중 (yt-dlp 내장 추출)"
    rc = ytdlp_download(job, wd, "ba/b", None, extra)
    f = find_media(wd, {".mp3"})
    if rc != 0 or not f:
        job.log("→ yt-dlp 내장 MP3 추출에 실패했습니다.")
        return None
    info = probe_media(f)
    if info["a"] != "mp3":
        job.log(f"→ 결과 파일 코덱이 mp3 가 아닙니다 (audio={info['a']}).")
        return None
    return f


def attempt_audio_convert(job, wd: Path):
    job.phase = "오디오 원본 받는 중 (변환 대상)"
    rc = ytdlp_download(job, wd, "ba/b")
    src = find_media(wd)
    if rc != 0 or not src:
        raise StepFailed(job.message or "다운로드에 실패했습니다.")
    info = probe_media(src)
    if not info["a"]:
        raise StepFailed("오디오 스트림을 찾지 못했습니다.")
    job.log(f"원본 오디오 코덱: {info['a']}")

    out_dir = wd / "out"
    out_dir.mkdir(exist_ok=True)
    out = out_dir / (src.stem + ".mp3")
    q = ABR[job.abr]
    qargs = ["-b:a", q.lower()] if q.endswith("K") else ["-q:a", q]
    cmd = [
        PROGRAMS["ffmpeg"], "-hide_banner", "-y", "-loglevel", "warning",
        "-i", str(src), "-vn", "-map", "0:a:0", "-map_metadata", "0",
        "-c:a", "libmp3lame", *qargs, "-id3v2_version", "3",
        "-progress", "pipe:1", "-nostats", str(out),
    ]
    job.phase = f"FFmpeg 로 MP3 변환 중 — {ABR_LABEL[job.abr]}"
    job.reset_progress()
    rc = run_yt_process(job, cmd, ff_yt_handler(job, info["duration"]))
    if rc != 0 or not out.exists():
        raise StepFailed("FFmpeg MP3 변환에 실패했습니다.")
    job.note = f"FFmpeg 변환: MP3 {ABR_LABEL[job.abr]} (원본 {info['a']})"
    return out


def yt_worker(job: YTJob):
    with YT_GLOBAL_SEMAPHORE:
        return _yt_worker_inner(job)


def _yt_worker_inner(job: YTJob):
    wd = YT_WORK / job.id
    try:
        job.status = "running"
        job.phase = "다운로드 재개 중" if any(wd.glob("*.part")) or any(wd.glob("*.ytdl")) else "다운로드 준비 중"
        persist_yt_job(job)
        result = None
        audio = job.kind == "audio"
        native_fn = attempt_audio_native if audio else attempt_native
        convert_fn = attempt_audio_convert if audio else attempt_convert

        if job.mode in ("auto", "native"):
            wd.mkdir(parents=True, exist_ok=True)
            job.steps["native"] = "active"
            result = native_fn(job, wd)
            if result:
                job.steps["native"] = "done"
                job.steps["convert"] = "skipped"
                job.note = (
                    f"yt-dlp 내장 기능으로 MP3({ABR_LABEL[job.abr]})를 추출했습니다."
                    if audio
                    else "원본 H.264 + AAC 스트림을 그대로 저장했습니다 (재인코딩 없음)."
                )
            else:
                job.steps["native"] = "failed"
                transient_markers = ("429", "HTTP Error", "timed out", "timeout", "connection", "temporarily unavailable", "502", "503", "504")
                if job.message and any(token.lower() in job.message.lower() for token in transient_markers):
                    raise StepFailed(job.message)
                if job.mode == "native":
                    job.steps["convert"] = "skipped"
                    raise StepFailed(
                        "yt-dlp 내장 MP3 추출에 실패했습니다. (방식을 '자동'으로 바꾸면 FFmpeg 로 변환해서 받습니다)"
                        if audio
                        else "H.264 + AAC 원본이 없어 받을 수 없습니다. (방식을 '자동'으로 바꾸면 변환해서 받습니다)"
                    )
                shutil.rmtree(wd, ignore_errors=True)
                job.message = ""
        else:
            job.steps["native"] = "skipped"

        if result is None:
            wd.mkdir(parents=True, exist_ok=True)
            job.steps["convert"] = "active"
            job.reset_progress()
            try:
                result = convert_fn(job, wd)
            except StepFailed:
                job.steps["convert"] = "failed"
                raise
            job.steps["convert"] = "done"

        name = result.name
        if job.has_section:
            name = f"{result.stem}{job.section_suffix}{result.suffix}"
        out_dir = Path(job.out_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        final = unique_path(out_dir, name)
        shutil.move(str(result), str(final))
        job.file = final.name
        job.title = job.title or re.sub(r"\s*\[[\w-]{6,}\].*$", "", final.stem) or final.stem
        job.percent, job.speed, job.eta = 100.0, "", ""
        job.phase = "완료"
        job.status = "done"
    except Canceled:
        job.status, job.phase, job.message = "canceled", "취소됨", ""
        for k, v in job.steps.items():
            if v == "active":
                job.steps[k] = "failed"
    except StepFailed as e:
        job.status, job.phase = "error", "실패"
        job.message = str(e)
    except Exception as e:
        job.status, job.phase = "error", "실패"
        job.message = f"예기치 못한 오류: {e}"
    finally:
        job.speed = job.eta = ""
        # 완료된 작업만 임시 폴더를 정리한다. 오류/취소/중단은 .part와 조각 파일을 보존한다.
        if job.status == "done":
            shutil.rmtree(wd, ignore_errors=True)
        persist_yt_job(job)


def require_yt_tools():
    if not common.YTDLP:
        resolve_tools()
    missing = []
    if not common.YTDLP:
        missing.append("yt-dlp")
    if tool_status()["tools"]["ffmpeg"]["path"] is None:
        missing.append("ffmpeg")
    if tool_status()["tools"]["ffprobe"]["path"] is None:
        missing.append("ffprobe")
    if missing:
        raise ApiError(f"PATH 에서 {', '.join(missing)} 를 찾을 수 없습니다.", 500)


def parse_url(body):
    url = (body.get("url") or "").strip()
    if not re.match(r"^https?://", url, re.I):
        raise ApiError("http:// 또는 https:// 로 시작하는 주소를 입력하세요.")
    return url


def extract_playlist_entries(url, browser=""):
    """재생목록을 평탄화해 개별 영상 URL 목록으로 반환한다."""
    cmd = [common.YTDLP, "-J", "--flat-playlist", "--yes-playlist", "--no-warnings"]
    cmd += cookies_args(browser)
    cmd.append(url)
    try:
        r = subprocess.run(cmd, capture_output=True, env=ENV, timeout=180, creationflags=NOWIN)
    except subprocess.TimeoutExpired:
        raise ApiError("재생목록 정보를 가져오는 데 시간이 너무 오래 걸립니다.")
    stdout, stderr = decode_line(r.stdout), decode_line(r.stderr)
    if r.returncode != 0:
        errs = [line for line in stderr.splitlines() if line.startswith("ERROR")]
        raise ApiError((errs[-1] if errs else stderr.strip()[-300:]) or "재생목록 정보를 가져오지 못했습니다.")
    try:
        data = json.loads(stdout)
    except json.JSONDecodeError:
        raise ApiError("yt-dlp가 재생목록 정보를 올바르게 반환하지 않았습니다.")

    raw_entries = data.get("entries")
    if raw_entries is None:
        raw_entries = [data]
    entries = []
    for entry in raw_entries:
        if not entry:
            continue
        video_url = entry.get("webpage_url") or entry.get("original_url") or entry.get("url")
        if not video_url or not str(video_url).startswith(("http://", "https://")):
            video_id = entry.get("id")
            if video_id:
                video_url = f"https://www.youtube.com/watch?v={video_id}"
        if not video_url:
            continue
        entries.append({
            "url": str(video_url),
            "title": entry.get("title") or entry.get("id") or "제목을 확인할 수 없는 영상",
            "duration": entry.get("duration"),
            "id": entry.get("id"),
        })
    if not entries:
        raise ApiError("재생목록에서 다운로드할 수 있는 영상을 찾지 못했습니다.")
    return data, entries


def yt_api_info(body):
    require_yt_tools()
    url = parse_url(body)
    browser = body.get("browser", "")
    if browser not in BROWSERS:
        raise ApiError("지원하지 않는 브라우저입니다.")

    if bool(body.get("playlist", False)):
        data, entries = extract_playlist_entries(url, browser)
        return {
            "playlist_mode": True,
            "playlist_title": data.get("title") or "재생목록",
            "playlist_count": len(entries),
            "entries": [
                {**entry, "duration_label": clock(entry["duration"]) if entry.get("duration") else "길이 정보 없음"}
                for entry in entries[:100]
            ],
            "entries_truncated": len(entries) > 100,
            "title": data.get("title") or "재생목록",
        }

    cmd = [common.YTDLP, "-J", "--no-playlist", "--no-warnings"] + cookies_args(browser) + [url]
    try:
        r = subprocess.run(cmd, capture_output=True, env=ENV, timeout=90, creationflags=NOWIN)
    except subprocess.TimeoutExpired:
        raise ApiError("정보를 가져오는 데 시간이 너무 오래 걸립니다.")
    r.stdout, r.stderr = decode_line(r.stdout), decode_line(r.stderr)
    if r.returncode != 0:
        errs = [l for l in r.stderr.splitlines() if l.startswith("ERROR")]
        raise ApiError((errs[-1] if errs else r.stderr.strip()[-300:]) or "정보를 가져오지 못했습니다.")
    d = json.loads(r.stdout)
    fm = d.get("formats") or []
    avc = [f for f in fm if (f.get("vcodec") or "").startswith("avc1")]
    aac = [f for f in fm if (f.get("acodec") or "").startswith("mp4a")]
    heights = sorted({f["height"] for f in avc if f.get("height")}, reverse=True)
    all_h = [f.get("height") or 0 for f in fm if f.get("vcodec") not in (None, "none")]
    abrs = [
        f.get("abr") for f in fm
        if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none") and f.get("abr")
    ]
    return {
        "playlist_mode": False,
        "best_abr": round(max(abrs)) if abrs else None,
        "title": d.get("title"),
        "thumbnail": d.get("thumbnail"),
        "duration": d.get("duration"),
        "uploader": d.get("uploader") or d.get("channel"),
        "native_ok": bool(avc) and bool(aac),
        "native_heights": heights,
        "best_height": max(all_h) if all_h else 0,
    }


def yt_api_download(body):
    require_yt_tools()
    url = parse_url(body)
    mode = body.get("mode", "auto")
    browser = body.get("browser", "")
    preset = body.get("preset", "medium")
    try:
        height = int(body.get("height") or 0)
        crf = max(14, min(35, int(body.get("crf") or 20)))
    except (TypeError, ValueError):
        raise ApiError("잘못된 설정값입니다.")
    if mode not in MODES or browser not in BROWSERS or preset not in PRESETS or height < 0:
        raise ApiError("잘못된 설정값입니다.")
    kind = body.get("kind", "video")
    abr = str(body.get("abr", "320"))
    if kind not in KINDS or abr not in ABR:
        raise ApiError("잘못된 설정값입니다.")
    start = parse_time(body.get("start"), "시작")
    end = parse_time(body.get("end"), "끝")
    if start is not None and end is not None and end <= start:
        raise ApiError("끝 시간은 시작 시간보다 뒤여야 합니다.")
    if start == 0 and end is None:
        start = None
    target_out_dir = str(resolve_yt_dir(body.get("output_dir")))
    print(f"[yt] 다운로드 요청: 저장 폴더 요청={body.get('output_dir') or '(없음 → 작업 폴더)'} / 실제 저장={target_out_dir}")

    playlist_mode = bool(body.get("playlist", False))
    try:
        concurrency = int(body.get("concurrency") or 2)
    except (TypeError, ValueError):
        raise ApiError("동시 다운로드 개수는 1~5 사이여야 합니다.")
    if not 1 <= concurrency <= 5:
        raise ApiError("동시 다운로드 개수는 1~5 사이여야 합니다.")
    try:
        playlist_delay = int(body.get("playlistDelay", 0))
    except (TypeError, ValueError):
        raise ApiError("다음 묶음 다운로드 전 대기 시간은 0~3600초 사이여야 합니다.")
    if not 0 <= playlist_delay <= 3600:
        raise ApiError("다음 묶음 다운로드 전 대기 시간은 0~3600초 사이여야 합니다.")
    playlist_data = {}
    if playlist_mode:
        playlist_data, entries = extract_playlist_entries(url, browser)
    else:
        entries = [{"url": url, "title": (body.get("title") or "")[:200]}]

    batch_id = uuid.uuid4().hex[:10] if playlist_mode else ""
    batch_title = (playlist_data.get("title") or "재생목록") if playlist_mode else ""
    jobs = []
    with YT_JOBS_LOCK:
        for entry in entries:
            job = YTJob(
                entry["url"],
                {
                    "out_dir": target_out_dir,
                    "height": height,
                    "mode": mode,
                    "browser": browser,
                    "crf": crf,
                    "preset": preset,
                    "title": (entry.get("title") or "")[:200],
                    "start": start,
                    "end": end,
                    "exact": bool(body.get("exact", True)),
                    "kind": kind,
                    "abr": abr,
                    "embed": bool(body.get("embed", True)),
                    "batch_id": batch_id,
                    "batch_title": batch_title,
                    "batch_total": len(entries) if playlist_mode else 0,
                    "concurrency": concurrency if playlist_mode else 1,
                },
            )
            YT_JOBS[job.id] = job
            persist_yt_job(job)
            jobs.append(job)
        for old in sorted(YT_JOBS.values(), key=lambda j: j.created)[:-max(30, len(jobs))]:
            if old.status not in ("queued", "running"):
                YT_JOBS.pop(old.id, None)

    if playlist_mode:
        # 각 영상을 독립 작업으로 유지하면서 제한된 개수만 동시에 실행한다.
        threading.Thread(
            target=yt_playlist_worker,
            args=(jobs, concurrency, playlist_delay),
            daemon=True,
        ).start()
    else:
        threading.Thread(target=yt_worker, args=(jobs[0],), daemon=True).start()
    return {
        "id": jobs[0].id,
        "count": len(jobs),
        "playlist": playlist_mode,
        "batch_id": batch_id,
        "concurrency": concurrency if playlist_mode else 1,
        "playlist_delay": playlist_delay if playlist_mode else 0,
    }


def yt_playlist_worker(jobs, concurrency=3, delay_seconds=0):
    # 동시 다운로드 개수만큼 묶어 처리한다. 한 묶음의 모든 작업이 끝난 뒤에만
    # 대기 시간을 적용하고 다음 묶음을 시작해, 완료된 슬롯을 즉시 채우지 않는다.
    batches = [jobs[i:i + concurrency] for i in range(0, len(jobs), concurrency)]
    for batch_index, batch in enumerate(batches):
        with ThreadPoolExecutor(max_workers=concurrency, thread_name_prefix="yt-playlist") as pool:
            futures = [pool.submit(yt_worker, job) for job in batch]
            for future in as_completed(futures):
                # yt_worker 내부에서 작업별 예외를 상태로 변환하지만,
                # 예기치 않은 스레드 예외가 다른 영상 처리를 중단시키지 않게 회수한다.
                try:
                    future.result()
                except Exception:
                    pass
        if delay_seconds > 0 and batch_index < len(batches) - 1:
            time.sleep(delay_seconds)


def yt_guard(fn):
    try:
        return jsonify(fn())
    except ApiError as e:
        return jsonify(error=str(e)), e.code
    except Exception as e:
        return jsonify(error=f"서버 오류: {e}"), 500


@yt_bp.get("/api/yt/status")
def yt_status():
    return yt_guard(tool_status)


@yt_bp.post("/api/yt/recheck")
def yt_recheck():
    return yt_guard(lambda: (resolve_tools(), tool_status())[1])


@yt_bp.post("/api/yt/info")
def yt_info():
    return yt_guard(lambda: yt_api_info(request.get_json(force=True)))


@yt_bp.post("/api/yt/download")
def yt_download():
    return yt_guard(lambda: yt_api_download(request.get_json(force=True)))


@yt_bp.get("/api/yt/jobs")
def yt_jobs():
    def _list():
        with YT_JOBS_LOCK:
            items = sorted(YT_JOBS.values(), key=lambda j: j.created, reverse=True)
            return {"jobs": [j.view() for j in items]}
    return yt_guard(_list)


@yt_bp.post("/api/yt/jobs/<jid>/cancel")
def yt_cancel(jid):
    job = YT_JOBS.get(jid)
    if not job:
        return jsonify(error="작업을 찾을 수 없습니다."), 404
    job.cancel()
    return jsonify(ok=True)


@yt_bp.post("/api/yt/cleanup")
def yt_cleanup():
    """완료 작업의 임시 데이터와 기록만 정리하고 이어받기 대상은 보존한다."""
    removed_dirs = 0
    removed_records = 0
    errors = []

    with YT_JOBS_LOCK:
        completed_ids = [jid for jid, job in YT_JOBS.items() if job.status == "done"]
        retained_ids = {jid for jid, job in YT_JOBS.items() if job.status != "done"}

        # 완료된 작업의 전용 임시 폴더만 삭제한다. 실패/취소/진행 중 폴더는 보존한다.
        work_root = YT_WORK.resolve()
        for jid in completed_ids:
            target = (YT_WORK / jid).resolve()
            if target.parent != work_root:
                errors.append(f"잘못된 임시 경로를 건너뜀: {jid}")
                continue
            try:
                if target.is_dir():
                    shutil.rmtree(target)
                    removed_dirs += 1
            except OSError as exc:
                errors.append(f"{jid}: {exc}")

        # 완료 작업의 DB 레코드만 제거한다. 오류/취소 작업은 수동 이어받기를 위해 남긴다.
        try:
            with YT_DB_LOCK, sqlite3.connect(YT_DB, timeout=20) as db:
                db.execute("DELETE FROM jobs WHERE status = 'done'")
                removed_records = db.total_changes
                db.commit()
                db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
                db.execute("VACUUM")
        except Exception as exc:
            errors.append(f"SQLite 정리 실패: {exc}")

        # 메모리의 완료 작업도 제거해 화면과 DB 상태를 일치시킨다.
        for jid in completed_ids:
            YT_JOBS.pop(jid, None)

    # 작업 ID로 추적되지 않는 빈 하위 폴더만 정리한다. 보존 대상 작업 폴더는 건드리지 않는다.
    try:
        for root, dirs, files in os.walk(YT_WORK, topdown=False):
            folder = Path(root)
            if folder == YT_WORK:
                continue
            try:
                first_component = folder.relative_to(YT_WORK).parts[0]
            except (ValueError, IndexError):
                continue
            if first_component in retained_ids:
                continue
            try:
                if not any(folder.iterdir()):
                    folder.rmdir()
            except OSError:
                pass
    except OSError as exc:
        errors.append(f"빈 폴더 정리 실패: {exc}")

    return jsonify(
        ok=not errors,
        removed_dirs=removed_dirs,
        removed_records=removed_records,
        preserved_jobs=len(retained_ids),
        errors=errors,
    )


@yt_bp.post("/api/yt/jobs/<jid>/retry")
def yt_retry(jid):
    with YT_JOBS_LOCK:
        job = YT_JOBS.get(jid)
        if not job:
            return jsonify(error="작업을 찾을 수 없습니다."), 404
        if job.status in ("queued", "running"):
            return jsonify(error="이미 대기 중이거나 진행 중인 작업입니다."), 409
        job.status = "queued"
        job.phase = "이어받기 대기"
        job.message = ""
        job.speed = job.eta = ""
        job.canceled = False
        for key, value in job.steps.items():
            if value == "active":
                job.steps[key] = "idle"
        persist_yt_job(job)
    threading.Thread(target=yt_worker, args=(job,), daemon=True).start()
    return jsonify(ok=True)


@yt_bp.get("/api/yt/files")
def yt_files():
    def _list():
        folder = resolve_yt_dir(request.args.get("dir"))
        items = []
        for p in folder.iterdir():
            if p.is_file() and not p.name.startswith("."):
                st = p.stat()
                items.append({"name": p.name, "size": st.st_size, "mtime": st.st_mtime})
        items.sort(key=lambda x: x["mtime"], reverse=True)
        return {"files": items, "path": str(folder)}
    return yt_guard(_list)


@yt_bp.get("/yt/file/<path:name>")
def yt_file_get(name):
    try:
        folder = resolve_yt_dir(request.args.get("dir")).resolve()
    except ApiError as e:
        abort(e.code, description=str(e))
    target = (folder / Path(name).name).resolve()
    if target.parent != folder or not target.is_file():
        abort(404)
    return send_file(target, as_attachment=request.args.get("inline") != "1", download_name=target.name)


@yt_bp.post("/api/yt/jobs/<jid>/open-folder")
def yt_api_open_job_folder(jid):
    with YT_JOBS_LOCK:
        job = YT_JOBS.get(jid)
    if not job or job.status != "done":
        return jsonify(error="완료된 다운로드를 찾을 수 없습니다."), 404
    folder = Path(job.out_dir)
    target = folder / job.file if job.file else folder
    return open_folder_response(target if target.exists() else folder)


@yt_bp.post("/api/yt/open-folder")
def yt_api_open_dir():
    try:
        folder = resolve_yt_dir((request.get_json(silent=True) or {}).get("dir"))
    except ApiError as e:
        return jsonify(error=str(e)), e.code
    return open_folder_response(folder)
