import { LEVELS, UPGRADES, GARDENS, TILE_TYPES, STORY_INTRO } from "./data.js?v=42";
import {
  loadState, saveState, totalStarsEarned, starBank, starsSpent,
  isLevelUnlocked, recordLevelResult, buildUpgrade,
  getBoosterCount, spendBooster, addBoosters,
  canClaimDailyReward, claimDailyReward, isLocationRewardClaimed, claimLocationReward
} from "./state.js?v=42";
import { GameEngine, SIZE } from "./engine.js?v=42";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

const state = loadState();
let engine = null;
let selected = null; // {r,c}
let currentLevelId = null;
let endModalShown = false;
let activeBooster = null; // 'hammer' | 'bomb' | 'shuffle'
let boosterTarget = null; // {kind,r,c}
// boosters are persisted in state.boosters
let dailyRewardDismissedThisSession = false;
let shuffling = false;
let selectedGardenId = GARDENS[0].id;
let gardenPickedByUser = false;
let hintMove = null;
let hintIdleTimer = null;
let drag = null;
let suppressClick = false;
let autoPlaying = false;

// ---------- Audio (simple beeps, no assets) ----------
let audioCtx = null;
let soundEnabled = true;
function ensureAudio() {
  if (!soundEnabled) return;
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
}
function beep(freq = 440, dur = 0.08, type = "sine", gain = 0.035) {
  if (!soundEnabled || !audioCtx) return;
  const o = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.value = gain;
  g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + dur);
  o.connect(g); g.connect(audioCtx.destination);
  o.start();
  o.stop(audioCtx.currentTime + dur);
}
function sfxSwap() { beep(520, 0.07, "sine", 0.03); }
function sfxBad() { beep(220, 0.12, "triangle", 0.03); }
function sfxMatch(combo) { beep(440 + combo * 60, 0.09, "sine", 0.035); beep(660 + combo * 60, 0.12, "sine", 0.02); }
function sfxWin() { [523,659,784,1047].forEach((f,i)=>setTimeout(()=>beep(f,0.18,"sine",0.04), i*110)); }
function sfxLose() { [330,294,262].forEach((f,i)=>setTimeout(()=>beep(f,0.2,"triangle",0.03), i*130)); }
function sfxBuy() { [660,880].forEach((f,i)=>setTimeout(()=>beep(f,0.12,"sine",0.035), i*80)); }

// ---------- Theme / progression / parallax ----------
const THEMES = ["default", "night", "autumn", "winter"];
function applyTheme() {
  const t = THEMES.includes(state.theme) ? state.theme : "default";
  state.theme = t;
  document.body.dataset.theme = t;
  const labels = { default: "🎨 Тема", night: "🌙 Ночь", autumn: "🍂 Осень", winter: "❄️ Зима" };
  const label = labels[t] || labels.default;
  const hb = $("#homeThemeBtn"); if (hb) hb.textContent = label;
  const tb = $("#themeBtn"); if (tb) tb.title = `Тема: ${label}`;
}
function cycleTheme() {
  ensureAudio();
  const idx = THEMES.indexOf(state.theme);
  state.theme = THEMES[(idx + 1) % THEMES.length];
  saveState(state);
  applyTheme();
}

function applyWorldProgression() {
  const builtSet = new Set(state.upgradesBuilt);
  const g1 = GARDENS[0].upgrades.filter(u => builtSet.has(u.id)).length / GARDENS[0].upgrades.length;
  const g2 = GARDENS[1].upgrades.filter(u => builtSet.has(u.id)).length / GARDENS[1].upgrades.length;
  const g3 = GARDENS[2].upgrades.filter(u => builtSet.has(u.id)).length / GARDENS[2].upgrades.length;
  const g4 = GARDENS[3].upgrades.filter(u => builtSet.has(u.id)).length / GARDENS[3].upgrades.length;
  const total = (g1 + g2 + g3 + g4) / 4;
  const root = document.querySelector(".forest-bg");
  if (root) {
    root.style.setProperty("--mist-o", String(Math.max(0.08, 0.62 - total * 0.5)));
    root.style.setProperty("--world-glow", String(total));
    root.style.setProperty("--flowers-o", String(Math.min(1, g1 * 1.1)));
    root.style.setProperty("--moon-o", String(Math.min(1, g3 * 1.1)));
    root.style.setProperty("--castle-o", String(Math.min(1, g4 * 1.1)));
  }
  const sparkWrap = $("#bgSparkles");
  if (sparkWrap) {
    const want = Math.round(24 + total * 30 + g2 * 18);
    const cur = sparkWrap.childElementCount;
    if (cur < want) {
      for (let i = cur; i < want; i++) {
        const s = document.createElement("span");
        s.className = "bg-sparkle";
        s.style.left = Math.random() * 100 + "%";
        s.style.top = (18 + Math.random() * 78) + "%";
        s.style.setProperty("--dur", (2.4 + Math.random() * 3.8).toFixed(2) + "s");
        s.style.setProperty("--drift", (6 + Math.random() * 8).toFixed(2) + "s");
        s.style.setProperty("--delay", (-Math.random() * 5).toFixed(2) + "s");
        const size = 2 + Math.random() * 5;
        s.style.width = size + "px"; s.style.height = size + "px";
        sparkWrap.appendChild(s);
      }
    }
  }
}

function initParallax() {
  const layers = [
    { el: $("#bgSky"), k: 0.012 },
    { el: $("#bgArt"), k: 0.02 },
    { el: $("#bgCastle"), k: 0.028 },
    { el: $("#bgMid"), k: 0.016 },
    { el: $("#mistA"), k: 0.035 },
    { el: $("#mistB"), k: 0.025 },
    { el: $("#bgFlowers"), k: 0.04 },
    { el: $("#bgMoon"), k: 0.01 },
  ].filter(x => x.el);
  let raf = 0, tx = 0, ty = 0;
  const apply = () => {
    raf = 0;
    for (const { el, k } of layers) {
      el.style.translate = `${tx * k}px ${ty * k}px`;
    }
  };
  window.addEventListener("pointermove", (e) => {
    tx = (e.clientX / window.innerWidth - 0.5) * 40;
    ty = (e.clientY / window.innerHeight - 0.5) * 24;
    if (!raf) raf = requestAnimationFrame(apply);
  }, { passive: true });
}

function initHomePathSparkles() {
  const wrap = $("#homePathSparkles");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (let i = 0; i < 14; i++) {
    const s = document.createElement("span");
    s.className = "path-sparkle";
    s.style.left = (30 + Math.random() * 40) + "%";
    s.style.top = (10 + Math.random() * 80) + "%";
    s.style.setProperty("--pd", (2.2 + Math.random() * 2.6).toFixed(2) + "s");
    s.style.animationDelay = (-Math.random() * 3).toFixed(2) + "s";
    const size = 2 + Math.random() * 3;
    s.style.width = size + "px"; s.style.height = size + "px";
    wrap.appendChild(s);
  }
}

// ---------- Navigation ----------
function showScreen(name) {
  $$(".screen").forEach((s) => s.classList.remove("active"));
  $(`#screen-${name}`).classList.add("active");
  if (name === "world") requestAnimationFrame(() => renderWorld());
  if (name === "home" && !dailyRewardDismissedThisSession) {
    setTimeout(() => { if ($("#modal")?.classList.contains("hidden")) showDailyRewardModal(); }, 600);
  }
}

let worldResizeTimer = 0;
window.addEventListener("resize", () => {
  if (!$("#screen-world").classList.contains("active")) return;
  clearTimeout(worldResizeTimer);
  worldResizeTimer = setTimeout(() => renderWorld(), 150);
});

$("#homeBtn").addEventListener("click", () => { showScreen("home"); renderMap(); });
$("#homeBtn").addEventListener("keydown", (e) => { if (e.key === "Enter") { showScreen("home"); renderMap(); } });
$("#backToMapBtn").addEventListener("click", () => { gardenPickedByUser = false; showScreen("path"); renderMap(); });
$("#pathBackBtn")?.addEventListener("click", () => { showScreen("home"); });
$("#worldBackBtn")?.addEventListener("click", () => { showScreen("home"); });
$("#restartBtn").addEventListener("click", () => { if (currentLevelId) startLevel(currentLevelId); });
$("#soundBtn").addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  $("#soundBtn").textContent = soundEnabled ? "🔊" : "🔇";
  if (soundEnabled) ensureAudio();
});
$("#themeBtn")?.addEventListener("click", cycleTheme);
$("#homeThemeBtn")?.addEventListener("click", cycleTheme);

function nextPlayableLevel() {
  for (const level of LEVELS) {
    if (isLevelUnlocked(level.id, state)) {
      const stars = state.starsEarned[level.id] || 0;
      if (stars === 0) return level.id;
    }
  }
  return LEVELS[LEVELS.length - 1].id;
}

