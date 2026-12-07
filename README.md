# The Stripper
The Stripper is a Max For Live device that does exactly what the name says. It strips.. Silence in wav clips, and gaps in MIDI clips. Because Ableton doesn't bother to introduce that feature after 13 major versions...

---

**One click, and every audio clip in your arrangement is split at its silent parts.** Switch on **MIDI** and MIDI clips are split at the gaps between their notes too. The sound stays exactly where it was in time. The silence becomes empty space. Nothing moves, nothing drifts out of sync.

Think *Strip Silence* from Pro Tools or Logic, inside Ableton Live.

> **Note on the name:** despite "VST" in the repo name, this is a **Max for Live device** (`.amxd`). A real VST/AU plugin can only hear audio as it plays. It can't touch your clips. Max for Live can.

## Requirements

- **Ableton Live 12** with **Max for Live**: Live 12 Suite includes it, Live 12 Standard needs the Max for Live add-on.
- Windows or macOS.
- Audio clips in **WAV or AIFF**. Live records in these formats by default.

## Install

<p>
  <a href="https://github.com/Alin58236/TheStripper-VST/releases/latest"><img src="docs/assets/download-windows.svg" alt="Download for Windows" width="300" height="64"></a>
  &nbsp;
  <a href="https://github.com/Alin58236/TheStripper-VST/releases/latest"><img src="docs/assets/download-macos.svg" alt="Download for macOS" width="300" height="64"></a>
</p>

Both buttons open the latest release. Pick the file for your computer:

