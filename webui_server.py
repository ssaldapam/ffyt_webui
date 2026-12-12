"""FFmpeg · yt-dlp WebUI 서버 진입점.
Flask 앱을 만들고 Blueprint(ff_routes, gif_routes, yt_routes)를 등록한 뒤 실행한다."""

import platform
import sys

from flask import Flask, jsonify, render_template
from jinja2 import TemplateNotFound
from werkzeug.serving import WSGIRequestHandler

import common
from common import BASE, PROGRAMS, cwd, resolve_tools, tool_status
from ff_routes import ff_bp
from gif_routes import gif_bp, init_gif_storage
from yt_routes import yt_bp, restore_yt_jobs

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 ** 3
app.config["TEMPLATES_AUTO_RELOAD"] = True

_orig_log_request = WSGIRequestHandler.log_request


def _quiet_log_request(self, code="-", size="-"):
    """작업 목록 폴링 요청은 콘솔 로그에서 제외한다."""
    p = getattr(self, "path", "")
    if p.startswith("/api/ff/jobs") or p.startswith("/api/yt/jobs"):
        return
    _orig_log_request(self, code, size)


WSGIRequestHandler.log_request = _quiet_log_request

app.register_blueprint(ff_bp)
app.register_blueprint(gif_bp)
app.register_blueprint(yt_bp)


def asset_version():
    """static 파일 수정 시각 → 캐시 갱신용 버전 값 (파일을 고치면 브라우저가 새로 받는다)."""
    files = (BASE / "static").glob("*")
    return int(max((f.stat().st_mtime for f in files if f.is_file()), default=0))


# 각 파일에 반드시 들어 있어야 하는 표지 문자열 (파일이 잘렸거나 예전 버전이 섞였는지 확인용)
REQUIRED_FILES = {
    "templates/index.html": ["ff_output_location", "yt_save_pick", "g_msapply", "g_resbox", "url_for('static'"],
    "static/style.css": [".split-side", ".gif-meta"],
    "static/ff.js": ["applyOutputDir", "MediaPreview", "showGifResult", "ff:open"],
    "static/yt.js": ["ytSelectedOutputDir", "MediaPreview", "ytPreview"],
}


def check_install():
    """필요한 파일의 존재/내용을 검사해 [(파일, 상태, 비고)] 를 돌려준다."""
    rows = []
    for rel, marks in REQUIRED_FILES.items():
        f = BASE / rel
        if not f.is_file():
            rows.append((rel, "없음", f"여기에 있어야 합니다: {f}"))
            continue
        text = f.read_text(encoding="utf-8", errors="replace")
        miss = [m for m in marks if m not in text]
        rows.append((rel, "문제" if miss else "정상", f"{len(text.splitlines())}줄" + (f" · 빠진 내용: {', '.join(miss)} → 예전 버전이거나 일부가 잘린 파일입니다" if miss else "")))
    return rows


@app.get("/api/diag")
def api_diag():
    """설치/환경 진단: 브라우저에서 http://127.0.0.1:5000/api/diag 로 확인한다."""
    files = [{"file": r, "status": st, "note": note} for r, st, note in check_install()]
    return jsonify(
        python=sys.version.split()[0], platform=platform.platform(), base=str(BASE), cwd=str(cwd()),
        ffmpeg=PROGRAMS.get("ffmpeg"), ffprobe=PROGRAMS.get("ffprobe"), ytdlp=common.YTDLP,
        blueprints=sorted(app.blueprints), routes=len(list(app.url_map.iter_rules())),
        files=files, all_ok=all(x["status"] == "정상" for x in files),
    )


@app.get("/")
def index():
    try:
        return render_template("index.html", asset_v=asset_version())
    except TemplateNotFound:
        return "templates/index.html 파일이 없습니다.", 404


if __name__ == "__main__":
    resolve_tools()
    init_gif_storage()
    restore_yt_jobs()
    print("시작 폴더:", cwd())
    tools = tool_status()["tools"]
    missing_tools = [name for name, status in tools.items() if not status["version"]]
    if missing_tools:
        print("\n⚠ 외부 도구 설치 점검: 다음 도구를 설치하고 Windows Path에 등록하세요.")
        install_help = {
            "ffmpeg": "FFmpeg Windows 빌드: https://ffmpeg.org/download.html (ffmpeg.exe가 있는 bin 폴더를 Path에 추가)",
            "ffprobe": "FFprobe는 FFmpeg 빌드에 포함됩니다. ffprobe.exe가 있는 같은 bin 폴더를 Path에 추가하세요.",
            "yt-dlp": "yt-dlp Windows 실행 파일: https://github.com/yt-dlp/yt-dlp/releases/latest (yt-dlp.exe 폴더를 Path에 추가)",
        }
        for name in missing_tools:
            print(f"   - {name}: {tools[name]['error'] or '실행 확인 실패'}")
            print(f"     설치 안내: {install_help[name]}")
        print("   Path를 수정한 뒤 터미널을 닫고 다시 실행하세요. 자세한 절차는 README.MD의 '설치 및 실행 (Windows)'을 참고하세요.\n")
    else:
        print("외부 도구 설치 점검: FFmpeg, FFprobe, yt-dlp 확인 완료")
    bad = [r for r in check_install() if r[1] != "정상"]
    if bad:
        print("\n⚠ 설치 점검: 아래 파일에 문제가 있습니다. 화면/기능이 정상 동작하지 않을 수 있습니다.")
        for rel, st, note in bad:
            print(f"   - {rel}: {st} ({note})")
        print()
    else:
        print("설치 점검: 모든 파일 정상 (상세: http://127.0.0.1:5000/api/diag)")
    app.run(host="127.0.0.1", port=5000, threaded=True, debug=True)
