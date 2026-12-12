"""공통 모듈: 작업 폴더(cwd)·설정 상수·도구 탐색·공용 유틸·파일 탐색기 열기.
ff_routes / yt_routes 가 함께 사용한다."""

import json
import locale
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from flask import abort, jsonify, request

BASE = Path(__file__).resolve().parent
CONF = BASE / "ffweb_config.json"
YT_WORK = BASE / ".yt_work"
YT_WORK.mkdir(exist_ok=True)

ENV = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)

MEDIA_EXT = {
    ".mp4", ".mkv", ".webm", ".m4v", ".mov", ".avi", ".flv", ".ts",
    ".mp3", ".m4a", ".opus", ".aac", ".flac", ".wav", ".ogg",
}
BROWSERS = {"", "chrome", "edge", "firefox", "brave", "opera", "vivaldi", "chromium", "safari"}
PRESETS = {"ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower"}
MODES = {"auto", "native", "convert"}
KINDS = {"video", "audio"}
ABR = {"v0": "0", "320": "320K", "256": "256K", "192": "192K", "128": "128K"}
ABR_LABEL = {
    "v0": "VBR V0 · 약 245kbps",
    "320": "320kbps",
    "256": "256kbps",
    "192": "192kbps",
    "128": "128kbps",
}

PROG_TEMPLATE = (
    "download:[prog] %(progress.downloaded_bytes)s %(progress.total_bytes)s "
    "%(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s"
)
PROG_RE = re.compile(r"^\[prog\]\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)")
FF_KV_RE = re.compile(r"^[a-z_0-9]+=")
EXT_URL_RE = re.compile(r"^(https?|rtmps?|rtsp)://\S+$", re.I)
FF_TIME_RE = re.compile(r"^out_time_(?:us|ms)=(\d+)")


def load_start():
    cands = []
    if os.environ.get("FFWEB_DIR"):
        cands.append(os.environ["FFWEB_DIR"])
    try:
        cands.append(json.loads(CONF.read_text(encoding="utf-8")).get("cwd"))
    except Exception:
        pass
    cands.append(str(Path.home()))
    for c in cands:
        if c and Path(c).is_dir():
            return Path(c).resolve()
    return Path.cwd()


STATE = {"cwd": load_start()}


def cwd() -> Path:
    return STATE["cwd"]


def yt_out_dir() -> Path:
    d = cwd()
    d.mkdir(parents=True, exist_ok=True)
    return d