| Platform | Download | What it does |
|---|---|---|
| Windows | `TheStripper-x.y.z-Windows-Setup.exe` | Installs into your Ableton User Library (found from Live's settings) or any folder you pick. No admin rights needed. Uninstall from Apps & features |
| macOS | `TheStripper-x.y.z-macOS.dmg` | Open it and run **Install The Stripper**. Same default, or **Choose Folder...** for another location |

Then restart Live (or refresh the browser) and find the device under **Audio Effects > Max Audio Effect**. Drag it onto your **Master** track. It works on any track, but Master is the natural spot.

**The installers are not code-signed yet, so each OS warns once:**

- **Windows SmartScreen** ("Windows protected your PC"): click **More info**, then **Run anyway**.
- **macOS 15 and later**: double-click the installer, dismiss the "can't be opened" message, open **System Settings > Privacy & Security**, scroll to Security and click **Open Anyway** next to "Install The Stripper". On macOS 14 and earlier, right-click the app and choose **Open**.

If the User Library path contains non-ASCII characters the Windows installer can't detect it and offers `Documents\Ableton\User Library` instead. Use **Browse** to pick the right folder.

**Manual install:** download `TheStripper-x.y.z-Device-Only.zip` from the same page, unzip it to get `The Stripper.amxd` (or [build it yourself](#building-from-source)) and drag it onto a track, or copy it into `Documents/Ableton/User Library/Presets/Audio Effects/Max Audio Effect`.

The device passes audio through untouched. You can leave it on the Master permanently.

## Quick start

1. **Save your set.** Seriously. See [Undo](#undo-and-safety).
2. **Click a clip** in the Arrangement. The display shows its waveform (or its notes, for a MIDI clip), the threshold line (audio only), and what will be kept (bright) versus removed (dimmed).
3. **Tune by eye:** drag on the waveform to move the threshold, and turn the dials until the bright regions cover everything you want to keep.
4. Click **Analyze** for a dry run. It reports how many regions and how much silence it would remove across all tracks, and changes nothing.
5. Click **Strip Silence**. Watch the progress bar, then read the results.

## The display

| What you see | Meaning |
|---|---|
| Bright bars | Audio that will be **kept**. For MIDI clips, thin bars are the notes (higher pitch = higher on screen) |
| Dimmed bars on grey | Silence that will be **removed** |
| Red horizontal line | The threshold (audio clips only). Drag anywhere on the waveform to move it |
| Header (top right) | Region count and how much silence would go, e.g. `12 regions · 48s silence (37%)`. A MIDI clip previewed while the MIDI toggle is off adds `· MIDI off`: Strip Silence won't touch it |
| Progress bar | Shown while Analyze or Strip Silence runs |
| Results screen | Clips processed, regions created, silence removed, clips skipped, time taken |
| Footer | Status messages and errors |

The preview always shows **the last clip you clicked**. Clicking the device itself doesn't clear it, so you can tweak dials and watch the result update live. Colors follow your Live theme.

## Controls

| Control | Default | What it does | Tuning tip |
|---|---|---|---|
| **Threshold** | -64 dB | Anything louder than this counts as sound | Set it just above the noise floor (hiss, room tone, headphone bleed). Too high cuts quiet words and tails |
| **Min Silence** | 150 ms | Gaps shorter than this are **not** cut. Also applies to MIDI | Raise it if phrases get chopped at every breath or between words |
| **Min Sound** | 200 ms | Sounds shorter than this are treated as silence | Raise it to get rid of clicks, bumps and short noises. Lower it if short hits disappear |
| **Pre** | 40 ms | Extra audio kept **before** each region. Also applies to MIDI | Protects attacks and soft consonants ("s", "f", breaths before a phrase) |
| **Post** | 100 ms | Extra audio kept **after** each region. Also applies to MIDI | Protects decays, reverb tails and ringing notes. Raise it for pads and vocals with long tails |
| **Scope** | All Audio Tracks | Which tracks to process | Pick **Soloed Tracks** to process only the tracks you've soloed |
| **MIDI** | Off | Also process MIDI clips on MIDI tracks | See [MIDI clips](#midi-clips) |
| **Analyze** | | Dry run: report only, no edits | |
| **Strip Silence** | | Split the clips | |

### MIDI clips

Turn **MIDI** on and Analyze / Strip Silence also handle arrangement MIDI clips. "Silence" in a MIDI clip is time with **no note sounding**. Each clip is split at those gaps and every piece stays at its original position, just like audio.

- **Min Silence, Pre and Post apply.** They are in milliseconds and converted to beats at the current song tempo.
- **Threshold and Min Sound don't apply.** Dropping a short region would hide notes.
- **Muted notes count as sound**, so splitting never hides a note.
- A MIDI clip with no notes is skipped, never deleted. Looped MIDI clips are skipped, like looped audio.
- **Sustain pedal and other CC automation inside the clip are not considered.** If a pedal is held across a gap, the gap is still cut. Raise **Post** or **Min Silence** to keep those notes together.
- Leave the toggle off and MIDI tracks are ignored, exactly as before.

**Starting points:** vocals and dialogue usually do well at -55 to -65 dB with Pre 30–50 ms. Drums and percussion like a higher threshold (-40 to -50 dB) with a short Post. Tracks recorded with lots of room noise need the threshold raised until the dimmed areas look clean.

## Undo and safety

- **Save before stripping.** The Live API gives devices no way to group edits into one undo step, so undoing a strip can take many Ctrl+Z / Cmd+Z presses. Reverting to your saved set is the fastest way back.
- **Fully silent audio clips are deleted.** A clip with nothing above the threshold (for example a silent part you cut out earlier) is removed entirely, like Strip Silence in Pro Tools. The preview header says **Silent clip · will be deleted**, and **Analyze** reports how many would go, so run it first: a threshold set far too high would make every clip count as silent. If the audio file couldn't be read, the clip is skipped, never deleted. Empty MIDI clips are never deleted.
- **If an edit fails halfway**, the device puts the original clip back automatically and reports the error.
- **Your audio files are never modified.** The device only changes which part of the file each clip plays.

## What gets skipped

Some clips are skipped on purpose. They're counted in the results, and the reason is logged in the Max Console:

| Skipped clip | Why | Workaround |
|---|---|---|
| Looped arrangement clips | Splitting a loop is ambiguous | Turn off Loop in the clip view, or consolidate (Ctrl/Cmd+J) first |
| MP3, FLAC, OGG and other non-WAV/AIFF files | Max can only read WAV and AIFF here | Consolidate the clip (Ctrl/Cmd+J), which renders a WAV |
| Unwarped clips while the song tempo is automated | Beat positions can't be computed reliably | Turn on Warp for the clip, or remove the tempo automation |
| "Nothing to strip" | The clip has no silence by your current settings | Lower Min Silence or raise Threshold |

**Some tracks are ignored as a whole:** frozen tracks, group tracks, **MIDI tracks** unless the **MIDI** toggle is on, and unsoloed tracks when Scope is **Soloed Tracks**. The results show "N tracks ignored", and the Max Console lists each one with its reason, e.g. `track "Bass": ignored (MIDI track, MIDI toggle off)`. Unfreeze a track to include it. Tracks with no Arrangement clips are logged too. Only clips in the **Arrangement** are processed, on the main lane, not take lanes. Session View clips can be previewed but are not edited.

## Troubleshooting

**Where's the log?** Click the device's **edit** button (pencil icon in the title bar), then choose **Window → Max Console**. Every clip gets a line with its region count, silence removed and timing, and every skip or error comes with its reason.

| Problem | Try |
|---|---|
| Preview says "Select a clip to preview" | Click an audio or MIDI clip in the Arrangement |
| Preview says "No notes in clip" | The MIDI clip has no notes, so there is nothing to strip |
| Preview says "Can't preview: unsupported file type" | The clip is MP3/FLAC/etc. Consolidate it first |
| Too much gets cut, words get clipped | Lower the Threshold, raise Pre and Post |
| Not enough gets cut, lots of tiny regions | Raise the Threshold, raise Min Silence and Min Sound |
| It's slow on a big session | That's Live redrawing the arrangement after every edit. Use **Soloed Tracks** to work in batches |
| Something failed | Copy the Max Console output and [open an issue](https://github.com/Alin58236/TheStripper-VST/issues) |

## How it works (short version)

For each audio clip, the device reads the audio file in chunks and measures the loudness every 10 ms. Using your settings, it works out which stretches are sound. (For a MIDI clip it reads the notes instead, and the sound stretches are the spans covered by notes.) Then it uses the Live API to rebuild the clip as several clips, one per sound region, each placed at exactly its original position. Warped and unwarped clips are both supported, including complex warp markers.

## Building from source

You need [Node.js](https://nodejs.org) 18+. Live is not required to build.

```bash
npm test        # run the test suite
npm run build   # writes "dist/The Stripper.amxd"
```

Project layout:

| Path | Contents |
|---|---|
| `src/core.js` | Pure logic: level detection, region finding, warp math. No Max APIs, fully unit tested |
| `src/device.js` | Max/Live glue: reads clips, runs analysis, edits the arrangement |
| `src/view.js` | The custom display (`v8ui`) |
| `tools/build.js` | Bundles the code and generates the `.amxd` |
| `installer/` | Windows (Inno Setup) and macOS (DMG + installer app) installers |
| `docs/` | [Technical documentation](docs/TECHNICAL.md) and design specs |

## License

MIT © 2026 Alin Stoia. See [LICENSE](LICENSE).
