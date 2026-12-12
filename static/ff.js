/* 상단바 · 뷰 전환 · 공용 미리보기/폴더 열기 · FFmpeg 작업 · GIF 스튜디오
   (yt.js 보다 먼저 로드되어야 한다: window.MediaPreview 를 제공한다) */
/* 최상단 서버·도구 상태 (공용) */
(() => {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function callApi(path, body) {
    const r = await fetch(path, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || r.statusText);
    return d;
  }
  function renderTools(st) {
    const bad = [];
    document.getElementById("tools").innerHTML = Object.entries(st.tools).map(([k, v]) => {
      if (v.version) return `<span>${k} <b>${esc(v.version)}</b></span>`;
      bad.push(`${k}: ${v.error || "확인 실패"}` + (v.path ? `\n   경로: ${v.path}` : ""));
      return `<span class="miss">${k} ${v.path ? "확인 실패" : "없음"}</span>`;
    }).join("");
    const el = document.getElementById("toolErr");
    el.hidden = !bad.length;
    el.textContent = bad.join("\n");
  }
  async function checkTools(fresh) {
    const btn = document.getElementById("btnTools");
    btn.disabled = true;
    btn.textContent = "확인 중…";
    try {
      let st = await (fresh ? callApi("/api/yt/recheck", {}) : callApi("/api/yt/status"));
      if (Object.values(st.tools).some(v => !v.version)) {
        await sleep(1200);
        st = await callApi("/api/yt/recheck", {});
      }
      renderTools(st);
    } catch {
      document.getElementById("tools").innerHTML = `<span class="miss">서버 연결 실패</span>`;
    } finally {
      btn.disabled = false;
      btn.textContent = "서버·도구 확인";
    }
  }
  document.getElementById("btnTools").addEventListener("click", () => checkTools(true));
  checkTools(false);
})();

/* 뷰 전환 */
document.querySelector(".mode-switch").addEventListener("click", e => {
  const b = e.target.closest("button[data-view]");
  if (!b) return;
  const v = b.dataset.view;
  document.querySelectorAll(".mode-switch button").forEach(x => x.classList.toggle("on", x === b));
  document.getElementById("view_ff").classList.toggle("on", v === "ff");
  document.getElementById("view_yt").classList.toggle("on", v === "yt");
  if (v === "ff") window.dispatchEvent(new Event("ff:refresh"));
  if (v === "yt") window.dispatchEvent(new Event("yt:refresh"));
});

/* ═══════════════ 공용: 인라인 미리보기 · 폴더 열기 ═══════════════ */
(() => {
  const VIDEO = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i, AUDIO = /\.(mp3|wav|flac|aac|m4a|ogg|opus)$/i, IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const parts = id => { const v = document.getElementById(id); return { split: v.querySelector('.split'), side: v.querySelector('.split-side'), pv: v.querySelector('.pv') }; };
  const syncWide = () => document.querySelector('.wrap').classList.toggle('pv-wide', !!document.querySelector('.split.open'));
  function stop(pv) { pv.querySelectorAll('video,audio').forEach(m => { m.pause(); m.removeAttribute('src'); m.load(); }); }
  async function reveal(url, body) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { alert(d.error || '폴더를 열지 못했습니다.'); return false; }
      return true;
    } catch { alert('서버에 연결하지 못했습니다.'); return false; }
  }
  function close(viewId) {
    const p = parts(viewId); stop(p.pv); p.pv.innerHTML = ''; p.side.hidden = true; p.split.classList.remove('open'); syncWide();
  }
  /* o: { name, src, dl, reveal: () => Promise<bool> | null } */
  function open(viewId, o) {
    const p = parts(viewId); stop(p.pv);
    const kind = VIDEO.test(o.name) ? 'video' : AUDIO.test(o.name) ? 'audio' : IMAGE.test(o.name) ? 'image' : 'other';
    const fail = '이 형식은 브라우저에서 재생할 수 없거나 파일을 읽지 못했습니다.<br>받기로 내려받아 확인하거나, 영상 자르기·미디어 정보 탭을 이용하세요.';
    const media = kind === 'video' ? `<video controls autoplay playsinline preload="metadata" src="${esc(o.src)}"></video>`
      : kind === 'audio' ? `<audio controls autoplay preload="metadata" src="${esc(o.src)}"></audio>`
      : kind === 'image' ? `<img alt="${esc(o.name)}" src="${esc(o.src)}">`
      : `<div class="pv-msg">이 형식은 미리보기를 지원하지 않습니다.<br>받기로 내려받아 확인하세요.</div>`;
    p.pv.innerHTML = `<div class="pv-head"><div class="pv-title">${esc(o.name)}</div><button type="button" class="sm small" data-pv="close">닫기 ✕</button></div>
      <div class="pv-body ${kind === 'audio' ? 'audio' : kind === 'other' ? 'msg' : ''}">${media}</div>
      <div class="pv-foot">${o.dl ? `<a class="btn" href="${esc(o.dl)}" download>받기</a>` : ''}${o.reveal ? '<button type="button" class="sm small" data-pv="reveal">📂 폴더 열기</button>' : ''}<span class="pv-note"></span></div>`;
    const body = p.pv.querySelector('.pv-body');
    const m = body.querySelector('video,audio,img');
    if (m) m.addEventListener('error', () => { body.className = 'pv-body msg'; body.innerHTML = `<div class="pv-msg">${fail}</div>`; }, { once: true });
    p.pv.querySelector('[data-pv="close"]').onclick = () => close(viewId);
    const rv = p.pv.querySelector('[data-pv="reveal"]');
    if (rv) rv.onclick = async () => { const ok = await o.reveal(); p.pv.querySelector('.pv-note').textContent = ok ? '탐색기에서 폴더를 열었습니다.' : ''; };
    p.side.hidden = false; p.split.classList.add('open'); syncWide();
    if (window.innerWidth <= 1000) p.side.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  window.MediaPreview = { open, close, reveal };
  /* 화면 전환 시 숨겨진 화면의 재생 중인 미리보기는 멈춘다 */
  const pauseHidden = () => setTimeout(() => document.querySelectorAll('.pv video,.pv audio').forEach(m => { if (m.offsetParent === null) m.pause(); }), 0);
  window.addEventListener('ff:refresh', pauseHidden); window.addEventListener('yt:refresh', pauseHidden);
})();

