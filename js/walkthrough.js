const STEPS = [
  {
    text: "Show your right hand to the camera",
    done: (d) => !!d.noteHand,
  },
  {
    text: "Move your hand around — you're playing a note",
    done: (d) => d.voices.some((v) => v.volume > 0.1),
  },
  {
    text: "Left ↔ right changes pitch · Up ↕ down changes volume",
    done: (d, s) => { s.t ??= d.time; return d.voices.some((v) => v.volume > 0.05) && d.time - s.t > 4; },
  },
  {
    text: "Open your hand wide to freeze the note in place",
    done: (d) => d.notesHeld,
  },
  {
    text: "Flip your palm to face away from the camera to enter voice-select mode",
    done: (d) => d.notesChoice,
  },
  {
    text: "Hold a hand shape to pick a slot: thumb=1  thumb+index=2  +middle=3  all-but-thumb=4  pinky=5",
    done: (d, s) => { if (d.notesChoice) s.c = true; return s.c && !d.notesChoice; },
  },
  {
    text: "Show your left hand to add effects",
    done: (d) => !!d.effectHand,
  },
  {
    text: "You're ready to play!",
    done: (d, s) => { s.t ??= d.time; return d.time - s.t > 2; },
  },
];

export class Walkthrough {
  constructor(el) {
    this.el = el;
    this.step = -1;
    this.state = {};
    this.stepStart = null;

    el.querySelector("#wtSkip").onclick    = () => this._advance();
    el.querySelector("#wtDismiss").onclick  = () => this._finish(false);

    this._textEl = el.querySelector("#wtText");
    this._dots = STEPS.map(() => {
      const d = document.createElement("span");
      el.querySelector("#wtDots").append(d);
      return d;
    });

    this._onEvent = (e) => this._tick(e.detail);
  }

  /** Show only if the user hasn't completed it before. */
  start() {
    if (!localStorage.getItem("walkthroughDone")) this.restart();
  }

  restart() {
    this.step = 0;
    this.state = {};
    this.stepStart = null;
    this.el.hidden = false;
    window.removeEventListener("chirotone", this._onEvent); // guard against double-add
    window.addEventListener("chirotone", this._onEvent);
    this._render();
  }

  _tick(d) {
    if (this.step < 0 || this.step >= STEPS.length) return;
    this.stepStart ??= d.time;
    if (d.time - this.stepStart < 0.5) return; // minimum time on each step
    if (STEPS[this.step].done(d, this.state)) this._advance();
  }

  _advance() {
    this.step++;
    this.state = {};
    this.stepStart = null;
    if (this.step >= STEPS.length) { this._finish(true); return; }
    this._render();
  }

  _finish(completed) {
    this.el.hidden = true;
    this.step = -1;
    if (completed) localStorage.setItem("walkthroughDone", "1");
    window.removeEventListener("chirotone", this._onEvent);
  }

  _render() {
    this._textEl.textContent = STEPS[this.step].text;
    this._dots.forEach((d, i) => {
      d.className = i < this.step ? "done" : i === this.step ? "active" : "";
    });
  }
}
