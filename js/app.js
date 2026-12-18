// UI: song list, song player, simple metronome, song editor. Timing lives in timeline.js / player.js.

import { Player } from "./player.js";
import { applyStatic, detectLang, getLang, LANGS, setLang, t } from "./i18n.js";
import {
  blankSection, exportJson, loadSettings, loadSongs, newId, normalizeSong, parseImport, saveSettings, saveSongs,
} from "./store.js";
import {
  accentPattern, formatTime, generate, generateSimple, sectionStarts, songDuration, totalBars,
} from "./timeline.js";

const $ = (id) => document.getElementById(id);

/** Tiny DOM builder: el("button", { class: "x", onclick: fn }, "text", child). */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children) node.append(child);
  return node;
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const state = {
  songs: loadSongs(),
  settings: loadSettings(),
  view: "simple",
  // song player
  song: null,
  startFrom: 0, // section the next Start begins at
  runFrom: 0,
  loop: null, // section index being looped
  queued: null, // section we will switch to at the next bar line
  scale: 1, // practice tempo, never saved
  playing: false,
  current: null, // section index heard right now
  opts: null,
  lastEv: null,
  // simple metronome
  simplePlaying: false,
  simpleOpts: null,
  editingPresets: false,
  // editor
  draft: null,
  wake: null,
};

const flashEnabled = () => state.settings.flash === true;

const player = new Player({
  onBeat: (ev) => (state.simplePlaying ? onSimpleBeat(ev) : onBeat(ev)),
  onEnd: () => onEnd(),
  onBlocked: () => toast(t("sound.blocked")),
});
player.volume = state.settings.volume;

// ---------- navigation ----------

function show(view) {
  state.view = view;
  for (const name of ["library", "simple", "player", "editor"]) $(`view-${name}`).hidden = name !== view;
  $("tabs").hidden = view !== "library" && view !== "simple";
  $("tabSongs").setAttribute("aria-current", String(view === "library"));
  $("tabSimple").setAttribute("aria-current", String(view === "simple"));
  window.scrollTo(0, 0);
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.hidden = true; }, 3200);
}

function pulse(strong) {
  const flash = $("flash");
  flash.classList.remove("on", "strong");
  void flash.offsetWidth; // restart the animation
  flash.classList.add("on");
  if (strong) flash.classList.add("strong");
}

function renderDots(container, sec, active) {
  const pattern = accentPattern(sec);
  if (container.children.length !== sec.beats || container.dataset.pattern !== pattern.join()) {
    container.dataset.pattern = pattern.join();
    container.replaceChildren(...pattern.map((accent) => el("span", { class: `dot ${accent}` })));
  }
  [...container.children].forEach((dot, i) => dot.classList.toggle("on", i === active));
}

async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock !== undefined) state.wake = await navigator.wakeLock.request("screen");
    else if (!on && state.wake !== null) {
      await state.wake.release();
      state.wake = null;
    }
  } catch {
    // not supported or refused: the screen may dim, the metronome keeps going
  }
}

// ---------- library ----------

function renderLibrary() {
  const list = $("songList");
  if (state.songs.length === 0) {
    list.replaceChildren(el("li", { class: "hint" }, t("lib.empty")));
    return;
  }
  list.replaceChildren(
    ...state.songs.map((song) =>
      el("li", { class: "song" },
        el("h3", {}, song.name),
        el("p", { class: "mono" }, t("lib.meta", { sections: song.sections.length, bars: totalBars(song), time: formatTime(songDuration(song)) })),
        el("div", { class: "row" },
          el("button", { class: "btn primary", onclick: () => openPlayer(song) }, t("lib.play")),
          el("button", { class: "btn", onclick: () => openEditor(song) }, t("lib.edit"))))),
  );
}

