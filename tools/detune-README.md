# Known-detune bench (tools/detune-bench.mjs)

A cents yardstick that does not depend on any reference pitch. The same design take is heard by the app twice: once as
recorded, and once with chosen notes shifted by a known number of cents. For each shifted note the bench compares
(cents the app reports now) - (cents it reported for the recording) with the shift. Whatever the app or a reference
(SwiftF0, urmp's F0 track) gets wrong about the note's absolute pitch is in both runs and cancels.

Measuring only. Nothing under `src/` is changed or needed beyond what the app already exports.

## Run

    node tools/detune-bench.mjs --selfcheck                      # the shifter alone, on synthetic tones (several minutes)
    python3 ~/.local/share/usage-guard/heavy.py 6 --mem 12 -- \
      node tools/detune-bench.mjs --workers 6 --out <dir>/detune.json   # every design take, all four routes
    node tools/detune-bench.mjs --report <dir>/detune.json       # the tables again from the saved rows

Options: `--sets cello,urmp`, `--only <id part>`, `--routes old,jar,strips-jumps,shapes-hybrid`, `--rounds 3`,
`--shifts -30,-20,-12,-6,6,12,20,30`, `--cond vector` (scan page kind), `--cache <dir>|none` (shifted copies; default
`<dir of --out>/detune-cache`), `--ramp 0.01`.

Needs `rubberband` (brew; 4.0.0 used) and the design data under `~/data/sync-bench/design` (MusicNet cello 2217-2222,
urmp design parts), `~/data/sheets/truth.json` and the wave 4 stored page readings for the scan routes. Design split only;
held-out scan takes and the fresh set are refused by name.

## What it does

1. The shifter (`tools/detune-lib.mjs`): the whole take is shifted once per amount with rubberband's R3 engine, short
   window (`--fine --window-short`), length kept. The self-check reads synthetic tones back with a long Blackman-Harris
   DTFT peak search (exact to well under 0.01 c on a clean tone) and must give a residual under 0.5 c everywhere, also on
   0.2 s windows just after an onset. The other rubberband modes failed that (see the comment in detune-lib.mjs).
2. The splice: each chosen note's true label window takes the shifted copy, with 10 ms raised-cosine fades inside the
   window. Outside every window the samples are the recording's, bit for bit.
3. Which notes: score notes played once, in time order. Round r of R shifts every R-th note from the r-th, so every note
   is shifted exactly once and its two neighbours are not shifted in that round. The amounts cycle through `--shifts`.
   On the cello takes the unit is the printed head: the playings of a head that a repeat plays twice are shifted together,
   and the scan routes count the head's one verdict once.
4. The null control (default on, `--no-null` drops it): round 0's notes spliced again from the take put through the
   shifter at a ratio of exactly 1. Whatever moves there is resynthesis and fades, not pitch: the floor under the rest.
5. The routes, built the way the app builds them: notation `old` and `jar` (jumps+attack+repeats), scanned pages
   `strips-jumps` and `shapes-hybrid` (pairing path+scraps), tuning 'cents', goodWithin 8 (the app's default tolerance),
   A4 = the take's own (urmp parts are tuned 437.5-448 Hz), as a player would set it in the app.

## What it reports, per route

- shifted notes; share coloured as recorded (`judged0%`) and shifted (`judged%`);
- on notes coloured in both runs: |error| p50/p90, bias (median error), sign right %;
- neighbours (unshifted notes next to a shifted one): |movement| p50/p90, share that lose their colour;
- per applied shift: share coloured, the tiers shown (in tune < 8 c, slightly 8-25, clearly >= 25), whether the tier is
  the one the recorded reading + shift gives, the colour's direction where that sum is clearly out of the band, and
  wrong-way colours (sharp shown where flat was due, or the reverse).
- CPU seconds per minute of audio heard.

## Limits

- A label window is the truth's, not the sound's: where a MusicNet label is off by tens of ms, part of the note stays
  unshifted or part of a neighbour is shifted. urmp labels are hand-corrected.
- A shift by resynthesis is not a player playing out of tune: the bow, the vibrato and the attack stay those of the
  recording.
- The scan routes read stored page readings (wave 4); a change to the page reader is not seen until they are read again.