function showAchievementsModal() {
  ensureAudio();
  const totalStars = totalStarsEarned(state);
  const completed = LEVELS.filter((l) => (state.starsEarned[l.id] || 0) > 0).length;
  const perfect = LEVELS.filter((l) => (state.starsEarned[l.id] || 0) === 3).length;
  const built = state.upgradesBuilt.length;
  $("#confetti").innerHTML = "";
  $("#modalStars").innerHTML = "🏆";
  $("#modalTitle").textContent = "Достижения";
  $("#modalText").textContent = "Твои волшебные успехи в Сказочном Саду.";
  $("#modalReward").innerHTML = `
    <div style="display:grid;gap:10px;text-align:left;color:var(--text);font-size:.98rem">
      <div>★ Звёзд собрано: <strong style="color:var(--gold)">${totalStars}</strong></div>
      <div>🌿 Уровней пройдено: <strong>${completed}/${LEVELS.length}</strong></div>
      <div>✨ Идеальных уровней: <strong>${perfect}</strong></div>
      <div>🏡 Построек в мире: <strong>${built}/${UPGRADES.length}</strong></div>
    </div>`;
  const actions = $("#modalActions");
  actions.innerHTML = "";
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn btn-primary";
  closeBtn.textContent = "Круто!";
  closeBtn.addEventListener("click", hideModal);
  actions.appendChild(closeBtn);
  cancelModalHide();
  $("#modal").classList.remove("hidden");
}

const heroinePhrases = [
  "Привет! Я Люмина. Поможешь вернуть свет волшебным землям?",
  "Каждая звезда делает этот мир ярче!",
  "Нажми «В путь», и мы отправимся в приключение.",
  "В Сказочном мире можно тратить звёзды на чудеса.",
  "Не сдавайся — даже один ход может всё изменить!"
];
let heroineSpeechTimer = null;
$("#heroineImg")?.addEventListener("click", () => {
  ensureAudio();
  const bubble = $("#heroineSpeech");
  if (!bubble) return;
  bubble.textContent = heroinePhrases[Math.floor(Math.random() * heroinePhrases.length)];
  bubble.classList.add("is-visible");
  clearTimeout(heroineSpeechTimer);
  heroineSpeechTimer = setTimeout(() => bubble.classList.remove("is-visible"), 4000);
});

$("#navPlayBtn")?.addEventListener("click", () => { ensureAudio(); gardenPickedByUser = false; renderMap(); showScreen("path"); });
$("#navForestBtn")?.addEventListener("click", () => { ensureAudio(); renderMap(); showScreen("world"); });
$("#navAchievementsBtn")?.addEventListener("click", () => { ensureAudio(); showAchievementsModal(); });

// ---------- Visual FX ----------
function initSparkles() {
  const wrap = $("#bgSparkles");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (let i = 0; i < 34; i++) {
    const s = document.createElement("span");
    s.className = "bg-sparkle";
    s.style.left = Math.random() * 100 + "%";
    s.style.top = (20 + Math.random() * 75) + "%";
    s.style.setProperty("--dur", (2.4 + Math.random() * 3.8).toFixed(2) + "s");
    s.style.setProperty("--drift", (6 + Math.random() * 8).toFixed(2) + "s");
    s.style.setProperty("--delay", (-Math.random() * 5).toFixed(2) + "s");
    const size = 2 + Math.random() * 5;
    s.style.width = size + "px";
    s.style.height = size + "px";
    wrap.appendChild(s);
  }
}

function spawnFloatText(text, opts = {}) {
  const layer = $("#fxLayer");
  if (!layer) return;
  const el = document.createElement("div");
  el.className = "float-text" + (opts.combo ? " combo" : "");
  el.textContent = text;
  el.style.left = (opts.x ?? 50) + "%";
  el.style.top = (opts.y ?? 45) + "%";
  layer.appendChild(el);
  setTimeout(() => el.remove(), 950);
}

function spawnSparks(marked) {
  const layer = $("#fxLayer");
  const board = $("#board");
  if (!layer || !board || !marked) return;
  const rect = board.getBoundingClientRect();
  const cellW = rect.width / 8;
  const cellH = rect.height / 8;
  const colors = ["#ffd84a","#fff","#ff7eb8","#7ee8c7","#7cc4ff"];
  let count = 0;
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (!marked[r] || !marked[r][c]) continue;
      const cx = c * cellW + cellW / 2;
      const cy = r * cellH + cellH / 2;
      for (let i = 0; i < 3; i++) {
        if (count++ > 60) return;
        const sp = document.createElement("span");
        sp.className = "spark";
        sp.style.left = cx + "px";
        sp.style.top = cy + "px";
        sp.style.color = colors[Math.floor(Math.random()*colors.length)];
        const ang = Math.random() * Math.PI * 2;
        const dist = 18 + Math.random() * 28;
        sp.style.setProperty("--dx", Math.cos(ang)*dist + "px");
        sp.style.setProperty("--dy", Math.sin(ang)*dist + "px");
        layer.appendChild(sp);
        setTimeout(() => sp.remove(), 700);
      }
    }
  }
}

function shakeBoard() {
  const b = $("#board");
  if (!b) return;
  b.classList.remove("shake");
  void b.offsetWidth;
  b.classList.add("shake");
}

// Re-trigger a pop animation on a HUD element
function bumpEl(el) {
  if (!el) return;
  el.classList.remove("bump");
  void el.offsetWidth;
  el.classList.add("bump");
  clearTimeout(el._bumpTimer);
  el._bumpTimer = setTimeout(() => el.classList.remove("bump"), 500);
}

// previous HUD values (for bump animations)
let hudPrevScore = null;
let hudPrevMoves = null;
let hudPrevGoal = null;

function burstConfetti() {
  const wrap = $("#confetti");
  if (!wrap) return;
  wrap.innerHTML = "";
  const colors = ["#ffd84a","#ff7eb8","#7ee8c7","#7cc4ff","#b59cff","#fff","#ff9f43"];
  for (let i = 0; i < 80; i++) {
    const p = document.createElement("span");
    p.className = "confetti-piece";
    p.style.left = Math.random() * 100 + "%";
    p.style.background = colors[Math.floor(Math.random()*colors.length)];
    p.style.setProperty("--fall", (2.2 + Math.random() * 2.4).toFixed(2) + "s");
    p.style.animationDelay = (Math.random() * 0.5).toFixed(2) + "s";
    p.style.width = (7 + Math.random() * 8) + "px";
    p.style.height = (9 + Math.random() * 10) + "px";
    p.style.opacity = String(0.75 + Math.random() * 0.25);
    wrap.appendChild(p);
  }
}

function tileEl(r, c) {
  return document.querySelector(`.tile[data-r="${r}"][data-c="${c}"]`);
}

function animateSwapTiles(a, b, duration = 220) {
  const elA = tileEl(a.r, a.c);
  const elB = tileEl(b.r, b.c);
  if (!elA || !elB) return Promise.resolve();
  const ra = elA.getBoundingClientRect();
  const rb = elB.getBoundingClientRect();
  const dx = rb.left - ra.left;
  const dy = rb.top - ra.top;
  const ease = "cubic-bezier(.2,.85,.25,1)";
  [elA, elB].forEach((el) => {
    el.style.transition = `transform ${duration}ms ${ease}`;
    el.style.zIndex = "3";
  });
  elA.style.transform = `translate(${dx}px, ${dy}px)`;
  elB.style.transform = `translate(${-dx}px, ${-dy}px)`;
  return new Promise((resolve) => {
    setTimeout(() => {
      [elA, elB].forEach((el) => {
        el.style.transition = "";
        el.style.transform = "";
        el.style.zIndex = "";
      });
      resolve();
    }, duration);
  });
}

// ---------- Map / Story ----------
function renderTopbar() {
  const el = $("#starBank");
  if (!el) return;
  const val = String(starBank(state, UPGRADES));
  if (el.textContent !== val) { el.textContent = val; bumpEl(el); }
}

// ---------- Garden decor (Сад Чудес: деревья, цветники, птицы, бабочки) ----------
const GARDEN_TREES = [
  { x: 5, y: 93, s: 1.0, k: "round" },
  { x: 16.5, y: 77, s: 0.78, k: "pine" },
  { x: 6, y: 61, s: 0.94, k: "round" },
  { x: 17.5, y: 45, s: 0.72, k: "pine" },
  { x: 7, y: 28, s: 0.9, k: "round" },
  { x: 20.5, y: 11, s: 0.66, k: "pine" },
  { x: 88, y: 91, s: 0.96, k: "round" },
  { x: 79, y: 74, s: 0.76, k: "pine" },
  { x: 93, y: 58, s: 1.0, k: "round" },
  { x: 84, y: 42, s: 0.72, k: "pine" },
  { x: 89, y: 24, s: 0.9, k: "round" },
  { x: 75.5, y: 8, s: 0.64, k: "pine" }
];
const GARDEN_BEDS = [
  { x: 24, y: 83, s: 0.9 },
  { x: 33, y: 68.5, s: 0.8 },
  { x: 22, y: 52, s: 0.85 },
  { x: 31.5, y: 35.5, s: 0.78 },
  { x: 20, y: 19, s: 0.82 },
  { x: 74, y: 84, s: 0.85 },
  { x: 77, y: 66.5, s: 0.8 },
  { x: 70.5, y: 49.5, s: 0.85 },
  { x: 83, y: 34.5, s: 0.78 },
  { x: 75, y: 19.5, s: 0.8 },
  { x: 68.5, y: 9.5, s: 0.75 }
];
const GARDEN_BFLIES = [
  { x: 31, y: 79 },
  { x: 74.5, y: 60 },
  { x: 30.5, y: 30 }
];
const GARDEN_BIRDS = [
  { y: 11, size: 44, dur: 21, delay: 0, rtl: false },
  { y: 6.5, size: 32, dur: 27, delay: -9, rtl: true },
  { y: 15.5, size: 38, dur: 24, delay: -16, rtl: false },
  { y: 4, size: 26, dur: 31, delay: -22, rtl: true }
];