function downloadSongs() {
  const blob = new Blob([exportJson(state.songs)], { type: "application/json" });
  const link = el("a", { href: URL.createObjectURL(blob), download: "metronome-songs.json" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function importSongs(file) {
  try {
    const imported = parseImport(await file.text());
    if (imported.length === 0) throw new Error("empty");
    for (const song of imported) {
      // Never overwrite a local song: a shared song with a known id is kept as a copy.
      if (state.songs.some((s) => s.id === song.id)) song.id = newId();
      state.songs.push(song);
    }
    saveSongs(state.songs);
    renderLibrary();
    toast(t("lib.imported", { n: imported.length }));
  } catch {
    toast(t("lib.importFailed"));
  }
}

async function soundTest() {
  const ok = await player.test();
  if (!ok) toast(t("sound.blocked"));
}

// ---------- song player ----------

function openPlayer(song) {
  state.song = song;
  state.startFrom = 0;
  state.loop = null;
  state.queued = null;
  state.scale = 1;
  state.current = null;
  $("songTitle").textContent = song.name;
  syncSettingsUi();
  renderPlan();
  resetStage();
  show("player");
}

function resetStage(label = t("player.ready")) {
  const first = state.song.sections[state.startFrom];
  $("nowLabel").textContent = label;
  $("nowName").textContent = first.name;
  $("nowBar").textContent = "";
  $("bpmNum").textContent = String(Math.round(first.bpm * state.scale));
  $("progress").style.width = "0";
  renderDots($("dots"), first, -1);
  $("next").replaceChildren();
  $("next").className = "next";
  renderPlayButton();
}

function renderPlayButton() {
  const button = $("playBtn");
  button.textContent = state.playing ? t("player.stop") : t("player.start");
  button.classList.toggle("stop", state.playing);
}

function tempoBadge(prev, sec) {
  const from = prev.bpmEnd ?? prev.bpm;
  if (sec.bpm === from) return null;
  const down = sec.bpm < from;
  return el("span", { class: down ? "badge-down" : "badge-up" }, ` ${down ? "▼" : "▲"}`);
}

function renderPlan() {
  const song = state.song;
  const starts = sectionStarts(song);
  $("plan").replaceChildren(
    ...song.sections.map((sec, i) => {
      const bpm = sec.bpmEnd === null ? `${sec.bpm}` : `${sec.bpm}→${sec.bpmEnd}`;
      const badge = i > 0 ? tempoBadge(song.sections[i - 1], sec) : null;
      return el("li", { class: "plan-row", "data-i": i },
        el("button", { class: "plan-main", onclick: () => queueSection(i) },
          el("span", { class: "plan-name" }, sec.name),
          el("span", { class: "plan-meta mono" }, `${t("plan.bars", { n: sec.bars })} · ${bpm} BPM · ${formatTime(starts[i])}`, badge ?? "")),
        el("button", {
          class: "plan-loop", "aria-label": t("player.loop"), "aria-pressed": String(state.loop === i), title: t("player.loop"),
          onclick: () => toggleLoop(i),
        }, "↻"));
    }),
  );
  markPlan();
}

function markPlan() {
  for (const row of $("plan").children) {
    const i = Number(row.dataset.i);
    row.classList.toggle("is-current", state.playing && state.current === i);
    row.classList.toggle("is-queued", state.playing && state.queued === i);
    row.classList.toggle("is-start", !state.playing && state.startFrom === i);
    row.querySelector(".plan-loop").setAttribute("aria-pressed", String(state.loop === i));
  }
}

/** The "Next" box under the big display. A queued jump counts as a change on the next bar line. */
function renderNext(ev) {
  const song = state.song;
  const counting = ev.section === -1;
  const idx = counting ? state.runFrom : ev.section;
  const box = $("next");

  let targetIdx = null;
  let remaining = ev.bars - ev.bar;
  if (state.queued !== null) {
    targetIdx = state.queued;
    remaining = 0;
  } else if (counting) targetIdx = idx;
  else if (state.loop !== idx && idx + 1 < song.sections.length) targetIdx = idx + 1;

  if (targetIdx === null) {
    box.className = "next";
    box.replaceChildren(el("b", {}, state.loop === idx ? t("player.looping") : t("player.lastSection")));
    return;
  }
  const target = song.sections[targetIdx];
  const from = counting ? target.bpm : (song.sections[idx].bpmEnd ?? song.sections[idx].bpm);
  const delta = target.bpm === from ? "" : target.bpm < from ? "▼" : "▲";
  const when = remaining === 0 ? t("player.nextBar") : remaining === 1 ? t("player.inBar") : t("player.inBars", { n: remaining });
  box.className = `next${remaining === 0 ? " warn" : ""}${remaining === 0 && delta !== "" ? " change" : ""}`;
  box.replaceChildren(
    el("span", { class: "label mono" }, t("player.next")),
    el("b", {}, target.name),
    el("span", { class: "mono" }, `${delta} ${target.bpm} BPM`),
    el("span", { class: "when mono" }, when),
  );
}

function onBeat(ev) {
  const song = state.song;
  const counting = ev.section === -1;
  const sec = counting ? song.sections[state.runFrom] : song.sections[ev.section];
  state.current = counting ? null : ev.section;
  state.lastEv = ev;
  if (state.queued !== null && ev.sectionStart && ev.section === state.queued) state.queued = null;

  $("nowLabel").textContent = counting
    ? t("player.countIn")
    : t("player.section", { i: ev.section + 1, n: song.sections.length }) + (state.loop === ev.section ? "  ↻" : "");
  $("nowName").textContent = counting ? t("player.countIn") : sec.name;
  $("nowBar").textContent = t("player.bar", { bar: ev.bar, bars: ev.bars });
  $("bpmNum").textContent = String(Math.round(ev.bpm));
  renderDots($("dots"), counting ? { beats: ev.beats, accents: "" } : sec, ev.beat);
  renderNext(ev);
  markPlan();

  if (!counting) {
    const before = song.sections.slice(0, ev.section).reduce((n, s) => n + s.bars * s.beats, 0);
    const total = song.sections.reduce((n, s) => n + s.bars * s.beats, 0);
    const done = before + (ev.bar - 1) * sec.beats + ev.beat;
    $("progress").style.width = `${(100 * done) / total}%`;
  }
  if (flashEnabled()) pulse(ev.accent === "strong");
}

function onEnd() {
  if (state.simplePlaying) return;
  state.playing = false;
  state.current = null;
  state.queued = null;
  state.startFrom = 0;
  keepAwake(false);
  resetStage(t("player.finished"));
  $("progress").style.width = "100%";
  markPlan();
}

async function play(from) {
  state.runFrom = from;
  state.queued = null;
  state.opts = {
    from,
    countIn: state.song.countIn,
    scale: state.scale,
    loopSection: state.loop,
    jumpTo: null,
    markChange: state.settings.markChange,
  };
  state.playing = true;
  renderPlayButton();
  await player.start(generate(state.song, state.opts), state.opts);
  keepAwake(true);
}

function stop() {
  player.stop();
  state.playing = false;
  state.current = null;
  state.queued = null;
  state.opts = null;
  keepAwake(false);
  if (state.song !== null && state.view === "player") resetStage();
  markPlan();
}

/** Switch to section `i`: at the next bar line while playing, or as the starting point when stopped. */
function queueSection(i) {
  const last = state.song.sections.length - 1;
  if (i < 0 || i > last) return;
  if (!state.playing) {
    state.startFrom = i;
    markPlan();
    resetStage();
    return;
  }
  state.queued = i;
  state.opts.jumpTo = i;
  if (state.lastEv !== null) renderNext(state.lastEv);
  markPlan();
}

/** Pedal / keys: move one section forwards or backwards (relative to a section already queued). */
function stepSection(delta) {
  const base = state.playing ? (state.queued ?? state.current ?? state.runFrom) : state.startFrom;
  queueSection(base + delta);
}

function toggleLoop(i) {
  state.loop = state.loop === i ? null : i;
  if (state.opts !== null) state.opts.loopSection = state.loop;
  if (!state.playing && state.loop !== null) state.startFrom = i;
  markPlan();
  if (!state.playing) resetStage();
}

function syncSettingsUi() {
  $("volume").value = String(state.settings.volume);
  $("flashOpt").checked = flashEnabled();
  $("markOpt").checked = state.settings.markChange;
  $("countIn").value = String(state.song?.countIn ?? 1);
  const pct = Math.round(state.scale * 100);
  $("scale").value = String(pct);
  $("scaleOut").textContent = `${pct}%`;
  $("scaleOut").className = pct === 100 ? "" : "warn";
  $("stageBtn").setAttribute("aria-pressed", String(state.settings.stage));
  document.body.classList.toggle("stage-mode", state.settings.stage);
}

function bindPlayer() {
  $("playerBack").addEventListener("click", () => {
    stop();
    show("library");
  });
  $("playBtn").addEventListener("click", () => (state.playing ? stop() : play(state.startFrom)));
  $("prevBtn").addEventListener("click", () => stepSection(-1));
  $("nextBtn").addEventListener("click", () => stepSection(1));
  $("stageBtn").addEventListener("click", () => {
    state.settings.stage = !state.settings.stage;
    saveSettings(state.settings);
    syncSettingsUi();
  });
  $("volume").addEventListener("input", (e) => {
    state.settings.volume = Number(e.target.value);
    player.setVolume(state.settings.volume);
    saveSettings(state.settings);
  });
  const setScale = (value) => {
    state.scale = value;
    if (state.opts !== null) state.opts.scale = value;
    syncSettingsUi();
    if (!state.playing) resetStage();
  };
  $("scale").addEventListener("input", (e) => setScale(Number(e.target.value) / 100));
  $("scaleReset").addEventListener("click", () => setScale(1));
  $("countIn").replaceChildren(...[0, 1, 2, 3, 4].map((n) => el("option", { value: n }, String(n))));
  $("countIn").addEventListener("change", (e) => {
    state.song.countIn = Number(e.target.value);
    if (state.opts !== null) state.opts.countIn = state.song.countIn;
    saveSongs(state.songs);
  });
  $("flashOpt").addEventListener("change", (e) => {
    state.settings.flash = e.target.checked;
    saveSettings(state.settings);
  });
  $("markOpt").addEventListener("change", (e) => {
    state.settings.markChange = e.target.checked;
    if (state.opts !== null) state.opts.markChange = e.target.checked;
    saveSettings(state.settings);
  });
  document.addEventListener("visibilitychange", () => {
    if ((state.playing || state.simplePlaying) && document.visibilityState === "visible") keepAwake(true);
  });

  // Keyboard and Bluetooth pedals (most pedals behave like a keyboard).
  document.addEventListener("keydown", (e) => {
    if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName) && e.target.type !== "range") return;
    const key = e.code;
    if (e.target.tagName === "BUTTON" && key === "Space") return; // the focused button handles it
    if (state.view === "player") {
      if (key === "Space") $("playBtn").click();
      else if (["ArrowRight", "ArrowDown", "PageDown"].includes(key)) stepSection(1);
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(key)) stepSection(-1);
      else return;
      e.preventDefault();
    } else if (state.view === "simple" && key === "Space") {
      e.preventDefault();
      $("sPlay").click();
    }
  });
}

