"""GIF 스튜디오 라우트: GIF/영상·URL 바로 팔레트 최적화 인코딩 + 특정 프레임 분할 다운로드(JPG 미리보기 + PNG 무손실).
FFmpeg 작업 큐(FF_JOBS)와 FF_SLOTS 는 ff_routes 의 것을 그대로 사용한다."""

import atexit
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
import uuid
import zipfile
from pathlib import Path
from urllib.parse import unquote, urlparse

from flask import Blueprint, abort, jsonify, request, send_file

from common import (
    EXT_URL_RE,
    NOWIN,
    PROGRAMS,
    StepFailed,
    cwd,
    in_work,
    local_name,
    num,
    parse_time,
    safe_name,
)
from ff_routes import (
    FF_JOBS,
    FF_ORDER,
    FF_SLOTS,
)

gif_bp = Blueprint("gif", __name__)


# ───────────────────────── GIF 스튜디오 파트 ─────────────────────────
# 세션별 임시 폴더: <시스템 임시폴더>/ffweb_gif_work/<sid>/{src.gif, meta.json, frames/f_00001.jpg ...}
GIF_ROOT = Path(os.environ.get("FFWEB_GIF_TMP") or (Path(tempfile.gettempdir()) / "ffweb_gif_work"))
GIF_TTL = 3600
SID_RE = re.compile(r"^[0-9a-f]{32}$")
FRAME_RE = re.compile(r"^f_\d{5,}\.jpg$")
GIF_DITHERS = {"sierra2_4a", "bayer", "none", "floyd_steinberg", "sierra2", "sierra3", "burkes"}


def gif_purge(max_age=GIF_TTL):
    """max_age 초보다 오래 사용되지 않은 세션 폴더 삭제 (0이면 전부)."""
    now = time.time()
    try:
        for d in GIF_ROOT.iterdir():
            try:
                if d.is_dir() and (SID_RE.match(d.name) or d.name.startswith("direct_")) and (max_age <= 0 or now - d.stat().st_mtime > max_age):
                    shutil.rmtree(d, ignore_errors=True)
            except OSError:
                continue
    except OSError:
        pass


def gif_janitor():
    while True:
        time.sleep(600)
        gif_purge()


def gif_sdir(sid, must_exist=True):
    if not SID_RE.match(sid or ""):
        abort(400)
    d = GIF_ROOT / sid
    if must_exist and not d.is_dir():
        abort(404)
    if d.is_dir():
        try:
            os.utime(d, None)  # 사용 중인 세션은 자동 정리 대상에서 제외
        except OSError:
            pass
    return d