const GARDEN_ROUND_TREE = `
<svg class="tree-svg" viewBox="0 0 100 130" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="50" cy="121" rx="30" ry="7" fill="rgba(18,44,20,.28)"/>
  <path d="M45 119 V70 q0-9 5-14 q5 5 5 14 v49 z" fill="#8a5a30"/>
  <path d="M50 88 L33 73 M50 81 L67 69" stroke="#8a5a30" stroke-width="6" stroke-linecap="round" fill="none"/>
  <circle cx="50" cy="46" r="30" fill="#3fa34f"/>
  <circle cx="26" cy="63" r="20" fill="#37904a"/>
  <circle cx="74" cy="63" r="20" fill="#46ad5a"/>
  <circle cx="40" cy="33" r="16" fill="#57bd69"/>
  <circle cx="65" cy="41" r="13" fill="#52b565"/>
  <circle cx="33" cy="52" r="9" fill="#6bcf7c" opacity=".65"/>
  <circle cx="58" cy="57" r="7" fill="#2f8f4e" opacity=".55"/>
  <circle cx="43" cy="55" r="4" fill="#ff6b8a"/>
  <circle cx="62" cy="50" r="3.5" fill="#ff6b8a"/>
  <circle cx="30" cy="66" r="3.5" fill="#ffd84a"/>
</svg>`;

const GARDEN_PINE_TREE = `
<svg class="tree-svg" viewBox="0 0 100 130" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="50" cy="121" rx="26" ry="6" fill="rgba(18,44,20,.28)"/>
  <rect x="45" y="96" width="10" height="24" rx="3" fill="#8a5a30"/>
  <path d="M50 12 L72 50 H28 Z" fill="#2f8f4e"/>
  <path d="M50 38 L78 82 H22 Z" fill="#38a25b"/>
  <path d="M50 62 L85 106 H15 Z" fill="#2f8f4e"/>
  <path d="M50 12 L61 30 H50 Z" fill="#4bb86e" opacity=".6"/>
  <path d="M50 38 L58 54 H50 Z" fill="#4bb86e" opacity=".45"/>
  <circle cx="36" cy="96" r="3" fill="#ff6b8a"/>
  <circle cx="64" cy="90" r="3" fill="#ffd84a"/>
</svg>`;

const GARDEN_BED_COLORS = ["#ff7eb8", "#ffd84a", "#b59cff", "#ff9f43", "#ffffff", "#7ee8c7"];
function gardenBedSvg(seed) {
  let flowers = "";
  for (let i = 0; i < 9; i++) {
    const fx = 14 + i * 13 + ((i + seed) % 2 ? 3 : -3);
    const fy = 26 + ((i + seed) % 3) * 5;
    const mid = Math.round((fy + 6 + 51) / 2);
    const c = GARDEN_BED_COLORS[(i + seed) % GARDEN_BED_COLORS.length];
    flowers += `<g class="flower" style="--fi:${i}">
      <path d="M${fx} ${fy + 6} Q${fx + 3} ${mid} ${fx + 1} 51" stroke="#3f9e4f" stroke-width="3" fill="none" stroke-linecap="round"/>
      <circle cx="${fx}" cy="${fy}" r="6.2" fill="${c}"/>
      <circle cx="${fx}" cy="${fy}" r="2.6" fill="#ffe27a"/>
    </g>`;
  }
  return `<svg class="bed-svg" viewBox="0 0 130 64" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="65" cy="54" rx="60" ry="9" fill="#59401f"/>
    <ellipse cx="65" cy="50" rx="60" ry="8" fill="#7a5733"/>
    <ellipse cx="65" cy="47" rx="58" ry="6" fill="#8d6a44"/>
    ${flowers}
  </svg>`;
}

const GARDEN_BFLY_SVG = `
<svg class="bfly-svg" viewBox="0 0 40 32" xmlns="http://www.w3.org/2000/svg">
  <g class="bfly-wl">
    <ellipse cx="13" cy="13" rx="10" ry="8" fill="#ff8fc8"/>
    <ellipse cx="15" cy="22" rx="6" ry="5" fill="#ffb3dd"/>
  </g>
  <g class="bfly-wr">
    <ellipse cx="27" cy="13" rx="10" ry="8" fill="#ff8fc8"/>
    <ellipse cx="25" cy="22" rx="6" ry="5" fill="#ffb3dd"/>
  </g>
  <ellipse cx="20" cy="16" rx="3" ry="9" fill="#5a3a55"/>
  <path d="M19 8 q-3 -6 -7 -7 M21 8 q3 -6 7 -7" stroke="#5a3a55" stroke-width="1.5" fill="none" stroke-linecap="round"/>
</svg>`;

const GARDEN_BIRD_SVG = `
<svg class="bird-body" viewBox="0 0 48 26" xmlns="http://www.w3.org/2000/svg">
  <g class="bird-wing bird-wing-l"><path d="M24 13 C17 5, 9 3, 2 7 C9 12, 18 14.5, 24 13 Z" fill="#44506b"/></g>
  <g class="bird-wing bird-wing-r"><path d="M24 13 C31 5, 39 3, 46 7 C39 12, 30 14.5, 24 13 Z" fill="#44506b"/></g>
  <ellipse cx="24" cy="13.5" rx="4.5" ry="2.6" fill="#333d54"/>
</svg>`;

function buildGardenDecor() {
  const wrap = document.createElement("div");
  wrap.className = "garden-decor";
  wrap.setAttribute("aria-hidden", "true");

  GARDEN_TREES.forEach((t, i) => {
    const el = document.createElement("div");
    el.className = "decor-tree";
    el.style.left = t.x + "%";
    el.style.top = t.y + "%";
    el.style.setProperty("--s", String(t.s));
    el.style.setProperty("--i", String(i));
    el.style.setProperty("--dur", (4.4 + (i % 5) * 0.7).toFixed(2) + "s");
    el.innerHTML = t.k === "pine" ? GARDEN_PINE_TREE : GARDEN_ROUND_TREE;
    wrap.appendChild(el);
  });

  GARDEN_BEDS.forEach((b, i) => {
    const el = document.createElement("div");
    el.className = "decor-bed";
    el.style.left = b.x + "%";
    el.style.top = b.y + "%";
    el.style.setProperty("--s", String(b.s));
    el.style.setProperty("--i", String(i));
    el.innerHTML = gardenBedSvg(i);
    wrap.appendChild(el);
  });

  GARDEN_BFLIES.forEach((b, i) => {
    const el = document.createElement("div");
    el.className = "decor-bfly";
    el.style.left = b.x + "%";
    el.style.top = b.y + "%";
    el.style.setProperty("--i", String(i));
    el.innerHTML = GARDEN_BFLY_SVG;
    wrap.appendChild(el);
  });

  GARDEN_BIRDS.forEach((b, i) => {
    const el = document.createElement("div");
    el.className = "decor-bird" + (b.rtl ? " bird-rtl" : "");
    el.style.top = b.y + "%";
    el.style.setProperty("--size", b.size + "px");
    el.style.setProperty("--dur", b.dur + "s");
    el.style.setProperty("--delay", b.delay + "s");
    el.style.setProperty("--flap", (0.36 + (44 - b.size) * 0.006).toFixed(2) + "s");
    el.innerHTML = `<div class="bird-flip">${GARDEN_BIRD_SVG}</div>`;
    wrap.appendChild(el);
  });

  return wrap;
}

function renderGardenPath(levels) {
  const wrap = document.createElement("div");
  wrap.className = "garden-path";

  const bg = document.createElement("div");
  bg.className = "garden-path-bg";
  bg.style.backgroundImage = "url('./img/garden-map-bg.png?v=2')";
  wrap.appendChild(bg);

  wrap.appendChild(buildGardenDecor());

  const path = document.createElement("div");
  path.className = "garden-path-nodes";

  // Equal-arc positions along the path centerline (bottom -> top), 14 levels,
  // relaxed so circles+stars never overlap on small screens.
  const pos = [
    [43.81, 94.90], [43.42, 86.86], [53.67, 80.03], [63.70, 73.13],
    [60.09, 65.39], [48.35, 58.89], [39.81, 51.72], [45.34, 44.02],
    [57.02, 39.09], [65.68, 31.95], [55.86, 25.17], [44.14, 20.65],
    [37.75, 13.79], [46.56, 6.91]
  ];
  const treePos = [53.48, 0.63];

  levels.forEach((level, idx) => {
    const p = pos[idx] || [50, 95 - idx * 6];
    const unlocked = isLevelUnlocked(level.id, state);
    const stars = state.starsEarned[level.id] || 0;
    const isCurrent = unlocked && stars === 0 && (level.id === 1 || (state.starsEarned[level.id - 1] || 0) > 0);
    const node = document.createElement("button");
    node.className = "path-node" + (unlocked ? "" : " is-locked") + (isCurrent ? " is-current" : "") + (stars > 0 ? " is-done" : "");
    node.style.left = p[0] + "%";
    node.style.top = p[1] + "%";
    node.style.setProperty("--i", String(idx));
    node.disabled = !unlocked;
    node.innerHTML = `
      <span class="path-node-circle"><span class="path-node-num">${level.id}</span></span>
      <span class="path-node-stars">${[1,2,3].map(i => `<span class="${i <= stars ? "earned" : ""}">★</span>`).join("")}</span>
      ${unlocked ? "" : '<span class="path-node-lock">🔒</span>'}
    `;
    node.addEventListener("click", () => { ensureAudio(); showLevelBrief(level.id); });
    path.appendChild(node);
  });

  // Tree portal after level 14 (top of the path) -> next location: forest
  const lastDone = (state.starsEarned[14] || 0) > 0;
  const tree = document.createElement("button");
  tree.type = "button";
  tree.className = "path-tree" + (lastDone ? " is-open" : " is-closed");
  tree.style.left = treePos[0] + "%";
  tree.style.top = treePos[1] + "%";
  tree.style.setProperty("--i", String(levels.length));
  tree.innerHTML = `
    <span class="path-tree-icon">🌳</span>
    <span class="path-tree-label">${lastDone ? "Древо перехода · Лес" : "Древо · после 14 уровня"}</span>
  `;
  tree.addEventListener("click", () => {
    ensureAudio();
    gardenPickedByUser = true;
    selectedGardenId = "forest";
    renderMap();
  });
  path.appendChild(tree);

  wrap.appendChild(path);
  return wrap;
}