// ---------- simple metronome ----------

const BPM_RANGE = [20, 300];

function setSimpleBpm(bpm) {
  const value = clamp(Math.round(bpm), ...BPM_RANGE);
  state.settings.simpleBpm = value;
  if (state.simpleOpts !== null) state.simpleOpts.bpm = value; // read live by the generator
  saveSettings(state.settings);
  renderSimple();
}

function renderSimple() {
  const { simpleBpm: bpm, presets } = state.settings;
  $("sBpm").textContent = String(bpm);
  $("sRange").value = String(bpm);
  $("sPlay").textContent = state.simplePlaying ? t("player.stop") : t("player.start");
  $("sPlay").classList.toggle("stop", state.simplePlaying);
  $("sBeats").value = String(state.settings.simpleBeats);
  $("sAccent").checked = state.settings.simpleAccent;
  $("sChange").value = state.settings.simpleChange === "bar" ? "bar" : "beat";
  $("sFlash").checked = flashEnabled();
  renderDots($("sDots"), { beats: state.settings.simpleBeats, accents: "" }, -1);

  $("presets").replaceChildren(
    ...presets.map((value) =>
      el("button", {
        class: `preset${value === bpm ? " is-active" : ""}${state.editingPresets ? " is-editing" : ""}`,
        "aria-pressed": String(value === bpm),
        onclick: () => {
          if (state.editingPresets) {
            state.settings.presets = state.settings.presets.filter((p) => p !== value);
            saveSettings(state.settings);
            renderSimple();
          } else setSimpleBpm(value);
        },
      }, state.editingPresets ? `✕ ${value}` : String(value))),
  );
  $("presetEdit").textContent = state.editingPresets ? t("simple.done") : t("simple.edit");
  $("presetHint").textContent = state.editingPresets ? t("simple.removeHint") : t("simple.presetsHint");
  $("presetAdd").hidden = !state.editingPresets;
  $("presetAddCurrent").textContent = t("simple.addCurrent", { bpm });
}