/* ═══════════════ FFmpeg 스크립트 ═══════════════ */
(() => {
  const root = document.getElementById("view_ff");
  const $ = s => root.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const q = s => /[\s"'&|<>^()]/.test(s) ? '"' + s.replace(/"/g, '\\"') + '"' : s;
  const fmt = n => n > 1e9 ? (n/1e9).toFixed(2) + ' GB' : n > 1e6 ? (n/1e6).toFixed(1) + ' MB' : (n/1e3).toFixed(0) + ' KB';

  $('#tabs').onclick = e => {
    const t = e.target.dataset.tab;
    if (!t) return;
    showTab(t);
  };
  function showTab(t) {
    root.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    root.querySelectorAll('.ff-panel').forEach(p => p.classList.toggle('on', p.id === 'tab_' + t));
    if (t === 'trim') syncTrim(); else vid.pause();
    if (t !== 'gif') {
      if (typeof gVid !== 'undefined') gVid.pause();
      if (typeof pauseGifViewer === 'function') pauseGifViewer();
      if (typeof pauseGifResult === 'function') pauseGifResult();
    }
  }

  let FILES = [], ALL = [];
  const GIF_SRC_RE = /\.(gif|mp4|mkv|mov|avi|webm|flv|wmv|m4v|ts|mts|m2ts|mpg|mpeg|3gp|ogv|png|jpg|jpeg|webp|bmp|tif|tiff|apng)$/i;
  const MEDIA = /\.(mp4|mkv|mov|avi|webm|flv|wmv|m4v|ts|mts|m2ts|mpg|mpeg|3gp|ogv|mp3|wav|flac|aac|m4a|ogg|opus|wma|aiff|png|jpg|jpeg|gif|webp|bmp|tif|tiff|srt|ass|vtt)$/i;
  /* ── 외부 링크 ── */
  let EXT = '';
  const EXT_RE = /^(https?|rtmps?|rtsp):\/\/\S+$/i;
  const PAGE_SITE = /(^|\.)(youtube\.com|youtu\.be|vimeo\.com|twitch\.tv|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|bilibili\.com|nicovideo\.jp|dailymotion\.com|soundcloud\.com|chzzk\.naver\.com|afreecatv\.com)$/i;
  const SEL_IDS = ['b_in', 'p_file', 'r_in', 'r_in2', 't_in'];
  const shortUrl = u => u.length > 70 ? u.slice(0, 48) + '…' + u.slice(-18) : u;
  function stemOf(s) {
    if (EXT_RE.test(s)) {
      try {
        const last = decodeURIComponent(new URL(s).pathname.split('/').filter(Boolean).pop() || '');
        return last.replace(/\.[^.]+$/, '').replace(/[<>:"|?*\\\/\x00-\x1f]/g, '_').trim() || 'external';
      } catch { return 'external'; }
    }
    return s.replace(/\.[^.]+$/, '');
  }
  function fillSelects() {
    const extOpt = EXT ? `<option value="${esc(EXT)}">🔗 ${esc(shortUrl(EXT))}</option>` : '';
    for (const id of SEL_IDS) {
      const el = $('#' + id), cur = el.value;
      el.innerHTML = (id === 'r_in2' ? '<option value="">(선택 안 함)</option>' : '') + extOpt +
        FILES.map(f => `<option value="${esc(f.name)}">${esc(f.name)}</option>`).join('');
      if (FILES.some(f => f.name === cur) || (EXT && cur === EXT)) el.value = cur;
    }
    if ($('#tab_trim').classList.contains('on')) syncTrim();
  }
  function extMsg(t, cls) { const m = $('#ext_msg'); m.textContent = t; m.className = 'sub ext-msg ' + (cls || ''); }
  function setExt(url) {
    EXT = url;
    fillSelects();
    for (const id of ['b_in', 'r_in', 'p_file', 't_in']) $('#' + id).value = url;
    fillGifSelect(); $('#g_in').value = url; $('#g_in').dispatchEvent(new Event('change'));
    $('#ext_clear').hidden = false;
    let warn = false;
    try { warn = PAGE_SITE.test(new URL(url).hostname); } catch {}
    if (warn) extMsg('⚠ 웹페이지 주소로 보입니다. FFmpeg는 영상 파일·스트림(.mp4, .m3u8 등)의 직접 주소만 읽을 수 있어요. 이런 사이트는 "yt-dlp 다운로드" 탭을 이용하세요.', 'warn');
    else extMsg('✔ 입력 파일로 지정했습니다. 명령어 빌더 · 영상 자르기 · 직접 입력 · 미디어 정보에서 선택되어 있습니다.', 'ok');
    preview(); rprev();
  }
  function applyExt() {
    const s = $('#ext_url').value.trim().replace(/^["']+|["']+$/g, '');
    if (!s) return extMsg('주소를 입력하세요.', 'bad');
    if (!EXT_RE.test(s)) return extMsg('http://, https://, rtmp://, rtsp:// 로 시작하는 공백 없는 주소만 사용할 수 있습니다.', 'bad');
    $('#ext_url').value = s;
    setExt(s);
  }
  function clearExt() {
    var EXT_PREV = EXT;
    EXT = ''; $('#ext_url').value = ''; $('#ext_clear').hidden = true; extMsg('');
    const wasGifExt = $('#g_in').value === EXT_PREV;
    fillSelects(); fillGifSelect(); if (wasGifExt) $('#g_in').dispatchEvent(new Event('change')); preview(); rprev();
  }
  $('#ext_use').onclick = applyExt;
  $('#ext_clear').onclick = clearExt;
  $('#ext_url').addEventListener('keydown', e => { if (e.key === 'Enter') applyExt(); });
  $('#ext_url').addEventListener('paste', () => setTimeout(applyExt, 0));

  async function cd(body) {
    const r = await fetch('/api/ff/cd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) alert((await r.json()).error || '폴더를 열 수 없습니다.');
    loadFiles();
  }
  async function loadFiles() {
    const d = await (await fetch('/api/ff/files')).json();
    ALL = d.files;
    $('#path').value = d.path;
    $('#up_dir').disabled = !d.parent;
    $('#drives').innerHTML = d.drives.map(x => `<button type="button" class="sm" data-go="${esc(x)}">${esc(x)}</button>`).join('');
    $('#dirs').innerHTML = d.dirs.length ? d.dirs.map(x => `<button type="button" data-sub="${esc(x)}">📁 ${esc(x)}</button>`).join('') : '<span class="sub">하위 폴더 없음</span>';
    FILES = $('#onlymedia').checked ? ALL.filter(f => MEDIA.test(f.name)) : ALL;
    const shown = FILES.slice(0, 300);
    $('#files').innerHTML = shown.length
      ? shown.map(f => {
          const ext = (f.name.split('.').pop() || '').toLowerCase();
          const kind = /^(png|jpe?g|gif|webp|bmp|tiff?)$/.test(ext) ? 'image' :
            /^(mp4|m4v|mov|webm|ogv|avi|mkv|flv|ts|mts|m2ts|mpg|mpeg|3gp)$/.test(ext) ? 'video' : 'other';
          const icon = /^(mp3|wav|flac|aac|m4a|ogg|opus|wma|aiff)$/.test(ext) ? '♫' : '▤';
          return `<div class="ff-file">
          <div class="ff-thumb loading" data-thumb="${encodeURIComponent(f.name)}" data-kind="${kind}" aria-label="${esc(f.name)} 썸네일">${kind === 'other' ? icon : ''}</div>
          <span class="n" title="${esc(f.name)}">${esc(f.name)}</span>
          <span class="sub">${fmt(f.size)}</span>
          <button type="button" class="sm" data-act="probe" data-n="${esc(f.name)}">정보</button>
          <button type="button" class="sm" data-act="use" data-n="${esc(f.name)}">입력</button>
          <button type="button" class="sm" data-act="trim" data-n="${esc(f.name)}">✂ 자르기</button>
          <button type="button" class="sm" data-act="pv" data-n="${esc(f.name)}">▶ 미리보기</button>
          <a href="/ff/file/${encodeURIComponent(f.name)}?dl=1">받기</a>
          <button type="button" class="sm" data-act="del" data-n="${esc(f.name)}">삭제</button></div>`;
        }).join('') +
        (FILES.length > 300 ? `<div class="sub">... 외 ${FILES.length - 300}개</div>` : '')
      : '<div class="sub">표시할 파일이 없습니다.</div>';
    initFileThumbnails();
    fillSelects();
    fillGifSelect();
    preview(); rprev();
  }
  function fillGifSelect() {
    const sel = $('#g_in'), cur = sel.value;
    const extOpt = EXT ? `<option value="${esc(EXT)}">🔗 ${esc(shortUrl(EXT))}  (외부 URL)</option>` : '';
    sel.innerHTML = '<option value="">파일 선택</option>' + extOpt + ALL.filter(f => GIF_SRC_RE.test(f.name)).map(f => `<option value="${esc(f.name)}">${esc(f.name)}${/\.gif$/i.test(f.name) ? '' : '  (임시 GIF로 변환)'}</option>`).join('');
    if (ALL.some(f => f.name === cur) || (EXT && cur === EXT)) sel.value = cur;
    toggleGifConv();
  }
  // 썸네일은 브라우저에서만 렌더링한다. JPG/PNG 등의 임시 파일을 서버에 만들지 않는다.
  let thumbObserver = null;
  function paintThumb(box, source, isVideo) {
    const w = 176, h = 108, canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#111'; ctx.fillRect(0, 0, w, h);
    const sw = source.videoWidth || source.naturalWidth || source.width;
    const sh = source.videoHeight || source.naturalHeight || source.height;
    if (!sw || !sh) throw new Error('미디어 크기를 확인할 수 없습니다.');
    const scale = Math.min(w / sw, h / sh), dw = Math.round(sw * scale), dh = Math.round(sh * scale);
    ctx.drawImage(source, Math.round((w - dw) / 2), Math.round((h - dh) / 2), dw, dh);
    box.replaceChildren(canvas); box.classList.remove('loading');
  }
  function thumbnailFallback(box, label) {
    box.classList.remove('loading');
    box.textContent = label || '미리보기 없음';
    box.title = '이 형식은 브라우저에서 썸네일을 만들 수 없습니다.';
  }
  async function renderImageThumb(box) {
    const name = decodeURIComponent(box.dataset.thumb);
    const response = await fetch('/ff/file/' + encodeURIComponent(name), {cache: 'no-store'});
    if (!response.ok) throw new Error('이미지를 읽을 수 없습니다.');
    const blob = await response.blob();
    if (window.createImageBitmap) {
      const bitmap = await createImageBitmap(blob);
      try { paintThumb(box, bitmap, false); } finally { bitmap.close(); }
    } else {
      const url = URL.createObjectURL(blob), img = new Image();
      try {
        await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
        paintThumb(box, img, false);
      } finally { URL.revokeObjectURL(url); }
    }
  }
  function renderVideoThumb(box) {
    const name = decodeURIComponent(box.dataset.thumb), video = document.createElement('video');
    video.muted = true; video.preload = 'metadata'; video.playsInline = true;
    video.src = '/ff/file/' + encodeURIComponent(name);
    let finished = false;
    const done = () => {
      if (finished) return; finished = true;
      video.removeAttribute('src'); video.load();
    };
    video.onerror = () => { done(); thumbnailFallback(box, '▶'); };
    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) {
        try { paintThumb(box, video, true); done(); } catch { done(); thumbnailFallback(box, '▶'); }
        return;
      }
      try { video.currentTime = Math.min(0.5, video.duration * 0.08); }
      catch { try { paintThumb(box, video, true); } catch {} done(); }
    };
    video.onseeked = () => {
      try { paintThumb(box, video, true); } catch { thumbnailFallback(box, '▶'); }
      done();
    };
  }
  function initFileThumbnails() {
    if (thumbObserver) thumbObserver.disconnect();
    const boxes = [...$('#files').querySelectorAll('.ff-thumb')];
    const start = box => {
      if (box.dataset.started) return;
      box.dataset.started = '1';
      const kind = box.dataset.kind;
      if (kind === 'image') renderImageThumb(box).catch(() => thumbnailFallback(box, '▧'));
      else if (kind === 'video') renderVideoThumb(box);
      else thumbnailFallback(box, /♫/.test(box.textContent) ? '♫' : '▤');
    };
    if ('IntersectionObserver' in window) {
      thumbObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => {
          if (entry.isIntersecting) { thumbObserver.unobserve(entry.target); start(entry.target); }
        });
      }, {rootMargin: '160px'});
      boxes.forEach(box => thumbObserver.observe(box));
    } else boxes.forEach(start);
  }

  $('#files').onclick = async e => {
    const b = e.target.closest('button'); if (!b) return;
    const n = b.dataset.n, act = b.dataset.act;
    if (act === 'del') {
      if (confirm(n + ' 삭제할까요?')) {
        await fetch('/api/ff/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }) });
        loadFiles();
      }
    }
    if (act === 'use') {
      const t = $('#raw'); t.setRangeText(q(n) + ' ', t.selectionStart, t.selectionEnd, 'end');
      $('#b_in').value = n; $('#r_in').value = n; preview(); rprev();
      const gs = $('#g_in');
      if ([...gs.options].some(o => o.value === n)) { gs.value = n; gs.dispatchEvent(new Event('change')); }
    }
    if (act === 'probe') { $('#p_file').value = n; showTab('probe'); probe(); }
    if (act === 'trim') { $('#t_in').value = n; showTab('trim'); }
    if (act === 'pv') {
      const u = '/ff/file/' + encodeURIComponent(n);
      MediaPreview.open('view_ff', { name: n, src: u, dl: u + '?dl=1', reveal: () => MediaPreview.reveal('/api/ff/open-cwd') });
    }
  };
  $('#upbtn').onclick = async () => {
    const fs = $('#up').files; if (!fs.length) return;
    const fd = new FormData(); [...fs].forEach(f => fd.append('files', f));
    $('#upbtn').textContent = '업로드 중...';
    await fetch('/api/ff/upload', { method: 'POST', body: fd });
    $('#upbtn').textContent = '현재 폴더로 업로드'; $('#up').value = ''; loadFiles();
  };
  $('#refresh').onclick = loadFiles;
  $('#onlymedia').onchange = loadFiles;
  $('#up_dir').onclick = () => cd({ up: true });
  $('#dirs').onclick = e => { const b = e.target.closest('[data-sub]'); if (b) cd({ sub: b.dataset.sub }); };
  $('#drives').onclick = e => { const b = e.target.closest('[data-go]'); if (b) cd({ path: b.dataset.go }); };
  $('#path').addEventListener('keydown', e => { if (e.key === 'Enter') cd({ path: $('#path').value.trim() }); });

  const v = id => $('#' + id).value.trim();
  const isGif = () => /\.gif$/i.test(v('b_out'));
  const gifOpt = () => isGif() && $('#b_gifopt').checked;
  function build() {
    const a = [];
    if (v('b_ss')) a.push('-ss', v('b_ss'));
    a.push('-i', v('b_in'));
    if (v('b_t')) a.push('-t', v('b_t'));
    const vc = v('b_vc'), vf = [];
    if (vc === 'none') a.push('-vn');
    else {
      if (vc !== 'default') a.push('-c:v', vc);
      if (vc !== 'copy') {
        if (v('b_crf')) { a.push(vc.includes('nvenc') ? '-cq' : '-crf', v('b_crf')); if (vc === 'libvpx-vp9') a.push('-b:v', '0'); }
        if (v('b_preset') && /x26[45]/.test(vc)) a.push('-preset', v('b_preset'));
        const gw = v('b_w') || (gifOpt() ? '480' : ''), gf = v('b_fps') || (gifOpt() ? '15' : '');
        if (gw) vf.push('scale=' + gw + ':-2' + (gifOpt() ? ':flags=lanczos' : ''));
        if (gf) vf.push('fps=' + gf);
        if (v('b_vf')) vf.push(v('b_vf'));
        if (gifOpt()) vf.push('split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a');
        if (vf.length) a.push('-vf', vf.join(','));
        if (gifOpt()) a.push('-loop', '0');
      }
    }
    const ac = v('b_ac'), af = [];
    if (ac === 'none') a.push('-an');
    else {
      if (ac !== 'default') a.push('-c:a', ac);
      if (ac !== 'copy') {
        if (v('b_ab')) a.push('-b:a', v('b_ab'));
        if (v('b_vol')) af.push('volume=' + v('b_vol'));
        if (v('b_af')) af.push(v('b_af'));
        if (af.length) a.push('-af', af.join(','));
      }
    }
    return a;
  }
  function preview() {
    $('#b_gifrow').style.display = isGif() ? '' : 'none';
    const a = build();
    $('#b_prev').textContent = (v('b_in') ? '' : '⚠ 입력 파일이 없습니다.\n') + 'ffmpeg ' + a.map(q).join(' ') + (v('b_extra') ? ' ' + v('b_extra') : '') + ' ' + q(v('b_out'));
  }
  root.querySelectorAll('#tab_build input,#tab_build select').forEach(el => el.addEventListener('input', preview));

  let pollTimer;
  let selectedOutputDir = '';
  $('#b_save_pick').onclick = async () => {
    const button = $('#b_save_pick');
    button.disabled = true;
    try {
      const response = await fetch('/api/ff/pick-output-dir', { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '폴더 선택 창을 열지 못했습니다.');
      if (data.cancelled) return;
      selectedOutputDir = data.path;
      $('#b_save_label').textContent = '선택됨: ' + selectedOutputDir;
    } catch (e) {
      alert('출력 폴더를 선택하지 못했습니다: ' + e.message);
    } finally { button.disabled = false; }
  };
  $('#b_save_clear').onclick = () => {
    selectedOutputDir = '';
    $('#b_save_label').textContent = '선택 안 됨 · 기본 작업 폴더에 직접 저장됩니다.';
  };
  function applyOutputDir(body) {
    if (selectedOutputDir && body.program === 'ffmpeg') body.output_dir = selectedOutputDir;
    return body;
  }
  async function run(body) {
    applyOutputDir(body);
    const r = await fetch('/api/ff/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) { alert((await r.json()).error || '오류'); return false; }
    await r.json();
    clearTimeout(pollTimer); poll(); return true;
  }
  $('#b_run').onclick = () => {
    if (!v('b_in')) { alert('입력 파일을 선택하세요.'); return; }
    const body = { program: 'ffmpeg', args: build(), extra: v('b_extra'), output: v('b_out') };
    run(body);
  };
  function fillPH(s, silent) {
    const a = $('#r_in').value, b = $('#r_in2').value;
    if (s.includes('{in}') && !a) { if (!silent) alert('{in} 파일이 없습니다.'); return null; }
    if (s.includes('{in2}') && !b) { if (!silent) alert('{in2} 파일이 없습니다.'); return null; }
    const stem = stemOf(a);
    return s.split('{in}').join(a).split('{in2}').join(b).split('{stem}').join(stem);
  }
  function rprev() {
    const s = fillPH($('#raw').value, true);
    $('#r_prev').textContent = s === null ? '(선택된 파일이 없어 치환할 수 없습니다)' : '실제 실행: ' + $('#r_prog').value + ' ' + s.replace(/\s+/g, ' ');
  }
  ['raw', 'r_in', 'r_in2', 'r_prog'].forEach(id => $('#' + id).addEventListener('input', rprev));
  $('#r_run').onclick = () => { const s = fillPH($('#raw').value); if (s !== null) run({ program: $('#r_prog').value, cmdline: s }); };

  // 직접 입력 프리셋은 서버가 아닌 현재 브라우저의 localStorage에 저장한다.
  const RAW_PRESET_KEY = 'ffmpeg-webui-raw-presets-v1';
  const DISCORD_PRESET_ID = 'discord-free-10mb';
  const DISCORD_PRESET = {
    id: DISCORD_PRESET_ID,
    name: 'Discord 무료 10MB (기본)',
    program: 'ffmpeg',
    command: '-i "{in}" -vf "scale=854:-2:flags=lanczos,fps=24" -c:v libx264 -preset veryfast -b:v 350k -maxrate 350k -bufsize 700k -pix_fmt yuv420p -c:a aac -b:a 64k -movflags +faststart -fs 9M "{stem}_discord.mp4"'
  };
  const presetMsg = (msg, isError) => {
    const el = $('#r_preset_msg'); el.textContent = msg;
    el.style.color = isError ? 'var(--bad)' : 'var(--muted)';
  };
  function readRawPresets() {
    try {
      const data = JSON.parse(localStorage.getItem(RAW_PRESET_KEY) || '[]');
      return Array.isArray(data) ? data.filter(x => x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.command === 'string') : [];
    } catch { return []; }
  }
  function writeRawPresets(items) {
    try { localStorage.setItem(RAW_PRESET_KEY, JSON.stringify(items)); return true; }
    catch { presetMsg('브라우저 저장 공간에 기록하지 못했습니다. 저장 공간 설정을 확인하세요.', true); return false; }
  }
  function refreshRawPresetList(selectId) {
    const items = readRawPresets();
    $('#r_preset_list').innerHTML = '<option value="">저장된 프리셋 선택</option>' +
      items.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
    if (selectId && items.some(x => x.id === selectId)) $('#r_preset_list').value = selectId;
    $('#r_preset_delete').disabled = !$('#r_preset_list').value || $('#r_preset_list').value === DISCORD_PRESET_ID;
  }
  function initRawPresets() {
    let items = readRawPresets();
    if (!items.some(x => x.id === DISCORD_PRESET_ID)) {
      items.unshift(DISCORD_PRESET);
      if (!writeRawPresets(items)) items = [DISCORD_PRESET, ...items];
    }
    refreshRawPresetList(DISCORD_PRESET_ID);
    // 처음 사용하는 브라우저에서는 Discord 샘플을 기본 명령으로 적용한다.
    if (!$('#raw').value.trim()) {
      $('#r_prog').value = DISCORD_PRESET.program;
      $('#raw').value = DISCORD_PRESET.command;
      rprev();
      presetMsg('기본 프리셋을 적용했습니다. -fs 9M은 파일 크기 상한이며, 길이가 길어 상한에 도달하면 출력 영상이 잘릴 수 있습니다.');
    }
  }
  $('#r_preset_list').addEventListener('change', () => {
    const id = $('#r_preset_list').value;
    $('#r_preset_delete').disabled = !id || id === DISCORD_PRESET_ID;
    const item = readRawPresets().find(x => x.id === id);
    if (item) $('#r_preset_name').value = item.name;
  });
  $('#r_preset_save').onclick = () => {
    const name = $('#r_preset_name').value.trim();
    if (!name) { presetMsg('저장할 프리셋 이름을 입력하세요.', true); $('#r_preset_name').focus(); return; }
    let items = readRawPresets();
    const existing = items.find(x => x.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing && !confirm(`'${name}' 프리셋을 현재 명령으로 덮어쓸까요?`)) return;
    const id = existing ? existing.id : 'custom-' + Date.now().toString(36);
    const saved = { id, name, program: $('#r_prog').value, command: $('#raw').value };
    items = existing ? items.map(x => x.id === id ? saved : x) : [...items, saved];
    if (writeRawPresets(items)) {
      refreshRawPresetList(id);
      presetMsg(`'${name}' 프리셋을 이 브라우저에 저장했습니다.`);
    }
  };
  $('#r_preset_load').onclick = () => {
    const id = $('#r_preset_list').value;
    const item = readRawPresets().find(x => x.id === id);
    if (!item) { presetMsg('불러올 프리셋을 선택하세요.', true); return; }
    $('#r_prog').value = item.program === 'ffprobe' ? 'ffprobe' : 'ffmpeg';
    $('#raw').value = item.command;
    $('#r_preset_name').value = item.name;
    rprev();
    presetMsg(`'${item.name}' 프리셋을 불러왔습니다.`);
  };
  $('#r_preset_delete').onclick = () => {
    const id = $('#r_preset_list').value;
    if (!id || id === DISCORD_PRESET_ID) return;
    const item = readRawPresets().find(x => x.id === id);
    if (!item || !confirm(`'${item.name}' 프리셋을 삭제할까요?`)) return;
    const items = readRawPresets().filter(x => x.id !== id);
    if (writeRawPresets(items)) {
      $('#r_preset_name').value = '';
      refreshRawPresetList();
      presetMsg(`'${item.name}' 프리셋을 삭제했습니다.`);
    }
  };

  const EX = [
    ['무손실 자르기', '-ss 00:01:00 -i "{in}" -t 30 -c copy "{stem}_cut.mp4"'],
    ['영상 이어붙이기', '-i "{in}" -i "{in2}" -filter_complex "[0:v][0:a][1:v][1:a]concat=n=2:v=1:a=1[v][a]" -map "[v]" -map "[a]" "{stem}_joined.mp4"'],
    ['자막 입히기', '-i "{in}" -vf "subtitles=\'{in2}\'" -c:a copy "{stem}_subbed.mp4"'],
    ['오디오 추출 (mp3)', '-i "{in}" -vn -c:a libmp3lame -q:a 2 "{stem}.mp3"'],
    ['GIF 팔레트 최적화', '-i "{in}" -vf "fps=15,scale=480:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a" -loop 0 "{stem}.gif"'],
    ['Discord 무료 10MB (주의: 상한 도달 시 잘릴 수 있음)', DISCORD_PRESET.command],
  ];
  $('#r_ex').innerHTML += EX.map((e, i) => `<option value="${i}">${esc(e[0])}</option>`).join('');
  $('#r_ex').onchange = e => { if (e.target.value !== '') { $('#r_prog').value = 'ffmpeg'; $('#raw').value = EX[e.target.value][1]; e.target.value = ''; rprev(); } };
  initRawPresets();

  async function probe() {
    const f = $('#p_file').value; if (!f) return;
    $('#p_out').textContent = '분석 중...';
    const t = await (await fetch('/api/ff/probe?file=' + encodeURIComponent(f))).text();
    try {
      const j = JSON.parse(t), fm = j.format || {};
      let s = `포맷: ${fm.format_long_name || ''}\n길이: ${(+fm.duration || 0).toFixed(2)}초  크기: ${fmt(+fm.size || 0)}\n`;
      (j.streams || []).forEach(x => { s += `\n[#${x.index}] ${x.codec_type} / ${x.codec_name}`; });
      $('#p_out').textContent = s + '\n\n--- JSON ---\n' + JSON.stringify(j, null, 2);
    } catch { $('#p_out').textContent = t; }
  }
  $('#p_go').onclick = probe;

  const KINDS = ['codecs','encoders','decoders','formats','muxers','demuxers','filters','pix_fmts','sample_fmts','layouts','protocols','hwaccels','bsfs','devices'];
  $('#c_kind').innerHTML = KINDS.map(k => `<option>${k}</option>`).join('');
  const cache = {};
  async function caps() {
    const k = $('#c_kind').value;
    if (!cache[k]) { $('#c_out').textContent = '불러오는 중...'; cache[k] = await (await fetch('/api/ff/info/' + k)).text(); }
    const w = v('c_q').toLowerCase();
    const lines = cache[k].split('\n').filter(l => !w || l.toLowerCase().includes(w));
    $('#c_out').textContent = lines.slice(0, 400).join('\n');
  }
  $('#c_kind').onchange = caps; $('#c_q').oninput = caps;
  root.querySelector('[data-tab=caps]').addEventListener('click', () => { if (!$('#c_out').textContent) caps(); });
  $('#h_go').onclick = async () => { $('#h_out').textContent = await (await fetch('/api/ff/help?topic=' + encodeURIComponent(v('h_topic')))).text(); };

  const opened = new Set(); let prev = {};
  document.addEventListener('toggle', e => { const d = e.target; if (d.dataset && d.dataset.id) { d.open ? opened.add(d.dataset.id) : opened.delete(d.dataset.id); } }, true);
  const LB = { queued: '대기', running: '실행 중', done: '완료', error: '실패', cancelled: '취소됨' };
  $('#jobs').onclick = async e => {
    const c = e.target.closest('[data-cancel]'); if (c) { await fetch('/api/ff/cancel/' + c.dataset.cancel, { method: 'POST' }); return; }
    const o = e.target.closest('[data-openjob]'); if (o) { MediaPreview.reveal('/api/ff/open-folder/' + o.dataset.openjob); return; }
    const pv = e.target.closest('[data-pvjob]');
    if (pv) { const id = pv.dataset.pvjob, u = '/api/ff/result/' + id; MediaPreview.open('view_ff', { name: pv.dataset.name, src: u, dl: u + '?dl=1', reveal: () => MediaPreview.reveal('/api/ff/open-folder/' + id) }); }
  };
  $('#open_cwd').onclick = () => MediaPreview.reveal('/api/ff/open-cwd');
  async function poll() {
    let active = false;
    try {
      const jobs = await (await fetch('/api/ff/jobs')).json();
      active = jobs.some(j => j.status === 'queued' || j.status === 'running');
      let changed = false;
      jobs.forEach(j => {
        if (prev[j.id] && prev[j.id] !== j.status && j.status === 'done') changed = true;
        prev[j.id] = j.status;
      });
      if (jobs.length) $('#jobs').innerHTML = jobs.map(j => `<div class="ff-job">
        <div class="cmd">${esc(j.cmd)}</div><div class="sub">📂 ${esc(j.cwd)}</div>
        <div class="row" style="justify-content:space-between;margin-top:4px">
          <span class="st-${j.status}">${LB[j.status]}${j.status === 'running' ? ' ' + j.progress + '% ' + esc(j.speed) : ''}</span>
          ${j.status === 'running' || j.status === 'queued' ? `<button type="button" class="sm" data-cancel="${j.id}">취소</button>` : ''}${j.status === 'done' && j.output_name ? `<span class="row" style="gap:6px"><button type="button" class="sm" data-pvjob="${j.id}" data-name="${esc(j.output_name)}">▶ 미리보기</button><button type="button" class="sm" data-openjob="${j.id}">📂 폴더 열기</button></span>` : ''}</div>
        ${j.status === 'running' ? `<div class="bar"><i style="width:${j.progress}%"></i></div>` : ''}
        ${j.log ? `<details data-id="${j.id}" ${opened.has(j.id) || j.status === 'error' ? 'open' : ''}><summary>로그</summary><pre>${esc(j.log)}</pre></details>` : ''}
      </div>`).join('');
      if (changed) loadFiles();
    } catch {}
    clearTimeout(pollTimer); pollTimer = setTimeout(poll, active ? 1000 : 5000);
  }
  /* ═══ 영상 자르기 ═══ */
  const vid = $('#t_vid'), tl = $('#t_tl');
  const T = { s: 0, e: null };            // e: null = 끝까지(길이를 모를 때)
  let D = 0, loadedKey = null, outTouched = false, previewing = false, raf = 0, dragging = null;
  const MIN_GAP = 0.05;
  const AUDIO_EXT = new Set(['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma', 'aiff']);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const endT = () => (T.e == null ? D : T.e);
  function fmtT(t) {
    t = Math.round(Math.max(0, t) * 1000) / 1000;
    const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = (t % 60).toFixed(3).padStart(6, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  }
  function parseT(str) {                 // 빈 값 → null, 형식 오류 → NaN
    str = str.trim(); if (!str) return null;
    const p = str.split(':');
    if (p.length > 3 || !p.every(x => /^\d+(\.\d+)?$/.test(x))) return NaN;
    return p.reduce((a, x) => a * 60 + parseFloat(x), 0);
  }
  function tTag(t) {
    t = Math.round(t); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
    return (h ? h + 'h' : '') + (h || m ? m + 'm' : '') + s + 's';
  }
  function extOf(f) {
    let p = f;
    if (EXT_RE.test(f)) { try { p = new URL(f).pathname; } catch {} }
    const m = p.match(/\.([A-Za-z0-9]{1,5})$/);
    return m ? m[1].toLowerCase() : '';
  }
  function pickExt(f, acc) {
    const e = extOf(f);
    if (AUDIO_EXT.has(e)) return e;
    const keep = acc ? ['mp4', 'mkv', 'mov', 'm4v', 'ts'] : ['mp4', 'mkv', 'mov', 'm4v', 'ts', 'webm', 'avi', 'flv'];
    return keep.includes(e) ? e : 'mp4';
  }
  const isFullEnd = e => e == null || (D && e >= D - 0.02);
  function autoOut() {
    const f = v('t_in'); if (!f) return '';
    return `${stemOf(f)}_cut_${tTag(T.s)}-${isFullEnd(T.e) ? 'end' : tTag(T.e)}.${pickExt(f, v('t_mode') === 'acc')}`;
  }
  function trimPlan() {
    const f = v('t_in');
    if (!f) return { err: '자를 파일을 선택하세요.' };
    const s = T.s > 0 ? T.s : 0, e = isFullEnd(T.e) ? null : T.e;
    if (e != null && e <= s) return { err: '끝 시간은 시작 시간보다 뒤여야 합니다.' };
    if (!s && e == null) return { err: '시작 또는 끝을 지정하세요. (지금은 전체 구간입니다)' };
    const audio = AUDIO_EXT.has(extOf(f)), acc = v('t_mode') === 'acc', out = v('t_out');
    if (!out) return { err: '출력 파일명을 입력하세요.' };
    if (out === f) return { err: '출력 파일명이 입력 파일과 같습니다.' };
    const gif = /\.gif$/i.test(out);
    const a = [];
    if (s) a.push('-ss', s.toFixed(3));
    a.push('-i', f);
    if (e != null) a.push('-t', (e - s).toFixed(3));
    if (gif) {
      if (audio) return { err: '오디오 파일은 GIF로 변환할 수 없습니다. 영상 파일을 선택하세요.' };
      // GIF는 스트림 복사가 불가능하므로 항상 프레임 재인코딩 + 자동 팔레트 최적화를 적용한다.
      a.push('-filter_complex',
        '[0:v:0]fps=15,scale=480:-1:flags=lanczos,split[s0][s1];' +
        '[s0]palettegen=stats_mode=diff[p];' +
        '[s1][p]paletteuse=dither=sierra2_4a[v]',
        '-map', '[v]', '-an', '-loop', '0');
    } else if (!acc) {
      if (audio) a.push('-c', 'copy');
      else a.push('-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-avoid_negative_ts', 'make_zero');
    } else if (!audio) {
      const crf = String(clamp(parseInt(v('t_crf'), 10) || 20, 0, 51));
      a.push('-map', '0:v?', '-map', '0:a?', '-c:v', 'libx264', '-crf', crf, '-preset', v('t_preset'),
             '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k');
      if (/\.(mp4|mov|m4v)$/i.test(out)) a.push('-movflags', '+faststart');
    }
    return { args: a, out, gif };
  }
  function updatePH() {
    $('#t_ph').style.left = D ? (clamp(vid.currentTime, 0, D) / D * 100) + '%' : '0%';
    $('#t_cur').textContent = `${fmtT(vid.currentTime || 0)} / ${D ? fmtT(D) : '--'}`;
  }
  function renderTrim() {
    const on = D > 0, e = endT();
    const pct = x => (on ? clamp(x, 0, D) / D * 100 : 0) + '%';
    tl.classList.toggle('off', !on);
    $('#t_hs').style.left = pct(T.s);
    $('#t_he').style.left = on ? pct(e) : '100%';
    $('#t_sel').style.left = pct(T.s);
    $('#t_sel').style.width = on ? (clamp(e, 0, D) - clamp(T.s, 0, D)) / D * 100 + '%' : '0';
    if (document.activeElement !== $('#t_s')) $('#t_s').value = fmtT(T.s);
    if (document.activeElement !== $('#t_e')) $('#t_e').value = T.e == null ? '' : fmtT(T.e);
    $('#t_len').textContent = on || T.e != null ? `선택 구간 ${fmtT(Math.max(0, e - T.s))}` : '';
    const audio = AUDIO_EXT.has(extOf(v('t_in')));
    if (!outTouched) $('#t_out').value = autoOut();
    const gifOut = /\.gif$/i.test(v('t_out'));
    $('#t_crfl').style.display = $('#t_prel').style.display = (v('t_mode') === 'acc' && !audio && !gifOut) ? '' : 'none';
    const p = trimPlan();
    $('#t_prev').textContent = p.err ? '⚠ ' + p.err : 'ffmpeg ' + p.args.map(q).join(' ') + ' ' + q(p.out) + (p.gif ? '\n\nGIF 자동 최적화: 480px · 15fps · palettegen(stats_mode=diff) · paletteuse(sierra2_4a) · 무한 반복' : '');
    updatePH();
  }
  const trimMsg = (t, cls) => { const m = $('#t_msg'); m.textContent = t || ''; m.className = 'sub ext-msg ' + (cls || ''); };
  const seek = t => { if (D) { vid.currentTime = clamp(t, 0, D); updatePH(); } };

  function syncTrim() {
    const f = v('t_in');
    if (f === loadedKey) return;
    loadedKey = f; D = 0; T.s = 0; T.e = null; previewing = false; outTouched = false; trimMsg('');
    $('#t_done').textContent = '';
    vid.pause();
    if (!f) { vid.removeAttribute('src'); vid.load(); renderTrim(); return; }
    vid.src = EXT_RE.test(f) ? f : '/ff/file/' + encodeURIComponent(f);
    vid.load();
    renderTrim();
  }
  vid.addEventListener('loadedmetadata', () => {
    D = isFinite(vid.duration) ? vid.duration : 0;
    T.s = 0; T.e = D || null;
    if (!D) trimMsg('⚠ 길이를 알 수 없는 스트림입니다. 타임라인은 쓸 수 없고, 시작/끝 시간을 직접 입력해서 자를 수 있습니다.', 'warn');
    else if (!AUDIO_EXT.has(extOf(v('t_in'))) && vid.videoWidth === 0)
      trimMsg('⚠ 브라우저가 이 영상 코덱(HEVC 등)을 화면으로 재생하지 못합니다. 소리·시간 이동은 되지만 장면은 보이지 않을 수 있어요. 자르기 자체는 정상 동작합니다.', 'warn');
    renderTrim();
  });
  vid.addEventListener('error', () => {
    if (!vid.getAttribute('src')) return;
    D = 0; renderTrim();
    trimMsg('⚠ 브라우저에서 재생할 수 없는 형식 또는 주소입니다 (m3u8, MKV/AVI, 접근 제한 링크 등). 시작/끝 시간을 직접 입력해서 자를 수 있습니다.', 'warn');
  });
  vid.addEventListener('timeupdate', updatePH);
  vid.addEventListener('seeked', updatePH);
  vid.addEventListener('pause', () => { previewing = false; });
  vid.addEventListener('play', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); });
  function tick() {
    if (vid.paused) return;
    if (previewing && vid.currentTime >= endT() - 0.03) {
      if ($('#t_loop').checked) vid.currentTime = T.s;
      else { vid.pause(); vid.currentTime = endT(); updatePH(); return; }
    }
    updatePH();
    raf = requestAnimationFrame(tick);
  }

  /* 타임라인 드래그: 손잡이 = 시작/끝 이동, 빈 곳 = 재생 위치 이동 */
  function dragTo(ev) {
    const r = tl.getBoundingClientRect();
    const t = clamp((ev.clientX - r.left) / r.width, 0, 1) * D;
    if (dragging === 's') { T.s = Math.min(t, endT() - MIN_GAP); seek(T.s); }
    else if (dragging === 'e') { T.e = Math.max(t, T.s + MIN_GAP); seek(T.e); }
    else seek(t);
    renderTrim();
  }
  tl.addEventListener('pointerdown', ev => {
    if (!D) return;
    const h = ev.target.closest('.trim-h');
    dragging = h ? h.dataset.h : 'p';
    vid.pause();
    tl.setPointerCapture(ev.pointerId);
    dragTo(ev);
  });
  tl.addEventListener('pointermove', ev => { if (dragging) dragTo(ev); });
  const endDrag = () => { dragging = null; };
  tl.addEventListener('pointerup', endDrag);
  tl.addEventListener('pointercancel', endDrag);

  /* 입력칸 / 버튼 */
  $('#t_s').addEventListener('change', () => {
    const x = parseT($('#t_s').value);
    if (!Number.isNaN(x)) {
      T.s = D ? clamp(x ?? 0, 0, Math.max(0, endT() - MIN_GAP)) : (x ?? 0);
      seek(T.s);
    }
    $('#t_s').blur(); renderTrim();
  });
  $('#t_e').addEventListener('change', () => {
    const x = parseT($('#t_e').value);
    if (!Number.isNaN(x)) {
      T.e = x === null ? (D || null) : (D ? clamp(x, T.s + MIN_GAP, D) : Math.max(x, T.s + MIN_GAP));
      if (T.e != null) seek(T.e);
    }
    $('#t_e').blur(); renderTrim();
  });
  const setStart = () => { if (!D) return; T.s = clamp(vid.currentTime, 0, Math.max(0, endT() - MIN_GAP)); renderTrim(); };
  const setEnd = () => { if (!D) return; T.e = clamp(vid.currentTime, T.s + MIN_GAP, D); renderTrim(); };
  $('#t_sset').onclick = setStart;
  $('#t_eset').onclick = setEnd;
  $('#t_seek').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 't_pp') return vid.paused ? vid.play() : vid.pause();
    if (b.dataset.seek) seek(vid.currentTime + parseFloat(b.dataset.seek));
  });
  $('#t_play').onclick = () => { if (!D) return; vid.currentTime = T.s; previewing = true; vid.play(); };
  $('#t_out').addEventListener('input', () => { outTouched = $('#t_out').value.trim() !== ''; renderTrim(); });
  $('#t_in').addEventListener('change', () => { syncTrim(); });
  for (const id of ['t_mode', 't_crf', 't_preset']) $('#' + id).addEventListener('input', renderTrim);
  $('#t_run').onclick = async () => {
    const p = trimPlan();
    if (p.err) { alert(p.err); return; }
    if (await run({ program: 'ffmpeg', args: p.args, extra: '', output: p.out })) {
      $('#t_done').textContent = '작업을 시작했습니다. 아래 "작업 내역"에서 진행 상황을 확인하세요. 결과는 작업 폴더에 저장됩니다.';
      $('#jobs').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  /* ═══ GIF 스튜디오: 타임라인 미리보기 · 속도(ms)/최적화 바로 출력 · 결과 확인 · 특정 프레임 분할 다운로드 ═══ */
  let gifFrames = [], gifSelected = new Set(), gifSession = '', gifExtractJob = '', gifBusy = false;
  let gifResultUrl = '', gifResultToken = 0, gifResultName = '';
  const gVid = $('#g_vid');
  const gVal = id => $('#' + id).value.trim();
  const gifOutStem = () => stemOf(gVal('g_in') || 'animation');
  const newGifSession = () => crypto.randomUUID().replace(/-/g, '').toLowerCase();
  const gifSpeed = () => Math.min(10, Math.max(0.1, parseFloat($('#g_speed').value) || 1));
  const GIF_VIDEO_EXT = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv', 'mkv', 'avi', 'flv', 'ts', 'mts', 'm2ts', 'mpg', 'mpeg', '3gp', 'wmv']);
  const gVmsg = (t, cls) => { const m = $('#g_vmsg'); m.textContent = t || ''; m.className = 'sub ext-msg ' + (cls || ''); };
  const gGmsg = (t, cls) => { const m = $('#g_gmsg'); if (m) { m.textContent = t || ''; m.className = 'sub ext-msg ' + (cls || ''); } };
  const gCanvas = $('#g_gcanvas'), gImg = $('#g_gimg'), gTl = $('#g_gtl'), gCurMs = $('#g_gcurms');
  const gResCanvas = $('#g_rescanvas'), gResImg = $('#g_resimg'), gResTl = $('#g_restl');
  let gifPreviewTarget = 'input';

  function createGifPlayer(cfg) {
    const canvas = cfg.canvas, ctx = canvas ? canvas.getContext('2d') : null;
    const img = cfg.img, ctrl = cfg.ctrl, tl = cfg.tl;
    const sel = cfg.sel, ph = cfg.ph, curEl = cfg.curEl, frameEl = cfg.frameEl;
    const ppBtn = cfg.ppBtn, seekBar = cfg.seekBar, loopEl = cfg.loopEl, curMsEl = cfg.curMsEl;
    const speedFn = cfg.speedFn || (() => 1);
    const S = {
      frames: 0, origDelays: [], delays: [], starts: [], totalMs: 0,
      width: 0, height: 0, bytes: 0, fallbackMs: null, cur: 0,
      playing: false, timer: 0, decoder: null, abort: null,
      decoding: false, pendingIdx: null, dragging: false, loadedKey: null, token: 0,
    };

    function pause() {
      S.playing = false;
      clearTimeout(S.timer);
      S.timer = 0;
      if (ppBtn) ppBtn.textContent = '▶ 재생';
    }
    function renderTimeline() {
      if (!tl) return;
      const on = S.frames > 1 && S.totalMs > 0;
      tl.classList.toggle('off', !on);
      const curMs = S.starts[S.cur] || 0;
      const pct = (on ? (curMs / S.totalMs) * 100 : 0) + '%';
      if (ph) ph.style.left = pct;
      if (sel) sel.style.width = pct;
      if (curEl) curEl.textContent = `${fmtT(curMs / 1000)} / ${S.totalMs ? fmtT(S.totalMs / 1000) : '--'}`;
      const d = S.delays[S.cur] || 100;
      if (frameEl) frameEl.textContent = S.frames ? `${S.cur + 1} / ${S.frames} 프레임 · ${d}ms` : '-- / -- 프레임';
      if (curMsEl && document.activeElement !== curMsEl) curMsEl.value = S.frames ? d : '';
    }
    function rebuildTiming() {
      if (!S.frames) return;
      const starts = [0];
      for (let i = 0; i < S.frames; i++) starts.push(starts[i] + (S.delays[i] || 100));
      S.starts = starts;
      S.totalMs = starts[S.frames];
      if (cfg.onMetaUpdate) cfg.onMetaUpdate();
      renderTimeline();
      if (cfg.onPlanUpdate) cfg.onPlanUpdate();
    }
    async function drawFrame(idx) {
      if (!S.decoder || !ctx || !canvas) return;
      if (S.decoding) { S.pendingIdx = idx; return; }
      S.decoding = true;
      const dec = S.decoder, tok = S.token;
      try {
        const res = await dec.decode({ frameIndex: idx });
        const f = res.image;
        try {
          if (tok === S.token && S.decoder === dec) {
            const cw = f.displayWidth || f.codedWidth || 1, ch = f.displayHeight || f.codedHeight || 1;
            if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
            ctx.clearRect(0, 0, cw, ch);
            ctx.drawImage(f, 0, 0, cw, ch);
            if (!S.width || !S.height) { S.width = cw; S.height = ch; if (cfg.onMetaUpdate) cfg.onMetaUpdate(); }
          }
        } finally { f.close(); }
      } catch {}
      S.decoding = false;
      if (tok === S.token && S.pendingIdx !== null) {
        const next = S.pendingIdx; S.pendingIdx = null;
        if (next !== idx) drawFrame(next);
      }
    }
    function seekIdx(idx) {
      if (!S.frames) return;
      S.cur = clamp(idx, 0, S.frames - 1);
      renderTimeline();
      drawFrame(S.cur);
    }
    function seekTime(ms) {
      if (S.frames <= 1) return;
      ms = clamp(ms, 0, S.totalMs);
      let lo = 0, hi = S.frames - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (S.starts[mid] <= ms) lo = mid; else hi = mid - 1;
      }
      seekIdx(lo);
    }
    function tickPlay() {
      if (!S.playing || S.frames <= 1) return;
      const d = Math.max(10, Math.round((S.delays[S.cur] || 100) / speedFn()));
      S.timer = setTimeout(() => {
        if (!S.playing) return;
        let next = S.cur + 1;
        if (next >= S.frames) {
          if (loopEl && !loopEl.checked) { pause(); return; }
          next = 0;
        }
        seekIdx(next);
        tickPlay();
      }, d);
    }
    function play() {
      if (S.frames <= 1 || S.playing) return;
      if (S.cur >= S.frames - 1) seekIdx(0);
      S.playing = true;
      if (ppBtn) ppBtn.textContent = '❚❚ 일시정지';
      tickPlay();
    }
    function toggle() {
      if (S.frames <= 1) return;
      if (S.playing) pause(); else play();
    }
    function reset() {
      S.token++;
      pause();
      if (S.abort) { S.abort.abort(); S.abort = null; }
      if (S.decoder) { try { S.decoder.close(); } catch {} S.decoder = null; }
      S.frames = 0; S.origDelays = []; S.delays = []; S.starts = []; S.totalMs = 0;
      S.width = 0; S.height = 0; S.bytes = 0; S.fallbackMs = null; S.cur = 0;
      S.decoding = false; S.pendingIdx = null; S.dragging = false; S.loadedKey = null;
      if (img) { img.style.display = 'none'; img.removeAttribute('src'); }
      if (canvas && ctx) { canvas.style.display = ''; ctx.clearRect(0, 0, canvas.width, canvas.height); }
      if (ctrl) ctrl.style.display = 'none';
      if (tl) tl.classList.add('off');
      if (ph) ph.style.left = '0%';
      if (sel) sel.style.width = '0%';
      if (curEl) curEl.textContent = '0:00.000 / --';
      if (frameEl) frameEl.textContent = '-- / -- 프레임';
      if (curMsEl) curMsEl.value = '';
      if (cfg.onReset) cfg.onReset();
    }
    async function loadBuffer(buf, meta, tok) {
      if (!canvas || !ctrl) return false;
      const canDecode = 'ImageDecoder' in window && await ImageDecoder.isTypeSupported('image/gif').catch(() => false);
      if (!canDecode) return false;
      try {
        const dec = new ImageDecoder({ data: buf, type: 'image/gif' });
        await dec.tracks.ready;
        if (tok !== S.token) { try { dec.close(); } catch {} return false; }
        const track = dec.tracks.selectedTrack;
        const count = (track && track.frameCount) || (meta ? meta.delays.length : 0);
        if (!count) { try { dec.close(); } catch {} return false; }
        let delays = meta ? meta.delays.slice(0, count) : [];
        while (delays.length < count) delays.push(delays.length ? delays[delays.length - 1] : 100);
        delays = delays.map(d => Math.max(10, d));
        S.decoder = dec; S.frames = count; S.origDelays = [...delays]; S.delays = [...delays];
        S.width = meta ? meta.width : 0; S.height = meta ? meta.height : 0; S.bytes = buf.byteLength; S.cur = 0;
        if (img) img.style.display = 'none';
        canvas.style.display = '';
        ctrl.style.display = count > 1 ? '' : 'none';
        rebuildTiming();
        drawFrame(0);
        if (cfg.autoPlay && count > 1) play();
        return true;
      } catch {
        return false;
      }
    }
    function dragTo(ev) {
      if (S.frames <= 1 || !S.totalMs) return;
      const r = tl.getBoundingClientRect();
      seekTime(clamp((ev.clientX - r.left) / r.width, 0, 1) * S.totalMs);
    }
    if (tl) {
      tl.addEventListener('pointerdown', ev => {
        if (cfg.onInteract) cfg.onInteract();
        if (S.frames <= 1 || !S.totalMs) return;
        pause();
        S.dragging = true;
        tl.setPointerCapture(ev.pointerId);
        dragTo(ev);
      });
      tl.addEventListener('pointermove', ev => { if (S.dragging) dragTo(ev); });
      const endDrag = () => { S.dragging = false; };
      tl.addEventListener('pointerup', endDrag);
      tl.addEventListener('pointercancel', endDrag);
    }
    if (seekBar) {
      seekBar.addEventListener('click', ev => {
        if (cfg.onInteract) cfg.onInteract();
        const b = ev.target.closest('button'); if (!b) return;
        if (ppBtn && b === ppBtn) return toggle();
        if (b.dataset.gstep) { pause(); seekIdx(S.cur + parseInt(b.dataset.gstep, 10)); }
      });
    }
    if (canvas) {
      canvas.addEventListener('click', () => {
        if (cfg.onInteract) cfg.onInteract();
        toggle();
      });
    }

    S.pause = pause; S.play = play; S.toggle = toggle; S.reset = reset;
    S.seekIdx = seekIdx; S.seekTime = seekTime; S.rebuildTiming = rebuildTiming; S.loadBuffer = loadBuffer;
    return S;
  }

  const G = createGifPlayer({
    canvas: gCanvas, img: gImg, ctrl: $('#g_gctrl'), tl: gTl,
    sel: $('#g_gsel'), ph: $('#g_gph'), curEl: $('#g_gcur'), frameEl: $('#g_gframe'),
    ppBtn: $('#g_gpp'), seekBar: $('#g_gseek'), loopEl: $('#g_gloop'), curMsEl: gCurMs,
    speedFn: gifSpeed, autoPlay: false,
    onMetaUpdate: () => refreshGifMetaBar(),
    onPlanUpdate: () => updateGifPlan(),
    onReset: () => gGmsg(''),
    onInteract: () => { gifPreviewTarget = 'input'; },
  });
  const R = createGifPlayer({
    canvas: gResCanvas, img: gResImg, ctrl: $('#g_resctrl'), tl: gResTl,
    sel: $('#g_ressel'), ph: $('#g_resph'), curEl: $('#g_rescur'), frameEl: $('#g_resframe'),
    ppBtn: $('#g_respp'), seekBar: $('#g_resseek'), loopEl: $('#g_resloop'),
    autoPlay: true,
    onInteract: () => { gifPreviewTarget = 'result'; },
  });

  function isGifSrc(f) {
    if (!f) return false;
    if (!EXT_RE.test(f)) return /\.gif$/i.test(f);
    try { return /\.gif$/i.test(new URL(f).pathname); } catch { return /\.gif($|[?#])/i.test(f); }
  }
  function parseGifMeta(b) {
    if (b.length < 13 || b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46 || b[3] !== 0x38) return null;
    const width = b[6] | (b[7] << 8), height = b[8] | (b[9] << 8);
    let p = 13;
    if (b[10] & 0x80) p += 3 * (1 << ((b[10] & 7) + 1));
    const skipSub = () => { while (p < b.length) { const len = b[p++]; if (!len) break; p = Math.min(b.length, p + len); } };
    const delays = [];
    let pending = null;
    while (p < b.length) {
      const blk = b[p++];
      if (blk === 0x3B) break;
      if (blk === 0x00) continue;
      if (blk === 0x21) {
        if (p >= b.length) break;
        const label = b[p++];
        if (label === 0xF9 && p + 4 < b.length && b[p] === 4) {
          const cs = b[p + 2] | (b[p + 3] << 8);
          pending = cs > 0 ? cs * 10 : 100;
        }
        skipSub();
      } else if (blk === 0x2C) {
        if (p + 9 > b.length) break;
        const packed = b[p + 8];
        p += 9;
        if (packed & 0x80) p += 3 * (1 << ((packed & 7) + 1));
        if (p >= b.length) break;
        p += 1;
        skipSub();
        delays.push(pending ?? 100);
        pending = null;
      } else break;
    }
    return { width, height, delays };
  }
  function setGifMeta(el, items) {
    if (el) el.innerHTML = items.map(([k, val]) => `<span>${esc(k)} <b>${esc(val)}</b></span>`).join('');
  }
  const setGifInfo = items => setGifMeta($('#g_ginfo'), items);
  function resetGifResult() {
    gifResultToken++;
    gifResultName = '';
    R.reset();
    gifPreviewTarget = 'input';
    if (gifResultUrl) { URL.revokeObjectURL(gifResultUrl); gifResultUrl = ''; }
    if ($('#g_resbox')) $('#g_resbox').style.display = 'none';
    if (gResCanvas) gResCanvas.style.display = 'none';
    if (gResImg) { gResImg.style.display = 'none'; gResImg.removeAttribute('src'); }
    if ($('#g_resinfo')) $('#g_resinfo').innerHTML = '';
    if ($('#g_resuse')) $('#g_resuse').style.display = 'none';
  }
  async function showGifResult(jobId, outName, origBytes, usedCustomDir, tok) {
    const box = $('#g_resbox');
    if (!box) return;
    R.reset();
    const rTok = R.token;
    gifPreviewTarget = 'result';
    gifResultName = outName;
    box.style.display = '';
    if ($('#g_resloop')) $('#g_resloop').checked = $('#g_loop').checked;
    setGifMeta($('#g_resinfo'), [['결과', outName], ['상태', '미리보기 불러오는 중...']]);
    $('#g_resdl').href = `/api/ff/result/${encodeURIComponent(jobId)}?dl=1`;
    $('#g_resdl').download = outName;
    $('#g_resopen').onclick = () => MediaPreview.reveal('/api/ff/open-folder/' + encodeURIComponent(jobId));
    $('#g_resuse').style.display = (!usedCustomDir && ALL.some(f => f.name === outName)) ? '' : 'none';
    try {
      const resp = await fetch(`/api/ff/result/${encodeURIComponent(jobId)}?t=${Date.now()}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const buf = await resp.arrayBuffer();
      if (tok !== gifResultToken) return;
      if (gifResultUrl) URL.revokeObjectURL(gifResultUrl);
      gifResultUrl = URL.createObjectURL(new Blob([buf], { type: 'image/gif' }));
      const meta = parseGifMeta(new Uint8Array(buf));
      const items = [['결과', outName]];
      if (meta && meta.width && meta.height) items.push(['해상도', `${meta.width}×${meta.height}`]);
      if (meta && meta.delays.length) {
        const totalMs = meta.delays.reduce((a, b) => a + b, 0);
        items.push(['프레임', meta.delays.length > 1 ? `${meta.delays.length}개` : '1개 (정지 이미지)']);
        if (totalMs > 0) {
          items.push(['길이', `${(totalMs / 1000).toFixed(2)}초`]);
          if (meta.delays.length > 1) items.push(['평균', `${(meta.delays.length * 1000 / totalMs).toFixed(1)} fps`]);
        }
      }
      let sizeLabel = fmt(buf.byteLength);
      if (origBytes > 0) {
        const pct = ((buf.byteLength - origBytes) / origBytes) * 100;
        sizeLabel += ` (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
      }
      items.push(['크기', sizeLabel]);
      setGifMeta($('#g_resinfo'), items);
      const decoded = await R.loadBuffer(buf, meta, rTok);
      if (tok !== gifResultToken) return;
      if (!decoded && gResImg) {
        if (gResCanvas) gResCanvas.style.display = 'none';
        gResImg.style.display = '';
        gResImg.src = gifResultUrl;
      }
    } catch {
      if (tok !== gifResultToken) return;
      if (gResCanvas) gResCanvas.style.display = 'none';
      if (gResImg) {
        gResImg.style.display = '';
        gResImg.src = `/api/ff/result/${encodeURIComponent(jobId)}?t=${Date.now()}`;
      }
      setGifMeta($('#g_resinfo'), [['결과', outName]]);
    }
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  const pauseGifViewer = () => G.pause();
  const pauseGifResult = () => R.pause();
  const resetGifViewer = () => G.reset();
  function refreshGifMetaBar() {
    if (!G.frames) return;
    const sp = gifSpeed(), effMs = G.totalMs / sp;
    const items = [];
    if (G.width && G.height) items.push(['해상도', `${G.width}×${G.height}`]);
    items.push(['프레임', G.frames > 1 ? `${G.frames}개` : '1개 (정지 이미지)']);
    if (effMs > 0) items.push(['길이', sp !== 1 ? `${(effMs / 1000).toFixed(2)}초 (×${+sp.toFixed(2)})` : `${(effMs / 1000).toFixed(2)}초`]);
    if (G.frames > 1 && effMs > 0) items.push(['평균', `${(G.frames * 1000 / effMs).toFixed(1)} fps`]);
    if (G.bytes > 0) items.push(['크기', fmt(G.bytes)]);
    setGifInfo(items);
  }
  const rebuildGifTiming = () => G.rebuildTiming();
  if (gCurMs) {
    gCurMs.addEventListener('change', () => {
      if (!G.frames) return;
      const v = clampMs(gCurMs.value, G.origDelays[G.cur] || 100);
      G.delays[G.cur] = v;
      gCurMs.value = v;
      rebuildGifTiming();
      $('#g_done').textContent = `${G.cur + 1}번 프레임 표시 시간을 ${v}ms로 적용했습니다.`;
    });
  }
  async function showGifFallback(url, f, meta, byteLen, note) {
    const tok = G.token;
    if (gCanvas) gCanvas.style.display = 'none';
    if (gImg) { gImg.style.display = ''; gImg.src = url; }
    if ($('#g_gctrl')) $('#g_gctrl').style.display = 'none';
    const items = [];
    if (meta && meta.width && meta.height) items.push(['해상도', `${meta.width}×${meta.height}`]);
    if (meta && meta.delays.length) {
      const totalMs = meta.delays.reduce((a, b) => a + b, 0);
      items.push(['프레임', `${meta.delays.length}개`], ['길이', `${(totalMs / 1000).toFixed(2)}초`]);
      if (meta.delays.length > 1 && totalMs > 0) items.push(['평균', `${(meta.delays.length * 1000 / totalMs).toFixed(1)} fps`]);
    }
    const localObj = !EXT_RE.test(f) ? ALL.find(x => x.name === f) : null;
    const sz = byteLen || (localObj ? localObj.size : 0);
    if (sz) items.push(['크기', fmt(sz)]);
    if (items.length) setGifInfo(items);
    else {
      setGifInfo([['상태', '기본 미리보기']]);
      try {
        const pr = await fetch('/api/ff/probe?file=' + encodeURIComponent(f));
        if (tok !== G.token) return;
        if (pr.ok) {
          const j = await pr.json();
          if (tok !== G.token) return;
          const st = (j.streams || []).find(s => s.codec_type === 'video');
          const dur = parseFloat((j.format || {}).duration || (st && st.duration) || 0);
          const fsz = parseInt((j.format || {}).size || 0, 10);
          const pi = [];
          if (st && st.width && st.height) pi.push(['해상도', `${st.width}×${st.height}`]);
          if (st && st.nb_read_frames) pi.push(['프레임', `${st.nb_read_frames}개`]);
          if (dur > 0) pi.push(['길이', `${dur.toFixed(2)}초`]);
          if (fsz > 0) pi.push(['크기', fmt(fsz)]);
          if (pi.length) setGifInfo(pi);
        }
      } catch {}
    }
    if (tok === G.token && note) gGmsg(note, 'warn');
  }
  async function syncGifViewer(force = false) {
    const f = gVal('g_in');
    if (!isGifSrc(f)) {
      if ($('#g_gifbox')) $('#g_gifbox').style.display = 'none';
      resetGifViewer();
      updateGifPlan();
      return;
    }
    if (!$('#g_gifbox') || !gCanvas || !gImg || !gTl) {
      $('#g_status').textContent = '⚠ 화면 HTML이 구버전입니다. webui_server.py를 재시작한 뒤 브라우저를 새로고침하세요.';
      return;
    }
    if (!force && G.loadedKey === f) return;
    resetGifViewer();
    G.loadedKey = f;
    const tok = G.token;
    $('#g_gifbox').style.display = '';
    setGifInfo([['상태', 'GIF 정보 분석 중...']]);
    updateGifPlan();
    const url = EXT_RE.test(f) ? f : '/ff/file/' + encodeURIComponent(f);
    const ac = new AbortController();
    G.abort = ac;
    let buf, meta;
    try {
      const resp = await fetch(url, { signal: ac.signal });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      buf = await resp.arrayBuffer();
      if (tok !== G.token) return;
      meta = parseGifMeta(new Uint8Array(buf));
    } catch (err) {
      if (tok !== G.token || (err && err.name === 'AbortError')) return;
      await showGifFallback(url, f, null, 0, EXT_RE.test(f) ? '외부 주소 보안(CORS) 제한으로 기본 미리보기로 표시합니다. 배속·일괄 ms 변경 후 바로 출력할 수 있습니다.' : 'GIF 파일을 직접 읽지 못해 기본 미리보기로 표시합니다.');
      updateGifPlan();
      return;
    }
    if (tok !== G.token) return;
    const decoded = await G.loadBuffer(buf, meta, tok);
    if (!decoded && tok === G.token) {
      const canDecode = 'ImageDecoder' in window && await ImageDecoder.isTypeSupported('image/gif').catch(() => false);
      await showGifFallback(
        url, f, meta, buf.byteLength,
        canDecode
          ? 'GIF 타임라인 디코딩에 실패해 기본 미리보기로 표시합니다.'
          : '이 브라우저는 GIF 타임라인 탐색(ImageDecoder)을 지원하지 않아 기본 미리보기로 표시합니다.'
      );
      updateGifPlan();
    }
  }

  function syncGifVideo() {
    const f = gVal('g_in'), ext = extOf(f);
    const nonGif = !!f && !isGifSrc(f);
    const isVid = nonGif && (EXT_RE.test(f) || GIF_VIDEO_EXT.has(ext));
    $('#g_vidbox').style.display = isVid ? '' : 'none';
    $('#g_vsset').style.display = 'none';
    $('#g_veset').style.display = 'none';
    gVmsg('');
    gVid.pause();
    if (!isVid) {
      gVid.removeAttribute('src');
      gVid.load();
      return;
    }
    gVid.src = EXT_RE.test(f) ? f : '/ff/file/' + encodeURIComponent(f);
    gVid.load();
  }
  gVid.addEventListener('loadedmetadata', () => {
    const dur = isFinite(gVid.duration) ? gVid.duration : 0;
    if (dur > 0 && gVid.videoWidth > 0) {
      $('#g_vsset').style.display = '';
      $('#g_veset').style.display = '';
      if (!gVal('g_cend')) $('#g_cend').placeholder = `끝 (전체 ${fmtT(dur)})`;
      gVmsg('');
    } else if (!dur) {
      gVmsg('⚠ 길이를 알 수 없는 스트림입니다. 시작/끝 시간을 직접 입력해서 출력하거나 분할할 수 있습니다.', 'warn');
    } else {
      gVmsg('⚠ 브라우저에서 화면을 직접 재생할 수 없는 영상 코덱(HEVC/MKV 등)입니다. 임시 MP4 변환 없이 시작/끝 시간을 직접 입력해 바로 출력하거나 분할할 수 있습니다.', 'warn');
    }
  });
  gVid.addEventListener('error', () => {
    if (!gVid.getAttribute('src')) return;
    $('#g_vsset').style.display = 'none';
    $('#g_veset').style.display = 'none';
    gVmsg('⚠ 브라우저에서 직접 재생할 수 없는 형식 또는 링크입니다. 임시 MP4 변환 없이 시작/끝 시간을 직접 입력해 바로 출력하거나 분할할 수 있습니다.', 'warn');
  });
  $('#g_vsset').onclick = () => { if (isFinite(gVid.duration)) $('#g_cstart').value = fmtT(gVid.currentTime); };
  $('#g_veset').onclick = () => { if (isFinite(gVid.duration)) $('#g_cend').value = fmtT(gVid.currentTime); };
  function toggleGifConv(forceGif = false) {
    const f = gVal('g_in'), non = !!f && !isGifSrc(f);
    $('#g_convrow').style.display = non ? '' : 'none';
    $('#g_convnote').style.display = non ? '' : 'none';
    $('#g_cend').placeholder = '비우면 끝까지';
    syncGifVideo();
    syncGifViewer(forceGif);
  }
  async function deleteGifSession() {
    if (!gifSession) return;
    const sid = gifSession; gifSession = ''; gifFrames = []; gifSelected.clear();
    try { await fetch(`/api/gif/session/${sid}`, {method:'DELETE', keepalive:true}); } catch {}
  }
  function gifErrTail(job) { return (job && job.log ? job.log.split('\n').filter(Boolean).slice(-3).join(' / ') : ''); }
  const gifDlFmt = () => ($('#g_dlfmt') && $('#g_dlfmt').value === 'jpg') ? 'jpg' : 'png';
  function syncFrameDlLinks() {
    const fmtVal = gifDlFmt();
    $('#g_frames').querySelectorAll('[data-gdl]').forEach(a => {
      const name = gifFrames[+a.dataset.gdl];
      if (name && gifSession) a.href = `/api/gif/session/${gifSession}/frame/${encodeURIComponent(name)}?fmt=${fmtVal}&dl=1`;
    });
  }
  function renderGifFrames() {
    const host = $('#g_frames');
    $('#g_clear').disabled = !gifSession;
    const rangeBar = $('#g_rangebar');
    if (!gifFrames.length) {
      host.innerHTML = '';
      $('#g_archive').disabled = true;
      $('#g_archive').textContent = '선택 프레임 받기';
      if (rangeBar) rangeBar.style.display = 'none';
      $('#g_status').textContent = '아직 분할된 프레임이 없습니다.';
      return;
    }
    if (rangeBar) {
      rangeBar.style.display = '';
      $('#g_fstart').min = 1; $('#g_fstart').max = gifFrames.length; $('#g_fstart').value = 1;
      $('#g_fend').min = 1; $('#g_fend').max = gifFrames.length; $('#g_fend').value = gifFrames.length;
    }
    const fmtVal = gifDlFmt();
    host.innerHTML = gifFrames.map((name, i) => `<div class="gif-frame" data-gframe="${i}"><div class="gf-hit" data-gtoggle title="클릭하여 다운로드 선택/해제"><img loading="lazy" src="/api/gif/session/${gifSession}/frame/${encodeURIComponent(name)}"><b>프레임 ${i + 1}</b><small></small></div><a class="gf-dl" data-gdl="${i}" href="/api/gif/session/${gifSession}/frame/${encodeURIComponent(name)}?fmt=${fmtVal}&dl=1" download>⬇ 저장</a></div>`).join('');
    markGif();
  }
  function markGif() {
    $('#g_frames').querySelectorAll('[data-gframe]').forEach(b => {
      const i = +b.dataset.gframe, on = gifSelected.has(i);
      b.classList.toggle('sel', on);
      b.classList.toggle('off', !on);
      b.querySelector('small').textContent = on ? '선택됨' : '미선택';
    });
    const n = gifFrames.length, cnt = gifSelected.size;
    $('#g_archive').disabled = cnt === 0;
    $('#g_archive').textContent = cnt ? (cnt === 1 ? '선택 프레임 저장 (1장)' : `선택 프레임 ZIP 받기 (${cnt}장)`) : '선택 프레임 받기';
    if (n) $('#g_status').textContent = `${n}개 프레임 중 ${cnt}개 선택됨 · 서버 임시 저장`;
  }
  function calcGifPlan(delays, origDelays) {
    const speed = gifSpeed(), n = delays.length;
    const durs = delays.map(d => d / speed);
    return { speed, n, edited: delays.filter((v, i) => v !== origDelays[i]).length, origSec: origDelays.reduce((a, b) => a + b, 0) / 1000, newSec: durs.reduce((a, b) => a + b, 0) / 1000, minMs: Math.min(...durs) };
  }
  function updateGifPlan() {
    if (G.frames) {
      const p = calcGifPlan(G.delays, G.origDelays);
      let t = `바로 출력 · 전체 ${p.n} 프레임 · 배속 ×${+p.speed.toFixed(2)}\n예상 재생 시간 ${p.newSec.toFixed(2)}초 (원본 ${p.origSec.toFixed(2)}초) · 프레임 최소 표시 ${Math.round(p.minMs)}ms` + (p.edited ? ` · ms 수정 ${p.edited}프레임` : '');
      if (p.minMs < 20) t += '\n⚠ 표시 시간이 20ms 미만인 프레임이 있습니다. 브라우저는 이를 100ms로 재생할 수 있으니 배속을 낮추거나 ms를 늘리세요.';
      $('#g_prev').textContent = t;
      refreshGifMetaBar();
      return;
    }
    const f = gVal('g_in'), sp = gifSpeed();
    if (isGifSrc(f)) {
      $('#g_prev').textContent = `바로 출력 · 배속 ×${+sp.toFixed(2)}` + (G.fallbackMs ? ` · 전체 ${G.fallbackMs}ms 지정` : ' · 원본 프레임 시간 유지');
      return;
    }
    if (f) {
      const fps = Math.max(1, Math.min(50, +gVal('g_cfps') || 15));
      $('#g_prev').textContent = `영상/이미지 바로 GIF 변환 출력 · 추출 ${fps}fps · 배속 ×${+sp.toFixed(2)}` + (G.fallbackMs ? ` · 프레임당 ${G.fallbackMs}ms` : '');
      return;
    }
    $('#g_prev').textContent = 'GIF·영상 파일을 선택하면 분할 없이 바로 속도를 편집해 출력할 수 있습니다.';
  }
  async function loadGifFrames() {
    if (!gifSession) return false;
    const r = await fetch(`/api/gif/session/${gifSession}/frames`);
    if (!r.ok) return false;
    const d = await r.json(); gifFrames = d.frames || []; gifSelected = new Set(gifFrames.map((_, i) => i)); renderGifFrames();
    return d;
  }
  function setGifSel(fn) { gifSelected = new Set(gifFrames.map((_, i) => i).filter(fn)); markGif(); }
  $('#g_extract').onclick = async () => {
    const input = gVal('g_in'); if (!input) { alert('입력 파일을 선택하세요.'); return; }
    if (gifBusy) return;
    const nonGif = !isGifSrc(input);
    let startStr = '', endStr = '';
    if (nonGif) {
      const sVal = parseT(gVal('g_cstart'));
      const eVal = parseT(gVal('g_cend'));
      if (Number.isNaN(sVal)) { alert('시작 시간 형식이 올바르지 않습니다. (예: 0, 90, 1:30.5)'); return; }
      if (Number.isNaN(eVal)) { alert('끝 시간 형식이 올바르지 않습니다. (예: 10, 1:30.5)'); return; }
      if (sVal != null && eVal != null && eVal <= sVal) { alert('끝 시간은 시작 시간보다 뒤여야 합니다.'); return; }
      startStr = gVal('g_cstart');
      endStr = gVal('g_cend');
    }
    gifBusy = true;
    await deleteGifSession(); renderGifFrames();
    gifSession = newGifSession();
    $('#g_done').textContent = ''; $('#g_status').textContent = !nonGif ? '서버 임시 폴더에 프레임을 분할하고 있습니다...' : '선택 구간을 임시 GIF로 변환한 뒤 프레임을 분할하고 있습니다...';
    const body = { input, fps: +gVal('g_cfps') || 15, width: +gVal('g_cw'), start: startStr, end: endStr };
    try {
      const r = await fetch(`/api/gif/session/${gifSession}/extract`, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if (!r.ok) { $('#g_status').textContent = (await r.json()).error || '프레임 분할을 시작하지 못했습니다.'; gifSession = ''; gifBusy = false; return; }
      gifExtractJob = (await r.json()).id; clearTimeout(pollTimer); poll();
    } catch { $('#g_status').textContent = '서버에 연결하지 못했습니다.'; gifSession = ''; gifBusy = false; return; }
    const watch = async () => {
      try {
        const jobs = await (await fetch('/api/ff/jobs')).json();
        const job = jobs.find(j => j.id === gifExtractJob);
        if (!job || job.status === 'queued' || job.status === 'running') {
          if (job && job.status === 'running') $('#g_status').textContent = `분할 중... ${job.progress}%`;
          setTimeout(watch, 700); return;
        }
        gifBusy = false;
        if (job.status === 'done') {
          const d = await loadGifFrames();
          if (d) $('#g_status').textContent = `프레임 ${gifFrames.length}개 분할 완료 · 원하는 프레임을 선택해 저장하세요.`;
          else $('#g_status').textContent = '분할 결과를 불러오지 못했습니다.';
        } else { gifSession = ''; renderGifFrames(); $('#g_status').textContent = (job.status === 'cancelled' ? '프레임 분할이 취소되었습니다.' : '프레임 분할 실패: ' + (gifErrTail(job) || '작업 내역의 로그를 확인하세요.')); }
      } catch { setTimeout(watch, 1500); }
    };
    watch();
  };
  $('#g_archive').onclick = () => {
    if (!gifSession || !gifFrames.length || !gifSelected.size) return;
    const chosen = [...gifSelected].sort((a, b) => a - b), fmtVal = gifDlFmt();
    if (chosen.length === 1) {
      const a = document.createElement('a');
      a.href = `/api/gif/session/${gifSession}/frame/${encodeURIComponent(gifFrames[chosen[0]])}?fmt=${fmtVal}&dl=1`;
      a.download = '';
      document.body.appendChild(a); a.click(); a.remove();
      $('#g_status').textContent = `${chosen[0] + 1}번 프레임(${fmtVal.toUpperCase()}) 다운로드를 요청했습니다.`;
      return;
    }
    const form = document.createElement('form');
    form.method = 'POST'; form.action = `/api/gif/session/${gifSession}/archive`;
    const addField = (k, val) => { const inp = document.createElement('input'); inp.type = 'hidden'; inp.name = k; inp.value = val; form.appendChild(inp); };
    addField('fmt', fmtVal);
    addField('indices', chosen.join(','));
    document.body.appendChild(form); form.submit(); form.remove();
    $('#g_status').textContent = `선택한 ${chosen.length}개 프레임(${fmtVal.toUpperCase()}) ZIP 다운로드를 요청했습니다.`;
  };
  if ($('#g_dlfmt')) $('#g_dlfmt').addEventListener('change', syncFrameDlLinks);
  $('#g_clear').onclick = async () => { await deleteGifSession(); renderGifFrames(); $('#g_status').textContent = '서버 임시 프레임을 삭제했습니다.'; };
  $('#g_frames').onclick = e => {
    if (e.target.closest('[data-gdl]')) return;
    const b = e.target.closest('[data-gtoggle]'); if (!b) return;
    const i = +b.closest('[data-gframe]').dataset.gframe;
    gifSelected.has(i) ? gifSelected.delete(i) : gifSelected.add(i);
    markGif();
  };
  const clampMs = (v, d = 100) => Math.max(10, Math.min(60000, Math.round((parseFloat(v) || d) / 10) * 10));
  $('#g_msapply').onclick = () => {
    const v = clampMs(gVal('g_msall'), 20);
    if (G.frames) {
      G.delays = G.delays.map(() => v);
      rebuildGifTiming();
      $('#g_done').textContent = `전체 ${G.frames}프레임 표시 시간을 ${v}ms로 적용했습니다.`;
      return;
    }
    if (gVal('g_in')) {
      G.fallbackMs = v;
      updateGifPlan();
      $('#g_done').textContent = `전체 프레임 표시 시간을 ${v}ms로 지정했습니다.`;
      return;
    }
    alert('먼저 입력 파일을 선택하세요.');
  };
  $('#g_msreset').onclick = () => {
    if (G.frames) {
      G.delays = [...G.origDelays];
      rebuildGifTiming();
      $('#g_done').textContent = '프레임 표시 시간을 원본으로 되돌렸습니다.';
      return;
    }
    G.fallbackMs = null;
    updateGifPlan();
  };
  $('#g_all').onclick = () => { setGifSel(() => true); };
  $('#g_none').onclick = () => { gifSelected.clear(); markGif(); };
  $('#g_invert').onclick = () => { setGifSel(i => !gifSelected.has(i)); };
  $('#g_odd').onclick = () => { setGifSel(i => i % 2 === 0); };
  $('#g_even').onclick = () => { setGifSel(i => i % 2 === 1); };
  $('#g_nthgo').onclick = () => { const m = Math.max(2, Math.min(50, +gVal('g_nth') || 3)); setGifSel(i => i % m === 0); };
  $('#g_range_apply').onclick = () => {
    if (!gifFrames.length) return;
    const n = gifFrames.length;
    const s = clamp(parseInt(gVal('g_fstart'), 10) || 1, 1, n);
    const e = clamp(parseInt(gVal('g_fend'), 10) || n, s, n);
    $('#g_fstart').value = s; $('#g_fend').value = e;
    setGifSel(i => (i + 1) >= s && (i + 1) <= e);
  };
  $('#g_range_reset').onclick = () => {
    if (!gifFrames.length) return;
    $('#g_fstart').value = 1; $('#g_fend').value = gifFrames.length;
    setGifSel(() => true);
  };
  if ($('#g_resclose')) $('#g_resclose').onclick = resetGifResult;
  if ($('#g_resuse')) {
    $('#g_resuse').onclick = () => {
      if (!gifResultName || !ALL.some(f => f.name === gifResultName)) return;
      $('#g_in').value = gifResultName;
      $('#g_in').dispatchEvent(new Event('change'));
      $('#g_gifbox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
  }
  $('#g_run').onclick = async () => {
    const input = gVal('g_in'), out = gVal('g_out');
    if (!input) { alert('입력 파일을 선택하세요.'); return; }
    if (!out) { alert('출력 파일명을 지정하세요.'); return; }
    if (!/\.gif$/i.test(out)) { alert('출력 파일명은 .gif 확장자로 지정하세요.'); return; }
    const nonGif = !isGifSrc(input);
    let startStr = '', endStr = '';
    if (nonGif) {
      const sVal = parseT(gVal('g_cstart')), eVal = parseT(gVal('g_cend'));
      if (Number.isNaN(sVal)) { alert('시작 시간 형식이 올바르지 않습니다. (예: 0, 90, 1:30.5)'); return; }
      if (Number.isNaN(eVal)) { alert('끝 시간 형식이 올바르지 않습니다. (예: 10, 1:30.5)'); return; }
      if (sVal != null && eVal != null && eVal <= sVal) { alert('끝 시간은 시작 시간보다 뒤여야 합니다.'); return; }
      startStr = gVal('g_cstart'); endStr = gVal('g_cend');
    }
    const usedCustomDir = !!selectedOutputDir;
    const localOrig = !EXT_RE.test(input) ? ALL.find(x => x.name === input) : null;
    const origBytes = isGifSrc(input) ? (G.bytes || (localOrig ? localOrig.size : 0)) : 0;
    const body = applyOutputDir({
      program: 'ffmpeg', input, output: out,
      delays: G.frames ? G.delays : null, ms_all: G.frames ? null : G.fallbackMs,
      speed: gifSpeed(), width: gVal('g_width'), colors: +gVal('g_colors'),
      opt: gVal('g_opt'), dither: gVal('g_dither'), loop: $('#g_loop').checked,
      start: startStr, end: endStr, fps: +gVal('g_cfps') || 15,
    });
    const r = await fetch('/api/gif/encode-direct', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if (!r.ok) { alert((await r.json()).error || '인코딩 작업을 시작하지 못했습니다.'); return; }
    const {id} = await r.json();
    resetGifResult();
    const tok = gifResultToken;
    clearTimeout(pollTimer); poll(); $('#g_done').textContent = 'GIF 인코딩 중...';
    const watch = async () => {
      if (tok !== gifResultToken) return;
      try {
        const jobs = await (await fetch('/api/ff/jobs')).json(), job = jobs.find(j => j.id === id);
        if (tok !== gifResultToken) return;
        if (!job || job.status === 'queued' || job.status === 'running') {
          if (job && job.status === 'running') $('#g_done').textContent = `GIF 인코딩 중... ${job.progress}%`;
          setTimeout(watch, 1000);
          return;
        }
        if (job.status === 'done') {
          const outName = job.output_name || out;
          $('#g_done').textContent = `GIF 출력 완료: ${outName}`;
          await loadFiles();
          if (tok === gifResultToken) showGifResult(id, outName, origBytes, usedCustomDir, tok);
        } else {
          $('#g_done').textContent = 'GIF 출력이 완료되지 않았습니다: ' + (gifErrTail(job) || job.status);
        }
      } catch { if (tok === gifResultToken) setTimeout(watch, 1500); }
    };
    watch();
  };
  ['g_width','g_colors','g_opt','g_dither','g_loop','g_out','g_speed','g_cfps','g_cstart','g_cend'].forEach(id => $('#' + id).addEventListener('input', updateGifPlan));
  function loadGifUrl() {
    const s = $('#g_url').value.trim().replace(/^["']+|["']+$/g, '');
    const msg = t => { $('#g_urlmsg').textContent = t; };
    if (!s) return msg('주소를 입력하세요.');
    if (!EXT_RE.test(s)) return msg('http://, https://, rtmp://, rtsp:// 로 시작하는 공백 없는 주소만 사용할 수 있습니다.');
    $('#g_url').value = s; $('#ext_url').value = s;
    setExt(s);
    msg('✔ 외부 URL을 입력으로 지정했습니다. 바로 출력하거나 아래에서 프레임을 분할해 저장할 수 있습니다.');
  }
  $('#g_urlgo').onclick = loadGifUrl;
  $('#g_url').addEventListener('keydown', e => { if (e.key === 'Enter') loadGifUrl(); });
  $('#g_url').addEventListener('paste', () => setTimeout(loadGifUrl, 0));
  $('#g_in').addEventListener('change', async () => { await deleteGifSession(); gifBusy = false; resetGifResult(); toggleGifConv(true); $('#g_out').value = gifOutStem() + '_optimized.gif'; $('#g_done').textContent = ''; renderGifFrames(); });
  window.addEventListener('pagehide',()=>{ resetGifResult(); if (gifSession) navigator.sendBeacon(`/api/gif/session/${gifSession}/close`); });
  if ($('#g_gifbox')) $('#g_gifbox').addEventListener('pointerdown', () => { gifPreviewTarget = 'input'; });
  if ($('#g_vidbox')) $('#g_vidbox').addEventListener('pointerdown', () => { gifPreviewTarget = 'input'; });
  if ($('#g_resbox')) $('#g_resbox').addEventListener('pointerdown', () => { gifPreviewTarget = 'result'; });
  gVid.addEventListener('play', () => { gifPreviewTarget = 'input'; });
  gVid.addEventListener('pause', () => { gifPreviewTarget = 'input'; });

  /* 단축키 (입력창에 글자를 치는 중에는 동작하지 않음) */
  document.addEventListener('keydown', e => {
    if (!root.classList.contains('on')) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;

    if ($('#tab_trim').classList.contains('on')) {
      if (e.target === vid) return;
      const step = e.shiftKey ? 0.1 : 1;
      const act = {
        Space: () => (vid.paused ? vid.play() : vid.pause()),
        KeyI: setStart, KeyO: setEnd,
        ArrowLeft: () => seek(vid.currentTime - step), ArrowRight: () => seek(vid.currentTime + step),
      }[e.code];
      if (!act) return;
      e.preventDefault();
      if (e.target.tagName === 'BUTTON') e.target.blur();
      act();
      return;
    }

    if ($('#tab_gif').classList.contains('on') && e.code === 'Space') {
      const hasRes = $('#g_resbox') && $('#g_resbox').style.display !== 'none' && R.frames > 1;
      const hasGif = $('#g_gifbox') && $('#g_gifbox').style.display !== 'none' && G.frames > 1;
      const hasVid = $('#g_vidbox') && $('#g_vidbox').style.display !== 'none' && !!gVid.getAttribute('src');
      let act = null;
      if (gifPreviewTarget === 'result' && hasRes) {
        act = () => R.toggle();
      } else if (hasGif) {
        act = () => G.toggle();
      } else if (hasVid) {
        if (e.target === gVid) return;
        act = () => (gVid.paused ? gVid.play() : gVid.pause());
      } else if (hasRes) {
        act = () => R.toggle();
      }
      if (!act) return;
      e.preventDefault();
      if (e.target.tagName === 'BUTTON') e.target.blur();
      act();
    }
  });
  window.addEventListener('yt:refresh', () => { vid.pause(); gVid.pause(); pauseGifViewer(); pauseGifResult(); });
  renderTrim();

  window.addEventListener('ff:refresh', loadFiles);
  /* yt-dlp 다운로드 → FFmpeg 편집 연결: 저장 폴더로 이동 → 모든 입력에 파일 선택 → 화면/탭 전환 */
  window.addEventListener('ff:open', async e => {
    const { file, dir, tab } = e.detail || {};
    if (!file) return;
    if (dir) {
      try {
        const r = await fetch('/api/ff/cd', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: dir }) });
        if (!r.ok) { alert((await r.json().catch(() => ({}))).error || '저장 폴더로 이동하지 못했습니다.'); return; }
      } catch { alert('서버에 연결하지 못했습니다.'); return; }
    }
    await loadFiles();
    if (!ALL.some(f => f.name === file)) { alert(file + ' 파일을 작업 폴더에서 찾을 수 없습니다. (삭제되었거나 이동되었을 수 있습니다)'); return; }
    for (const id of ['b_in', 'r_in', 'p_file', 't_in']) $('#' + id).value = file;
    const gs = $('#g_in');
    if ([...gs.options].some(o => o.value === file)) { gs.value = file; gs.dispatchEvent(new Event('change')); }
    document.getElementById('sw_ff').click();   // FFmpeg 화면으로 전환
    showTab(tab || 'trim');
    if (tab === 'probe') probe();
    preview(); rprev();
    root.scrollIntoView({ block: 'start' });
  });
  loadFiles(); poll();
})();