function renderLevelGrid(levels) {
  const grid = document.createElement("div");
  grid.className = "level-grid level-grid-full";
  let cardIdx = 0;
  for (const level of levels) {
    const unlocked = isLevelUnlocked(level.id, state);
    const stars = state.starsEarned[level.id] || 0;
    const isCurrent = unlocked && stars === 0 && (level.id === 1 || (state.starsEarned[level.id - 1] || 0) > 0);
    const btn = document.createElement("button");
    btn.className = "level-node" + (unlocked ? "" : " is-locked") + (isCurrent ? " is-current" : "");
    btn.disabled = !unlocked;
    btn.style.setProperty("--i", String(cardIdx++));
    btn.innerHTML = `
      <div class="level-num">Уровень ${level.id}</div>
      <div class="level-name">${level.title}</div>
      <div class="level-stars">${[1,2,3].map(i => `<span class="${i <= stars ? "earned" : ""}">★</span>`).join("")}</div>
      ${unlocked ? "" : '<div class="level-lock">🔒</div>'}
    `;
    btn.addEventListener("click", () => { ensureAudio(); showLevelBrief(level.id); });
    grid.appendChild(btn);
  }
  return grid;
}

function renderMap() {
  renderTopbar();
  $("#storyIntro").textContent = STORY_INTRO;

  // pick garden for UI: current unlocked level's garden
  const current = LEVELS.find((l) => isLevelUnlocked(l.id, state) && (state.starsEarned[l.id] || 0) === 0) || LEVELS[LEVELS.length - 1];
  if (current && !gardenPickedByUser) selectedGardenId = current.gardenId;

  // location chips
  const chips = $("#pathChips");
  if (chips) {
    chips.innerHTML = "";
    GARDENS.forEach((garden, gi) => {
      const btn = document.createElement("button");
      btn.className = "path-chip" + (garden.id === selectedGardenId ? " is-active" : "");
      btn.type = "button";
      btn.style.setProperty("--i", String(gi));
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", garden.id === selectedGardenId ? "true" : "false");
      btn.textContent = garden.name;
      btn.addEventListener("click", () => {
        ensureAudio();
        gardenPickedByUser = true;
        selectedGardenId = garden.id;
        renderMap();
      });
      chips.appendChild(btn);
    });
  }
  const starChip = $("#pathStarBank");
  if (starChip) {
    const bankVal = String(starBank(state, UPGRADES));
    if (starChip.textContent !== bankVal) { starChip.textContent = bankVal; bumpEl(starChip); }
  }

  const garden = GARDENS.find((g) => g.id === selectedGardenId) || GARDENS[0];
  const levels = LEVELS.filter((l) => l.gardenId === garden.id);

  const map = $("#levelMap");
  map.innerHTML = "";
  map.className = "level-map" + (garden.id === "garden" ? " level-map-path" : " level-map-grid");
  if (garden.id === "garden") {
    map.appendChild(renderGardenPath(levels));
  } else {
    map.appendChild(renderLevelGrid(levels));
  }

  renderWorld();
  applyWorldProgression();
}

function showUpgradeModal(upgrade, garden) {
  const built = new Set(state.upgradesBuilt).has(upgrade.id);
  const bank = starBank(state, UPGRADES);
  const canBuy = !built && bank >= upgrade.cost;

  $("#modalStars").innerHTML = `<span class="modal-icon">${upgrade.icon || "✨"}</span>`;
  $("#modalTitle").textContent = upgrade.name;
  $("#modalText").textContent = upgrade.desc || "";
  $("#modalReward").innerHTML = built
    ? `<div class="modal-reward-built">✨ Уже открыто в «${garden.short}»</div>`
    : `<div>Стоимость: ★ ${upgrade.cost}</div><div style="margin-top:4px;color:var(--muted);font-size:0.9rem">У вас: ★ ${bank}</div>`;

  const actions = $("#modalActions");
  actions.innerHTML = "";

  const closeBtn = document.createElement("button");
  closeBtn.className = "btn btn-secondary";
  closeBtn.textContent = built ? "Закрыть" : "Позже";
  closeBtn.addEventListener("click", hideModal);
  actions.appendChild(closeBtn);

  if (!built) {
    const buyBtn = document.createElement("button");
    buyBtn.className = "btn btn-primary" + (canBuy ? "" : " btn-disabled");
    buyBtn.textContent = canBuy ? `Купить за ★ ${upgrade.cost}` : "Не хватает звёзд";
    buyBtn.disabled = !canBuy;
    buyBtn.addEventListener("click", () => {
      ensureAudio();
      if (buildUpgrade(state, upgrade.id, UPGRADES)) {
        sfxBuy();
        saveState(state);
        hideModal();
        const keepGarden = selectedGardenId;
        renderMap();
        selectedGardenId = keepGarden;
        renderWorld();
      }
    });
    actions.appendChild(buyBtn);
  }

  cancelModalHide();
  $("#modal").classList.remove("hidden");
}

function renderWorld() {
  const builtSet = new Set(state.upgradesBuilt);
  const garden = GARDENS.find((g) => g.id === selectedGardenId) || GARDENS[0];
  selectedGardenId = garden.id;
  $("#gardenTitle").textContent = garden.name;
  $("#gardenStory").textContent = garden.story;

  const tabs = $("#gardenTabs");
  tabs.innerHTML = "";
  for (const g of GARDENS) {
    const done = g.upgrades.filter((u) => builtSet.has(u.id)).length;
    const btn = document.createElement("button");
    btn.className = "garden-tab" + (g.id === garden.id ? " is-active" : "");
    btn.innerHTML = `<span>${g.short}</span><small>${done}/${g.upgrades.length}</small>`;
    btn.addEventListener("click", () => { selectedGardenId = g.id; renderWorld(); });
    tabs.appendChild(btn);
  }

  const scene = $("#worldScene");
  const bwLayer = $("#worldBw");
  const colorLayer = $("#worldColor");
  const mist = $("#worldMist");
  const items = $("#worldItems");
  const bank = starBank(state, UPGRADES);
  const totalUp = garden.upgrades.length;
  const builtCount = garden.upgrades.filter((u) => builtSet.has(u.id)).length;
  const progress = totalUp ? builtCount / totalUp : 0;

  // Scene box matches the background image aspect so nothing is cropped
  // and image-space % coordinates (hotspots / reveal mask) align with objects.
  scene.style.width = "";
  scene.style.height = "";
  scene.style.marginInline = "";
  scene.classList.remove("is-compact");
  if (garden.scene.img && scene.clientWidth > 50) {
    const [iw, ih] = garden.scene.img;
    const avail = scene.clientWidth;
    const maxH = 420;
    let h = avail * (ih / iw);
    let w = avail;
    if (h > maxH) { h = maxH; w = maxH * (iw / ih); }
    scene.style.width = `${Math.round(w)}px`;
    scene.style.height = `${Math.round(h)}px`;
    scene.style.marginInline = "auto";
  }
  scene.classList.toggle("is-compact", scene.clientWidth < 400);

  // layers
  if (garden.scene.bw && garden.scene.bg) {
    bwLayer.style.background = `url('${garden.scene.bw}') center/cover no-repeat`;
    bwLayer.style.opacity = "1";
    bwLayer.style.filter = "none";
    colorLayer.style.background = `url('${garden.scene.bg}') center/cover no-repeat`;
    colorLayer.style.opacity = "1";
    // reveal mask around built upgrades
    const builtUpgrades = garden.upgrades.filter(u => builtSet.has(u.id));
    const reveals = builtUpgrades.flatMap(u => {
      const pts = u.reveal || (u.at ? [{ x: u.at.x, y: u.at.y, rx: 18, ry: 18 }] : []);
      return pts.map(p =>
        `radial-gradient(ellipse ${p.rx}% ${p.ry}% at ${p.x}% ${p.y}%, #000 0%, #000 58%, rgba(0,0,0,0.85) 70%, transparent 86%)`
      );
    });
    if (reveals.length === 0) {
      colorLayer.style.webkitMaskImage = "none";
      colorLayer.style.maskImage = "none";
      colorLayer.style.opacity = "0";
    } else if (builtUpgrades.length === totalUp) {
      colorLayer.style.webkitMaskImage = "none";
      colorLayer.style.maskImage = "none";
      colorLayer.style.opacity = "1";
    } else {
      const mask = reveals.join(", ");
      colorLayer.style.webkitMaskImage = mask;
      colorLayer.style.maskImage = mask;
      colorLayer.style.webkitMaskComposite = "source-over";
      colorLayer.style.maskComposite = "add";
      colorLayer.style.opacity = "1";
    }
    scene.style.background = "#1a1028";
  } else if (garden.scene.bg) {
    bwLayer.style.background = `url('${garden.scene.bg}') center/cover no-repeat`;
    bwLayer.style.opacity = "1";
    bwLayer.style.filter = `grayscale(${Math.max(0, 1 - progress)}) brightness(${0.75 + progress * 0.25})`;
    colorLayer.style.opacity = "0";
    colorLayer.style.webkitMaskImage = "none";
    colorLayer.style.maskImage = "none";
    scene.style.background = "#1a1028";
  } else {
    bwLayer.style.background = `linear-gradient(180deg, ${garden.scene.sky[0]} 0%, ${garden.scene.sky[1]} 35%, ${garden.scene.ground[0]} 35%, ${garden.scene.ground[1]} 100%)`;
    bwLayer.style.filter = `grayscale(${Math.max(0, 1 - progress)})`;
    bwLayer.style.opacity = "1";
    colorLayer.style.opacity = "0";
    colorLayer.style.webkitMaskImage = "none";
    colorLayer.style.maskImage = "none";
    scene.style.background = "transparent";
  }

  mist.style.opacity = String(Math.max(0, 0.72 - builtCount * 0.15));
  mist.style.background = `linear-gradient(180deg, ${garden.scene.mist}, rgba(140,130,170,0.18))`;

  items.innerHTML = "";
  garden.upgrades.forEach((u, ui) => {
    const built = builtSet.has(u.id);
    const canBuy = !built && bank >= u.cost;
    const el = document.createElement("button");
    el.type = "button";
    el.className = "world-hotspot world-hotspot-pinonly" + (built ? " is-built" : canBuy ? " is-available" : " is-locked");
    el.style.setProperty("--i", String(ui));
    const p = u.at ? { x: u.at.x, y: u.at.y } : hotspotPos(u.sceneStyle);
    el.classList.add("is-at");
    el.style.left = `${p.x}%`;
    el.style.top = `${p.y}%`;
    el.innerHTML = `<span class="hotspot-pin">${built ? "✓" : "★"}</span>`;
    el.title = u.name;
    el.setAttribute("aria-label", u.name);
    el.addEventListener("click", () => {
      ensureAudio();
      showUpgradeModal(u, garden);
    });
    items.appendChild(el);
  });
}

