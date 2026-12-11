<img src="icons/icon-192.png" alt="" width="96">

# Chirotone

A theremin you play with your hands in front of a webcam. It runs in the browser, and the video never leaves your device.

The name joins the Greek *cheir* (hand) and *tonos* (tone).

## Run it

You need a webcam, a recent browser and an internet connection for the first start, which downloads about 8 MB of hand tracking. There is nothing to install or build.

```bash
git clone https://github.com/madmonk13/chirotone.git
cd chirotone
python3 -m http.server 8137
```

Open <http://localhost:8137>, press **Start camera** and allow the camera.

Browsers only allow the camera at `localhost` or over HTTPS, so to play on a phone, put the files on an HTTPS host. You can install Chirotone as an app from the browser's menu, and it works offline after the first use.

## Play it

### Right hand: notes

- Move **sideways** for pitch: low on the left, high on the right.
- Move **up** for louder, **down** for quieter.
- **Raise a finger** to leave the current note sounding and start another, which your hand now moves. Each finger adds one, for up to six notes at once.
- **Lower a finger** to end its note. A closed hand plays a single note.

A hand that appears already open plays one note. Lower a finger and raise it again to add its note.

### Left hand: effects

- **Raise a finger** to take hold of its effect, then move up or down to set the level.
- **Lower it, or raise another**, and the effect stays where you left it.

Each voice and effect has its own color: yellows to reds on the right, blues and greens on the left. Your hand takes the color of whatever it is moving, and rings mark the notes and effects you have left in place.

### Settings

| Setting | What it does |
|---|---|
| Instrument | Choose from 18 sounds |
| Lowest note (tonic) | The note at the left edge, and the key of the scale |
| Range | How many octaves fit across the screen |
| Snap to | Glide freely, or lock to the chromatic scale, one of the seven modes or the minor pentatonic |
| Effects by left finger | Give each finger resonance, reverb, delay, distortion, bitcrusher or nothing |
| Clear effects | Turn every effect off |
| Swap hands | Use this if your hands are read the wrong way round |
| Show camera | Hide the picture but keep the hand outlines |

### If tracking is poor

- Use bright, even light, with a plain background if you can.
- Keep your whole hand in the picture, palm or back facing the camera.
- Close other heavy apps. The corner of the screen shows the tracking speed, and on larger screens whether it is using the GPU.

## How it works

Plain JavaScript modules, with no framework or build step. [MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker) finds 21 points on each hand, and the Web Audio API makes the sound.

| File | Job |
|---|---|
| `js/hands.js` | Turns hand positions into notes, voices and effect levels |
| `js/tracker.js` | Runs the camera and hand tracking |
| `js/synth.js` | Instruments and effects |
| `js/bitcrusher.js` | The bitcrusher effect |
| `js/app.js` | Connects it all and draws the screen |
| `sw.js` | Offline support |

To add an instrument, add an entry to `VOICES` in `js/synth.js`. It appears in the menu automatically.

### Use the hand data elsewhere

Every tracked frame sends a `chirotone` event on `window`:

```js
addEventListener("chirotone", ({ detail }) => {
  console.log(detail.voices, detail.effects);
});
```

The comment above `update()` in `js/app.js` lists everything it contains.

### Tests

With [Node.js](https://nodejs.org) installed:

```bash
node --test test/*.mjs
```
