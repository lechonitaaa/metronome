// Songs and settings live in localStorage on the phone. Songs can be exported / imported as JSON
// so the whole band can share the same set list.

const SONGS_KEY = "metronome.songs.v1";
const SETTINGS_KEY = "metronome.settings.v1";

export const LIMITS = { bars: [1, 999], beats: [1, 32], bpm: [20, 400], countIn: [0, 4] };

const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value));

function int(value, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : fallback;
}

export function newId() {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function blankSection(name = "") {
  return { name, bars: 8, beats: 4, bpm: 120, bpmEnd: null, accents: "" };
}

/** Coerce anything (user input, imported file) into a valid song. Returns null if unusable. */
export function normalizeSong(raw) {
  if (raw === null || typeof raw !== "object" || !Array.isArray(raw.sections)) return null;
  const sections = raw.sections
    .filter((s) => s !== null && typeof s === "object")
    .map((s, i) => {
      const bpm = clamp(Number(s.bpm) || 120, LIMITS.bpm);
      const end = s.bpmEnd === null || s.bpmEnd === undefined || s.bpmEnd === "" ? null : Number(s.bpmEnd);
      return {
        name: String(s.name ?? "").trim() || `Section ${i + 1}`,
        bars: clamp(int(s.bars, 8), LIMITS.bars),
        beats: clamp(int(s.beats, 4), LIMITS.beats),
        bpm,
        bpmEnd: end === null || !Number.isFinite(end) || end === bpm ? null : clamp(end, LIMITS.bpm),
        accents: String(s.accents ?? "").replace(/\s+/g, ""),
      };
    });
  if (sections.length === 0) return null;
  return {
    id: typeof raw.id === "string" && raw.id !== "" ? raw.id : newId(),
    name: String(raw.name ?? "").trim() || "Untitled",
    countIn: clamp(int(raw.countIn, 1), LIMITS.countIn),
    sections,
  };
}

const SEED = [
  {
    id: "demo",
    name: "Demo – tempo changes",
    countIn: 1,
    sections: [
      { name: "Intro", bars: 4, beats: 4, bpm: 120 },
      { name: "Verse", bars: 8, beats: 4, bpm: 120 },
      { name: "Bridge", bars: 4, beats: 4, bpm: 90 },
      { name: "Chorus", bars: 8, beats: 4, bpm: 120 },
      { name: "Outro", bars: 4, beats: 4, bpm: 120, bpmEnd: 80 },
    ],
  },
  {
    id: "violence-is-my-language",
    name: "Violence Is My Language",
    countIn: 1,
    sections: [{ name: "Whole song (edit me)", bars: 42, beats: 4, bpm: 120 }],
  },
];

export function loadSongs() {
  try {
    const stored = JSON.parse(localStorage.getItem(SONGS_KEY) ?? "null");
    if (Array.isArray(stored)) return stored.map(normalizeSong).filter((s) => s !== null);
  } catch {
    // corrupted storage: fall through to the examples
  }
  const seeded = SEED.map(normalizeSong);
  saveSongs(seeded);
  return seeded;
}

export function saveSongs(songs) {
  localStorage.setItem(SONGS_KEY, JSON.stringify(songs));
}

// flash: the screen flashes on every beat; off by default
const DEFAULT_SETTINGS = {
  volume: 0.9, flash: false, markChange: true, lang: null, theme: "green", stage: false,
  presets: [120, 140, 160, 180, 200, 220], simpleBpm: 120, simpleBeats: 4, simpleAccent: true, simpleChange: "bar",
};

export function loadSettings() {
  try {
    const settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
    // Quick tempos used to start at 60: move anyone who never edited them to the new defaults.
    if (Array.isArray(settings.presets) && settings.presets.join() === "60,80,100,120,140,160") {
      settings.presets = [...DEFAULT_SETTINGS.presets];
    }
    return settings;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/** Parse an exported file. Accepts one song or { songs: [...] }. */
export function parseImport(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : Array.isArray(data.songs) ? data.songs : [data];
  return list.map(normalizeSong).filter((s) => s !== null);
}

export function exportJson(songs) {
  return JSON.stringify({ app: "metronome", version: 1, songs }, null, 2);
}