function addPreset(value) {
  const bpm = clamp(Math.round(Number(value)), ...BPM_RANGE);
  if (!Number.isFinite(bpm)) return;
  if (!state.settings.presets.includes(bpm)) {
    state.settings.presets = [...state.settings.presets, bpm].sort((a, b) => a - b);
    saveSettings(state.settings);
  }
  $("presetInput").value = "";
  renderSimple();
}

function onSimpleBeat(ev) {
  renderDots($("sDots"), { beats: ev.beats, accents: "" }, ev.beat);
  if (flashEnabled()) pulse(ev.accent === "strong");
}

async function simplePlay() {
  state.simpleOpts = {
    bpm: state.settings.simpleBpm,
    beats: state.settings.simpleBeats,
    accent: state.settings.simpleAccent,
    changeOn: state.settings.simpleChange,
    lookahead: 0.12, // short, so a tempo change is heard quickly
    markChange: false,
  };
  state.simplePlaying = true;
  renderSimple();
  await player.start(generateSimple(state.simpleOpts), state.simpleOpts);
  keepAwake(true);
}

function simpleStop() {
  player.stop();
  state.simplePlaying = false;
  state.simpleOpts = null;
  keepAwake(false);
  renderSimple();
}

/** Tap tempo: the BPM is the average gap of the last taps; a pause of 2 s starts a new series. */
const taps = [];
function tapTempo() {
  const now = performance.now();
  if (taps.length > 0 && now - taps.at(-1) > 2000) taps.length = 0;
  taps.push(now);
  if (taps.length > 6) taps.shift();
  if (taps.length < 2) return;
  const average = (taps.at(-1) - taps[0]) / (taps.length - 1);
  setSimpleBpm(60000 / average);
}

