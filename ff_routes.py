"""FFmpeg 작업·파일·폴더열기 라우트. (GIF 스튜디오는 gif_routes.py)"""

import os
import re
import shlex
import subprocess
import threading
import uuid
from pathlib import Path

from flask import Blueprint, abort, jsonify, request, send_file

from common import (
    EXT_URL_RE,
    NOWIN,
    PROGRAMS,
    STATE,
    cwd,
    in_work,
    local_name,
    open_folder_response,
    safe_name,
    save_conf,
)

ff_bp = Blueprint("ff", __name__)


# ───────────────────────── FFmpeg 파트 ─────────────────────────
FF_JOBS = {}
FF_ORDER = []
FF_SLOTS = threading.Semaphore(2)


def split_args(s):
    s = s.replace("\r", " ").replace("\n", " ").strip()
    if not s:
        return []
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes
        fn = ctypes.windll.shell32.CommandLineToArgvW
        fn.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_int)]
        fn.restype = ctypes.POINTER(wintypes.LPWSTR)
        n = ctypes.c_int(0)
        p = fn("x " + s, ctypes.byref(n))
        try:
            return [p[i] for i in range(1, n.value)]
        finally:
            ctypes.windll.kernel32.LocalFree(p)
    return shlex.split(s)


def run_text(args, timeout=30):
    try:
        r = subprocess.run(
            args,
            cwd=cwd(),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            creationflags=NOWIN,
        )
        return (r.stdout or "") + (r.stderr or "")
    except FileNotFoundError:
        return "실행 파일을 찾을 수 없습니다. ffmpeg/ffprobe가 PATH에 있는지 확인하세요."
    except subprocess.TimeoutExpired:
        return "시간 초과"


def run_ff_job(jid):
    job = FF_JOBS[jid]
    with FF_SLOTS:
        if job["cancel"]:
            job["status"] = "cancelled"
            return
        job["status"] = "running"
        cmd = [PROGRAMS[job["program"]]]
        if job["program"] == "ffmpeg":
            cmd += ["-hide_banner", "-nostdin", "-y", "-progress", "pipe:1", "-nostats"]
        cmd += job["args"]
        duration = 0.0
        log = []
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=job["cwd"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=NOWIN,
            )
            job["proc"] = proc
            for line in proc.stdout:
                line = line.rstrip()
                m = re.match(r"out_time_us=(\d+)", line)
                if m:
                    if duration:
                        job["progress"] = min(99, int(int(m.group(1)) / 1e6 / duration * 100))
                    continue
                m = re.match(r"speed=\s*(\S+)", line)
                if m:
                    job["speed"] = m.group(1)
                    continue
                if re.match(
                    r"(frame|fps|stream_\d+_\d+_q|bitrate|total_size|out_time|"
                    r"out_time_ms|dup_frames|drop_frames|progress)=",
                    line,
                ):
                    continue
                d = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", line)
                if d and not duration:
                    duration = int(d.group(1)) * 3600 + int(d.group(2)) * 60 + float(d.group(3))
                log.append(line)
                del log[:-200]
                job["log"] = "\n".join(log[-60:])
            rc = proc.wait()
            if job["cancel"]:
                job["status"] = "cancelled"
            elif rc == 0:
                job["status"] = "done"
                job["progress"] = 100
            else:
                job["status"] = "error"
        except FileNotFoundError:
            job["status"] = "error"
            job["log"] = "실행 파일을 찾을 수 없습니다. ffmpeg/ffprobe가 PATH에 있는지 확인하세요."
        finally:
            job["proc"] = None


@ff_bp.post("/api/ff/pick-output-dir")
def ff_api_pick_output_dir():
    """Open the local Windows folder picker and return its selected path."""
    if os.name != "nt":
        return jsonify(error="네이티브 폴더 선택 창은 Windows에서만 지원됩니다."), 400
    root = None
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        root.update()
        selected = filedialog.askdirectory(
            parent=root,
            title="출력 폴더 선택",
            initialdir=str(cwd()),
            mustexist=True,
        )
        if not selected:
            return jsonify(cancelled=True)
        target = Path(selected).resolve(strict=True)
        if not target.is_dir():
            return jsonify(error="선택한 경로가 폴더가 아닙니다."), 400
        return jsonify(path=str(target))
    except Exception as exc:
        return jsonify(error=f"폴더 선택 창을 열지 못했습니다: {exc}"), 500
    finally:
        if root is not None:
            try:
                root.destroy()
            except Exception:
                pass