function layoutHotspots(scene, items) {
  const sRect = scene.getBoundingClientRect();
  if (sRect.width < 50 || sRect.height < 50) return;
  const els = Array.from(items.querySelectorAll(".world-hotspot"));
  const placed = [];
  const STEP = 4;
  const gap = 4;
  for (const el of els) {
    el.style.left = el.dataset.baseLeft;
    el.style.top = el.dataset.baseTop;
    const r0 = el.getBoundingClientRect();
    const w = r0.width, h = r0.height;
    const baseX = r0.left - sRect.left, baseY = r0.top - sRect.top;
    const maxX = Math.max(120, Math.ceil((w * 1.5) / STEP) * STEP);
    const maxY = Math.max(160, Math.ceil((3 * (h + gap)) / STEP) * STEP);
    let best = null, bestScore = Infinity;
    for (let dy = -maxY; dy <= maxY; dy += STEP) {
      for (let dx = -maxX; dx <= maxX; dx += STEP) {
        const x = baseX + dx, y = baseY + dy;
        const out =
          Math.max(0, 2 - x) + Math.max(0, 2 - y) +
          Math.max(0, x + w - (sRect.width - 2)) + Math.max(0, y + h - (sRect.height - 2));
        let overlap = 0;
        for (const p of placed) {
          const ox = Math.min(x + w + gap, p.x + p.w + gap) - Math.max(x - gap, p.x - gap);
          const oy = Math.min(y + h + gap, p.y + p.h + gap) - Math.max(y - gap, p.y - gap);
          if (ox > 0 && oy > 0) overlap += ox * oy;
        }
        const dist = Math.abs(dx) * 0.8 + Math.abs(dy) * 0.6;
        const score = out * 2000 + overlap * 12 + dist;
        if (score < bestScore) { bestScore = score; best = [dx, dy]; if (score === 0) break; }
      }
      if (bestScore === 0) break;
    }
    if (!best) best = [0, 0];
    let fx = baseX + best[0], fy = baseY + best[1];
    fx = Math.max(2, Math.min(sRect.width - w - 2, fx));
    fy = Math.max(2, Math.min(sRect.height - h - 2, fy));
    el.style.left = `calc(${el.dataset.baseLeft} + ${fx - baseX}px)`;
    el.style.top = `calc(${el.dataset.baseTop} + ${fy - baseY}px)`;
    placed.push({ x: fx, y: fy, w, h });
  }
}

function hotspotPos(style = {}) {
  let x = 50, y = 50;
  if (style.left) x = parseFloat(style.left);
  if (style.right) x = 100 - parseFloat(style.right);
  if (style.top) y = parseFloat(style.top);
  if (style.bottom) y = 100 - parseFloat(style.bottom);
  // sceneStyle bottom is from bottom, so y is already correct (100-bottom)
  return { x: Math.max(5, Math.min(95, x)), y: Math.max(5, Math.min(95, y)) };
}

// ---------- Fairy hint ----------
function findValidMove(board) {
  const size = board.length;
  const vines = engine?.vines;
  function hasMatch(b) {
    for (let r = 0; r < size; r++) for (let c = 0; c < size - 2; c++) { const v = b[r][c]; if (v >= 0 && !vines?.has(r+","+c) && v === b[r][c+1] && !vines?.has(r+","+(c+1)) && v === b[r][c+2] && !vines?.has(r+","+(c+2))) return true; }
    for (let c = 0; c < size; c++) for (let r = 0; r < size - 2; r++) { const v = b[r][c]; if (v >= 0 && !vines?.has(r+","+c) && v === b[r+1][c] && !vines?.has((r+1)+","+c) && v === b[r+2][c] && !vines?.has((r+2)+","+c)) return true; }
    return false;
  }
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (board[r][c] < 0 || vines?.has(r+","+c)) continue;
    for (const [dr,dc] of [[1,0],[0,1]]) {
      const nr = r+dr, nc = c+dc; if (nr>=size||nc>=size) continue;
      if (board[nr][nc] < 0 || vines?.has(nr+","+nc)) continue;
      const b = board.map(row => row.slice());
      [b[r][c], b[nr][nc]] = [b[nr][nc], b[r][c]];
      if (hasMatch(b)) return { a:{r,c}, b:{r:nr,c:nc} };
    }
  }
  return null;
}
function clearHint() {
  hintMove = null;
  $("#fairyHint")?.classList.add("hidden");
  $$(".tile.hint-from, .tile.hint-to").forEach(el => el.classList.remove("hint-from","hint-to"));
}
function showFairyHint(msg) {
  if (!engine || engine.busy || engine.over || autoPlaying) return;
  const move = findValidMove(engine.board);
  hintMove = move;
  renderBoard(engine.board, []);
  if (move) {
    tileEl(move.a.r, move.a.c)?.classList.add("hint-from");
    tileEl(move.b.r, move.b.c)?.classList.add("hint-to");
  }
  const hint = $("#fairyHint");
  if (hint) {
    hint.textContent = msg || (move ? "Люмина подсказывает: попробуй этот ход ✨" : "Люмина: ходов не видно — попробуй перезапустить уровень.");
    hint.classList.remove("hidden");
    setTimeout(() => { if (hint.textContent === hint.textContent) hint.classList.add("hidden"); }, 3500);
  }
}
function scheduleIdleHint() {
  clearTimeout(hintIdleTimer);
  if (!engine || engine.over) return;
  hintIdleTimer = setTimeout(() => {
    if (!engine || engine.over || engine.busy) return;
    showFairyHint("Люмина: вижу хороший ход! Попробуй подсвеченные фишки ✨");
  }, 12000);
}
$("#hintBtn")?.addEventListener("click", () => { ensureAudio(); showFairyHint("Люмина подсказывает: попробуй этот ход ✨"); });

function updateBoosterUI() {
  const map = { hammer: "boosterHammer", bomb: "boosterBomb", shuffle: "boosterShuffle" };
  for (const [k, id] of Object.entries(map)) {
    const btn = document.getElementById(id);
    const count = document.getElementById(id + "Count");
    if (!btn) continue;
    const n = getBoosterCount(state, k);
    btn.classList.toggle("is-active", activeBooster === k);
    btn.classList.toggle("is-empty", n <= 0);
    if (count) {
      const s = String(n);
      if (count.textContent !== s) { count.textContent = s; bumpEl(count); }
    }
  }
}

function setActiveBooster(kind) {
  if (!engine || engine.busy || engine.over) return;
  if (getBoosterCount(state, kind) <= 0) return;
  if (kind === "shuffle") {
    ensureAudio();
    activeBooster = null;
    boosterTarget = null;
    if (!spendBooster(state, "shuffle")) return;
    saveState(state);
    updateBoosterUI();
    shuffling = true;
    const tiles = $$("#board .tile:not(.void)");
    tiles.forEach((el, i) => {
      const dx = (Math.random() - 0.5) * 26;
      const dy = (Math.random() - 0.5) * 26;
      el.style.setProperty("--sx", dx + "px");
      el.style.setProperty("--sy", dy + "px");
      el.style.animationDelay = (i % 8) * 0.025 + "s";
      el.classList.add("shuffle-out");
    });
    setTimeout(async () => {
      try {
        await engine.shuffleBoard();
      } finally {
        shuffling = false;
      }
      renderBoard(engine.board, [], true);
      $$("#board .tile:not(.void)").forEach((el, i) => {
        el.classList.add("shuffle-in");
        el.style.animationDelay = (i % 8) * 0.035 + "s";
      });
      updateHUD();
    }, 720);
    return;
  }
  activeBooster = activeBooster === kind ? null : kind;
  boosterTarget = null;
  selected = null;
  clearHint();
  renderBoard(engine.board, []);
  updateBoosterUI();
}