function bindSimple() {
  $("tapBtn").addEventListener("pointerdown", tapTempo);
  $("tapBtn").addEventListener("keydown", (e) => {
    if (e.key === "Enter") tapTempo();
  });
  $("tabSongs").addEventListener("click", () => {
    simpleStop();
    show("library");
  });
  $("tabSimple").addEventListener("click", () => {
    renderSimple();
    show("simple");
  });
  $("sPlay").addEventListener("click", () => (state.simplePlaying ? simpleStop() : simplePlay()));
  for (const button of document.querySelectorAll("[data-step]")) {
    button.addEventListener("click", () => setSimpleBpm(state.settings.simpleBpm + Number(button.dataset.step)));
  }
  $("sRange").addEventListener("input", (e) => setSimpleBpm(Number(e.target.value)));
  $("sBeats").replaceChildren(...Array.from({ length: 12 }, (_, i) => el("option", { value: i + 1 }, String(i + 1))));
  $("sBeats").addEventListener("change", (e) => {
    state.settings.simpleBeats = Number(e.target.value);
    if (state.simpleOpts !== null) state.simpleOpts.beats = state.settings.simpleBeats;
    saveSettings(state.settings);
    renderSimple();
  });
  $("sChange").addEventListener("change", (e) => {
    state.settings.simpleChange = e.target.value === "bar" ? "bar" : "beat";
    if (state.simpleOpts !== null) state.simpleOpts.changeOn = state.settings.simpleChange;
    saveSettings(state.settings);
  });
  $("sAccent").addEventListener("change", (e) => {
    state.settings.simpleAccent = e.target.checked;
    if (state.simpleOpts !== null) state.simpleOpts.accent = e.target.checked;
    saveSettings(state.settings);
  });
  $("sFlash").addEventListener("change", (e) => {
    state.settings.flash = e.target.checked;
    saveSettings(state.settings);
  });
  $("presetEdit").addEventListener("click", () => {
    state.editingPresets = !state.editingPresets;
    renderSimple();
  });
  $("presetAddBtn").addEventListener("click", () => addPreset($("presetInput").value));
  $("presetInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") addPreset($("presetInput").value);
  });
  $("presetAddCurrent").addEventListener("click", () => addPreset(state.settings.simpleBpm));
}

// ---------- editor ----------

