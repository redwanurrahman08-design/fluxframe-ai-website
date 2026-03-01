/* =========================================================
   FluxFrame AI — script.js (FINAL / FULL)
   ---------------------------------------------------------
   ✅ Browser-made real videos (FREE):
   - Canvas animation + captions + transitions
   - Exports .webm (best on Chrome/Edge desktop)

   ✅ AI-made videos (via your backend):
   - Calls Render backend job API
   - Polls status until complete
   - Shows final MP4 from /api/video/...

   Backend base URL (YOUR REAL ONE):
   https://fluxframe-ai-backend-m9yk.onrender.com
   Health check:
   https://fluxframe-ai-backend-m9yk.onrender.com/health
   ========================================================= */

/* =========================
   CONFIG
   ========================= */
const AI_BACKEND_ORIGIN = "https://fluxframe-ai-backend-m9yk.onrender.com";
const AI_POLL_INTERVAL_MS = 2000;
const AI_TIMEOUT_MS = 1000 * 60 * 25; // 25 min

const SAMPLE_PROMPT = `Create a 30-second vertical (9:16) neon-cyber short story video for Instagram Reels.

Style:
Dark futuristic city, neon cyan + neon pink glow, clean bold typography, subtle glitch transitions, smooth slow zoom motion, high contrast. Captions ON.

Audio:
Tense futuristic beat. Add soft glitch swooshes on scene cuts.

Story title (show briefly): “10 Seconds Ahead”

SCENE 1 (Hook)
On-screen text (big): “I FOUND A COIN…”
On-screen text (big): “IT SHOWS THE NEXT 10 SECONDS”
Visual: close-up of a glowing coin spinning over a neon grid street.
Caption/VO line: “I found a coin that shows the next ten seconds.”

SCENE 2 (Proof / First test)
On-screen text: “TEST #1”
Visual: coffee shop neon sign; a cup starts to tip in slow motion.
Caption/VO line: “The coin flashed: a cup falling. I caught it before it hit.”

SCENE 3 (Problem)
On-screen text: “TEST #2”
Visual: crowded neon alley; a hand reaches into a stranger’s pocket.
Caption/VO line: “Then it showed a pickpocket. I grabbed the thief’s wrist.”

SCENE 4 (Twist)
On-screen text (big): “YOU WEREN’T SUPPOSED TO SEE THAT.”
Visual: the thief turns—eyes reflect neon; the coin glitches in your hand.
Caption/VO line: “He whispered, ‘You weren’t supposed to see that.’ The coin got cold.”

SCENE 5 (Ending)
On-screen text (big): “THE COIN SHOWED… ME.”
On-screen text (small): “Do I flip it again?”
On-screen text (CTA): “FOLLOW FOR PART 2”
Visual: coin reflection reveals your face for a split second; hard glitch cut to black.
Caption/VO line: “The coin showed me—dropping it. I didn’t. Not this time.”`;

/* =========================
   Internal setup
   ========================= */
function normalizeApiBase(origin) {
  const o = (origin || "").trim().replace(/\/+$/, "");
  if (!o) return "";
  return o.endsWith("/api") ? o : (o + "/api");
}
const AI_API_BASE = normalizeApiBase(AI_BACKEND_ORIGIN);

let lastBlobUrl = null;
let currentCancelToken = null;