["hammer","bomb","shuffle"].forEach(kind => {
  document.getElementById("booster" + kind[0].toUpperCase() + kind.slice(1))?.addEventListener("click", () => setActiveBooster(kind));
});

// ---------- Game ----------
function startLevel(levelId) {
  const level = LEVELS.find((l) => l.id === levelId);
  if (!level) return;
  currentLevelId = levelId;
  selected = null;
  hudPrevScore = null;
  hudPrevMoves = null;
  hudPrevGoal = null;
  endModalShown = false;
  autoPlaying = false;
  activeBooster = null;
  boosterTarget = null;
  updateBoosterUI();
  const ov = $("#boardOverlay"); if (ov) { ov.textContent = ""; ov.classList.add("hidden"); }
  clearHint();
  hideModal();
  engine = new GameEngine(level, {
    onSwap: async (a, b) => {
      sfxSwap();
      await animateSwapTiles(a, b, 220);
      renderBoard(engine.board, []);
    },
    onSwapBack: async (a, b) => {
      sfxBad();
      await animateSwapTiles(a, b, 200);
      renderBoard(engine.board, []);
      shakeBoard();
      // add after the caller's post-swap re-render (runs in the same microtask chain)
      setTimeout(() => {
        const t1 = tileEl(a.r, a.c);
        const t2 = tileEl(b.r, b.c);
        if (t1) t1.classList.add("swap-back");
        if (t2) t2.classList.add("swap-back");
      }, 0);
    },
    onMatch: ({ marked, combo, gain }) => {
      sfxMatch(combo);
      renderBoard(engine.board, marked);
      spawnSparks(marked);
      if (combo > 1) {
        spawnFloatText(`Комбо x${combo}!`, { x: 50, y: 42, combo: true });
        if (combo >= 3) shakeBoard();
      }
      spawnFloatText(`+${gain}`, { x: 50 + (Math.random()*18-9), y: 52 + (Math.random()*10-5) });
      updateHUD();
    },
    onClear: (board) => { renderBoard(board, []); },
    onRefill: (board, movements) => {
      if (shuffling) return;
      const spawnSet = new Set((movements || []).map((m) => m.toR + "," + m.toC));
      renderBoard(board, [], spawnSet.size ? spawnSet : true);
      updateHUD();
    },
    onState: () => { updateHUD(); },
    onMove: () => { updateHUD(); },
  });

  $("#gameLevelNum").textContent = String(level.id);
  $("#gameLevelTitle").textContent = level.title;
  $("#gameLevelStory").textContent = level.story;
  updateHUD();
  renderBoard(engine.board, [], true);
  showScreen("game");
  scheduleIdleHint();
}

function countMatchesOnBoard(board) {
  const size = board.length;
  const marked = Array.from({ length: size }, () => Array(size).fill(false));
  const vines = engine?.vines;
  let any = false;
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      const t = board[r][c]; if (t < 0 || vines?.has(r+","+c)) { c++; continue; }
      let end = c + 1; while (end < size && board[r][end] === t && !vines?.has(r+","+end)) end++;
      if (end - c >= 3) { for (let k = c; k < end; k++) marked[r][k] = true; any = true; }
      c = end;
    }
  }
  for (let c = 0; c < size; c++) {
    let r = 0;
    while (r < size) {
      const t = board[r][c]; if (t < 0 || vines?.has(r+","+c)) { r++; continue; }
      let end = r + 1; while (end < size && board[end][c] === t && !vines?.has(end+","+c)) end++;
      if (end - r >= 3) { for (let k = r; k < end; k++) marked[k][c] = true; any = true; }
      r = end;
    }
  }
  let n = 0; for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (marked[r][c]) n++;
  return { any, count: n };
}

function findBestMove(board) {
  const size = board.length;
  const vines = engine?.vines;
  let best = null;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
    if (board[r][c] < 0 || vines?.has(r+","+c)) continue;
    for (const [dr,dc] of [[1,0],[0,1]]) {
      const nr = r+dr, nc = c+dc; if (nr>=size||nc>=size) continue;
      if (board[nr][nc] < 0 || vines?.has(nr+","+nc)) continue;
      const b = board.map(row => row.slice());
      [b[r][c], b[nr][nc]] = [b[nr][nc], b[r][c]];
      const res = countMatchesOnBoard(b);
      if (!res.any) continue;
      const score = res.count;
      if (!best || score > best.score) best = { a:{r,c}, b:{r:nr,c:nc}, score };
    }
  }
  return best;
}

async function runAutoPlay() {
  if (autoPlaying || !engine || engine.over) return;
  const myEngine = engine;
  autoPlaying = true;
  const overlay = $("#boardOverlay");
  if (overlay) { overlay.textContent = "Цель выполнена! Автоигра…"; overlay.classList.remove("hidden"); }
  try {
    while (engine === myEngine && !myEngine.over && myEngine.movesLeft > 0) {
      if (!$("#screen-game").classList.contains("active")) break;
      const move = findBestMove(myEngine.board);
      if (!move) break;
      selected = null;
      await myEngine.trySwap(move.a, move.b);
      if (engine !== myEngine) break;
      if (!myEngine.over) renderBoard(myEngine.board, []);
      await new Promise(res => setTimeout(res, 180));
    }
  } finally {
    if (engine === myEngine) {
      autoPlaying = false;
      if (overlay) { overlay.textContent = ""; overlay.classList.add("hidden"); }
    }
  }
}

function updateHUD() {
  if (!engine) return;
  const snap = engine.snapshot();
  const goal = snap.goal;
  const [s1, s2, s3] = engine.level.starThresholds;
  const scoreEl = $("#scoreText");
  const movesEl = $("#movesText");
  const goalEl = $("#goalProgressText");
  if (hudPrevScore !== null && snap.score !== hudPrevScore) bumpEl(scoreEl);
  hudPrevScore = snap.score;
  scoreEl.textContent = String(snap.score);
  $("#targetScoreText").textContent = String(s1);
  if (hudPrevMoves !== null && snap.movesLeft !== hudPrevMoves) bumpEl(movesEl);
  hudPrevMoves = snap.movesLeft;
  movesEl.textContent = `${snap.movesLeft}`;
  movesEl.classList.toggle("moves-low", snap.movesLeft <= 3 && snap.movesLeft > 0);
  $("#goalText").textContent = goal.done ? `✓ ${goal.text}` : goal.text;
  const nextStar = snap.stars < 1 ? `★ ${s1}` : snap.stars < 2 ? `★★ ${s2}` : snap.stars < 3 ? `★★★ ${s3}` : "★★★ макс";
  const prog = `${Math.min(goal.current, goal.target)}/${goal.target}`;
  if (hudPrevGoal !== null && prog !== hudPrevGoal) bumpEl(goalEl);
  hudPrevGoal = prog;
  goalEl.textContent = goal.done ? `${prog} · цель выполнена · ${nextStar}` : `${prog} · ${nextStar}`;
  const pct = Math.min(100, (goal.current / goal.target) * 100);
  $("#goalProgressFill").style.width = pct + "%";

  const stars = snap.stars;
  $$("#starsRow .star-slot").forEach((el, i) => {
    const wasEarned = el.classList.contains("earned");
    const nowEarned = i < stars;
    el.classList.toggle("earned", nowEarned);
    if (nowEarned && !wasEarned) {
      el.classList.add("just-earned");
      clearTimeout(el._starTimer);
      el._starTimer = setTimeout(() => el.classList.remove("just-earned"), 700);
    }
  });

  if (!engine.busy && goal.done && !snap.over && snap.movesLeft > 0 && !autoPlaying) {
    runAutoPlay();
  }

  if (snap.over && !endModalShown) {
    endModalShown = true;
    setTimeout(() => showEndModal(snap), 350);
  }
}

function updateBoosterHighlight() {
  const boardEl = $("#board");
  if (!boardEl) return;
  const wantBlast = new Set();
  let wantTarget = null;
  if (boosterTarget?.kind === "hammer") {
    wantTarget = `${boosterTarget.r},${boosterTarget.c}`;
  } else if (boosterTarget?.kind === "bomb") {
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = boosterTarget.r + dr, cc = boosterTarget.c + dc;
      if (rr < 0 || rr >= SIZE || cc < 0 || cc >= SIZE) continue;
      const t = tileEl(rr, cc);
      if (!t || t.classList.contains("void")) continue;
      wantBlast.add(`${rr},${cc}`);
    }
    wantTarget = `${boosterTarget.r},${boosterTarget.c}`;
  }
  boardEl.querySelectorAll(".tile").forEach(el => {
    const k = `${el.dataset.r},${el.dataset.c}`;
    el.classList.toggle("booster-blast", wantBlast.has(k));
    el.classList.toggle("booster-target", wantTarget === k);
  });
  const old = boardEl.querySelector(".booster-blast-outline");
  if (boosterTarget?.kind === "bomb") {
    const r0 = Math.max(0, boosterTarget.r - 1), r1 = Math.min(SIZE - 1, boosterTarget.r + 1);
    const c0 = Math.max(0, boosterTarget.c - 1), c1 = Math.min(SIZE - 1, boosterTarget.c + 1);
    const gr = `${r0 + 1} / ${r1 + 2}`, gc = `${c0 + 1} / ${c1 + 2}`;
    if (old) { old.style.gridRow = gr; old.style.gridColumn = gc; }
    else {
      const outline = document.createElement("div");
      outline.className = "booster-blast-outline";
      outline.style.gridRow = gr; outline.style.gridColumn = gc;
      boardEl.appendChild(outline);
    }
  } else if (old) old.remove();
}

