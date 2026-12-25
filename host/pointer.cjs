// Connects the stick thread with the tab on screen, and chooses between the system cursor and one drawn by the page.
const path = require('node:path');
const { Worker } = require('node:worker_threads');

class Pointer {
  constructor({ tell, tab }) {
    this.tell = tell;
    this.tab = tab;
    this.allowed = true;
    this.available = false;
    this.confirmed = false;
    this.suspended = false;
    this.away = false;
    this.travelled = 0;
    this.doubts = 0;
    this.turned = 0;
    this.wheelDoubts = 0;
    this.lastFelt = 0;
    this.lastUsed = 0;
    this.mouse = Number(process.env.BROWSER_MOUSE_FD) || 0;
    this.worker = new Worker(path.join(__dirname, 'pointer-worker.cjs'), { workerData: { mouse: this.mouse } });
    this.worker.on('error', (error) => { process.stderr.write(`pointer ${error.message}\n`); process.exit(1); });
    this.worker.on('message', (message) => {
      const page = this.tab();
      switch (message.t) {
        case 'input': this.tell(message); break;
        case 'used': this.lastUsed = performance.now(); page?.used(); break;
        case 'by': page?.moveBy(message.x, message.y); break;
        case 'travelled': this.lastUsed = performance.now(); if (this.system) this.travelled += message.distance; break;
        case 'scroll': page?.setScroll(message.speed); break;
        case 'turned': this.turned += 1; break;
      }
    });
  }

  send(message) { this.worker.postMessage(message); }

  // A page felt the wheel. How far one notch goes differs between systems.
  felt(size) {
    this.lastFelt = performance.now();
    this.turned = 0;
    this.wheelDoubts = 0;
    if (size >= 20 && size <= 400 && size !== this.notch) { this.notch = size; this.send({ t: 'wheel', on: !!this.wheeling, size }); }
  }

  // The virtual mouse's wheel is the one way to scroll that never waits for the page
  get canWheel() { return this.system && this.wheelDoubts < 3; }

  wheel(on) { this.wheeling = on; this.send({ t: 'wheel', on }); }

  // Called when the page responds again. If it never felt the wheel, use another way.
  wheelDoubt() {
    if (this.turned && performance.now() - this.lastFelt > 3000) this.wheelDoubts += 1;
    this.turned = 0;
  }

  get system() { return this.allowed && this.available; }

  setActive(on) { this.send({ t: 'active', on }); }

  // Something else has the controller: a menu, a dialog or the keyboard.
  suspend(on, away = false) {
    if (away !== this.away) { this.away = away; this.send({ t: 'away', on: away }); }
    if (on === this.suspended) return;
    this.suspended = on;
    this.send({ t: 'suspend', on });
    this.tab()?.setQuiet(on);
  }

  press(tab, button, down) {
    if (this.system) this.send({ t: 'press', button, down });
    else void tab.press(button, down);
  }

  // A page saw the system cursor right after the stick moved, so it works here.
  seen() { if (performance.now() - this.lastUsed < 1000) this.confirmed = true; }

  // Called while the page is known to respond. If the cursor never reaches it, use the page's own instead.
  doubt() {
    if (!this.system || this.confirmed || this.travelled < 1500) return;
    this.travelled = 0;
    if (++this.doubts < 2) return;
    this.setAvailable(false, 'the system cursor did not work');
  }

  setAvailable(available, reason) {
    this.available = available && !!this.mouse;
    this.send({ t: 'system', on: this.system });
    this.tell({ t: 'pointer-mode', mode: this.system ? 'system cursor' : `drawn by the page${reason ? `, ${reason}` : ''}` });
  }
}

module.exports = { Pointer };