function $(id) { return document.getElementById(id); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function escapeHtml(str) {
  return (str || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function countWords(text) {
  const t = (text || "").trim();
  if (!t) return 0;
  return t.split(/\s+/).filter(Boolean).length;
}

function getQueryParam(name) {
  const url = new URL(window.location.href);
  return url.searchParams.get(name);
}

function setOutput(html) {
  const out = $("output");
  if (out) out.innerHTML = html;
}

/* =========================================================
   Inject mode selector (no need to edit HTML)
   ========================================================= */
function ensureModeSelector() {
  const promptEl = $("prompt");
  if (!promptEl) return null;
  if ($("ff_mode")) return $("ff_mode");

  const hasAi = !!AI_API_BASE && AI_API_BASE.startsWith("http");

  const wrap = document.createElement("div");
  wrap.className = "brandkit";
  wrap.style.marginTop = "0px";
  wrap.style.marginBottom = "12px";

  wrap.innerHTML = `
    <div class="label">Generation mode</div>
    <div class="help">Browser mode is free. AI mode uses your backend (Render) to generate an MP4.</div>

    <div class="row2" style="margin-top:10px;">
      <div class="field" style="margin-top:0;">
        <div class="help">Mode</div>
        <select id="ff_mode">
          <option value="browser">Browser (FREE) — exports .webm</option>
          <option value="ai" ${hasAi ? "" : "disabled"}>AI backend — exports .mp4</option>
        </select>
      </div>

      <div class="field" style="margin-top:0;">
        <div class="help">AI API</div>
        <input id="ff_ai_status" type="text" readonly value="${hasAi ? escapeHtml(AI_API_BASE) : "AI disabled"}" />
      </div>
    </div>

    <div class="tiny" style="margin-top:10px;">
      ${hasAi ? "AI enabled. Render free tier may be slow on the first request (waking up)." : "AI disabled."}
    </div>
  `;

  promptEl.parentNode.insertBefore(wrap, promptEl);

  const modeSel = $("ff_mode");
  const qp = (getQueryParam("mode") || "").toLowerCase();
  const saved = localStorage.getItem("ff_mode") || "";
  const initial = (qp === "ai" || qp === "browser") ? qp : (saved || "browser");
  modeSel.value = initial;

  modeSel.addEventListener("change", () => localStorage.setItem("ff_mode", modeSel.value));
  return modeSel;
}

/* =========================================================
   Browser Mode: storyboard
   ========================================================= */
function normalizeLines(prompt) {
  return (prompt || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

function buildScenes(prompt, durationSec) {
  const lines = normalizeLines(prompt);
  const content = lines
    .filter(l => !/^(hook|main|proof|cta)\b/i.test(l))
    .filter(l => l.length >= 6);

  const minScenes = 4;
  const maxScenes = 9;
  const targetScenes = clamp(Math.round(durationSec / 12), minScenes, maxScenes);

  let texts = [];
  if (content.length >= minScenes) {
    const chunkSize = Math.max(1, Math.ceil(content.length / targetScenes));
    for (let i = 0; i < content.length; i += chunkSize) {
      texts.push(content.slice(i, i + chunkSize).join(" "));
      if (texts.length >= targetScenes) break;
    }
  } else if (content.length) {
    texts = content.slice(0, minScenes);
  } else {
    texts = [
      "FluxFrame AI turns prompts into videos.",
      "Scene-based generation with captions and motion design.",
      "30–120 seconds. Up to 2500 words. Platform-ready formats.",
      "Generate your next video with FluxFrame AI."
    ];
  }

  const titles = ["Hook", "Value", "Features", "Proof", "CTA", "Export", "Format", "Brand", "Finish"];

  const n = Math.max(minScenes, texts.length);
  const seg = durationSec / n;

  const timed = Array.from({ length: n }).map((_, i) => ({
    tStart: i * seg,
    tEnd: (i + 1) * seg,
    title: titles[i] || `Scene ${i + 1}`,
    text: texts[i] || texts[texts.length - 1] || ""
  }));

  timed[0].title = "Hook";
  timed[timed.length - 1].title = "CTA";

  const storyboard = timed.map(s => ({
    t: Math.floor(s.tStart),
    title: s.title,
    note: s.text.slice(0, 120) + (s.text.length > 120 ? "…" : "")
  }));

  return { timed, storyboard };
}

function sceneIndexAtTime(t, scenes) {
  for (let i = 0; i < scenes.length; i++) {
    if (t >= scenes[i].tStart && t < scenes[i].tEnd) return i;
  }
  return scenes.length - 1;
}

/* =========================================================
   Browser Mode: rendering visuals
   ========================================================= */
function pickCanvasSize(aspectRatio) {
  if (aspectRatio === "16:9") return { w: 1280, h: 720 };
  if (aspectRatio === "1:1") return { w: 960, h: 960 };
  return { w: 720, h: 1280 }; // 9:16
}

function pickMimeType() {
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm"
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" &&
        MediaRecorder.isTypeSupported &&
        MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

function hexToRgb(hex) {
  const h = (hex || "").trim();
  const m = h.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return { r: 255, g: 255, b: 255 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgba({ r, g, b }, a) { return `rgba(${r},${g},${b},${a})`; }

function paletteFrom(style, primaryHex, secondaryHex) {
  const p = hexToRgb(primaryHex || "#22D3EE");
  const s = hexToRgb(secondaryHex || "#FF3DF2");
  if (style === "minimal") {
    return { primary: { r: 240, g: 240, b: 255 }, secondary: p, bgA: { r: 8, g: 9, b: 14 }, bgB: { r: 6, g: 7, b: 12 }, gridA: rgba({ r: 255, g: 255, b: 255 }, 0.04) };
  }
  if (style === "cinematic") {
    return { primary: p, secondary: s, bgA: { r: 10, g: 12, b: 24 }, bgB: { r: 2, g: 2, b: 8 }, gridA: rgba({ r: 255, g: 255, b: 255 }, 0.06) };
  }
  return { primary: p, secondary: s, bgA: { r: 10, g: 10, b: 24 }, bgB: { r: 3, g: 3, b: 12 }, gridA: rgba({ r: 255, g: 255, b: 255 }, 0.08) };
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
  const words = (text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";

  for (const w of words) {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
      if (lines.length >= maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], x, y + i * lineHeight);
}

function drawNeonFrame(ctx, W, H, t, opts) {
  const {
    durationSec,
    style,
    palette,
    brandName,
    watermarkText,
    captionsEnabled,
    sceneTitle,
    sceneText,
    transition01,
    progress01
  } = opts;

  // background gradient
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `rgb(${palette.bgA.r},${palette.bgA.g},${palette.bgA.b})`);
  g.addColorStop(1, `rgb(${palette.bgB.r},${palette.bgB.g},${palette.bgB.b})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // glow blobs
  function blob(x, y, r, col, a) {
    const grd = ctx.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, rgba(col, a));
    grd.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const wob = Math.sin(t * 0.7) * 0.5 + 0.5;
  blob(W * 0.5 + Math.sin(t * 0.35) * W * 0.08, H * 0.1, Math.min(W, H) * 0.45, palette.primary, 0.18 + wob * 0.08);
  blob(W * 0.95, H * 0.95, Math.min(W, H) * 0.55, palette.secondary, 0.10 + (1 - wob) * 0.06);
  blob(W * 0.06, H * 0.55, Math.min(W, H) * 0.45, palette.secondary, 0.08 + wob * 0.05);

  // grid
  ctx.save();
  ctx.globalAlpha = style === "minimal" ? 0.10 : 0.14;
  ctx.strokeStyle = palette.gridA;
  ctx.lineWidth = 1;
  const grid = 48;
  const offsetX = (t * 18) % grid;
  const offsetY = (t * 14) % grid;

  for (let x = -grid; x < W + grid; x += grid) {
    ctx.beginPath();
    ctx.moveTo(x + offsetX, 0);
    ctx.lineTo(x + offsetX, H);
    ctx.stroke();
  }
  for (let y = -grid; y < H + grid; y += grid) {
    ctx.beginPath();
    ctx.moveTo(0, y + offsetY);
    ctx.lineTo(W, y + offsetY);
    ctx.stroke();
  }
  ctx.restore();

  // scan line
  const scanY = ((t * 220) % (H + H * 0.35)) - H * 0.2;
  const scanGrad = ctx.createLinearGradient(0, scanY, 0, scanY + H * 0.18);
  scanGrad.addColorStop(0, rgba(palette.primary, 0));
  scanGrad.addColorStop(0.5, rgba(palette.primary, 0.14));
  scanGrad.addColorStop(1, rgba(palette.primary, 0));
  ctx.fillStyle = scanGrad;
  ctx.fillRect(0, scanY, W, H * 0.18);

  // vignette
  const vig = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.min(W, H) * 0.85);
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, "rgba(0,0,0,0.35)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);

  const pad = Math.round(Math.min(W, H) * 0.06);

  // enter transition
  const slide = (1 - transition01) * Math.min(W, H) * 0.04;
  ctx.globalAlpha = clamp(transition01 * 1.2, 0, 1);

  // occasional glitch
  const glitch = Math.random() < 0.03 ? (Math.random() * 10 - 5) : 0;

  ctx.save();
  ctx.translate(glitch + slide, 0);

  // title
  ctx.font = `900 ${Math.round(Math.min(W, H) * 0.055)}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial`;
  ctx.textBaseline = "top";
  ctx.shadowColor = rgba(palette.primary, 0.45);
  ctx.shadowBlur = 18;
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.fillText(sceneTitle || "Scene", pad, pad);

  // body
  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(255,255,255,0.78)";
  ctx.font = `700 ${Math.round(Math.min(W, H) * 0.028)}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial`;
  const maxW = W - pad * 2;
  const titleH = Math.round(Math.min(W, H) * 0.055) + 18;
  wrapText(ctx, sceneText || "", pad, pad + titleH, maxW, Math.round(Math.min(W, H) * 0.04), 7);

  // brand top-right
  if (brandName) {
    ctx.textAlign = "right";
    ctx.fillStyle = rgba(palette.secondary, 0.85);
    ctx.font = `900 ${Math.round(Math.min(W, H) * 0.022)}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial`;
    ctx.fillText(brandName, W - pad, pad + 6);
    ctx.textAlign = "left";
  }

  // captions bottom
  if (captionsEnabled) {
    const capBoxH = Math.round(Math.min(W, H) * 0.16);

    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.strokeStyle = "rgba(255,255,255,0.10)";
    ctx.lineWidth = 1;
    roundRect(ctx, pad, H - capBoxH - pad, W - pad * 2, capBoxH, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.font = `900 ${Math.round(Math.min(W, H) * 0.030)}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial`;
    ctx.textBaseline = "top";
    wrapText(ctx, sceneText || "", pad + 16, H - capBoxH - pad + 14, W - pad * 2 - 32, Math.round(Math.min(W, H) * 0.045), 3);
  }

  // watermark
  if (watermarkText) {
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = `800 ${Math.round(Math.min(W, H) * 0.018)}px ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial`;
    ctx.fillText(watermarkText, W - pad, H - pad - 4);
    ctx.textAlign = "left";
  }

  ctx.restore();
  ctx.globalAlpha = 1;

  // progress bar bottom
  const barH = 6;
  const barW = W - pad * 2;

  ctx.fillStyle = "rgba(255,255,255,0.10)";
  roundRect(ctx, pad, H - pad - barH, barW, barH, 99);
  ctx.fill();

  const grad = ctx.createLinearGradient(pad, 0, pad + barW, 0);
  grad.addColorStop(0, rgba(palette.primary, 0.85));
  grad.addColorStop(1, rgba(palette.secondary, 0.85));
  ctx.fillStyle = grad;
  roundRect(ctx, pad, H - pad - barH, barW * clamp(progress01, 0, 1), barH, 99);
  ctx.fill();
}

/* =========================================================
   Browser Mode: generate .webm
   ========================================================= */
async function generateBrowserVideo(payload, ui, cancelToken) {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("Browser export not supported here. Use Chrome/Edge desktop.");
  }
  if (!HTMLCanvasElement.prototype.captureStream) {
    throw new Error("Browser export not supported (captureStream missing). Use Chrome/Edge desktop.");
  }

  const { w: W, h: H } = pickCanvasSize(payload.aspectRatio);
  const fps = 30;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;

  ui.previewWrap.innerHTML = "";
  canvas.style.width = "100%";
  canvas.style.borderRadius = "16px";
  canvas.style.border = "1px solid rgba(255,255,255,0.10)";
  ui.previewWrap.appendChild(canvas);

  const ctx2d = canvas.getContext("2d", { alpha: false });
  const { timed, storyboard } = buildScenes(payload.prompt, payload.durationSec);
  const pal = paletteFrom(payload.style, payload.brandKit?.primaryColor, payload.brandKit?.secondaryColor);

  const canvasStream = canvas.captureStream(fps);
  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(canvasStream, mimeType ? { mimeType } : undefined);

  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

  const jobId = "ff_browser_" + Math.random().toString(36).slice(2, 10);
  ui.jobId.textContent = jobId;
  ui.status.textContent = "rendering";

  const startedAt = performance.now();
  let running = true;

  function loop() {
    if (!running) return;
    if (cancelToken.cancelled) { running = false; return; }

    const now = performance.now();
    const t = (now - startedAt) / 1000;
    const progress01 = clamp(t / payload.durationSec, 0, 1);

    ui.progressText.textContent = `${Math.round(progress01 * 100)}%`;
    ui.progressBarInner.style.width = `${Math.round(progress01 * 100)}%`;

    const idx = sceneIndexAtTime(t, timed);
    const sc = timed[idx];
    const localT = t - sc.tStart;
    const transition01 = clamp(localT / 0.6, 0, 1);

    drawNeonFrame(ctx2d, W, H, t, {
      durationSec: payload.durationSec,
      style: payload.style,
      palette: pal,
      brandName: payload.brandKit?.brandName || "FluxFrame AI",
      watermarkText: payload.brandKit?.watermarkText || "",
      captionsEnabled: !!payload.captions,
      sceneTitle: sc.title,
      sceneText: sc.text,
      transition01,
      progress01
    });

    if (t >= payload.durationSec) { running = false; return; }
    requestAnimationFrame(loop);
  }

  recorder.start(1000);
  requestAnimationFrame(loop);

  // wait duration or cancel
  const waitStart = Date.now();
  while (Date.now() - waitStart < payload.durationSec * 1000) {
    if (cancelToken.cancelled) break;
    await sleep(120);
  }

  ui.status.textContent = cancelToken.cancelled ? "cancelled" : "finalizing";
  running = false;

  try { recorder.stop(); } catch (_) {}
  canvasStream.getTracks().forEach(tr => tr.stop());

  const blob = await new Promise((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || "video/webm" }));
  });

  if (cancelToken.cancelled) throw new Error("Cancelled.");

  if (lastBlobUrl) URL.revokeObjectURL(lastBlobUrl);
  const videoUrl = URL.createObjectURL(blob);
  lastBlobUrl = videoUrl;

  return {
    jobId,
    status: "complete",
    message: "Browser video complete (generated locally).",
    storyboard,
    videoUrl,
    mimeType: mimeType || "video/webm"
  };
}

/* =========================================================
   AI Mode: backend job + polling
   ========================================================= */
async function aiStartJob(payload) {
  const res = await fetch(`${AI_API_BASE}/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(await res.text());
  return await res.json(); // { jobId }
}

async function aiGetStatus(jobId) {
  const res = await fetch(`${AI_API_BASE}/status?jobId=${encodeURIComponent(jobId)}`, {
    method: "GET",
    headers: { "accept": "application/json" }
  });
  if (!res.ok) throw new Error(await res.text());
  return await res.json();
}

function renderStoryboardBox(storyboard) {
  const items = (storyboard || []).map(s => `
    <li>
      <div>
        <span style="color:rgba(255,255,255,.60)">t=${escapeHtml(String(s.t))}s</span>
        <strong style="margin-left:6px">${escapeHtml(s.title)}</strong>
      </div>
      <div class="small">${escapeHtml(s.note)}</div>
    </li>
  `).join("");
  if (!items) return "";
  return `
    <div class="output-box">
      <div style="font-weight:900; font-size:14px;">Storyboard (preview)</div>
      <ul class="list">${items}</ul>
    </div>
  `;
}

async function generateAiVideo(payload, ui, cancelToken) {
  ui.status.textContent = "queued";
  ui.progressText.textContent = "0%";
  ui.progressBarInner.style.width = "0%";

  const startedAt = Date.now();
  const start = await aiStartJob(payload);
  const jobId = start.jobId;
  ui.jobId.textContent = jobId;

  ui.previewHint.textContent =
    "AI mode: Render free tier may wake up slowly on the first request (30–90 seconds). Please wait.";

  while (true) {
    if (cancelToken.cancelled) throw new Error("Cancelled.");
    if (Date.now() - startedAt > AI_TIMEOUT_MS) throw new Error("AI timed out. Try 30s again.");

    const st = await aiGetStatus(jobId);
    const status = st.status || "rendering";
    ui.status.textContent = status;

    if (typeof st.progress01 === "number") {
      const p = clamp(st.progress01, 0, 1);
      ui.progressText.textContent = `${Math.round(p * 100)}%`;
      ui.progressBarInner.style.width = `${Math.round(p * 100)}%`;
    }

    if (status === "complete") {
      ui.progressText.textContent = "100%";
      ui.progressBarInner.style.width = "100%";

      ui.finalWrap.innerHTML = `
        ${st.message ? `<div class="output-box"><div class="small">${escapeHtml(st.message)}</div></div>` : ""}
        ${renderStoryboardBox(st.storyboard)}
        ${st.videoUrl ? `
          <div class="output-box">
            <div style="font-weight:900; font-size:14px;">Rendered video (AI)</div>
            <video controls style="width:100%; margin-top:10px; border-radius:16px; border:1px solid rgba(255,255,255,.10);">
              <source src="${escapeHtml(st.videoUrl)}" type="video/mp4" />
            </video>
            <a class="btn-primary" style="width:100%; margin-top:12px;" href="${escapeHtml(st.videoUrl)}" target="_blank" rel="noreferrer">
              Download / View rendered video
            </a>
          </div>
        ` : `<div class="output-box"><div class="small">AI completed but no videoUrl returned.</div></div>`}
      `;
      return;
    }

    if (status === "failed") {
      throw new Error(st.message || "AI generation failed.");
    }

    await sleep(AI_POLL_INTERVAL_MS);
  }
}

/* =========================================================
   INIT (generate.html)
   ========================================================= */
function initGeneratorPage() {
  const prompt = $("prompt");
  if (!prompt) return;

  const wordStrong = $("wordStrong");
  const duration = $("duration");
  const durationLabel = $("durationLabel");
  const generateBtn = $("generateBtn");
  const sampleBtn = $("sampleBtn");
  const errorBox = $("error");

  const voiceover = $("voiceover");
  const voiceTone = $("voiceTone");

  const modeSelect = ensureModeSelector();

  // Demo param fills prompt
  if (getQueryParam("demo") === "1" && !prompt.value.trim()) {
    prompt.value = SAMPLE_PROMPT;
  }

  function refreshCounter() {
    const words = countWords(prompt.value);
    wordStrong.textContent = `${words} / 2500`;
    wordStrong.classList.toggle("over", words > 2500);
    generateBtn.disabled = !prompt.value.trim() || words > 2500;
  }

  function refreshDuration() {
    durationLabel.textContent = `${duration.value}s`;
  }

  function refreshVoiceTone() {
    if (!voiceover || !voiceTone) return;
    voiceTone.disabled = !voiceover.checked;
  }

  prompt.addEventListener("input", refreshCounter);
  duration.addEventListener("input", refreshDuration);
  if (voiceover) voiceover.addEventListener("change", refreshVoiceTone);

  sampleBtn.addEventListener("click", () => {
    prompt.value = SAMPLE_PROMPT;
    refreshCounter();
    prompt.focus();
  });

  refreshCounter();
  refreshDuration();
  refreshVoiceTone();

  generateBtn.addEventListener("click", async () => {
    // cancel any previous run
    if (currentCancelToken?.cancel) currentCancelToken.cancel();

    errorBox.style.display = "none";
    errorBox.textContent = "";

    // If empty, auto insert sample prompt
    if (!prompt.value.trim()) {
      prompt.value = SAMPLE_PROMPT;
      refreshCounter();
    }

    const words = countWords(prompt.value);
    if (words > 2500) {
      errorBox.style.display = "block";
      errorBox.textContent = "Prompt is bigger than 2500 words. Make it smaller.";
      return;
    }

    const payload = {
      prompt: prompt.value,
      durationSec: Number(duration.value),
      style: $("style").value,
      aspectRatio: $("aspectRatio").value,
      captions: $("captions").checked,
      voiceover: $("voiceover").checked,
      voiceTone: $("voiceTone").value,
      backgroundAudio: $("backgroundAudio").checked,
      brandKit: {
        brandName: $("brandName").value || "FluxFrame AI",
        primaryColor: $("primaryColor").value || "#22D3EE",
        secondaryColor: $("secondaryColor").value || "#FF3DF2",
        font: $("font").value || "Inter",
        watermarkText: $("watermarkText").value || ""
      }
    };

    if (payload.durationSec < 30 || payload.durationSec > 120) {
      errorBox.style.display = "block";
      errorBox.textContent = "Duration must be between 30 and 120 seconds.";
      return;
    }

    const mode = modeSelect?.value || "browser";

    generateBtn.textContent = "Generating…";
    generateBtn.disabled = true;

    setOutput(`
      <div class="output-box">
        <div class="trow"><span>Job</span><strong id="jobId">—</strong></div>
        <div class="trow" style="margin-top:8px;"><span>Status</span><strong id="status">queued</strong></div>

        <div style="margin-top:12px;">
          <div class="trow"><span>Progress</span><strong id="progressText">0%</strong></div>
          <div style="margin-top:8px; height:10px; border-radius:999px; background:rgba(255,255,255,.10); overflow:hidden; border:1px solid rgba(255,255,255,.10);">
            <div id="progressBarInner" style="height:100%; width:0%; border-radius:999px; background:linear-gradient(135deg, rgba(34,211,238,.95), rgba(255,61,242,.95));"></div>
          </div>
          <div class="small" style="margin-top:10px;">Mode: <b>${escapeHtml(mode)}</b></div>

          <div style="margin-top:12px;">
            <button id="ff_cancel" type="button" class="btn-secondary">Cancel</button>
          </div>
        </div>
      </div>

      <div class="output-box">
        <div style="font-weight:900; font-size:14px;">Preview</div>
        <div id="previewWrap" style="margin-top:10px;"></div>
        <div class="small" style="margin-top:10px;" id="previewHint"></div>
      </div>

      <div id="finalWrap"></div>
    `);

    const cancelToken = { cancelled: false, cancel() { this.cancelled = true; } };
    currentCancelToken = cancelToken;

    const ui = {
      jobId: $("jobId"),
      status: $("status"),
      progressText: $("progressText"),
      progressBarInner: $("progressBarInner"),
      previewWrap: $("previewWrap"),
      previewHint: $("previewHint"),
      finalWrap: $("finalWrap")
    };

    const cancelBtn = $("ff_cancel");
    if (cancelBtn) cancelBtn.addEventListener("click", () => cancelToken.cancel());

    try {
      if (mode === "ai") {
        ui.previewHint.textContent = "AI mode: generating on server…";
        await generateAiVideo(payload, ui, cancelToken);
      } else {
        ui.previewHint.textContent = "Browser mode: recording in real-time. Keep this tab open until done.";
        const result = await generateBrowserVideo(payload, ui, cancelToken);

        ui.status.textContent = "complete";
        ui.progressText.textContent = "100%";
        ui.progressBarInner.style.width = "100%";

        ui.finalWrap.innerHTML = `
          <div class="output-box"><div class="small">${escapeHtml(result.message)}</div></div>
          ${renderStoryboardBox(result.storyboard)}
          <div class="output-box">
            <div style="font-weight:900; font-size:14px;">Rendered video (Browser)</div>
            <video controls style="width:100%; margin-top:10px; border-radius:16px; border:1px solid rgba(255,255,255,.10);">
              <source src="${escapeHtml(result.videoUrl)}" type="${escapeHtml(result.mimeType)}" />
            </video>
            <a class="btn-primary" style="width:100%; margin-top:12px;" href="${escapeHtml(result.videoUrl)}" download="fluxframe.webm">
              Download video (.webm)
            </a>
          </div>
        `;
      }
    } catch (err) {
      errorBox.style.display = "block";
      errorBox.textContent = String(err?.message || err);
      setOutput(`<div class="output-box"><div class="small">Generation failed. Check the error above.</div></div>`);
    } finally {
      generateBtn.textContent = "Generate Video";
      generateBtn.disabled = false;
      refreshCounter();
    }
  });
}

document.addEventListener("DOMContentLoaded", initGeneratorPage);