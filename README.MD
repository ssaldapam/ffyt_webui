# FFmpeg · yt-dlp 통합 WebUI

```
프로젝트_폴더/
├── webui_server.py        # Flask 앱 생성, Blueprint 등록, 서버 실행
├── common.py              # 공통 상수, 작업 폴더(cwd), 도구 탐색, 공용 유틸
├── ff_routes.py           # FFmpeg 작업·파일·폴더열기 라우트
├── gif_routes.py          # GIF 스튜디오(분할·프레임별 ms·스킵·배속 인코딩) 라우트
├── yt_routes.py           # yt-dlp 정보조회·다운로드·파일·폴더열기 라우트
├── templates/
│   └── index.html         # HTML 마크업
└── static/
    ├── style.css          # 전체 스타일
    ├── ff.js              # 상단바·뷰전환·미리보기·FFmpeg·GIF 스크립트
    └── yt.js              # yt-dlp 스크립트
```

## 설치 및 실행 (Windows)

아래 프로그램이 설치되어 있지 않거나 명령을 찾을 수 없으면 먼저 설치하고 Windows `Path`에 등록하세요.

| 프로그램 | 설치 방법 |
|---|---|
| Python 3 | [Python 공식 Windows 다운로드](https://www.python.org/downloads/windows/)에서 설치합니다. 설치 첫 화면에서 `Add python.exe to PATH`를 선택하세요. |
| FFmpeg 및 FFprobe | [FFmpeg 다운로드 페이지](https://ffmpeg.org/download.html)의 Windows 빌드 링크에서 빌드를 받고 압축을 풉니다. `ffmpeg.exe`와 `ffprobe.exe`가 들어 있는 `bin` 폴더를 Path에 추가합니다. |
| yt-dlp | [공식 yt-dlp 릴리스](https://github.com/yt-dlp/yt-dlp/releases/latest)에서 `yt-dlp.exe`를 내려받아 별도 폴더(예: `C:\tools\yt-dlp`)에 둔 뒤 그 폴더를 Path에 추가합니다. |

Flask는 Python 패키지로 설치합니다. PowerShell 또는 명령 프롬프트에서 실행하세요.

```powershell
py -m pip install Flask
```

### Windows Path 등록 방법

1. `C:\tools\ffmpeg\bin`에 `ffmpeg.exe`와 `ffprobe.exe`를 두고, `C:\tools\yt-dlp`에 `yt-dlp.exe`를 둡니다. 실제로 파일이 들어 있는 폴더 경로를 사용하세요.
2. 시작 메뉴에서 **환경 변수 편집**을 검색해 **시스템 환경 변수 편집**을 열고, **환경 변수**를 누릅니다.
3. 사용자 변수의 `Path`를 선택하고 **편집** → **새로 만들기**를 누른 뒤 다음 폴더를 각각 추가합니다.
   - `C:\tools\ffmpeg\bin`
   - `C:\tools\yt-dlp`
4. Python 설치 때 `Add python.exe to PATH`를 선택하지 않았다면 Python 설치 폴더와 그 안의 `Scripts` 폴더도 Path에 추가합니다. 경로를 모르면 Python 설치 프로그램을 다시 실행해 수정(Modify)에서 Path 옵션을 켤 수 있습니다.
5. 모든 창에서 확인을 눌러 저장한 뒤, 열려 있는 PowerShell/명령 프롬프트를 닫고 새로 엽니다.

새 터미널에서 설치 여부를 확인합니다.

```powershell
python --version
ffmpeg -version
ffprobe -version
yt-dlp --version
```

모든 명령이 버전 정보를 출력하면 실행할 수 있습니다. `python` 대신 `py`만 인식되는 환경이라면 아래처럼 서버를 시작하세요.

```powershell
py webui_server.py        # http://127.0.0.1:5000
```

기본 실행 명령은 다음과 같습니다.

```powershell
python webui_server.py    # http://127.0.0.1:5000
```

환경 변수: `FFWEB_DIR`(시작 작업 폴더), `FFWEB_GIF_TMP`(GIF 임시 프레임 폴더), `FFMPEG` / `FFPROBE`(실행 파일 경로)

## 어디를 고치나
| 하고 싶은 일 | 파일 |
|---|---|
| FFmpeg 작업 실행·작업 내역·결과 파일 API | `ff_routes.py` |
| GIF 스튜디오 서버 로직 (분할·프레임별 ms·인코딩·임시 프레임 정리) | `gif_routes.py` |
| yt-dlp 다운로드·변환·재시도 로직 | `yt_routes.py` |
| 작업 폴더, 도구(ffmpeg/yt-dlp) 탐색, 공용 함수·상수 | `common.py` |
| 화면 구성(마크업) | `templates/index.html` |
| 색상·레이아웃 | `static/style.css` |
| FFmpeg 탭·GIF 스튜디오·미리보기 동작 | `static/ff.js` |
| yt-dlp 화면 동작 | `static/yt.js` |

## 구조 규칙 (유지보수 시 지킬 것)
- **의존 방향**:
  ```text
  webui_server.py
  ├── ff_routes.py
  │   └── common.py
  ├── gif_routes.py
  │   ├── ff_routes.py  (FF_JOBS · FF_ORDER · FF_SLOTS · launch_ff 사용)
  │   └── common.py
  └── yt_routes.py
      └── common.py
  ```
  `ff_routes.py`에서 `gif_routes.py`를 가져오거나 `ff_routes.py`와 `yt_routes.py`가 서로 가져오지 않는다. 둘 이상이 함께 쓰는 코드는 `common.py`에 둔다 (예: 폴더 열기 `open_folder_response`).
- **새 API 추가**: `ff_routes.py` 는 `@ff_bp.get/post(...)`, `gif_routes.py` 는 `@gif_bp.get/post(...)`, `yt_routes.py` 는 `@yt_bp.get/post(...)` 를 쓴다. 새 Blueprint 를 만들면 `webui_server.py` 에서 `app.register_blueprint(...)` 를 잊지 말 것.
- **`YTDLP` 는 `common.YTDLP` 로만 접근**한다. `resolve_tools()` 가 서버 시작 시 값을 다시 대입하므로 `from common import YTDLP` 하면 항상 `None` 을 보게 된다.
- **JS 로드 순서**: `ff.js` → `yt.js`. `ff.js` 가 `window.MediaPreview` (인라인 미리보기·폴더 열기)를 제공하고 `yt.js` 가 사용한다. 두 화면은 `ff:refresh` / `yt:refresh` / `ff:open` 이벤트로 통신한다.
- **정적 파일 캐시**: 템플릿이 `?v=<static 수정시각>` 을 붙이므로 `style.css`/`ff.js`/`yt.js` 를 고치면 새로고침만으로 반영된다.

## yt-dlp 재생목록 병렬 처리
- 재생목록 모드에서 영상별 작업은 독립적으로 유지하고 `ThreadPoolExecutor` 로 제한된 개수만 동시에 실행한다.
- 동시 실행 개수는 UI에서 1~5개로 설정하며 기본값은 2개다.
- 한 묶음의 모든 영상이 완료된 뒤 다음 묶음을 시작하며, 묶음 사이 대기 시간은 0~3600초로 설정할 수 있고 기본값은 10초다.
- 앞 묶음의 영상이 모두 끝나기 전에는 빈 다운로드 슬롯에 다음 영상을 투입하지 않는다.
- 재생목록 상단 진행률은 영상 개수 기준(완료·실패·취소 항목은 처리 완료로 계산)으로 집계한다. 파일 크기/바이트 기준 진행률은 아니다.


### yt-dlp 작업 복구 및 병렬 다운로드

- 재생목록 동시 다운로드 기본값은 2개이며 1~5개로 조절할 수 있습니다.
- 작업 상태와 설정은 `.yt_work/yt_jobs.sqlite3`에 저장됩니다.
- 서버가 비정상 종료된 뒤 다시 시작하면 진행 중이던 작업을 대기열로 복원하고, yt-dlp의 이어받기 기능으로 기존 `.part` 파일을 사용합니다.
- 오류 또는 취소된 작업은 임시 작업 폴더를 보존하며, WebUI의 `이어받기`로 다시 실행할 수 있습니다.
- 완료된 작업의 임시 폴더는 정리합니다.
- 이어받기는 원본 URL과 기존 저장 경로가 유지되어야 하며, 로그인 쿠키가 만료된 경우에는 브라우저 세션을 갱신해야 합니다.


### 임시파일 정리

- 다운로드 작업의 `임시파일 정리` 버튼은 완료된 작업의 임시 폴더와 SQLite 작업 기록만 정리합니다.
- SQLite는 완료 레코드 삭제 후 WAL 체크포인트 및 `VACUUM`으로 내부 미사용 공간을 회수합니다. 데이터베이스 파일 자체는 삭제하지 않습니다.
- 실패·취소·진행 중 작업의 기록과 임시 폴더는 이어받기를 위해 보존합니다.
- 정리 전 확인 팝업을 표시하며, 삭제된 완료 작업의 임시 데이터는 복구하거나 이어받을 수 없습니다.
