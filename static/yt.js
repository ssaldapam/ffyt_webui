/* yt-dlp 정보 조회 · 다운로드 · 파일 목록 · FFmpeg 편집 연결
   (ff.js 의 window.MediaPreview 를 사용한다) */
/* ═══════════════ yt-dlp 스크립트 ═══════════════ */
(() => {
  const root = document.getElementById("view_yt");
  const $ = s => root.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || r.statusText);
    return d;
  }
  const fmtDur = s => {
    if (!s) return ""; s = Math.round(s);
    const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`;
  };
  const fmtSize = b => { for (const u of ["B", "KB", "MB", "GB"]) { if (b < 1024 || u === "GB") return (u === "B" ? b : b.toFixed(1)) + " " + u; b /= 1024; } };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const currentKind = () => root.querySelector("input[name=kind]:checked").value;
  const HINTS = {
    video: { auto: "H.264 + AAC 원본을 먼저 찾고, 없으면 FFmpeg 로 변환합니다.", native: "H.264 + AAC 원본이 있을 때만 받습니다.", convert: "원본을 받은 뒤 FFmpeg 로 H.264 + AAC mp4 로 변환합니다." },
    audio: { auto: "yt-dlp 내장 MP3 추출을 먼저 쓰고, 실패하면 FFmpeg 로 변환합니다.", native: "yt-dlp 내장 MP3 추출만 사용합니다.", convert: "오디오 원본을 받은 뒤 FFmpeg 로 MP3 변환합니다." }
  };
  let lastInfo = null;
  function renderPreview() {
    const d = lastInfo, el = $("#preview");
    if (!d) { el.hidden = true; return; }
    el.hidden = false;
    el.className = "preview";
    if (d.playlist_mode) {
      const entries = (d.entries || []).map((entry, i) =>
        `<li><span>${i + 1}. ${esc(entry.title)}</span><small>${esc(entry.duration_label || "")}</small></li>`
      ).join("");
      el.innerHTML = `<div><div class="t">${esc(d.playlist_title || "재생목록")}</div>` +
        `<div class="m">총 ${Number(d.playlist_count || 0).toLocaleString()}개 영상</div>` +
        `<ol class="yt-playlist-preview">${entries}</ol>` +
        `${d.entries_truncated ? `<p class="m">미리보기는 처음 100개까지만 표시합니다. 다운로드는 전체 항목을 처리합니다.</p>` : ""}</div>`;
      return;
    }
    const audio = currentKind() === "audio";
    const badge = audio
      ? (d.best_abr ? `<span class="badge ok">원본 오디오 최고 약 ${d.best_abr} kbps</span>` : `<span class="badge warn">비트레이트 정보 없음</span>`)
      : (d.native_ok ? `<span class="badge ok">원본 H.264 + AAC 있음${d.native_heights.length ? " · 최대 " + d.native_heights[0] + "p" : ""}</span>` : `<span class="badge warn">원본 H.264 + AAC 없음 · 변환 필요</span>`);
    el.innerHTML = (d.thumbnail ? `<img src="${esc(d.thumbnail)}" alt="" referrerpolicy="no-referrer">` : "") +
      `<div><div class="t">${esc(d.title)}</div><div class="m">${esc(d.uploader || "")} ${d.duration ? "· " + fmtDur(d.duration) : ""}</div>${badge}</div>`;
  }
  function applyKind() {
    const k = currentKind();
    document.body.dataset.kind = k;
    $("#btnGo").textContent = k === "audio" ? "MP3로 다운로드" : "다운로드";
    $("#modeHint").textContent = HINTS[k][$("#mode").value];
    renderPreview();
  }
  $("#mode").addEventListener("change", applyKind);
  root.querySelectorAll("input[name=kind]").forEach(r => r.addEventListener("change", applyKind));
  $("#crf").addEventListener("input", e => $("#crfOut").textContent = e.target.value);

  function formMsg(text, ok) { const el = $("#formMsg"); el.textContent = text || ""; el.className = ok ? "ok" : ""; }
  function settings() {
    return {
      url: $("#url").value.trim(), playlist: $("#playlist").checked,
      concurrency: Number($("#playlistConcurrency").value || 2),
      playlistDelay: Number($("#playlistDelay").value || 0),
      height: $("#height").value, mode: $("#mode").value,
      crf: $("#crf").value, preset: $("#preset").value, browser: $("#browser").value,
      start: $("#start").value.trim(), end: $("#end").value.trim(), exact: $("#exact").checked,
      kind: currentKind(), abr: $("#abr").value, embed: $("#embed").checked
    };
  }

  $("#btnInfo").addEventListener("click", async () => {
    const s = settings(); formMsg("");
    if (!s.url) return formMsg("영상 주소를 입력하세요.");
    const btn = $("#btnInfo"); btn.disabled = true; btn.textContent = "확인 중…";
    try {
      lastInfo = await api("/api/yt/info", { url: s.url, browser: s.browser, playlist: s.playlist });
      if (lastInfo.duration) $("#end").placeholder = `끝 (전체 ${fmtDur(lastInfo.duration)})`;
      renderPreview();
    } catch (e) { $("#preview").hidden = true; lastInfo = null; formMsg(e.message); }
    finally { btn.disabled = false; btn.textContent = "정보 확인"; }
  });
  $("#url").addEventListener("keydown", e => { if (e.key === "Enter") $("#btnGo").click(); });
  $("#url").addEventListener("input", () => { lastInfo = null; renderPreview(); });
  $("#playlist").addEventListener("change", () => {
    lastInfo = null; renderPreview();
    $("#playlistConcurrencyWrap").hidden = !$("#playlist").checked;
  });
  $("#playlistConcurrencyWrap").hidden = !$("#playlist").checked;
    let ytSelectedOutputDir = "";
  $("#yt_save_pick").addEventListener("click", async () => {
    const btn = $("#yt_save_pick");
    btn.disabled = true;
    try {
      const d = await api("/api/ff/pick-output-dir", {});
      if (d.cancelled) return;
      ytSelectedOutputDir = d.path || "";
      $("#yt_save_label").textContent = ytSelectedOutputDir
        ? "선택됨: " + ytSelectedOutputDir
        : "선택 안 됨 · 기본 작업 폴더에 직접 저장됩니다.";
      refreshFiles();
    } catch (e) {
      formMsg("출력 폴더를 선택하지 못했습니다: " + e.message);
    } finally {
      btn.disabled = false;
    }
  });
  $("#yt_save_clear").addEventListener("click", () => {
    ytSelectedOutputDir = "";
    $("#yt_save_label").textContent = "선택 안 됨 · 기본 작업 폴더에 직접 저장됩니다.";
    refreshFiles();
  });
  $("#btnGo").addEventListener("click", async () => {
    const s = settings(); formMsg("");
    if (!s.url) return formMsg("영상 주소를 입력하세요.");
    const btn = $("#btnGo"); btn.disabled = true;
    try {
      const result = await api("/api/yt/download", {...s, output_dir: ytSelectedOutputDir, title: lastInfo?.title || ""});
      formMsg(result.playlist
        ? `재생목록 ${Number(result.count || 0).toLocaleString()}개 영상 등록 · 최대 ${result.concurrency}개 동시 다운로드를 시작했습니다.`
        : "작업을 시작했습니다.", true);
      poll();
    } catch (e) { formMsg(e.message); }
    finally { btn.disabled = false; }
  });

  $("#yt_cleanup").addEventListener("click", async () => {
    const warning = [
      "완료된 작업의 임시파일과 SQLite 작업 기록을 정리합니다.",
      "삭제된 임시 데이터는 복구할 수 없으며 해당 데이터로는 이어받을 수 없습니다.",
      "실패·취소·진행 중 작업의 이어받기 데이터와 기록은 보존됩니다.",
      "계속하시겠습니까?"
    ].join("\n\n");
    if (!window.confirm(warning)) return;
    const btn = $("#yt_cleanup");
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = "정리 중…";
    try {
      const result = await api("/api/yt/cleanup", {});
      const detail = `완료 작업 기록 ${Number(result.removed_records || 0)}개 및 임시 폴더 ${Number(result.removed_dirs || 0)}개를 정리했습니다.\n이어받기 대상 ${Number(result.preserved_jobs || 0)}개는 보존했습니다.`;
      alert(result.errors?.length ? `${detail}\n\n일부 항목을 정리하지 못했습니다:\n${result.errors.join("\n")}` : detail);
      await refreshJobs();
    } catch (e) {
      alert("임시파일 정리에 실패했습니다: " + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  });

  const STEP_LABEL = { idle: "대기", active: "진행 중", done: "완료", failed: "불가", skipped: "건너뜀" };
  const openLogs = new Set(), editOpen = new Set();
  let polling = false;

  const node = (name, state) => `<div class="node ${state}">${name}<small>${STEP_LABEL[state]}</small></div>`;
  function jobHtml(j) {
    const running = j.status === "queued" || j.status === "running";
    const L = j.kind === "audio" ? ["yt-dlp 내장 MP3 추출", "FFmpeg 로 MP3 변환"] : ["원본 H.264 + AAC 받기", "FFmpeg 변환 후 받기"];
    const msg = j.status === "error" ? `<p class="msg err">${esc(j.message || "실패했습니다.")}</p>`
              : j.status === "canceled" ? `<p class="msg">취소되었습니다.</p>`
              : j.status === "done" ? `<p class="msg ok">${esc(j.note)}</p>` : "";
    return `<article class="yt-job" data-id="${j.id}">
      <div class="title">${esc(j.title || j.url)}${j.section ? `<span class="sec">${esc(j.section)}</span>` : ""}</div>
      <div class="pipe">${node(L[0], j.steps.native)}<div class="link"></div>${node(L[1], j.steps.convert)}</div>
      <div class="phase">${esc(j.phase)}</div>
      <div class="bar"><i style="width:${j.percent}%"></i></div>
      <div class="stats"><span>${j.percent.toFixed(1)}%</span><span>${esc(j.speed)}${j.eta ? " · 남은 시간 " + esc(j.eta) : ""}</span></div>
      ${msg}
      <div class="actions">
        ${running ? `<button type="button" class="small" data-act="cancel">취소</button>` : ""}
        ${["error", "canceled"].includes(j.status) ? `<button type="button" class="small" data-act="retry">이어받기</button>` : ""}
        ${j.file ? `<a class="btn" href="/yt/file/${encodeURIComponent(j.file)}${j.out_dir ? `?dir=${encodeURIComponent(j.out_dir)}` : ""}" download>파일 받기</a>` : ""}
        ${j.file ? `<button type="button" class="small" data-act="pv" data-file="${esc(j.file)}" data-dir="${esc(j.out_dir || "")}">▶ 미리보기</button><button type="button" class="small" data-act="open">📂 폴더 열기</button>` : ""}
        ${j.file ? `<button type="button" class="small" data-act="edit">${editOpen.has(j.id) ? "FFmpeg로 편집 ▴" : "FFmpeg로 편집 ▾"}</button>` : ""}
        <button type="button" class="small" data-act="log">${openLogs.has(j.id) ? "로그 닫기" : "로그 보기"}</button>
      </div>
      ${j.file && editOpen.has(j.id) ? `<div class="editmenu" data-file="${esc(j.file)}" data-dir="${esc(j.out_dir || "")}"><span>이 파일을 열 곳:</span>
        <button type="button" class="small" data-act="goto" data-tab="trim">✂ 영상 자르기</button>
        ${j.kind === "audio" ? "" : `<button type="button" class="small" data-act="goto" data-tab="gif">🎞 GIF 스튜디오</button>`}
        <button type="button" class="small" data-act="goto" data-tab="raw">⌨ 직접 입력</button>
        <button type="button" class="small" data-act="goto" data-tab="build">🛠 명령어 빌더</button>
        <button type="button" class="small" data-act="goto" data-tab="probe">ℹ 미디어 정보</button></div>` : ""}
      ${openLogs.has(j.id) ? `<pre class="log">${esc(j.logs.join("\n"))}</pre>` : ""}
    </article>`;
  }
  function batchHtml(batchJobs) {
    const first = batchJobs[0];
    const total = Number(first.batch_total || batchJobs.length);
    const done = batchJobs.filter(j => j.status === "done").length;
    const failed = batchJobs.filter(j => j.status === "error").length;
    const canceled = batchJobs.filter(j => j.status === "canceled").length;
    const active = batchJobs.filter(j => j.status === "running").length;
    const queued = batchJobs.filter(j => j.status === "queued").length;
    const terminal = done + failed + canceled;
    const partial = batchJobs.filter(j => j.status === "running")
      .reduce((sum, j) => sum + Math.max(0, Math.min(100, Number(j.percent) || 0)) / 100, 0);
    // 영상 개수를 동일한 비중으로 계산하는 전체 처리 진행률
    const percent = total ? Math.min(100, (terminal + partial) / total * 100) : 0;
    return `<section class="yt-batch">
      <div class="batch-title">${esc(first.batch_title || "재생목록")}</div>
      <div class="batch-meta"><span>전체 ${total.toLocaleString()}개 영상 · 완료 ${done}개 · 실패 ${failed}개${canceled ? ` · 취소 ${canceled}개` : ""}</span><span>${active}개 진행 중 · ${queued}개 대기</span></div>
      <div class="bar"><i style="width:${percent.toFixed(1)}%"></i></div>
      <div class="batch-meta"><span>영상 개수 기준 전체 진행률</span><span class="batch-percent">${percent.toFixed(1)}%</span></div>
    </section>`;
  }
  async function refreshJobs() {
    const { jobs } = await api("/api/yt/jobs");
    const box = $("#yt_jobs");
    if (!jobs.length) {
      box.innerHTML = `<p class="sub">주소를 입력하고 다운로드를 누르면 여기에 표시됩니다.</p>`;
      return false;
    }
    const batches = new Map();
    for (const job of jobs) {
      if (job.batch_id) {
        if (!batches.has(job.batch_id)) batches.set(job.batch_id, []);
        batches.get(job.batch_id).push(job);
      }
    }
    const rendered = new Set();
    const html = [];
    for (const job of jobs) {
      if (job.batch_id) {
        if (!rendered.has(job.batch_id)) {
          rendered.add(job.batch_id);
          const group = batches.get(job.batch_id);
          html.push(batchHtml(group));
          html.push(group.map(jobHtml).join(""));
        }
      } else html.push(jobHtml(job));
    }
    box.innerHTML = html.join("");
    return jobs.some(j => j.status === "queued" || j.status === "running");
  }
  $("#yt_jobs").addEventListener("click", async e => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const id = b.closest(".yt-job").dataset.id;
    if (b.dataset.act === "log") { openLogs.has(id) ? openLogs.delete(id) : openLogs.add(id); refreshJobs(); }
    if (b.dataset.act === "open") { MediaPreview.reveal(`/api/yt/jobs/${id}/open-folder`); return; }
    if (b.dataset.act === "pv") { ytPreview(b.dataset.file, b.dataset.dir, `/api/yt/jobs/${id}/open-folder`); return; }
    if (b.dataset.act === "edit") { editOpen.has(id) ? editOpen.delete(id) : editOpen.add(id); refreshJobs(); }
    if (b.dataset.act === "goto") {
      const m = b.closest(".editmenu");
      window.dispatchEvent(new CustomEvent("ff:open", { detail: { file: m.dataset.file, dir: m.dataset.dir, tab: b.dataset.tab } }));
    }
    if (b.dataset.act === "cancel") { b.disabled = true; await api(`/api/yt/jobs/${id}/cancel`, {}); refreshJobs(); }
    if (b.dataset.act === "retry") { b.disabled = true; try { await api(`/api/yt/jobs/${id}/retry`, {}); } finally { refreshJobs(); } }
  });

  function ytPreview(file, dir, revealUrl) {
    const enc = encodeURIComponent(file), d = dir ? `&dir=${encodeURIComponent(dir)}` : "";
    MediaPreview.open("view_yt", {
      name: file, src: `/yt/file/${enc}?inline=1${d}`, dl: `/yt/file/${enc}${dir ? `?dir=${encodeURIComponent(dir)}` : ""}`,
      reveal: () => revealUrl ? MediaPreview.reveal(revealUrl) : MediaPreview.reveal("/api/yt/open-folder", { dir: ytSelectedOutputDir || "" }),
    });
  }
  $("#yt_files").addEventListener("click", e => { const b = e.target.closest("[data-ytpv]"); if (b) ytPreview(b.dataset.ytpv, ytSelectedOutputDir || "", null); });
  $("#ytOpenDir").addEventListener("click", () => MediaPreview.reveal("/api/yt/open-folder", { dir: ytSelectedOutputDir || "" }));
  async function refreshFiles() {
    const dir = ytSelectedOutputDir || "";
    const qs = dir ? `?dir=${encodeURIComponent(dir)}` : "";
    const { files, path } = await api(`/api/yt/files${qs}`);
    $("#ytOutPath").textContent = path ? `저장 폴더: ${path}` : "";
    $("#yt_files").innerHTML = files.length
      ? files.map(f => `<li><a href="/yt/file/${encodeURIComponent(f.name)}${qs}" download>${esc(f.name)}</a><span>${fmtSize(f.size)} <button type="button" class="small" data-ytpv="${esc(f.name)}">▶ 미리보기</button></span></li>`).join("")
      : `<li><span>저장된 파일이 없습니다.</span></li>`;
  }
  $("#btnYtRefresh").addEventListener("click", refreshFiles);

  async function poll() {
    if (polling) return; polling = true;
    try {
      let active = true;
      while (active) {
        active = await refreshJobs();
        await sleep(800);
      }
      await refreshJobs();
      await refreshFiles();
      window.dispatchEvent(new Event("ff:refresh"));
    } catch {}
    finally { polling = false; }
  }
  window.addEventListener("yt:refresh", () => { refreshJobs(); refreshFiles(); });
  applyKind();
  refreshJobs().then(a => { if (a) poll(); }).catch(() => {});
  refreshFiles().catch(() => {});
})();
