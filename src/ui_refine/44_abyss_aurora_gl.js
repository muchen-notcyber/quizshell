// [分片→ui_refine.js] 大厅 L0 时间×感光自适应 WebGL 极光与 L2 3D 磁吸几何星网｜只改分片；改完 npm run build:ui
  var AURORA_STOPS = [
    { h: 0.0, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 5.5, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 6.5, c1: [0.12, 0.24, 0.42], c2: [0.32, 0.74, 0.82], c3: [0.95, 0.78, 0.62] },
    { h: 9.0, c1: [0.76, 0.93, 0.98], c2: [0.42, 0.82, 0.90], c3: [0.98, 0.90, 0.78] },
    { h: 12.0, c1: [0.72, 0.87, 0.99], c2: [0.34, 0.64, 0.98], c3: [0.46, 0.84, 0.98] },
    { h: 17.5, c1: [0.66, 0.83, 0.98], c2: [0.34, 0.62, 0.96], c3: [0.48, 0.80, 0.96] },
    { h: 18.5, c1: [0.22, 0.26, 0.48], c2: [0.94, 0.56, 0.42], c3: [0.34, 0.56, 0.92] },
    { h: 21.5, c1: [0.14, 0.18, 0.36], c2: [0.72, 0.42, 0.46], c3: [0.22, 0.44, 0.84] },
    { h: 22.5, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] },
    { h: 24.0, c1: [0.025, 0.055, 0.13], c2: [0.10, 0.32, 0.80], c3: [0.08, 0.62, 0.78] }
  ];
  var abyssAurora = null;

  function abyssTimeGreeting(hour) {
    return hour >= 22 || hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '傍晚好';
  }

  function sampleAuroraPalette(hour) {
    hour = ((hour % 24) + 24) % 24;
    for (var i = 0; i < AURORA_STOPS.length - 1; i++) {
      var a = AURORA_STOPS[i], b = AURORA_STOPS[i + 1];
      if (hour < a.h || hour > b.h) continue;
      var t = (hour - a.h) / (b.h - a.h);
      t = t * t * (3 - 2 * t);
      var out = {};
      ['c1', 'c2', 'c3'].forEach(function (key) {
        out[key] = a[key].map(function (v, k) { return v + (b[key][k] - v) * t; });
      });
      return out;
    }
    return AURORA_STOPS[0];
  }

  function isMobilePerfTier() {
    return Boolean(typeof document !== 'undefined' && document.documentElement?.dataset?.perfTier === 'mobile');
  }

  function auroraMayRun(s) {
    return !isMobilePerfTier() && s.view.classList.contains('open') && !document.hidden && !s.suspended && !isMicroMotionReduced();
  }

  function updateAuroraPalette(s) {
    var now = new Date(), hour = now.getHours() + now.getMinutes() / 60;
    s.dark = document.body.dataset.theme === 'dark';
    s.palette = sampleAuroraPalette(hour);
    var systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = document.body.dataset.theme;
    s.bright = s.lux == null ? ((theme === 'dark' || (!theme && systemDark)) ? 0.78 : 0.98) :
      0.56 + Math.min(1, Math.max(0, Math.log10(Math.max(1, s.lux)) / 3.3)) * 0.58;
    ['c1', 'c2', 'c3'].forEach(function (key) {
      // Linear-light luminance remains below the white-text contrast budget in dark mode,
      // while light mode keeps a bright sky-ice floor regardless of wall-clock hour.
      if (s.dark) {
        s.palette[key] = s.palette[key].map(function (v) { return Math.min(v * 0.42, 0.34); });
      } else {
        var skyFloor = key === 'c1' ? [0.90, 0.95, 1.00] : key === 'c2' ? [0.76, 0.88, 0.99] : [0.84, 0.92, 1.00];
        s.palette[key] = s.palette[key].map(function (v, i) { return Math.max(v, skyFloor[i]) * 0.35 + skyFloor[i] * 0.65; });
      }
      var css = s.palette[key].map(function (v) { return Math.round(Math.min(1, v * s.bright) * 255); });
      s.view.style.setProperty('--aurora-' + key, 'rgb(' + css.join(',') + ')');
    });
    var greeting = s.view.querySelector('.study-today-head h2');
    if (greeting) greeting.textContent = abyssTimeGreeting(hour) + '，' + (loadAbyssProfile().nickname || '航行者');
  }

  function initAuroraGL(s) {
    var gl;
    try { gl = s.cv.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'low-power' }); } catch (_) {}
    if (!gl) { s.view.dataset.auroraMode = 'css'; return; }
    function shader(type, source) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, source); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) { gl.deleteShader(sh); throw Error('aurora shader'); }
      return sh;
    }
    try {
      var vs = shader(gl.VERTEX_SHADER, 'attribute vec2 a; varying vec2 v; void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}');
      var fs = shader(gl.FRAGMENT_SHADER, `
        precision mediump float;
        varying vec2 v;
        uniform float t, bright;
        uniform vec2 r;
        uniform vec3 c1, c2, c3;
        void main() {
          vec2 p = (v - 0.5) * vec2(r.x / max(r.y, 1.0), 1.0) * 1.45;
          p.x += sin(p.y * 2.0 + t * 0.42) * 0.30;
          p.y += cos(p.x * 1.8 - t * 0.35) * 0.24;
          float w1 = 0.5 + 0.5 * sin(p.x * 2.2 + p.y * 1.4 + t * 0.32);
          float w2 = 0.5 + 0.5 * cos(p.y * 2.6 - p.x * 1.4 - t * 0.26);
          vec3 col = mix(c1, c2, smoothstep(0.15, 0.95, w1) * 0.72);
          col = mix(col, c3, smoothstep(0.35, 0.95, w2) * 0.55);
          gl_FragColor = vec4(clamp(col * bright, 0.0, 1.0), 1.0);
        }`);
      var pg = gl.createProgram(); gl.attachShader(pg, vs); gl.attachShader(pg, fs); gl.linkProgram(pg);
      gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(pg, gl.LINK_STATUS)) { gl.deleteProgram(pg); throw Error('aurora program'); }
      gl.useProgram(pg);
      var bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
      var loc = gl.getAttribLocation(pg, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      s.gl = gl; s.program = pg; s.uniforms = {};
      ['t','r','bright','c1','c2','c3'].forEach(function (key) { s.uniforms[key] = gl.getUniformLocation(pg, key); });
      s.view.dataset.auroraMode = 'webgl';
    } catch (_) { s.gl = null; s.view.dataset.auroraMode = 'css'; }
  }

  function resizeAurora(s) {
    var dpr = Math.min(window.devicePixelRatio || 1, 1.0);
    var glDpr = Math.min(window.devicePixelRatio || 1, 0.72);
    s.w = Math.max(1, s.view.clientWidth); s.h = Math.max(1, s.view.clientHeight);
    s.cv.width = Math.max(1, Math.floor(s.w * glDpr));
    s.cv.height = Math.max(1, Math.floor(s.h * glDpr));
    s.mesh.width = Math.max(1, Math.floor(s.w * dpr));
    s.mesh.height = Math.max(1, Math.floor(s.h * dpr));
    if (s.gl) s.gl.viewport(0, 0, s.cv.width, s.cv.height);
    if (s.ctx) s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var count = window.innerWidth <= 767 ? 24 : 44;
    if (s.stars.length !== count) s.stars = Array.from({ length: count }, function () {
      var z = 0.28 + Math.random() * 0.72;
      return { x: Math.random(), y: Math.random(), z: z, vx: (Math.random() - 0.5) * 0.00045 * z, vy: (Math.random() - 0.5) * 0.00045 * z };
    });
  }

  function drawAurora(s, ms, moving) {
    if (s.gl && !s.gl.isContextLost()) {
      var gl = s.gl, u = s.uniforms;
      gl.useProgram(s.program); gl.uniform1f(u.t, ms * 0.001); gl.uniform1f(u.bright, s.bright);
      gl.uniform2f(u.r, s.cv.width, s.cv.height);
      ['c1','c2','c3'].forEach(function (key) { gl.uniform3fv(u[key], s.palette[key]); });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    if (!s.ctx) return;
    var ctx = s.ctx, w = s.w, h = s.h;
    ctx.clearRect(0, 0, w, h);
    s.smx += (s.mx - s.smx) * 0.08; s.smy += (s.my - s.smy) * 0.08;
    var points = s.stars.map(function (star) {
      if (moving) {
        star.x += star.vx; star.y += star.vy;
        if (star.x < -0.05 || star.x > 1.05) star.vx *= -1;
        if (star.y < -0.05 || star.y > 1.05) star.vy *= -1;
      }
      return { x: (star.x - (s.smx - 0.5) * 0.09 * star.z) * w, y: (star.y - (s.smy - 0.5) * 0.09 * star.z) * h, z: star.z };
    });
    var rgb = s.dark ? '130,195,255' : '37,99,199';
    var len = points.length;
    for (var i = 0; i < len; i++) {
      var a = points[i];
      for (var j = i + 1; j < len; j++) {
        var b = points[j];
        if (Math.abs(a.z - b.z) > 0.35) continue;
        var dx = a.x - b.x, dy = a.y - b.y;
        var z = (a.z + b.z) * 0.5, max = 95 + z * 65;
        var d2 = dx * dx + dy * dy;
        if (d2 >= max * max) continue;
        var dist = Math.sqrt(d2);
        ctx.strokeStyle = 'rgba(' + rgb + ',' + (1 - dist / max) * z * (s.dark ? 0.42 : 0.30) + ')';
        ctx.lineWidth = 0.6 + z * 0.8;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      if (s.pointer) {
        var pdx = a.x - s.smx * w, pdy = a.y - s.smy * h;
        var pd2 = pdx * pdx + pdy * pdy;
        if (pd2 < 32400) {
          var pdist = Math.sqrt(pd2);
          ctx.strokeStyle = 'rgba(' + (s.dark ? '61,213,152' : '15,138,104') + ',' + (1 - pdist / 180) * a.z * 0.72 + ')';
          ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(s.smx * w, s.smy * h); ctx.stroke();
        }
      }
      ctx.fillStyle = 'rgba(' + rgb + ',' + (0.22 + a.z * (s.dark ? 0.72 : 0.58)) + ')';
      ctx.beginPath(); ctx.arc(a.x, a.y, 1.0 + a.z * 2.8, 0, Math.PI * 2); ctx.fill();
    }
  }

  function stopAurora(s) {
    if (s.raf) cancelAnimationFrame(s.raf);
    if (s.ptrRaf) cancelAnimationFrame(s.ptrRaf);
    if (s.resizeRaf) cancelAnimationFrame(s.resizeRaf);
    s.raf = 0; s.ptrRaf = 0; s.resizeRaf = 0; s.ptrPt = null;
    s.viewRect = null; s.heroRect = null; s.heroEl = null;
    clearInterval(s.minute); s.minute = 0;
    s.view.dataset.auroraRunning = 'false';
    if (s.sensor) { try { s.sensor.stop(); } catch (_) {} }
    s.pointer = false;
    s.view.querySelectorAll('.abyss-hero').forEach(function (hero) { hero.style.removeProperty('transform'); });
  }

  var AURORA_FINE_MQ = (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(hover: hover) and (pointer: fine)')
    : null;

  function ensureAbyssAurora() {
    if (abyssAurora) return abyssAurora;
    var view = $('abyss-home-view');
    if (!view || typeof view.prepend !== 'function') return null;
    var bg = document.createElement('div'); bg.className = 'abyss-depth-scene'; bg.setAttribute('aria-hidden', 'true');
    bg.innerHTML = '<canvas class="abyss-aurora-cv" aria-hidden="true"></canvas><div class="abyss-chart-layer"></div><canvas class="abyss-star-mesh-cv" aria-hidden="true"></canvas>';
    view.prepend(bg);
    var s = abyssAurora = {
      view: view, bg: bg, cv: bg.children[0], mesh: bg.children[2], stars: [],
      raf: 0, ptrRaf: 0, resizeRaf: 0, ptrPt: null, viewRect: null, heroEl: null, heroRect: null,
      minute: 0, mx: 0.5, my: 0.5, smx: 0.5, smy: 0.5, lux: null, suspended: false
    };
    s.ctx = isMobilePerfTier() ? null : s.mesh.getContext('2d');
    if (isMobilePerfTier()) {
      view.dataset.auroraMode = 'css';
    } else {
      initAuroraGL(s);
    }
    updateAuroraPalette(s);
    s.cv.addEventListener('webglcontextlost', function (e) { e.preventDefault(); s.gl = null; view.dataset.auroraMode = 'css'; });
    s.cv.addEventListener('webglcontextrestored', function () { initAuroraGL(s); resizeAurora(s); syncAbyssAurora(); });
    function clearAuroraRects() {
      s.viewRect = null;
      s.heroRect = null;
    }
    function flushAuroraPointer() {
      s.ptrRaf = 0;
      var pt = s.ptrPt;
      if (!pt || !auroraMayRun(s)) return;
      var r = s.viewRect || (s.viewRect = view.getBoundingClientRect());
      if (r.width && r.height) {
        s.mx = (pt.x - r.left) / r.width;
        s.my = (pt.y - r.top) / r.height;
        s.pointer = true;
      }
      var hero = pt.hero;
      if (!hero || !hero.isConnected) {
        s.heroEl = null;
        s.heroRect = null;
        return;
      }
      if (s.heroEl !== hero) {
        s.heroEl = hero;
        s.heroRect = null;
      }
      var hr = s.heroRect || (s.heroRect = hero.getBoundingClientRect());
      if (!hr.width || !hr.height) return;
      var x = Math.max(0, Math.min(1, (pt.x - hr.left) / hr.width));
      var y = Math.max(0, Math.min(1, (pt.y - hr.top) / hr.height));
      hero.style.transform = 'rotateX(' + ((0.5 - y) * 7).toFixed(2) + 'deg) rotateY(' + ((x - 0.5) * 9).toFixed(2) + 'deg)';
    }
    view.addEventListener('pointermove', function (e) {
      if (!auroraMayRun(s) || (AURORA_FINE_MQ && !AURORA_FINE_MQ.matches)) return;
      s.ptrPt = { x: e.clientX, y: e.clientY, hero: e.target && e.target.closest ? e.target.closest('.abyss-hero') : null };
      if (!s.ptrRaf) s.ptrRaf = requestAnimationFrame(flushAuroraPointer);
    }, { passive: true });
    view.addEventListener('pointerout', function (e) {
      var hero = e.target && e.target.closest ? e.target.closest('.abyss-hero') : null;
      if (hero && !hero.contains(e.relatedTarget)) {
        if (s.heroEl === hero) { s.heroEl = null; s.heroRect = null; }
        hero.style.removeProperty('transform');
      }
    }, { passive: true });
    view.addEventListener('pointerleave', function () {
      if (s.ptrRaf) { cancelAnimationFrame(s.ptrRaf); s.ptrRaf = 0; }
      s.ptrPt = null;
      s.pointer = false; s.mx = s.my = 0.5;
      s.heroRect = null; s.heroEl = null;
    });
    window.addEventListener('scroll', clearAuroraRects, { passive: true, capture: true });
    window.addEventListener('resize', function () {
      clearAuroraRects();
      if (!view.classList.contains('open') || s.resizeRaf) return;
      s.resizeRaf = requestAnimationFrame(function () {
        s.resizeRaf = 0;
        if (view.classList.contains('open')) { resizeAurora(s); if (!s.raf) drawAurora(s, 0, false); }
      });
    }, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { stopAurora(s); return; }
      requestAnimationFrame(function () { if (!document.hidden) syncAbyssAurora(); });
    });
    window.addEventListener('pagehide', function () { s.suspended = true; stopAurora(s); });
    window.addEventListener('pageshow', function () {
      s.suspended = false;
      requestAnimationFrame(function () { if (!document.hidden) syncAbyssAurora(); });
    });
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.addEventListener) reduced.addEventListener('change', syncAbyssAurora);
    else reduced.addListener(syncAbyssAurora);
    var system = window.matchMedia('(prefers-color-scheme: dark)');
    if (system.addEventListener) system.addEventListener('change', syncAbyssAurora);
    new MutationObserver(syncAbyssAurora).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
    new MutationObserver(syncAbyssAurora).observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
    if ('AmbientLightSensor' in window) {
      try {
        s.sensor = new window.AmbientLightSensor();
        s.sensor.addEventListener('reading', function () { if (s.sensor && Number.isFinite(s.sensor.illuminance)) { s.lux = Math.max(0, s.sensor.illuminance); updateAuroraPalette(s); } });
        s.sensor.addEventListener('error', function () { try { s.sensor.stop(); } catch (_) {} s.sensor = null; s.lux = null; updateAuroraPalette(s); });
      } catch (_) { s.sensor = null; }
    }
    return s;
  }

  function syncAbyssAurora() {
    var s = ensureAbyssAurora();
    if (!s) return;
    if (!auroraMayRun(s)) {
      stopAurora(s);
      if (s.view.classList.contains('open') && !document.hidden && !s.suspended) {
        bindHeatRipple();
        updateAuroraPalette(s);
      }
      return;
    }
    bindHeatRipple();
    var chart = s.bg.querySelector('.abyss-chart-layer');
    s.view.querySelectorAll('.abyss-hero > .abyss-hero-contour, .abyss-hero > .abyss-hero-compass').forEach(function (svg) {
      chart.querySelector('.' + svg.classList[0])?.remove(); chart.appendChild(svg);
    });
    s.view.querySelectorAll('.abyss-hero, .abyss-tabbar').forEach(function (el) { el.classList.add('lg-fresnel-rim'); });
    document.querySelector('.bottom-dock-inner')?.classList.add('lg-fresnel-rim');
    updateAuroraPalette(s);
    if (s.raf) return;
    resizeAurora(s);
    if (s.sensor) { try { s.sensor.start(); } catch (_) { s.sensor = null; s.lux = null; updateAuroraPalette(s); } }
    s.minute = setInterval(function () { updateAuroraPalette(s); }, 60000);
    s.view.dataset.auroraRunning = 'true';
    s.lastFrame = 0;
    function tick(ms) {
      s.raf = 0;
      if (!auroraMayRun(s)) { stopAurora(s); return; }
      if (!s.lastFrame || ms - s.lastFrame >= 32) {
        s.lastFrame = ms;
        drawAurora(s, ms, true);
      }
      s.raf = requestAnimationFrame(tick);
    }
    s.raf = requestAnimationFrame(tick);
  }


  var abyssEmptyWave = null;
  var abyssEmptyWaveBound = false;
  function syncEmptyWave() {
    var app = getApp(), shell = $('shell-empty-state'), view = $('abyss-home-view');
    var emptyHome = view?.classList.contains('open') && view.querySelector('.is-abyss-empty-surface');
    var host = emptyHome || (shell && shell.offsetParent && shell);
    var noBanks = app && Array.isArray(app.banks) && app.banks.length === 0;
    if (!noBanks || !host) {
      if (abyssEmptyWave) { cancelAnimationFrame(abyssEmptyWave.raf); abyssEmptyWave.cv.remove(); abyssEmptyWave.host.classList.remove('abyss-empty-wave-host'); abyssEmptyWave = null; }
      return;
    }
    var s = abyssEmptyWave;
    if (!s || s.host !== host || !s.cv.isConnected) {
      if (s) { cancelAnimationFrame(s.raf); s.cv.remove(); s.host.classList.remove('abyss-empty-wave-host'); }
      var cv = document.createElement('canvas'); cv.className = 'abyss-empty-wave-cv'; cv.setAttribute('aria-hidden', 'true');
      var ctx = cv.getContext('2d'); if (!ctx) return;
      host.classList.add('abyss-empty-wave-host'); host.prepend(cv);
      s = abyssEmptyWave = { host: host, cv: cv, ctx: ctx, raf: 0, mx: -999, my: -999 };
    }
    cancelAnimationFrame(s.raf); s.raf = 0;
    var w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight), dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    s.rect = null;
    s.cv.width = Math.floor(w * dpr); s.cv.height = Math.floor(h * dpr); s.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    function draw(ms) {
      s.raf = 0;
      if (abyssEmptyWave !== s || getApp()?.banks?.length) { syncEmptyWave(); return; }
      var t = ms * 0.0015, ctx = s.ctx, rgb = document.body.dataset.theme === 'dark' ? '99,164,255' : '37,99,199';
      ctx.clearRect(0, 0, w, h);
      for (var y = 11; y < h; y += 22) for (var x = 11; x < w; x += 22) {
        var wave = Math.sin(x * 0.022 + t) * Math.cos(y * 0.028 - t * 0.7);
        var boost = Math.max(0, 1 - Math.hypot(x - s.mx, y - s.my) / 140);
        var rad = 1.4 + Math.max(0, wave) * 2.1 + boost * 3.0;
        var alpha = 0.16 + Math.max(0, wave) * 0.34 + boost * 0.5;
        ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(2) + ')';
        ctx.beginPath(); ctx.arc(x, y - boost * 5, rad, 0, Math.PI * 2); ctx.fill();
      }
      if (!document.hidden && !isMicroMotionReduced() && host.offsetParent) s.raf = requestAnimationFrame(draw);
    }
    if (!document.hidden) draw(0);
  }

  function initEmptyWave() {
    if (abyssEmptyWaveBound) return;
    abyssEmptyWaveBound = true;
    var shell = $('shell-empty-state');
    if (shell) new MutationObserver(syncEmptyWave).observe(shell, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('pointermove', function (e) {
      var s = abyssEmptyWave;
      if (!s || !s.host.contains(e.target) || isMicroMotionReduced()) return;
      var r = s.rect || (s.rect = s.cv.getBoundingClientRect());
      s.mx = e.clientX - r.left; s.my = e.clientY - r.top;
    }, { passive: true });
    document.addEventListener('pointerout', function (e) {
      var s = abyssEmptyWave;
      if (s && s.host.contains(e.target) && !s.host.contains(e.relatedTarget)) s.mx = s.my = -999;
    }, { passive: true });
    document.addEventListener('visibilitychange', syncEmptyWave);
    window.addEventListener('resize', function () {
      if (abyssEmptyWave) abyssEmptyWave.rect = null;
      syncEmptyWave();
    }, { passive: true });
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reduced.addEventListener) reduced.addEventListener('change', syncEmptyWave);
    else reduced.addListener(syncEmptyWave);
    syncEmptyWave();
  }