def save_conf():
    try:
        CONF.write_text(json.dumps({"cwd": str(cwd())}, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


PROGRAMS = {
    "ffmpeg": os.environ.get("FFMPEG", "ffmpeg"),
    "ffprobe": os.environ.get("FFPROBE", "ffprobe"),
}
YTDLP = None


class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


class Canceled(Exception):
    pass


class StepFailed(Exception):
    pass


# ───────────────────────── 공통 유틸 ─────────────────────────
def safe_name(name):
    name = Path(str(name).replace("\\", "/")).name
    name = re.sub(r'[<>:"|?*\x00-\x1f]', "_", name).strip(". ")
    if name.startswith("-"):
        name = "_" + name
    return name or "file"


def local_name(name):
    return Path(str(name).replace("\\", "/")).name


def in_work(name):
    base = cwd().resolve()
    p = (base / name).resolve()
    if p == base or base not in p.parents:
        abort(400)
    return p


def decode_line(b):
    if isinstance(b, str):
        return b
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return b.decode(locale.getpreferredencoding(False) or "utf-8", errors="replace")


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def fmt_speed(bps):
    if not bps:
        return ""
    for unit in ("B/s", "KB/s", "MB/s", "GB/s"):
        if bps < 1024 or unit == "GB/s":
            return f"{bps:.1f} {unit}"
        bps /= 1024


def fmt_eta(sec):
    if sec is None:
        return ""
    sec = int(sec)
    h, r = divmod(sec, 3600)
    m, s = divmod(r, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def parse_time(text, label):
    text = (text or "").strip()
    if not text:
        return None
    parts = text.split(":")
    if len(parts) > 3 or not all(re.fullmatch(r"\d+(\.\d+)?", p) for p in parts):
        raise ApiError(f"{label} 시간 형식이 올바르지 않습니다. (예: 90, 1:30, 01:02:03)")
    sec = 0.0
    for p in parts:
        sec = sec * 60 + float(p)
    return sec


def clock(sec):
    sec = int(sec)
    h, r = divmod(sec, 3600)
    m, s = divmod(r, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def unique_path(folder: Path, name: str) -> Path:
    p = folder / name
    stem, suf, i = p.stem, p.suffix, 1
    while p.exists():
        p = folder / f"{stem} ({i}){suf}"
        i += 1
    return p


def kill_tree(p):
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(p.pid), "/T", "/F"],
                capture_output=True,
                creationflags=NOWIN,
            )
        else:
            os.killpg(os.getpgid(p.pid), signal.SIGTERM)
    except Exception:
        pass


def win_path():
    cur = os.environ.get("PATH", "")
    if os.name != "nt":
        return cur
    try:
        import winreg
        parts = []
        for hive, sub in (
            (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
            (winreg.HKEY_CURRENT_USER, "Environment"),
        ):
            try:
                with winreg.OpenKey(hive, sub) as k:
                    v, _ = winreg.QueryValueEx(k, "Path")
                    parts.append(os.path.expandvars(v))
            except OSError:
                pass
        return os.pathsep.join(parts + [cur])
    except Exception:
        return cur


def resolve_tools():
    global YTDLP
    path = win_path()
    ENV["PATH"] = path
    YTDLP = shutil.which("yt-dlp", path=path)
    if not os.environ.get("FFMPEG"):
        found_ff = shutil.which("ffmpeg", path=path)
        if found_ff:
            PROGRAMS["ffmpeg"] = found_ff
    if not os.environ.get("FFPROBE"):
        found_fp = shutil.which("ffprobe", path=path)
        if not found_fp and PROGRAMS["ffmpeg"] != "ffmpeg":
            for ext in ("", ".exe"):
                cand = Path(PROGRAMS["ffmpeg"]).with_name("ffprobe" + ext)
                if cand.is_file():
                    found_fp = str(cand)
                    break
        if found_fp:
            PROGRAMS["ffprobe"] = found_fp


def _run_version(exe, args, parse):
    err = None
    for attempt in range(2):
        try:
            r = subprocess.run(
                [exe] + args,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=30,
                env=ENV,
                creationflags=NOWIN,
            )
            out = (r.stdout or r.stderr).strip()
            if not out:
                raise RuntimeError(f"출력 없음 (종료 코드 {r.returncode})")
            line = out.splitlines()[0]
            return (parse(line) if parse else line), None
        except subprocess.TimeoutExpired:
            err = "30초 안에 응답 없음 — 백신 실시간 검사로 첫 실행이 지연됐을 수 있습니다"
        except PermissionError as e:
            err = f"실행 권한 거부: {e}"
        except OSError as e:
            err = f"실행 오류: {e}"
        except Exception as e:
            err = str(e)
        if attempt == 0:
            time.sleep(1)
    return None, err


def tool_status():
    def second(l):
        parts = l.split()
        return parts[2] if len(parts) > 2 else l

    ff_exe = shutil.which(PROGRAMS["ffmpeg"], path=ENV.get("PATH")) or (
        PROGRAMS["ffmpeg"] if Path(PROGRAMS["ffmpeg"]).is_file() else None
    )
    fp_exe = shutil.which(PROGRAMS["ffprobe"], path=ENV.get("PATH")) or (
        PROGRAMS["ffprobe"] if Path(PROGRAMS["ffprobe"]).is_file() else None
    )
    specs = (
        ("yt-dlp", YTDLP, ["--version"], None),
        ("ffmpeg", ff_exe, ["-version"], second),
        ("ffprobe", fp_exe, ["-version"], second),
    )

    def check(spec):
        name, exe, args, parse = spec
        if not exe:
            return name, {"path": None, "version": None, "error": "PATH 에서 찾을 수 없음"}
        ver, err = _run_version(exe, args, parse)
        return name, {"path": exe, "version": ver, "error": err}

    with ThreadPoolExecutor(3) as ex:
        return {"tools": dict(ex.map(check, specs))}


LOOPBACK = ("127.0.0.1", "::1", "::ffff:127.0.0.1")


def _win_reveal_file(target: Path):
    """Windows 탐색기에서 지정한 파일을 선택한 상태로 부모 폴더를 연다."""
    import ctypes
    from ctypes import wintypes

    path_str = str(target)
    try:
        shell32 = ctypes.windll.shell32
        ole32 = ctypes.windll.ole32

        ole32.CoInitializeEx.argtypes = [ctypes.c_void_p, wintypes.DWORD]
        ole32.CoInitializeEx.restype = ctypes.HRESULT
        ole32.CoUninitialize.argtypes = []
        ole32.CoUninitialize.restype = None

        shell32.ILCreateFromPathW.argtypes = [wintypes.LPCWSTR]
        shell32.ILCreateFromPathW.restype = ctypes.c_void_p
        shell32.SHOpenFolderAndSelectItems.argtypes = [
            ctypes.c_void_p, wintypes.UINT, ctypes.c_void_p, wintypes.DWORD,
        ]
        shell32.SHOpenFolderAndSelectItems.restype = ctypes.HRESULT
        shell32.ILFree.argtypes = [ctypes.c_void_p]
        shell32.ILFree.restype = None

        coinit_hr = ole32.CoInitializeEx(None, 0x2)  # COINIT_APARTMENTTHREADED
        need_uninit = coinit_hr in (0, 1)  # S_OK or S_FALSE
        try:
            pidl = shell32.ILCreateFromPathW(path_str)
            if not pidl:
                raise OSError(f"ILCreateFromPathW failed: {path_str}")
            try:
                hr = shell32.SHOpenFolderAndSelectItems(pidl, 0, None, 0)
                if hr != 0:
                    raise OSError(f"SHOpenFolderAndSelectItems failed: 0x{hr & 0xFFFFFFFF:08x}")
            finally:
                shell32.ILFree(pidl)
        finally:
            if need_uninit:
                ole32.CoUninitialize()
        return
    except Exception:
        # list2cmdline으로 "/select,..." 전체가 따옴표로 묶이면 explorer가 /select를 무시하고 문서 폴더를 연다.
        safe = path_str.replace('"', "")
        subprocess.Popen(f'explorer /select,"{safe}"')


def reveal_path(target):
    """서버 PC의 파일 탐색기에서 폴더를 연다 (파일이면 그 파일을 선택한 상태로)."""
    target = Path(target).resolve()
    folder = target if target.is_dir() else target.parent
    if not folder.is_dir():
        raise ApiError("폴더가 존재하지 않습니다.", 404)
    select = target.is_file()
    if os.name == "nt":
        if select:
            _win_reveal_file(target)
        else:
            os.startfile(str(folder))  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(target)] if select else ["open", str(folder)])
    else:
        opener = shutil.which("xdg-open")
        if not opener:
            raise ApiError("이 서버 환경에서는 폴더를 열 수 없습니다. (xdg-open 없음)", 501)
        subprocess.Popen([opener, str(folder)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def open_folder_response(target):
    """폴더 열기 API 공통 처리. 서버 PC(루프백)에서 온 요청만 허용한다."""
    try:
        if request.remote_addr not in LOOPBACK:
            raise ApiError("서버 PC에서만 폴더를 열 수 있습니다.", 403)
        reveal_path(target)
        return jsonify(ok=True)
    except ApiError as e:
        return jsonify(error=str(e)), e.code
    except Exception as exc:  # noqa: BLE001
        return jsonify(error=f"폴더 열기 실패: {exc}"), 500