def gif_meta(d: Path):
    try:
        return json.loads((d / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


_FPS_MODE_OPT = None


def vsync_args(mode):
    """ffmpeg 버전에 맞는 프레임 동기화 옵션 (5.1+: -fps_mode, 그 이전: -vsync)."""
    global _FPS_MODE_OPT
    if _FPS_MODE_OPT is None:
        try:
            r = subprocess.run(
                [PROGRAMS["ffmpeg"], "-hide_banner", "-h", "full"], capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=30, stdin=subprocess.DEVNULL, creationflags=NOWIN,
            )
            _FPS_MODE_OPT = "-fps_mode" if re.search(r"^-fps_mode\b", r.stdout or "", re.M) else "-vsync"
        except Exception:
            _FPS_MODE_OPT = "-fps_mode"
    return [_FPS_MODE_OPT, "0" if (_FPS_MODE_OPT == "-vsync" and mode == "passthrough") else mode]


def run_ff_proc(job, args, duration=0.0, base=0, span=100):
    """ffmpeg를 실행해 진행률/로그를 job에 반영한다. returncode 반환, 취소되면 None."""
    cmd = [PROGRAMS["ffmpeg"], "-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats"] + args
    proc = subprocess.Popen(
        cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, encoding="utf-8", errors="replace", creationflags=NOWIN,
    )
    job["proc"] = proc
    log = job.setdefault("_log", [])
    try:
        for line in proc.stdout:
            line = line.rstrip()
            m = re.match(r"out_time_us=(\d+)", line)
            if m:
                if duration:
                    job["progress"] = min(99, base + int(span * min(1.0, int(m.group(1)) / 1e6 / duration)))
                continue
            m = re.match(r"speed=\s*(\S+)", line)
            if m:
                job["speed"] = m.group(1)
                continue
            if re.match(r"(frame|fps|stream_\d+_\d+_q|bitrate|total_size|out_time|out_time_ms|dup_frames|drop_frames|progress)=", line):
                continue
            log.append(line)
            del log[:-200]
            job["log"] = "\n".join(log[-60:])
        rc = proc.wait()
    finally:
        job["proc"] = None
    return None if job["cancel"] else rc


def gif_probe(path: Path):
    """(영상 스트림 코덱, 길이(초)) — 영상 스트림이 없으면 codec=None."""
    r = subprocess.run(
        [PROGRAMS["ffprobe"], "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
        stdin=subprocess.DEVNULL, creationflags=NOWIN,
    )
    try:
        j = json.loads(r.stdout or "{}")
    except ValueError:
        j = {}
    codec = None
    dur = num((j.get("format") or {}).get("duration")) or 0.0
    for st in j.get("streams", []):
        if st.get("codec_type") == "video" and not (st.get("disposition") or {}).get("attached_pic"):
            codec = st.get("codec_name")
            dur = dur or num(st.get("duration")) or 0.0
            break
    return codec, dur


def gif_delays(gif: Path, count):
    """GIF 각 프레임의 표시 시간(ms) 목록. 읽지 못하면 100ms로 채운다."""
    delays = []
    try:
        r = subprocess.run(
            [PROGRAMS["ffprobe"], "-v", "error", "-select_streams", "v:0",
             "-show_entries", "frame=pts_time,duration_time,pkt_duration_time", "-of", "json", str(gif)],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
            stdin=subprocess.DEVNULL, creationflags=NOWIN,
        )
        fr = json.loads(r.stdout or "{}").get("frames", [])
        pts = [num(f.get("pts_time")) for f in fr]
        for i, f in enumerate(fr):
            d = num(f.get("duration_time"))
            if d is None:
                d = num(f.get("pkt_duration_time"))
            if not d and i + 1 < len(pts) and pts[i] is not None and pts[i + 1] is not None:
                d = pts[i + 1] - pts[i]
            delays.append(int(round((d or 0.1) * 1000)))
    except Exception:
        delays = []
    delays = [max(10, x) for x in delays][:count]
    delays += [100] * (count - len(delays))
    return delays


def url_label(url):
    """URL에서 표시용 파일 이름을 만든다."""
    try:
        last = unquote(Path(urlparse(url).path).name)
    except Exception:
        last = ""
    return safe_name(last) if last else "external"


def download_http(url, dst: Path, job, base=0, span=50, limit=300 * 1024 ** 2):
    """http(s) 주소를 dst로 내려받는다. 취소되면 False."""
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    got = 0
    with urllib.request.urlopen(req, timeout=20) as r, open(dst, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        while True:
            if job["cancel"]:
                return False
            chunk = r.read(1 << 16)
            if not chunk:
                break
            got += len(chunk)
            if got > limit:
                raise StepFailed("파일이 너무 큽니다 (300MB 초과).")
            f.write(chunk)
            if total:
                job["progress"] = base + min(span - 1, int(got * span / total))
    return True


def run_gif_extract(jid, sid, src, opts):
    job = FF_JOBS[jid]
    d = GIF_ROOT / sid
    frames_dir = d / "frames"
    ok = False
    with FF_SLOTS:
        if job["cancel"]:
            job["status"] = "cancelled"
            shutil.rmtree(d, ignore_errors=True)
            return
        job["status"] = "running"
        try:
            is_url = isinstance(src, str)
            try:
                codec, dur = gif_probe(src)
            except subprocess.TimeoutExpired:
                raise StepFailed("주소에서 응답이 없습니다. (시간 초과)")
            if not codec:
                raise StepFailed("이 주소에서 영상/이미지 스트림을 찾지 못했습니다. 웹페이지 주소라면 yt-dlp 다운로드 탭을 이용하세요."
                                 if is_url else "영상/이미지 스트림이 없는 파일입니다. (오디오·자막 파일은 사용할 수 없습니다)")
            frames_dir.mkdir(parents=True, exist_ok=True)
            gif_src = d / "src.gif"
            converted = codec != "gif"
            if not converted and is_url:
                # 외부 GIF 주소는 원본 그대로 임시 폴더에 내려받는다 (실패하면 임시 GIF 변환으로 대체)
                job["log"] = "외부 GIF를 내려받는 중..."
                try:
                    if not src.lower().startswith(("http://", "https://")):
                        raise ValueError("http(s) 아님")
                    if not download_http(src, gif_src, job, 0, 50):
                        job["status"] = "cancelled"
                        return
                except StepFailed:
                    raise
                except Exception as e:  # noqa: BLE001
                    job["log"] = f"직접 내려받기 실패({type(e).__name__}) → 임시 GIF 변환으로 대체"
                    converted = True
            if converted:
                # GIF가 아니면 지정된 시작~끝 구간을 바로 임시 GIF로 변환한 뒤 분할한다.
                start = opts["start"]
                end = opts["end"]
                if end is not None and end <= start:
                    raise StepFailed("끝 시간은 시작 시간보다 뒤여야 합니다.")
                vf = [f"fps={opts['fps']:g}"]
                if opts["width"]:
                    vf.append(f"scale='min({opts['width']},iw)':-1:flags=lanczos")
                vf.append("split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a")
                a = []
                if start > 0:
                    a += ["-ss", f"{start:g}"]
                if end is not None:
                    a += ["-t", f"{end - start:g}"]
                elif not dur:
                    # 길이를 알 수 없는 스트림일 때 무한 변환 방지용 기본 상한(30초)
                    a += ["-t", "30"]
                a += ["-i", str(src), "-map", "0:v:0", "-an", "-sn",
                      "-vf", ",".join(vf), "-loop", "0", str(gif_src)]
                if end is not None:
                    total = max(0.1, end - start)
                elif dur:
                    total = max(0.1, dur - start)
                else:
                    total = 30.0
                job["log"] = "임시 GIF로 변환 중..."
                rc = run_ff_proc(job, a, total, 0, 50)
                if rc is None:
                    job["status"] = "cancelled"
                    return
                if rc != 0 or not gif_src.is_file():
                    raise StepFailed("임시 GIF 변환 실패")
                base, span = 50, 49
            elif is_url:
                base, span = 50, 49
            else:
                shutil.copyfile(src, gif_src)
                base, span = 0, 99
            gdur = dur if not converted else 0.0
            if converted:
                _, gdur = gif_probe(gif_src)
            # 프레임 중복/누락 없이 GIF 프레임을 그대로 분할 (passthrough)
            png_dir = d / "png"
            png_dir.mkdir(exist_ok=True)
            rc = run_ff_proc(
                job,
                ["-i", str(gif_src)]
                + vsync_args("passthrough") + ["-q:v", "2", "-pix_fmt", "yuvj444p", str(frames_dir / "f_%05d.jpg")]   # 미리보기
                + vsync_args("passthrough") + ["-compression_level", "3", str(png_dir / "f_%05d.png")],               # 인코딩용 무손실
                gdur, base, span,
            )
            if rc is None:
                job["status"] = "cancelled"
                return
            names = sorted(f.name for f in frames_dir.glob("f_*.jpg"))
            if rc != 0 or not names:
                raise StepFailed("프레임 분할 실패")
            if len(list((d / "png").glob("f_*.png"))) != len(names):
                raise StepFailed("프레임 분할 실패 (무손실 프레임 수 불일치)")
            meta = {
                "source": url_label(src) if is_url else src.name, "converted": converted, "count": len(names),
            }
            (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
            job["status"] = "done"
            job["progress"] = 100
            job["log"] = (job.get("log") or "") + f"\n프레임 {len(names)}개 분할 완료" + (" (임시 GIF 변환 포함)" if converted else "")
            ok = True
        except StepFailed as e:
            job["status"] = "error"
            job["log"] = (job.get("log") or "") + "\n" + str(e)
        except FileNotFoundError:
            job["status"] = "error"
            job["log"] = "실행 파일을 찾을 수 없습니다. ffmpeg/ffprobe가 PATH에 있는지 확인하세요."
        except Exception as e:  # noqa: BLE001
            job["status"] = "error"
            job["log"] = f"{job.get('log') or ''}\n{type(e).__name__}: {e}"
        finally:
            job["proc"] = None
            if not ok:
                shutil.rmtree(d, ignore_errors=True)


def _clamp(v, lo, hi, default):
    v = num(v)
    return default if v is None else max(lo, min(hi, v))


@gif_bp.post("/api/gif/session/<sid>/extract")
def gif_api_extract(sid):
    if not SID_RE.match(sid):
        return jsonify(error="세션 ID가 올바르지 않습니다."), 400
    data = request.get_json(force=True) or {}
    raw = str(data.get("input", "")).strip()
    if not raw:
        return jsonify(error="입력 파일을 선택하세요."), 400
    if EXT_URL_RE.match(raw):
        src, name = raw, raw  # 외부 URL (http/https/rtmp/rtsp)
    elif "://" in raw:
        return jsonify(error="http://, https://, rtmp://, rtsp:// 주소만 사용할 수 있습니다."), 400
    else:
        name = local_name(raw)
        src = in_work(name)
        if not src.is_file():
            return jsonify(error="입력 파일을 찾을 수 없습니다: " + name), 404
    try:
        start = parse_time(str(data.get("start") or ""), "시작")
        end = parse_time(str(data.get("end") or ""), "끝")
    except Exception as e:
        return jsonify(error=str(e)), 400
    start = max(0.0, start or 0.0)
    if end is not None and end <= start:
        return jsonify(error="끝 시간은 시작 시간보다 뒤여야 합니다."), 400
    d = GIF_ROOT / sid
    if d.exists():
        shutil.rmtree(d, ignore_errors=True)
    try:
        (d / "frames").mkdir(parents=True, exist_ok=True)
    except OSError as e:
        return jsonify(error=f"서버 임시 폴더를 만들 수 없습니다: {GIF_ROOT} ({e})"), 500
    width = int(_clamp(data.get("width"), 0, 4096, 480))
    opts = {
        "fps": _clamp(data.get("fps"), 1, 50, 15),
        "width": 0 if width and width < 16 else width,   # 0 = 원본 크기
        "start": start,
        "end": end,
    }
    jid = uuid.uuid4().hex[:10]
    FF_JOBS[jid] = {
        "id": jid, "program": "ffmpeg", "args": [], "status": "queued", "progress": 0, "speed": "",
        "log": "", "cancel": False, "proc": None, "cwd": str(cwd()), "output_path": None, "output_name": None,
        "cmd": f"[GIF 프레임 분할] {name if len(name) < 90 else name[:60] + '…' + name[-25:]}",
    }
    FF_ORDER.append(jid)
    threading.Thread(target=run_gif_extract, args=(jid, sid, src, opts), daemon=True).start()
    return jsonify(id=jid)


@gif_bp.get("/api/gif/session/<sid>/frames")
def gif_api_frames(sid):
    d = gif_sdir(sid)
    meta = gif_meta(d)
    if not meta:
        return jsonify(error="분할된 프레임이 없습니다."), 404
    names = sorted(f.name for f in (d / "frames").glob("f_*.jpg"))
    return jsonify(frames=names, converted=meta["converted"], source=meta["source"])


@gif_bp.get("/api/gif/session/<sid>/frame/<name>")
def gif_api_frame(sid, name):
    d = gif_sdir(sid)
    if not FRAME_RE.match(name):
        abort(400)
    fmt = (request.args.get("fmt") or "jpg").lower()
    if fmt == "png":
        f = d / "png" / (Path(name).stem + ".png")
        mime = "image/png"
    else:
        f = d / "frames" / name
        mime = "image/jpeg"
        fmt = "jpg"
    if not f.is_file():
        abort(404)
    if request.args.get("dl") == "1":
        meta = gif_meta(d) or {}
        stem = safe_name(Path(meta.get("source") or "frame").stem or "frame")
        return send_file(f, mimetype=mime, as_attachment=True, download_name=f"{stem}_{Path(name).stem}.{fmt}")
    return send_file(f, mimetype=mime, max_age=3600)


@gif_bp.route("/api/gif/session/<sid>/archive", methods=["GET", "POST"])
def gif_api_archive(sid):
    d = gif_sdir(sid)
    meta = gif_meta(d)
    if not meta:
        abort(404)
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        fmt = str(request.form.get("fmt") or data.get("fmt") or "png").lower()
        raw_idx = request.form.get("indices") if "indices" in request.form else data.get("indices")
    else:
        fmt = (request.args.get("fmt") or "png").lower()
        raw_idx = request.args.get("indices")
    fmt = "jpg" if fmt == "jpg" else "png"
    folder = d / ("frames" if fmt == "jpg" else "png")
    names = sorted(f.name for f in folder.glob(f"f_*.{fmt}"))
    if not names:
        abort(404)
    if raw_idx is not None and str(raw_idx).strip():
        try:
            parts = raw_idx if isinstance(raw_idx, list) else str(raw_idx).split(",")
            chosen_idx = sorted({int(x) for x in parts if str(x).strip() and 0 <= int(x) < len(names)})
        except (TypeError, ValueError):
            return jsonify(error="선택한 프레임 목록이 올바르지 않습니다."), 400
        if not chosen_idx:
            return jsonify(error="다운로드할 프레임을 1개 이상 선택하세요."), 400
        chosen = [names[i] for i in chosen_idx]
    else:
        chosen = names
    for old in d.glob("dl_*.zip"):
        old.unlink(missing_ok=True)
    zpath = d / f"dl_{fmt}_{len(chosen)}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:
        for n in chosen:
            z.write(folder / n, n)
    stem = safe_name(Path(meta["source"]).stem or "gif")
    return send_file(zpath, as_attachment=True, download_name=f"{stem}_frames_{len(chosen)}.zip")


def gif_frame_durations(delays, speed):
    """각 프레임의 표시 시간(centisecond, 10ms 단위)을 계산한다."""
    return [max(1, int(round(d / speed / 10))) for d in delays]


def _build_gif_encode_args(d: Path, pngs, delays, opts, out_arg):
    """ffconcat 목록 파일과 팔레트 최적화 인코딩 ffmpeg 인자를 생성한다."""
    cs = gif_frame_durations(delays, opts["speed"])
    lines = ["ffconcat version 1.0"]
    for k, png in enumerate(pngs):
        lines.append(f"file 'png/{png.name}'")
        lines.append("option framerate 100")  # 입력 타임베이스를 1/100초로 (기본 1/25초면 20ms 같은 값이 반올림됨)
        if k + 1 < len(pngs):
            lines.append(f"duration {cs[k] / 100:.2f}")
    list_path = d / f"enc_{uuid.uuid4().hex[:8]}.txt"
    list_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    chain = []
    if opts["width"] != "original":
        w = int(_clamp(opts["width"], 16, 4096, 480))
        chain.append(f"scale='min({w},iw)':-1:flags=lanczos")
    graph = (
        ",".join(chain + ["split[s0][s1]"])
        + f";[s0]palettegen=max_colors={opts['colors']}:stats_mode={opts['stats']}[p];"
        + f"[s1][p]paletteuse=dither={opts['dither']}[v]"
    )
    # passthrough + enc_time_base 1/100: 지정한 시간(10ms 단위)을 그대로 쓰고 프레임을 복제/삭제하지 않는다.
    args = ["-f", "concat", "-safe", "0", "-i", str(list_path), "-filter_complex", f"[0:v]{graph}", "-map", "[v]", "-an"] \
        + vsync_args("passthrough") + ["-enc_time_base", "1/100", "-final_delay", str(cs[-1]),
                                       "-loop", "0" if opts["loop"] else "-1", str(out_arg)]
    return args, max(0.1, sum(cs) / 100.0)


def _parse_encode_opts(data):
    return {
        "speed": _clamp(data.get("speed"), 0.1, 10, 1.0),
        "colors": int(_clamp(data.get("colors"), 2, 256, 128)),
        "stats": "full" if data.get("opt") == "full" else "diff",
        "dither": data.get("dither") if data.get("dither") in GIF_DITHERS else "sierra2_4a",
        "width": str(data.get("width") or "480"),
        "loop": bool(data.get("loop", True)),
    }


def _resolve_direct_output(out_name, output_dir):
    output_dir = str(output_dir or "").strip()
    if output_dir:
        cand = Path(output_dir).expanduser()
        try:
            if not cand.is_absolute():
                cand = cwd() / cand
            cand = cand.resolve(strict=True)
        except (OSError, RuntimeError):
            return None, "출력 저장 폴더가 존재하지 않거나 접근할 수 없습니다."
        if not cand.is_dir():
            return None, "출력 저장 경로는 이미 존재하는 폴더여야 합니다."
        return cand / out_name, None
    return cwd() / out_name, None


def run_gif_direct_encode(jid, src, out_path: Path, opts):
    """프레임 분할 세션 없이 GIF 또는 영상/이미지를 바로 디코딩·타이밍 적용 후 최적화 인코딩한다."""
    job = FF_JOBS[jid]
    tmp = GIF_ROOT / f"direct_{jid}"
    png_dir = tmp / "png"
    with FF_SLOTS:
        if job["cancel"]:
            job["status"] = "cancelled"
            return
        job["status"] = "running"
        try:
            png_dir.mkdir(parents=True, exist_ok=True)
            is_url = isinstance(src, str)
            try:
                codec, dur = gif_probe(src)
            except subprocess.TimeoutExpired:
                raise StepFailed("주소에서 응답이 없습니다. (시간 초과)")
            if not codec:
                raise StepFailed("이 주소에서 영상/이미지 스트림을 찾지 못했습니다." if is_url
                                 else "영상/이미지 스트림이 없는 파일입니다.")

            gif_src = tmp / "src.gif"
            if codec == "gif":
                if is_url:
                    if not src.lower().startswith(("http://", "https://")):
                        raise StepFailed("http:// 또는 https:// GIF 주소만 바로 출력할 수 있습니다.")
                    job["log"] = "외부 GIF를 내려받는 중..."
                    if not download_http(src, gif_src, job, 0, 20):
                        job["status"] = "cancelled"
                        return
                    ex_base, ex_span = 20, 30
                else:
                    shutil.copyfile(src, gif_src)
                    ex_base, ex_span = 0, 45
                job["log"] = (job.get("log") or "") + "\n임시 프레임 준비 중..."
                rc = run_ff_proc(
                    job,
                    ["-i", str(gif_src)] + vsync_args("passthrough") + ["-compression_level", "3", str(png_dir / "f_%05d.png")],
                    dur, ex_base, ex_span,
                )
            else:
                start = opts["start"]
                end = opts["end"]
                if end is not None and end <= start:
                    raise StepFailed("끝 시간은 시작 시간보다 뒤여야 합니다.")
                vf = [f"fps={opts['fps']:g}"]
                if opts["width"] != "original":
                    w = int(_clamp(opts["width"], 16, 4096, 480))
                    vf.append(f"scale='min({w},iw)':-1:flags=lanczos")
                a = []
                if start > 0:
                    a += ["-ss", f"{start:g}"]
                if end is not None:
                    a += ["-t", f"{end - start:g}"]
                elif not dur:
                    a += ["-t", "30"]
                a += ["-i", str(src), "-map", "0:v:0", "-an", "-sn", "-vf", ",".join(vf), "-compression_level", "3", str(png_dir / "f_%05d.png")]
                total = max(0.1, end - start) if end is not None else (max(0.1, dur - start) if dur else 30.0)
                ex_base, ex_span = 0, 45
                job["log"] = "선택 구간 프레임 추출 중..."
                rc = run_ff_proc(job, a, total, ex_base, ex_span)

            if rc is None:
                job["status"] = "cancelled"
                return
            pngs = sorted(png_dir.glob("f_*.png"))
            if rc != 0 or not pngs:
                raise StepFailed("프레임 디코딩에 실패했습니다.")
            n = len(pngs)
            if opts["ms_all"] is not None:
                delays = [opts["ms_all"]] * n
            elif codec == "gif" and opts["delays"] is not None and len(opts["delays"]) == n:
                delays = opts["delays"]
            elif codec == "gif":
                delays = gif_delays(gif_src, n)
            else:
                delays = [max(10, int(round(1000 / opts["fps"])))] * n

            args, out_dur = _build_gif_encode_args(tmp, pngs, delays, opts, out_path)
            enc_base = ex_base + ex_span
            job["log"] = (job.get("log") or "") + "\nGIF 최적화 인코딩 중..."
            rc = run_ff_proc(job, args, out_dur, enc_base, 100 - enc_base)
            if rc is None:
                job["status"] = "cancelled"
                return
            if rc != 0 or not out_path.is_file():
                raise StepFailed("GIF 인코딩에 실패했습니다.")
            job["status"] = "done"
            job["progress"] = 100
        except StepFailed as e:
            job["status"] = "error"
            job["log"] = (job.get("log") or "") + "\n" + str(e)
        except FileNotFoundError:
            job["status"] = "error"
            job["log"] = "실행 파일을 찾을 수 없습니다. ffmpeg/ffprobe가 PATH에 있는지 확인하세요."
        except Exception as e:  # noqa: BLE001
            job["status"] = "error"
            job["log"] = f"{job.get('log') or ''}\n{type(e).__name__}: {e}"
        finally:
            job["proc"] = None
            shutil.rmtree(tmp, ignore_errors=True)


@gif_bp.post("/api/gif/encode-direct")
def gif_api_encode_direct():
    data = request.get_json(force=True) or {}
    raw = str(data.get("input", "")).strip()
    if not raw:
        return jsonify(error="입력 파일을 선택하세요."), 400
    if EXT_URL_RE.match(raw):
        src, name = raw, raw
    elif "://" in raw:
        return jsonify(error="http://, https://, rtmp://, rtsp:// 주소만 사용할 수 있습니다."), 400
    else:
        name = local_name(raw)
        src = in_work(name)
        if not src.is_file():
            return jsonify(error="입력 파일을 찾을 수 없습니다: " + name), 404
    try:
        start = parse_time(str(data.get("start") or ""), "시작")
        end = parse_time(str(data.get("end") or ""), "끝")
    except Exception as e:
        return jsonify(error=str(e)), 400
    start = max(0.0, start or 0.0)
    if end is not None and end <= start:
        return jsonify(error="끝 시간은 시작 시간보다 뒤여야 합니다."), 400
    out = safe_name(data.get("output", ""))
    if not data.get("output"):
        return jsonify(error="출력 파일명을 입력하세요."), 400
    if not out.lower().endswith(".gif"):
        return jsonify(error="출력 파일명은 .gif 확장자로 지정하세요."), 400
    out_path, err = _resolve_direct_output(out, data.get("output_dir"))
    if err:
        return jsonify(error=err), 400

    opts = _parse_encode_opts(data)
    opts["start"] = start
    opts["end"] = end
    opts["fps"] = _clamp(data.get("fps"), 1, 50, 15)
    ms_all = data.get("ms_all")
    opts["ms_all"] = int(max(10, min(60000, round(float(ms_all))))) if ms_all is not None else None
    raw_delays = data.get("delays")
    if isinstance(raw_delays, list) and raw_delays:
        try:
            opts["delays"] = [int(max(10, min(60000, round(float(v))))) for v in raw_delays]
        except (TypeError, ValueError):
            return jsonify(error="프레임별 ms 값이 올바르지 않습니다."), 400
    else:
        opts["delays"] = None

    jid = uuid.uuid4().hex[:10]
    try:
        resolved_out = str(out_path.resolve())
    except OSError:
        resolved_out = str(out_path)
    FF_JOBS[jid] = {
        "id": jid, "program": "ffmpeg", "args": [], "status": "queued", "progress": 0, "speed": "",
        "log": "", "cancel": False, "proc": None, "cwd": str(cwd()),
        "output_path": resolved_out, "output_name": out_path.name,
        "cmd": f"[GIF 바로 출력] {name} → {out_path.name} (×{opts['speed']:g})",
    }
    FF_ORDER.append(jid)
    threading.Thread(target=run_gif_direct_encode, args=(jid, src, out_path, opts), daemon=True).start()
    return jsonify(id=jid)


@gif_bp.delete("/api/gif/session/<sid>")
@gif_bp.post("/api/gif/session/<sid>/close")
def gif_api_delete(sid):
    if not SID_RE.match(sid):
        abort(400)
    shutil.rmtree(GIF_ROOT / sid, ignore_errors=True)
    return jsonify(ok=True)


def init_gif_storage():
    """서버 시작 시 임시 프레임 폴더를 준비하고, 오래된 세션 정리 스레드와 종료 훅을 등록한다."""
    GIF_ROOT.mkdir(parents=True, exist_ok=True)
    gif_purge(0)  # 이전 실행에서 남은 임시 프레임 정리
    threading.Thread(target=gif_janitor, daemon=True).start()
    atexit.register(gif_purge, 0)  # 서버 종료(Ctrl+C 등) 시 임시 프레임 전부 삭제
    print("GIF 임시 폴더:", GIF_ROOT)