function openEditor(song) {
  state.draft = structuredClone(song);
  renderEditor();
  show("editor");
}

function newSong() {
  state.draft = { id: newId(), name: "", countIn: 1, sections: [blankSection("")], isNew: true };
  renderEditor();
  show("editor");
}

function updateTotal() {
  const clean = normalizeSong(state.draft);
  $("edTotal").textContent = clean === null ? "" : t("edit.total", { bars: totalBars(clean), time: formatTime(songDuration(clean)) });
}

function numberField(i, field, label, props = {}) {
  const value = state.draft.sections[i][field];
  return el("label", { class: props.wide ? "wide" : "" }, label,
    el("input", {
      type: props.text ? "text" : "number", inputmode: props.text ? "text" : "decimal", min: props.min, max: props.max,
      placeholder: props.placeholder, value: value ?? "", autocomplete: "off",
      oninput: (e) => {
        state.draft.sections[i][field] = e.target.value;
        updateTotal();
      },
    }));
}

function renderEditor() {
  const draft = state.draft;
  $("edName").value = draft.name;
  $("edCountIn").value = String(draft.countIn);
  $("edDelete").hidden = draft.isNew === true;
  $("edDuplicate").hidden = draft.isNew === true;
  const last = draft.sections.length - 1;
  $("edSections").replaceChildren(
    ...draft.sections.map((sec, i) =>
      el("li", { class: "sec" },
        el("div", { class: "sec-top" },
          el("span", { class: "sec-num mono" }, String(i + 1)),
          el("input", {
            type: "text", value: sec.name, placeholder: t("edit.secName"), "aria-label": t("edit.secName"), maxlength: 40,
            oninput: (e) => { draft.sections[i].name = e.target.value; },
          }),
          el("button", { class: "icon", "aria-label": t("edit.up"), disabled: i === 0, onclick: () => moveSection(i, -1) }, "▲"),
          el("button", { class: "icon", "aria-label": t("edit.down"), disabled: i === last, onclick: () => moveSection(i, 1) }, "▼"),
          el("button", { class: "icon", "aria-label": t("edit.copy"), onclick: () => copySection(i) }, "⧉"),
          el("button", { class: "icon", "aria-label": t("edit.remove"), onclick: () => removeSection(i) }, "✕")),
        el("div", { class: "fields" },
          numberField(i, "bars", t("edit.bars"), { min: 1, max: 999 }),
          numberField(i, "bpm", t("edit.bpm"), { min: 20, max: 400 }),
          numberField(i, "beats", t("edit.beats"), { min: 1, max: 32 }),
          numberField(i, "bpmEnd", t("edit.ramp"), { min: 20, max: 400, placeholder: t("edit.rampPh") }),
          numberField(i, "accents", t("edit.accents"), { text: true, placeholder: t("edit.accentsPh") })))),
  );
  updateTotal();
}

function moveSection(i, delta) {
  const list = state.draft.sections;
  [list[i], list[i + delta]] = [list[i + delta], list[i]];
  renderEditor();
}

function copySection(i) {
  state.draft.sections.splice(i + 1, 0, structuredClone(state.draft.sections[i]));
  renderEditor();
}

function removeSection(i) {
  if (state.draft.sections.length === 1) {
    toast(t("edit.lastSection"));
    return;
  }
  state.draft.sections.splice(i, 1);
  renderEditor();
}

function saveDraft() {
  state.draft.name = $("edName").value;
  state.draft.countIn = $("edCountIn").value;
  const clean = normalizeSong(state.draft);
  if (clean === null) {
    toast(t("edit.lastSection"));
    return;
  }
  const at = state.songs.findIndex((s) => s.id === clean.id);
  if (at === -1) state.songs.push(clean);
  else state.songs[at] = clean;
  saveSongs(state.songs);
  renderLibrary();
  toast(t("toast.saved"));
  show("library");
}