def launch_ff(program, args, output_dir=None):
    """ffmpeg/ffprobe 작업을 큐에 등록하고 (jsonify 응답)을 돌려준다."""
    # 입력 파일의 상대경로는 항상 작업 폴더(cwd)를 기준으로 해석한다.
    # 출력 폴더 선택은 FFmpeg의 마지막 출력 파일 경로에만 적용한다.
    job_cwd = cwd()
    selected_output_dir = None
    output_dir = str(output_dir or "").strip()
    if output_dir:
        candidate = Path(output_dir).expanduser()
        try:
            if not candidate.is_absolute():
                candidate = cwd() / candidate
            candidate = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            return jsonify(error="출력 저장 폴더가 존재하지 않거나 접근할 수 없습니다."), 400
        if not candidate.is_dir():
            return jsonify(error="출력 저장 경로는 이미 존재하는 폴더여야 합니다."), 400
        selected_output_dir = candidate

    output_path = None
    output_name = None
    if program == "ffmpeg" and args:
        output_arg = str(args[-1]).strip()
        if output_arg and not output_arg.startswith("-") and output_arg not in ("-", "NUL", "/dev/null") and not output_arg.startswith(("pipe:", "http://", "https://", "rtmp://", "rtmps://")):
            try:
                output_candidate = Path(output_arg).expanduser()
                # 저장 폴더가 지정되면 파일명만 가져와 그 폴더로 출력한다.
                # 입력 파일 및 그 밖의 상대경로 기준(job_cwd)은 변경하지 않는다.
                if selected_output_dir is not None:
                    output_candidate = selected_output_dir / output_candidate.name
                    args[-1] = str(output_candidate)
                elif not output_candidate.is_absolute():
                    output_candidate = job_cwd / output_candidate
                output_path = str(output_candidate.resolve())
                output_name = output_candidate.name
            except (OSError, RuntimeError):
                output_path = None
                output_name = None

    jid = uuid.uuid4().hex[:10]
    print(f"[ff] 작업 {jid}: 저장 폴더 요청={output_dir or '(없음 → 작업 폴더)'} / 실제 출력={output_path}")
    FF_JOBS[jid] = {
        "id": jid,
        "program": program,
        "args": args,
        "status": "queued",
        "progress": 0,
        "speed": "",
        "log": "",
        "cancel": False,
        "proc": None,
        "cwd": str(job_cwd),
        "output_path": output_path,
        "output_name": output_name,
        "cmd": program + " " + subprocess.list2cmdline(args),
    }
    FF_ORDER.append(jid)
    threading.Thread(target=run_ff_job, args=(jid,), daemon=True).start()
    return jsonify(id=jid)


@ff_bp.post("/api/ff/run")
def ff_api_run():
    data = request.get_json(force=True)
    program = data.get("program", "ffmpeg")
    if program not in PROGRAMS:
        return jsonify(error="허용되지 않은 프로그램"), 400

    if data.get("cmdline") is not None:
        args = split_args(data["cmdline"])
        if args and Path(args[0]).stem.lower() in PROGRAMS:
            args = args[1:]
    else:
        out = safe_name(data.get("output", ""))
        if not data.get("output"):
            return jsonify(error="출력 파일명을 입력하세요."), 400
        args = list(map(str, data.get("args", []))) + split_args(data.get("extra", "")) + [out]
    if not args:
        return jsonify(error="명령어가 비어 있습니다."), 400

    return launch_ff(program, args, data.get("output_dir"))


@ff_bp.get("/api/ff/jobs")
def ff_api_jobs():
    keys = ("id", "cmd", "cwd", "status", "progress", "speed", "log", "output_name")
    return jsonify([{k: FF_JOBS[i][k] for k in keys} for i in reversed(FF_ORDER[-30:])])


@ff_bp.get("/api/ff/result/<jid>")
def ff_api_result(jid):
    job = FF_JOBS.get(jid)
    if not job or job.get("status") != "done":
        return jsonify(error="완료된 출력 작업을 찾을 수 없습니다."), 404
    output_path = job.get("output_path")
    if not output_path:
        return jsonify(error="이 작업에는 내려받을 출력 파일이 없습니다."), 404
    target = Path(output_path)
    if not target.is_file():
        return jsonify(error="완료된 출력 파일을 찾을 수 없습니다."), 404
    return send_file(target, as_attachment=request.args.get("dl") == "1", download_name=target.name)


@ff_bp.post("/api/ff/open-folder/<jid>")
def ff_api_open_folder(jid):
    job = FF_JOBS.get(jid)
    if not job or job.get("status") != "done":
        return jsonify(error="완료된 작업을 찾을 수 없습니다."), 404
    out = job.get("output_path")
    if out:  # 출력 위치를 따로 지정했어도 실제 결과 파일이 있는 폴더를 연다
        target = Path(out)
        if not target.exists():
            target = target.parent
    else:
        target = Path(job["cwd"])
    return open_folder_response(target)


