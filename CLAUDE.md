# Working in this repo

Most of this app is ordinary. The page reader is not, and it is where almost all
the work goes, so this file is mostly about that. `docs/reader-handover.md` is
the full state of it — read that before changing the reader. This is the short
version that fits in your head.

## The one-paragraph summary of the reader

`src/analysis/scan-read.js` finds staves, clefs, key signatures, barlines and
noteheads on a photograph of sheet music, and `scan-notes.js` turns a notehead's
position into a pitch using the clef and the key. A page whose systems read
DIFFERENT key signatures names NOTHING — the stave's own reading stands in for
the page's only where there was no second witness to begin with. It works on a SINGLE-STAVE
PART in any key, in treble, bass or tenor clef. It reads a C-clef or a TREBLE
printed part way along a system; it does not read a mid-system BASS, and that is
measured and written up rather than untried. It has never been tested on a piano
score or on two voices on one stave.

## The measurements, in the order they rank

Full text, numbers and caveats: `docs/reader-measurements.md`. Read the entry for a
measurement before you run it, quote it, or change reader code it scores. Figures
live only there. In ranked order:

- `npm run scan:key-read`: synthetic key signatures
- `npm run bench`: the three hand-marked real pages
- `npm run scan:steps`: the same three photographs, scored as the STEP against the lines PRINTED around each hand mark
- `npm run scan:studies`: 32 real cello studies from MusicXML, scored NOTE FOR NOTE — on pages this repo engraved itself, so it is the north star for PITCH on CLEAN paper only
- `npm run scan:values`: the DURATION twin of scan:steps: the same three photographs, scored note for note against pages/truth/scanned.values.json (52 hand-encoded...
- `npm run scan:bars-believed`: the OTHER half of the value question, and the one nothing could see: of the bars scan-values.js BELIEVES, is the music in one of them one printed...
- `npm run scan:align`: the only instrument that can see `headsOf`, the aligner and the pairing: 32 engraved studies, 4 seeded takes each, scored as WHICH NOTEHEAD each...
- `npm run scan:floor`: the OTHER question about the pairing: is this take even this piece? The same 32 studies, 4 takes from each study's own music against 4 from a...
- `npm run scan:key-gate`: the GATE on the one failure this reader is not allowed to have: a note named from a key the page could not agree
- `npm run scan:pages`: the SCANNER, not the reader: nineteen drawn camera frames whose page corners are known, scored as IoU, as SPILL (how much of the blue outline is...
- `npm run scan:edges`: WHAT IS CUT IS WHAT WAS ASKED FOR, on both doors: the corners somebody DRAGGED (taken as given — none of the corrections `straightenCanvas`...
- `npm run scan:guess`: CAN THE APP FIND THE BARS IN THE TAKE BY ITSELF — every system slid along a synthesised take by SHAPE, no clef and no note named
- `npm run scan:frame`: WHAT THE SCANNER DOES WITH ONE REAL FRAME, and the only instrument here that takes a photograph rather than a drawing: `npm run scan:frame --...
- `npm run reader:review`: STOP A TAKE ON THE MUSIC AND LAND ON THE REVIEW — through the door he uses: the shelf on the Score tab, a press on the row, the dot on the page, a...
- `npm run scan:strip`: THE ROW OF THUMBNAILS AT THE FOOT OF THE SCANNER: how long after the shutter a picture is in it (69ms against 340ms for the finished page — the...
- `npm run page:card`: "PAGE 1 COULD NOT BE READ" HAS TO BE TEMPORARY
- `npm run crop:edit`: MOVING THE EDGES OF A SCANNED PAGE — where the handles START and what a drag COSTS
- `npm run settings:away`: TAP THE DARK AND THE SETTINGS SHEET GOES AWAY, and nothing else does
- `npm run mic:place`: WHERE THE APP SAYS IT IS RUNNING, and where it sends somebody when the microphone refuses
- `npm run review:taps`: CAN A FINGER REACH THE REVIEW'S CONTROLS — the pixel in the middle of the graph's play button, of Save and of Discard, and what is actually there...
- `npm run review:follow`: WHO IS DRIVING THE SCROLL WHILE A TAKE PLAYS
- `npm run metro:page`: THE METRONOME IS A PAGE, NOT A SCROLL
- `npm run metro:inset`: THE METRONOME PAGE WITH THE INSTALLED APP'S SAFE AREAS — 393x852 minus a 59px notch and a 34px home bar, which is the height the media queries...
- `npm run pdf:turns`: A PDF PART IN THE READER: open time, and for each turn whether the page shown is sharp (@786 device px on a phone) or a stand-in (roughAfter > 0)
- `npm run review:hand`: THE REVIEW GRAPH: colours per moment (as the readout does), and a swipe on the graph keeps the wheel while the take plays (STAYED); a seek or play...
- `npm run reader:tabs`: The reader's tabs: two parts open, switch by tab, close the active tab and the neighbour takes over, close the last and the shelf is back
- `npm run read:stall`: HOW LONG THE MAIN THREAD IS UNAVAILABLE while a part is being read, which is the number behind "it takes a while to load before i can tap through...
- `npm run reader:card`: "PAGE 1 COULD NOT BE READ", TWENTY SECONDS IN, AND HOW IT GOES AWAY
- `npm run edges:card`: THE SAME CARD, FROM THE OTHER DOOR: "after being in a score and then clicking change edges and cropping it, it will say page not read and i have...
- `npm run take:save`: A TAKE RECORDED FROM THE MUSIC LANDS SOMEWHERE YOU CAN FIND IT
- `npm run app:sweep`: WALK THE WHOLE APP AND WRITE DOWN EVERYTHING IT THROWS
- `npm run app:reach`: EVERY CONTROL ON THE SCREEN CAN BE PRESSED
- `npm run edge:fit`: NOTHING RUNS OFF THE EDGE OF THE SCREEN, at five phone widths from 320 to 430. It looks at the DOCUMENT rather than at a list of suspects, because...
- `npm run scan:lag`: HOW SLOW THE SCANNER IS, in three numbers, because "the scanner is slow to use" was open and undiagnosed for weeks behind one sentence: "I do not...
- `npm run shelf:find`: SEARCHING THE THREE LISTS
- `npm run reader:record`: RECORDING WITHOUT LEAVING THE MUSIC — the button in the reader's own bar, pressed the way a finger presses it
- `npm run scan:practice`: THE SAME, ON A TAKE THAT PRACTISES — one system four times, a run-in, the whole page, once more at the end
- `npm run scan:barmap`: the bars drawn on the page they came off, for looking at
- `npm run scan:barsync`: tap a bar, hear that moment — the real layer over real page elements, pressed the way a finger presses it
- `npm run scan:anchors`: and that the marks survive the app being shut, to the take that made them and to no other
- `npm run scan:real`: THE MAP AGAINST SOMEBODY'S EAR, on a take they really played
- `npm run take:fixture`: the door a real measurement comes through: a scanned score, a take and marks into the store, then Library → ⋯ → "Save as test fixture" pressed for...
- `npm run scan:start`: "I started here" — one tap saying where the playing began, and the map run from that bar instead of from the top of the part
- `npm run take:score`: a take played off the music, from the save through to opening it again
- `npm run scan:pager`: a part of several pages in the review, one page at a time
- `npm run scan:book`: the scanner on a book built out of REAL engraved pages rather than drawn staves: a gutter, a lamp, an outer edge curling
- `npm run scan:import`: THE SCAN, not the render: the three marked pages photographed (SHRINK), straightened and de-shadowed the way an import does it, read at...
- `npm run scan:light`: the two pages a photograph becomes: the bright one that goes to the screen (paper 255, shadow gone, ink still ink) and the plain one the reader reads
- `npm run audio:fast`: how fast you can play before the app stops HEARING the notes — scales synthesised at 2 to 16 notes a second through the real Analyzer +...
- `npm run score:open`: a PDF imported THROUGH THE PICKER and then opened through the shelf — the two things a player does and the two things every other tool skips (they...
- `npm run score:fresh`: the SEQUENCE nothing else can see: a review drawn against a scan with no layout at all, then the reading pass started underneath it
- `npm run score:follow`: the whole scanned review, end to end, in a headless browser: the marks, the moving light, pressing a notehead you played, pressing one nobody...
- `npm run score:agree`: the REVIEW and the full-screen READER, driven through their own doors on ONE take, compared notehead for notehead
- `npm run score:hear`: the one sentence the review is for, and IT CHANGED on 2026-08-22. It used to be "if you click on a note on the score you hear that note in the...
- `npm run scan:rhythm`: which branch scan-rhythm.js takes on the three real photographs — bars believed against bars refused, and therefore how many notes could get a...
- `npm run reader:turns:cold`: see the full text

Most need `npm run dev` on port 5199; the full text says which.

## The rules that are not negotiable

1. **ZERO KEYS READ WRONG.** `scan:key-read` reports how many signatures were
   read as the *wrong* key. It is zero and it stays zero. A wrong key puts a
   semitone on every note of a degree across a whole page; a refusal costs only
   a fallback. A change that makes this non-zero is wrong whatever else it buys.
2. **RECALL MUST NOT FALL.** Not on any page by more than 0.3, and not on the
   mean. A missing note breaks the alignment a take depends on; an extra circle
   is cosmetic.
3. **A RING IN THE RIGHT PLACE IS NOT A RIGHT NOTE.** `bench` scores position
   and cannot fall when a name is wrong: the Bach page read **98.8% precision
   and 99.7% recall while the opening of BWV 1007 came back a second out**, and
   the repair that fixed the pitch COST 0.7 of that precision. Pitch on a
   photograph is measured from the PRINTED lines — `npm run scan:steps` — and a
   residual against the reader's own stave model measures nothing, because a
   model a whole step out still has every head sitting neatly on its own lines.
   Run `scan:steps` on all three pages whenever anything upstream of the step
   moves: `trackCombs`, `stavesToLines`, `fillMissedStaves`, or where a head's
   centre is taken.
4. **A NUMBER THAT WENT UP IS NOT A MEASUREMENT UNTIL THE ONES THAT COULD HAVE
   GONE DOWN HAVE BEEN RUN.** `20e004d` shipped a mid-system bass reader that
   never once read a bass clef — it was firing on the next notehead — and it
   broke both must-be-zero lines of `npm run scan:clef`. Its commit message
   quotes four measurements, every one of which is blind to a mid-system clef by
   construction. **A measurement that cannot see your change is not evidence
   about it**, however sacred its number is. The handover carries the correction
   under *The record on `20e004d`, corrected*.
5. **NULL PROPAGATES AND IS NEVER DEFAULTED.** A cello part is in bass clef most
   of the time, and "most of the time" is the assumption that turns the other
   times into a page of confident verdicts a sixth out of place. If the clef or
   the key could not be read, the pitch is null.
6. **DO NOT EDIT `pages/truth/*.json` WITHOUT LOOKING AT THE PAGE.** Those files
   are what every number is measured against, and a bad edit is invisible
   afterwards. Crop the mark, look at it, then remove it, and record what you
   removed in the file's own `removed` field. Twenty-three marks have been
   removed this way and every one was cropped first — some at 16x.

## The architecture, and why

**The shape tests localise, and a classifier judges.** Threshold sweeps stopped
working long ago: at a ten-pixel staff space a notehead and a rest are the same
size and the same shape class, so six sweeps in a row bought a point of recall
for a point of precision and gave it back. `head-model.js` carries the judge —
a logistic fit, plus a hidden layer consulted only where the logistic is unsure.

The same division solved accidentals after four geometric attempts failed, and
it is the first thing to reach for when a rule keeps trading one error for
another.

## How to work on it

- **LOOK AT THE PAGE.** Every real bug in this reader was found by drawing
  something on top of it. Every dead end came from reasoning about what the code
  probably does. `npm run scan:crop -- <pdf> x,y` draws one place;
  `npm run scan:sheet` draws a grid of them, which is how 162 marks were settled
  rather than sampled. **Magnification is not a detail of the method, it is the
  method** — at 3x a beam and a stem foot are the same smudge, and a
  twelve-point sample at low zoom got a conclusion exactly backwards once.
  `node tools/stave-look.mjs <pdf> --at x,y` draws the reader's five model lines
  over the printed ones at 8x — the same method for the stave, and how the wave
  that was losing the pitch was found.
- **`npm run scan:whatif -- '<find>' '<replace>'`** tries a constant WITHOUT
  editing the file: it fetches the served module, patches one string and imports
  the result from a blob URL, then prints all three pages before and after. A
  one-line idea costs a minute instead of a round.
- **Read "What is measured and does NOT work"** in the handover before proposing
  anything. It is long, it has numbers, and it exists because several ideas have
  been proposed three times.
- **Retraining any model changes which candidates exist**, so the model must be
  refitted against the new distribution. `npm run scan:patches` must run with
  the judge OFF or the model eats its own tail.

## House style

Comments explain WHY, in prose, above the code — including what was tried and
did not work, with the measurement. This is not decoration: it is the only
reason six dead ends have not been re-implemented. Match it. Write
`// MEASURED, on the Bärenreiter page: …` and not `// set threshold`.

Commit messages are lower-case sentences that say what changed about the
BEHAVIOUR and what it cost, with the numbers.

## Things that are easy to get wrong

- `npm run scan:truth -- --all` does not work; npm eats `--all`. Invoke the tool
  directly: `node tools/truth-check.mjs "<pdf>" --truth <json> --all`.
- Two sessions have shared this repo. Use `git add <explicit paths>`, never
  `git add -A`.
- **`scan:steps` lives only in the working tree** — `tools/step-truth.mjs`,
  `tools/stave-look.mjs` and `pages/truth/bach.pitch.json` are UNTRACKED, and the
  `scan:steps` line in `package.json` is uncommitted. A `git stash` or a branch
  reset takes the only instrument that measures pitch on real paper with it.
  **The same is now true of the duration and alignment instruments**:
  `pages/truth/scanned.values.json`, `tools/value-truth.mjs`,
  `tools/value-bars.mjs`,
  `tools/align-check.mjs`, `tools/align-floor.mjs`, `tools/rhythm-check.mjs`,
  `tools/scan-follow-check.mjs`,
  `tools/reader-agree-check.mjs`,
  `src/analysis/scan-sync.js`, `src/analysis/scan-rhythm.js`,
  `src/audio/written-pitch.js` and `src/fixtures/take-fixture.js` are all
  untracked as this is written. A stash takes the review's whole scanned half.
- **THE SCAN FIXTURES ARE ENGRAVED, and must stay that way.** `score:review`,
  `score:playback` and `score:agree` build their pages with
  `src/fixtures/engraved-page.js` — Bravura noteheads, a bass clef, one sharp —
  because a page with no clef prices no notehead, and the review REFUSES to
  place a take on a page it cannot price. Fixtures drawn as bare ellipses (which
  is what three of those four used) leave twenty-nine assertions about the
  review failing for one reason that is not the app.
- **THERE IS NO SCORE RECOGNISER ANY MORE, no `server/`, and nothing to install
  for one.** The fly.io app it ran on is destroyed, the Audiveris build and the
  oemer virtualenv under `server/` are deleted, and the JDK that was installed
  to build Audiveris is uninstalled. `tesseract` STAYS — ghostscript and
  lilypond depend on it, and ghostscript is what renders a PDF page for
  `scan:book`. A scan used to be sent to that service, which handed back
  MusicXML — see "Playing a scan from a bar" in the handover for what replaced
  it and for the measurements that decided it. `omr:truth`, `omr:look`,
  `omr:payload`, `score:scan`, `score:omr` and `score:hosted` went with it, as
  did `src/analysis/omr-client.js` and the whole `server/` directory. Importing
  a MusicXML file you already have is a DIFFERENT feature and is untouched: that
  route is exact, and it is the one to point somebody at who wants wrong notes
  caught.
- **MEASURE ON THE MACHINE, NOT ON THE LAPTOP.** The pipeline races four
  readings of a short document with a deadline on each and keeps the best that
  finished. The fly machine has two cores; this one has more. A photographed
  page that reads as 297 notes here read as 14 there, and the rule that picks
  between readings then kept an 18-note reading over a 168-note one — a bug
  nothing local could see, and the reason a fix could be "verified" three times
  and still not work for the person using it. Every percentage in the handover
  taken locally is an upper bound. `scratchpad/hosted-check.mjs`-shaped scripts
  (POST /v1/scores, poll /v1/jobs/:id — note the response is `{job:{...}}`, and
  the four readings are in `job.log`) are how to see what the service actually
  did.
- **A BROWSER CHECK RUN STRAIGHT AFTER AN EDIT MEASURES A DIFFERENT MODULE FROM
  THE ONE THE APP IS USING.** `score:agree` now DETECTS this and stops with the
  instruction rather than emitting eleven phantom failures — one round baselined
  those eleven as pre-existing, and they were sixteen passes after a restart. Vite serves an edited module at a versioned URL
  (`/src/x.js?t=…`) to everything that imports it, while a check's own
  `await import('/src/x.js')` asks for the unversioned one — so the check gets a
  SECOND INSTANCE with its own module state. MEASURED, this round: five checks
  in `score:follow` failed with "the light never moved" and "the tone sounded
  midi null" against code that was working, because `report.js`'s follower set
  and `written-pitch.js`'s `last` lived in one copy and the check read the
  other. **Restart `npm run dev` after editing and before measuring.** A failure
  that appears the moment you touch a file and survives a revert is this, not
  your change.
- Editing a source file while a measurement is running invalidates it — Vite
  hot-reloads and the page navigates out from under the browser.
- `ProtocolError: Runtime.callFunctionOn timed out` means the MACHINE is loaded,
  not that the change broke something. `scan:key-safety` already raises
  puppeteer's `protocolTimeout`; `scan:key-read` does not, and it is the one that
  dies first. Check `uptime` before believing a failure.