function bindEditor() {
  $("newSong").addEventListener("click", newSong);
  $("edAdd").addEventListener("click", () => {
    const last = state.draft.sections.at(-1);
    state.draft.sections.push({ ...blankSection(""), bpm: last.bpmEnd ?? last.bpm, beats: last.beats });
    renderEditor();
    $("edSections").lastElementChild.querySelector("input").focus();
  });
  $("edSave").addEventListener("click", saveDraft);
  $("edCancel").addEventListener("click", () => show("library"));
  $("edCountIn").addEventListener("input", (e) => { state.draft.countIn = e.target.value; });
  $("edDelete").addEventListener("click", () => {
    if (!window.confirm(t("edit.confirmDelete", { name: state.draft.name }))) return;
    state.songs = state.songs.filter((s) => s.id !== state.draft.id);
    saveSongs(state.songs);
    renderLibrary();
    show("library");
  });
  $("edDuplicate").addEventListener("click", () => {
    state.draft = { ...structuredClone(state.draft), id: newId(), name: `${$("edName").value}${t("copy.suffix")}`, isNew: true };
    renderEditor();
    window.scrollTo(0, 0);
  });
}

// ---------- start-up ----------

/** `a` is the accent colour, `b` the background; they are the two halves of the round swatch. */
const THEMES = [
  { id: "green", a: "#4ade80", b: "#050505" },
  { id: "yellow", a: "#facc15", b: "#050505" },
  { id: "pink", a: "#ff6fb1", b: "#280a5e" },
  { id: "red", a: "#ff4d4d", b: "#050505" },
];

const swatchBackground = (th) => `linear-gradient(135deg, ${th.a} 50%, ${th.b} 50%)`;

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  state.settings.theme = theme;
  saveSettings(state.settings);
}

/** Round swatch in the header; click it to open the colour choices (same as the karaoke app). */
function mountThemePicker() {
  const button = el("button", { type: "button", class: "swatch", "aria-haspopup": "true", "aria-expanded": "false" });
  const panel = el("div", { class: "theme-panel", hidden: true });
  const options = THEMES.map((th) => {
    const option = el("button", { type: "button", class: "theme-opt", "data-theme": th.id, role: "menuitemradio" });
    option.style.background = swatchBackground(th);
    option.addEventListener("click", () => {
      applyTheme(th.id);
      render();
    });
    return option;
  });
  panel.append(...options);

  function render() {
    const current = THEMES.find((th) => th.id === state.settings.theme) ?? THEMES[0];
    button.style.background = swatchBackground(current);
    button.setAttribute("aria-label", t("theme.label"));
    options.forEach((option, i) => {
      option.setAttribute("aria-label", t(`theme.${THEMES[i].id}`));
      option.setAttribute("aria-checked", String(THEMES[i].id === current.id));
    });
  }
  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  }
  button.addEventListener("click", () => setOpen(panel.hidden));
  document.addEventListener("click", (e) => {
    if (!panel.hidden && e.target.closest(".theme-menu") === null) setOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) {
      setOpen(false);
      button.focus();
    }
  });
  $("themeMenu").append(button, panel);
  render();
  return render;
}

let renderTheme = () => {};

function renderAll() {
  applyStatic();
  renderTheme();
  renderLibrary();
  renderSimple();
  if (state.song !== null && state.view === "player") {
    renderPlan();
    if (!state.playing) resetStage();
    else renderPlayButton();
  }
  if (state.view === "editor") {
    state.draft.name = $("edName").value;
    renderEditor();
  }
}

function init() {
  setLang(detectLang(state.settings.lang));
  const lang = $("lang");
  lang.replaceChildren(...Object.entries(LANGS).map(([code, name]) => el("option", { value: code }, name)));
  lang.value = getLang();
  lang.addEventListener("change", () => {
    setLang(lang.value);
    state.settings.lang = lang.value;
    saveSettings(state.settings);
    renderAll();
  });

  if (!THEMES.some((th) => th.id === state.settings.theme)) state.settings.theme = "green";
  applyTheme(state.settings.theme);
  renderTheme = mountThemePicker();

  $("exportBtn").addEventListener("click", downloadSongs);
  $("soundTest").addEventListener("click", soundTest);
  $("importFile").addEventListener("change", (e) => {
    const [file] = e.target.files;
    if (file !== undefined) importSongs(file);
    e.target.value = "";
  });
  bindPlayer();
  bindSimple();
  bindEditor();
  renderAll();
  show("simple"); // the app opens on the Metronome tab

  const secure = location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
  if ("serviceWorker" in navigator && secure) navigator.serviceWorker.register("sw.js").catch(() => {});
}

init();