function renderBoard(board, markedMatrix = [], spawn = false) {
  const boardEl = $("#board");
  boardEl.innerHTML = "";
  const spawnAll = spawn === true;
  const spawnSet = spawn instanceof Set ? spawn : null;
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const t = board[r][c];
      const tile = document.createElement("button");
      tile.className = "tile";
      const key = r + "," + c;
      if (t >= 0 && (spawnAll || (spawnSet && spawnSet.has(key)))) {
        tile.classList.add(spawnAll ? "spawn" : "fall");
        if (spawnAll) {
          tile.style.animationDelay = (r * 0.04) + "s";
          tile.style.animationDuration = (0.42 + r * 0.015) + "s";
        } else {
          tile.style.animationDelay = (r * 0.012) + "s";
        }
      }
      if (selected && selected.r === r && selected.c === c) tile.classList.add("selected");
      if (markedMatrix[r] && markedMatrix[r][c]) tile.classList.add("matched");
      if (boosterTarget) {
        if (boosterTarget.kind === "hammer" && boosterTarget.r === r && boosterTarget.c === c) {
          tile.classList.add("booster-target");
        }
        if (boosterTarget.kind === "bomb") {
          if (Math.abs(boosterTarget.r - r) <= 1 && Math.abs(boosterTarget.c - c) <= 1 && t !== -2) {
            tile.classList.add("booster-blast");
            if (boosterTarget.r === r && boosterTarget.c === c) tile.classList.add("booster-target");
          }
        }
      }
      tile.dataset.r = String(r);
      tile.dataset.c = String(c);
      // Explicit grid placement: prevents auto-placement from skipping
      // cells occupied by the bomb outline overlay (which has definite position).
      tile.style.gridRow = String(r + 1);
      tile.style.gridColumn = String(c + 1);
      if (t === -2) {
        tile.classList.add("void");
        tile.dataset.type = "";
        tile.innerHTML = "";
        tile.disabled = true;
      } else if (t < 0) {
        tile.classList.add("empty");
        tile.dataset.type = "";
        tile.innerHTML = "";
      } else {
        tile.dataset.type = String(t);
        const gem = TILE_TYPES[t]?.gem || "";
        const vined = engine?.vines?.has(r + "," + c);
        if (vined) tile.classList.add("vined");
        tile.innerHTML = `<span class="gem">${gem}</span>${vined ? `<span class="vine-overlay" aria-hidden="true"><svg viewBox="0 0 64 64" fill="none"><path d="M12 52C18 42 20 34 28 28C36 22 44 20 52 12" stroke="#5fbe4a" stroke-width="5" stroke-linecap="round"/><path d="M20 52C24 44 30 38 36 34C42 30 48 24 52 20" stroke="#7ed957" stroke-width="4" stroke-linecap="round"/><path d="M16 44C22 44 24 40 28 36" stroke="#4ca83a" stroke-width="4" stroke-linecap="round"/><path d="M36 28C40 24 44 22 50 22" stroke="#4ca83a" stroke-width="4" stroke-linecap="round"/><ellipse cx="18" cy="46" rx="5" ry="3.2" fill="#7ed957" transform="rotate(-30 18 46)"/><ellipse cx="30" cy="34" rx="5" ry="3.2" fill="#8fe06a" transform="rotate(-35 30 34)"/><ellipse cx="42" cy="24" rx="5" ry="3.2" fill="#7ed957" transform="rotate(-35 42 24)"/></svg></span>` : ""}`;
      }
      tile.addEventListener("click", onTileClick);
      boardEl.appendChild(tile);
    }
  }
  if (boosterTarget && boosterTarget.kind === "bomb") {
    const r0 = Math.max(0, boosterTarget.r - 1), r1 = Math.min(SIZE - 1, boosterTarget.r + 1);
    const c0 = Math.max(0, boosterTarget.c - 1), c1 = Math.min(SIZE - 1, boosterTarget.c + 1);
    const outline = document.createElement("div");
    outline.className = "booster-blast-outline";
    outline.style.gridRow = `${r0 + 1} / ${r1 + 2}`;
    outline.style.gridColumn = `${c0 + 1} / ${c1 + 2}`;
    boardEl.appendChild(outline);
  }
}

async function onTileClick(e) {
  if (suppressClick) { suppressClick = false; return; }
  ensureAudio();
  clearHint();
  clearTimeout(hintIdleTimer);
  if (!engine || engine.busy || engine.over || autoPlaying) return;
  const tile = e.currentTarget;
  const r = Number(tile.dataset.r);
  const c = Number(tile.dataset.c);

  if (activeBooster === "hammer" || activeBooster === "bomb") {
    if (engine.board[r][c] < 0) return;
    const kind = activeBooster;
    if (boosterTarget && boosterTarget.kind === kind && boosterTarget.r === r && boosterTarget.c === c) {
      activeBooster = null;
      boosterTarget = null;
      if (!spendBooster(state, kind)) { updateBoosterUI(); return; }
      saveState(state);
      updateBoosterUI();
      if (kind === "hammer") await engine.activateHammer(r, c);
      else await engine.activateBomb(r, c);
      updateHUD();
    } else {
      boosterTarget = { kind, r, c };
      updateBoosterHighlight();
    }
    return;
  }

  if (engine.vines?.has(r + "," + c)) return;

  if (!selected) {
    selected = { r, c };
    renderBoard(engine.board, []);
    return;
  }

  if (selected.r === r && selected.c === c) {
    selected = null;
    renderBoard(engine.board, []);
    return;
  }

  const target = { r, c };
  if (engine.isAdjacent(selected, target)) {
    const a = selected;
    selected = null;
    renderBoard(engine.board, []);
    await engine.trySwap(a, target);
    if (!engine.over) renderBoard(engine.board, []);
  } else {
    selected = { r, c };
    renderBoard(engine.board, []);
  }
  scheduleIdleHint();
}

// ---------- Swipe ----------
function setupSwipe() {
  const boardEl = $("#board");
  if (!boardEl) return;
  const THRESH = 22;
  boardEl.addEventListener("pointerdown", (e) => {
    if (!engine || engine.busy || engine.over || autoPlaying) return;
    const tile = e.target.closest(".tile");
    if (!tile || tile.classList.contains("empty") || tile.classList.contains("vined")) return;
    drag = {
      startX: e.clientX, startY: e.clientY,
      r: Number(tile.dataset.r), c: Number(tile.dataset.c),
      handled: false, pointerId: e.pointerId,
    };
    boardEl.setPointerCapture?.(e.pointerId);
  });
  boardEl.addEventListener("pointermove", async (e) => {
    if (!drag || drag.handled || e.pointerId !== drag.pointerId) return;
    if (!engine || engine.busy || engine.over || autoPlaying) return;
    if (activeBooster === "hammer" || activeBooster === "bomb") return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (Math.abs(dx) < THRESH && Math.abs(dy) < THRESH) return;
    let dr = 0, dc = 0;
    if (Math.abs(dx) > Math.abs(dy)) dc = dx > 0 ? 1 : -1;
    else dr = dy > 0 ? 1 : -1;
    const nr = drag.r + dr, nc = drag.c + dc;
    drag.handled = true;
    suppressClick = true;
    if (nr < 0 || nr >= SIZE || nc < 0 || nc >= SIZE) return;
    if (engine.vines?.has(nr + "," + nc)) return;
    ensureAudio();
    clearHint();
    clearTimeout(hintIdleTimer);
    selected = null;
    renderBoard(engine.board, []);
    await engine.trySwap({ r: drag.r, c: drag.c }, { r: nr, c: nc });
    if (!engine.over) renderBoard(engine.board, []);
    scheduleIdleHint();
  });
  const endDrag = (e) => {
    if (!drag) return;
    if (drag.handled) { suppressClick = true; setTimeout(() => { suppressClick = false; }, 250); }
    if (e?.pointerId != null) boardEl.releasePointerCapture?.(e.pointerId);
    drag = null;
  };
  boardEl.addEventListener("pointerup", endDrag);
  boardEl.addEventListener("pointercancel", endDrag);
}

