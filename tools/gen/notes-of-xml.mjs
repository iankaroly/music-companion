// notes-of-xml.mjs a.musicxml ... : the notes of a MusicXML's first part exactly as the bench makers list them (tools/bench-data/
// common.mjs musicXmlNotes, sorted by onset then pitch: the i-th is scoreNotes `s${i}`). JSON lines {file, notes:[[key, midi, onset]]};
// key = measureIndex-indexOfTheNoteElementInItsMeasure, which tools/gen/engrave.py uses to find the printed head.
import { readFileSync } from 'node:fs';
import { musicXmlNotes } from '../bench-data/common.mjs';
for (const f of process.argv.slice(2)) console.log(JSON.stringify({ file: f, notes: musicXmlNotes(readFileSync(f, 'utf8')).notes.map((n) => [n.key, n.midi, Math.round(n.onsetBeats * 1e4) / 1e4]) }));
