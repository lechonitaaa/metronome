// Pure maths, no audio: turns a song (a list of sections) into a stream of beats with exact times.
// Everything is computed from the song data, so tempo changes land exactly on a bar line.
//
// A song:    { id, name, countIn, sections: [Section, ...] }
// A section: { name, bars, beats, bpm, bpmEnd?, accents? }
//   beats    clicks per bar (7 for a 7/8 bar counted in eighths)
//   bpm      clicks per minute at the start of the section
//   bpmEnd   optional: tempo ramps linearly (per click) towards this value by the end of the section
//   accents  optional grouping such as "2+2+3": a medium click on the first beat of each group

/** Accent of every beat in a bar: "strong" on 1, "medium" on group starts, "weak" elsewhere. */
export function accentPattern(section) {
  const pattern = Array(section.beats).fill("weak");
  pattern[0] = "strong";
  const groups = String(section.accents ?? "")
    .split("+")
    .map((g) => Number(g.trim()));
  const valid = groups.length > 1 && groups.every((g) => Number.isInteger(g) && g > 0);
  if (valid && groups.reduce((a, b) => a + b, 0) === section.beats) {
    let pos = 0;
    for (const g of groups) {
      if (pos > 0) pattern[pos] = "medium";
      pos += g;
    }
  }
  return pattern;
}

/** Tempo (clicks per minute) of click `i` out of `total` in a section. */
export function clickBpm(section, i, total) {
  const end = section.bpmEnd ?? section.bpm;
  return section.bpm + ((end - section.bpm) * i) / total;
}

/**
 * Yields every click of the song, in order, as
 *   { kind: "beat", t, section, bar, bars, beat, beats, bpm, accent, sectionStart }
 * and finally { kind: "end", t }. `t` is seconds since the first click.
 * `section` is -1 during the count-in.
 *
 * `opts` is read live while generating, so the caller can change it while the song plays:
 *   from         index of the section to start at (default 0)
 *   countIn      bars of count-in before the first section (default song.countIn)
 *   scale        tempo multiplier, 1 = as written (default 1)
 *   loopSection  index of a section to repeat forever, or null/undefined
 *   jumpTo       index of a section to switch to at the next bar line (reset to null once done)
 */
export function* generate(song, opts = {}) {
  const first = opts.from ?? 0;
  const countInBars = opts.countIn ?? song.countIn ?? 0;
  const scale = () => opts.scale ?? 1;
  let t = 0;

  const start = song.sections[first];
  for (let bar = 1; bar <= countInBars; bar++) {
    for (let beat = 0; beat < start.beats; beat++) {
      const bpm = start.bpm * scale();
      yield {
        kind: "beat", t, section: -1, bar, bars: countInBars, beat, beats: start.beats, bpm,
        accent: beat === 0 ? "strong" : "weak", sectionStart: false,
      };
      t += 60 / bpm;
    }
  }

  let s = first;
  while (s < song.sections.length) {
    const sec = song.sections[s];
    const pattern = accentPattern(sec);
    const total = sec.bars * sec.beats;
    let jumped = false;
    for (let i = 0; i < total; i++) {
      // A queued jump (pedal, tap on a section) happens on the next bar line, never in the middle of a bar.
      if (i % sec.beats === 0 && opts.jumpTo !== null && opts.jumpTo !== undefined) {
        const target = opts.jumpTo;
        opts.jumpTo = null;
        if (target >= 0 && target < song.sections.length && (target !== s || i > 0)) {
          s = target;
          jumped = true;
          break;
        }
      }
      const bpm = clickBpm(sec, i, total) * scale();
      yield {
        kind: "beat", t, section: s, bar: Math.floor(i / sec.beats) + 1, bars: sec.bars,
        beat: i % sec.beats, beats: sec.beats, bpm, accent: pattern[i % sec.beats], sectionStart: i === 0,
      };
      t += 60 / bpm;
    }
    if (jumped) continue;
    if (opts.loopSection !== s) s++;
  }
  yield { kind: "end", t };
}

/** Length of one section in seconds at the written tempo. */
export function sectionDuration(section) {
  const total = section.bars * section.beats;
  let seconds = 0;
  for (let i = 0; i < total; i++) seconds += 60 / clickBpm(section, i, total);
  return seconds;
}

/** Start time (seconds, count-in excluded) of every section. */
export function sectionStarts(song) {
  const starts = [];
  let t = 0;
  for (const sec of song.sections) {
    starts.push(t);
    t += sectionDuration(sec);
  }
  return starts;
}

export function songDuration(song) {
  return song.sections.reduce((sum, sec) => sum + sectionDuration(sec), 0);
}

export function totalBars(song) {
  return song.sections.reduce((sum, sec) => sum + sec.bars, 0);
}

/** 83.4 -> "1:23" */
export function formatTime(seconds) {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * Endless clicks for the simple metronome. `opts` is read live, so the tempo can change while playing:
 *   bpm, beats (per bar), accent (true = stronger click on the first beat)
 */
export function* generateSimple(opts) {
  let t = 0;
  let beat = 0;
  let bpm = opts.bpm;
  for (;;) {
    if (beat >= opts.beats) beat = 0;
    // opts is read live: a new tempo is taken on the next beat, or only on the next bar line
    if (opts.changeOn !== "bar" || beat === 0) bpm = opts.bpm;
    yield {
      kind: "beat", t, section: 0, bar: 1, bars: 1, beat, beats: opts.beats, bpm,
      accent: beat === 0 && opts.accent !== false ? "strong" : "weak", sectionStart: false,
    };
    t += 60 / bpm;
    beat++;
  }
}