@ff_bp.post("/api/ff/open-cwd")
def ff_api_open_cwd():
    return open_folder_response(cwd())


@ff_bp.post("/api/ff/cancel/<jid>")
def ff_api_cancel(jid):
    job = FF_JOBS.get(jid)
    if not job:
        abort(404)
    job["cancel"] = True
    if job["status"] == "queued":
        job["status"] = "cancelled"
    elif job["proc"]:
        job["proc"].terminate()
    return jsonify(ok=True)


@ff_bp.get("/api/ff/files")
def ff_api_files():
    p = cwd()
    dirs, files = [], []
    try:
        with os.scandir(p) as it:
            for e in it:
                try:
                    if e.name.startswith((".", "$")):
                        continue
                    if e.is_dir():
                        dirs.append(e.name)
                    elif e.is_file():
                        files.append({"name": e.name, "size": e.stat().st_size})
                except OSError:
                    continue
    except OSError:
        pass
    dirs.sort(key=str.lower)
    files.sort(key=lambda f: f["name"].lower())
    drives = []
    if os.name == "nt":
        import string
        drives = [f"{c}:\\" for c in string.ascii_uppercase if os.path.exists(f"{c}:\\")]
    return jsonify(
        path=str(p),
        parent=str(p.parent) if p.parent != p else None,
        dirs=dirs,
        files=files,
        drives=drives,
    )


@ff_bp.post("/api/ff/cd")
def ff_api_cd():
    d = request.get_json(force=True)
    base = cwd()
    if d.get("up"):
        target = base.parent
    elif d.get("sub"):
        target = base / local_name(d["sub"])
    elif d.get("path"):
        target = Path(os.path.expandvars(str(d["path"]).strip().strip('"'))).expanduser()
    else:
        return jsonify(error="경로가 없습니다."), 400
    try:
        target = target.resolve()
    except OSError:
        return jsonify(error="경로가 올바르지 않습니다."), 400
    if not target.is_dir():
        return jsonify(error="폴더를 찾을 수 없습니다: " + str(target)), 400
    STATE["cwd"] = target
    save_conf()
    return jsonify(ok=True)


@ff_bp.post("/api/ff/upload")
def ff_api_upload():
    for f in request.files.getlist("files"):
        name = safe_name(f.filename)
        dst = cwd() / name
        i = 1
        while dst.exists():
            dst = cwd() / f"{Path(name).stem}_{i}{Path(name).suffix}"
            i += 1
        f.save(dst)
    return jsonify(ok=True)


@ff_bp.get("/ff/file/<path:name>")
def ff_file_get(name):
    p = in_work(name)
    if not p.is_file():
        abort(404)
    return send_file(p, as_attachment=request.args.get("dl") == "1", download_name=p.name)


@ff_bp.post("/api/ff/delete")
def ff_api_delete():
    p = in_work(local_name(request.get_json(force=True).get("name", "")))
    if p.is_file():
        p.unlink()
    return jsonify(ok=True)


INFO = {
    "codecs": "-codecs", "encoders": "-encoders", "decoders": "-decoders",
    "formats": "-formats", "muxers": "-muxers", "demuxers": "-demuxers",
    "filters": "-filters", "pix_fmts": "-pix_fmts", "sample_fmts": "-sample_fmts",
    "layouts": "-layouts", "protocols": "-protocols", "hwaccels": "-hwaccels",
    "bsfs": "-bsfs", "devices": "-devices",
}


@ff_bp.get("/api/ff/info/<kind>")
def ff_api_info(kind):
    if kind not in INFO:
        abort(404)
    return run_text([PROGRAMS["ffmpeg"], "-hide_banner", INFO[kind]])


@ff_bp.get("/api/ff/help")
def ff_api_help():
    topic = request.args.get("topic", "")
    if not re.fullmatch(r"long|full|(encoder|decoder|muxer|demuxer|filter|protocol|bsf)=[\w.\-]+", topic):
        return "형식: encoder=libx264 / filter=scale / muxer=mp4 / long / full"
    return run_text([PROGRAMS["ffmpeg"], "-hide_banner", "-h", topic])


@ff_bp.get("/api/ff/probe")
def ff_api_probe():
    f = request.args.get("file", "").strip()
    # 외부 링크(http/https/rtmp/rtsp)는 그대로, 그 외에는 작업 폴더 안의 파일만 허용
    target = f if EXT_URL_RE.match(f) else str(in_work(local_name(f)))
    return run_text(
        [PROGRAMS["ffprobe"], "-v", "error", "-print_format", "json", "-show_format", "-show_streams", target],
        timeout=60,
    )
