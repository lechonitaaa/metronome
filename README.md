# Metronome

A metronome for songs that change tempo. A song is a list of sections (bars + tempo); the click
follows the list and changes tempo exactly on the bar line, without a gap. Built for phones, works
offline once installed. No build step, no backend, no dependencies.

## Features

- **Songs as tempo maps**: sections with a name, number of bars, BPM, beats per bar (odd meters
  like 7/8 work), optional accent groups (`2+2+3`) and an optional ramp to another BPM
  (accelerando / ritardando).
- **Stage display**: big section name, bar counter, BPM, beat dots. The next section is announced
  all through the current one; in the last bar before a change the box turns green and shows ▼ / ▲ and the new BPM.
- **Metronome** tab (a plain metronome): pick a BPM, press Start, and tap one of your quick-tempo buttons (editable) while it plays, or tap the beat to set the BPM (tap tempo); the tempo changes on the next beat or on the next bar, as you choose.
- **Skip sections live**: a Bluetooth pedal or keyboard (→ ↓ Page Down = next, ← ↑ Page Up = previous, Space = start / stop) or the ⏮ ⏭ buttons switch section at the next bar line, with no gap.
- **Big screen** mode for reading from a distance, also in landscape.
- **Themes** chosen with a round swatch in the header: black and green (default), yellow, pink and purple, red. **Languages**: EN / FR / RU.
- **Rehearsal tools**: tap a section to switch to it at the next bar, ↻ loops a section, a practice-tempo slider
  (50–120 %, never saved), count-in of 0–4 bars, a higher click on the first beat of each section.
- **Share with the band**: export all songs to a JSON file, import it on another phone.

## Run it

```sh
./start.sh            # serves http://localhost:8000 and opens it
node --test tests/timeline.test.mjs
```

It must be served over `http://` (service worker, wake lock); `file://` does not work.

## How the timing stays tight

`js/timeline.js` is pure maths: it turns the song into a stream of clicks with exact times, so the
tempo change is computed, not "switched". `js/player.js` schedules those clicks on the Web Audio
clock about 0.35 s ahead, which keeps them regular even when the page is busy. The screen updates
when each click is actually heard (output latency is taken into account).

## On a phone

- **iPhone**: Safari → Share → *Add to Home Screen*. The app then works offline. Sound plays even
  with the silent switch on (Safari 16.4+).
- The screen stays on while playing (Wake Lock). If the phone locks anyway, the click may stop.
- Songs are stored on the phone (`localStorage`). Clearing the site data erases them: export first.

## Files

| File | Role |
|------|------|
| `index.html`, `css/style.css` | Page and the black-and-green look shared with jessicarouillon.com |
| `js/timeline.js` | Song → clicks with exact times (tested) |
| `js/player.js` | Web Audio scheduling and click sound |
| `js/app.js` | Song list, player and editor screens |
| `js/store.js` | Saving, validating, importing and exporting songs |
| `guide.html`, `js/guide.js` | The `? Guide` page (EN / FR / RU) |
| `js/i18n.js` | English, French and Russian texts |
| `sw.js`, `manifest.webmanifest` | Offline cache and "install on home screen" |

## Deploy

Static files on GitHub Pages. `CNAME` holds `metronome.jessicarouillon.com`, which needs a
`CNAME` DNS record pointing to `lechonitaaa.github.io`. After changing any file in the cache list
in `sw.js`, bump `VERSION` there so phones pick up the new version.

## Analytics

The page loads the same [GoatCounter](https://www.goatcounter.com) script as the karaoke app
(anonymous page views, no cookies). Remove the `<script data-goatcounter=...>` line in
`index.html` to turn it off.