// ---------- Modal ----------
function showLevelBrief(levelId) {
  const level = LEVELS.find((l) => l.id === levelId);
  if (!level) return;
  const stars = state.starsEarned[levelId] || 0;
  const goal = level.goal.type === "score"
    ? `Набрать ${level.goal.target} очков`
    : level.goal.type === "vines"
    ? `Освободить фишки от лозы: ${level.goal.target}`
    : `Собрать ${TILE_TYPES[level.goal.tile].gem} ${TILE_TYPES[level.goal.tile].name}: ${level.goal.target}`;
  const [s1, s2, s3] = level.starThresholds;
  $("#confetti").innerHTML = "";
  $("#modalStars").innerHTML = [1,2,3].map(i => `<span class="${i <= stars ? "earned" : ""}">★</span>`).join("");
  $("#modalTitle").textContent = `Уровень ${level.id}: ${level.title}`;
  $("#modalText").textContent = level.story;
  const vineNote = level.goal.type === "vines" ? `<div style="margin-top:8px;color:#b8f0a2">🌿 Составляй комбинации рядом с лозой, чтобы освободить фишки.</div>` : "";
  $("#modalReward").innerHTML = `<div style="color:var(--text);font-size:0.98rem;line-height:1.6"><strong style="color:var(--gold)">Цель:</strong> ${goal}<br><span style="color:var(--muted)">Ходов: ${level.moves} · Выполните цель и набирайте очки для звёзд</span><div style="margin-top:8px;color:var(--muted)"><strong style="color:var(--gold)">Звёзды за очки:</strong> ★ ${s1} · ★★ ${s2} · ★★★ ${s3}</div>${vineNote}</div>`;
  const actions = $("#modalActions");
  actions.innerHTML = "";
  const backBtn = document.createElement("button");
  backBtn.className = "btn btn-secondary";
  backBtn.textContent = "Назад";
  backBtn.addEventListener("click", hideModal);
  const startBtn = document.createElement("button");
  startBtn.className = "btn btn-primary";
  startBtn.textContent = "Начать";
  startBtn.addEventListener("click", () => { hideModal(); startLevel(level.id); });
  actions.append(backBtn, startBtn);
  cancelModalHide();
  $("#modal").classList.remove("hidden");
}

function showEndModal(snap) {
  if (!engine || engine.level.id !== currentLevelId) return;
  if (!$("#screen-game").classList.contains("active")) return;
  clearHint();
  clearTimeout(hintIdleTimer);
  const level = engine.level;
  const won = snap.won;
  const stars = won ? engine.starsForScore(snap.score) : 0;
  const prevStars = state.starsEarned[level.id] || 0;

  let locationRewards = [];
  if (won) {
    recordLevelResult(state, level.id, stars);
    for (const g of GARDENS) {
      const gardenLevels = LEVELS.filter(l => l.gardenId === g.id);
      const complete = gardenLevels.length > 0 && gardenLevels.every(l => (state.starsEarned[l.id] || 0) > 0);
      if (complete && !isLocationRewardClaimed(state, g.id)) {
        const reward = claimLocationReward(state, g.id);
        if (reward) locationRewards.push({ garden: g, reward });
      }
    }
    saveState(state);
    renderTopbar();
    sfxWin();
    burstConfetti();
  } else {
    sfxLose();
  }

  const modal = $("#modal");
  const starsEl = $("#modalStars");
  starsEl.innerHTML = [1,2,3].map(i => `<span class="${i <= stars ? "earned" : ""}">★</span>`).join("");

  $("#modalTitle").textContent = won ? "Уровень пройден!" : "Ходы закончились";
  const gained = won ? Math.max(0, stars - prevStars) : 0;
  const starWord = stars === 1 ? "звезду" : (stars >= 2 && stars <= 4) ? "звезды" : "звёзд";
  $("#modalText").textContent = won
    ? `«${level.title}» завершён. ${gained > 0 ? `Отлично! Вы заработали ${stars} ${starWord}!` : `Вы набрали ${stars} ${starWord} за этот уровень.`}`
    : `Не хватило немного магии. Попробуй ещё раз — цель: ${engine.goalProgress().text.toLowerCase()}.`;

  const [s1,s2,s3] = level.starThresholds;
  const rewardHtml = locationRewards.map(({ garden, reward }) => {
    const parts = [];
    if (reward.hammer) parts.push(`🔨×${reward.hammer}`);
    if (reward.bomb) parts.push(`💣×${reward.bomb}`);
    if (reward.shuffle) parts.push(`🔀×${reward.shuffle}`);
    return `<div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(255,216,74,0.12);border:1px solid rgba(255,216,74,0.28);color:var(--gold)"><strong>Награда за локацию «${garden.name}»:</strong><div style="margin-top:4px;color:var(--text)">${parts.join(" · ")}</div></div>`;
  }).join("");
  $("#modalReward").innerHTML = won
    ? `<div>Счёт: ${snap.score}</div><div style="margin-top:4px;color:var(--muted);font-size:0.9rem">Звёзды: ★ ${s1} · ★★ ${s2} · ★★★ ${s3}</div>${rewardHtml}`
    : `Счёт: ${snap.score}`;

  const actions = $("#modalActions");
  actions.innerHTML = "";

  const retryBtn = document.createElement("button");
  retryBtn.className = "btn btn-secondary";
  retryBtn.textContent = "Ещё раз";
  retryBtn.addEventListener("click", () => { hideModal(); startLevel(level.id); });

  const mapBtn = document.createElement("button");
  mapBtn.className = "btn btn-ghost";
  mapBtn.textContent = "К уровням";
  mapBtn.addEventListener("click", () => { hideModal(); showScreen("path"); renderMap(); });

  actions.appendChild(retryBtn);
  if (won) {
    const next = LEVELS.find((l) => l.id === level.id + 1);
    if (next) {
      const nextBtn = document.createElement("button");
      nextBtn.className = "btn btn-primary";
      nextBtn.textContent = "Следующий уровень";
      nextBtn.addEventListener("click", () => { hideModal(); showLevelBrief(next.id); });
      actions.appendChild(nextBtn);
    } else {
      const doneBtn = document.createElement("button");
      doneBtn.className = "btn btn-primary";
      doneBtn.textContent = "К саду";
      doneBtn.addEventListener("click", () => { hideModal(); showScreen("world"); renderMap(); });
      actions.appendChild(doneBtn);
    }
  } else {
    retryBtn.className = "btn btn-primary";
  }

  cancelModalHide();
  modal.classList.remove("hidden");
}

let modalHideTimer = 0;
function cancelModalHide() {
  if (modalHideTimer) { clearTimeout(modalHideTimer); modalHideTimer = 0; }
  $("#modal").classList.remove("closing");
}
function hideModal() {
  const m = $("#modal");
  $("#confetti").innerHTML = "";
  if (m.classList.contains("hidden")) return;
  if (modalHideTimer) return; // already closing
  m.classList.add("closing");
  modalHideTimer = setTimeout(() => {
    modalHideTimer = 0;
    if (m.classList.contains("closing")) {
      m.classList.remove("closing");
      m.classList.add("hidden");
    }
  }, 230);
}
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") { /* don't close on backdrop during end */ } });

function showDailyRewardModal() {
  if (!canClaimDailyReward(state)) return;
  const modal = $("#modal");
  $("#confetti").innerHTML = "";
  $("#modalStars").innerHTML = `<span class="earned">🎁</span>`;
  $("#modalTitle").textContent = "Ежедневный бонус";
  $("#modalText").textContent = "Заходи каждый день и получай волшебные бонусы для прохождения уровней!";
  $("#modalReward").innerHTML = `<div style="color:var(--muted);font-size:0.95rem">Нажми «Забрать», чтобы получить случайный бонус.</div>`;
  const actions = $("#modalActions");
  actions.innerHTML = "";
  const laterBtn = document.createElement("button");
  laterBtn.className = "btn btn-secondary";
  laterBtn.textContent = "Позже";
  laterBtn.addEventListener("click", () => { dailyRewardDismissedThisSession = true; hideModal(); });
  const claimBtn = document.createElement("button");
  claimBtn.className = "btn btn-primary";
  claimBtn.textContent = "Забрать";
  claimBtn.addEventListener("click", () => {
    const reward = claimDailyReward(state);
    if (!reward) { hideModal(); return; }
    saveState(state);
    updateBoosterUI();
    sfxBuy();
    burstConfetti();
    const names = { hammer: "Молоток 🔨", bomb: "Бомба 💣", shuffle: "Перемешивание 🔀" };
    $("#modalStars").innerHTML = `<span class="earned">✨</span>`;
    $("#modalTitle").textContent = "Бонус получен!";
    $("#modalText").textContent = `Ты получил: ${names[reward.kind] || reward.kind} ×${reward.amount}`;
    $("#modalReward").innerHTML = `<div style="color:var(--muted);font-size:0.95rem">Бонус добавлен в инвентарь и не исчезнет после перезапуска уровня.</div>`;
    actions.innerHTML = "";
    const okBtn = document.createElement("button");
    okBtn.className = "btn btn-primary";
    okBtn.textContent = "Отлично";
    okBtn.addEventListener("click", hideModal);
    actions.appendChild(okBtn);
  });
  actions.append(laterBtn, claimBtn);
  cancelModalHide();
  modal.classList.remove("hidden");
}

// ---------- Init ----------
initSparkles();
initHomePathSparkles();
initParallax();
setupSwipe();
applyTheme();
renderMap();
applyWorldProgression();
// auto-claim location rewards for already-completed gardens (migration-friendly)
let claimedAny = false;
for (const g of GARDENS) {
  const gardenLevels = LEVELS.filter(l => l.gardenId === g.id);
  const complete = gardenLevels.length > 0 && gardenLevels.every(l => (state.starsEarned[l.id] || 0) > 0);
  if (complete && !isLocationRewardClaimed(state, g.id)) {
    claimLocationReward(state, g.id);
    claimedAny = true;
  }
}
if (claimedAny) { saveState(state); updateBoosterUI(); }
showScreen("home");
setTimeout(() => { if (!$("#modal") || $("#modal").classList.contains("hidden")) showDailyRewardModal(); }, 500);