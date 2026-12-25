// Reads the sticks straight from the controller. Steam only gives its interface D-pad style presses for them.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const dead = 0.1;
const root = process.env.BROWSER_HIDRAW || '/sys/class/hidraw';
const devices = process.env.BROWSER_DEV || '/dev';

// Each format returns the axes with right and down positive, or null for other kinds of report.
const formats = {
  // Steam Deck controller, which is also what InputPlumber emulates by default
  '28DE': {
    size: 64,
    starts: (data, at) => data[at] === 1 && data[at + 1] === 0 && data[at + 2] === 9,
    axes: (data, at) => [data.readInt16LE(at + 48), -data.readInt16LE(at + 50), data.readInt16LE(at + 52), -data.readInt16LE(at + 54)]
      .map((value) => value / 32767),
  },
  // DualSense
  '054C': {
    size: 64,
    starts: (data, at) => data[at] === 1,
    axes: (data, at) => [1, 2, 3, 4].map((offset) => (data[at + offset] - 128) / 127),
  },
};

function find() {
  let names = [];
  try { names = fs.readdirSync(root); } catch {}
  return names.flatMap((name) => {
    try {
      const [, vendor] = /HID_ID=[0-9A-F]+:0000([0-9A-F]{4}):/i.exec(fs.readFileSync(path.join(root, name, 'device/uevent'), 'utf8')) || [];
      const format = formats[vendor?.toUpperCase()];
      return format ? [{ name, file: path.join(devices, name), format }] : [];
    } catch { return []; }
  });
}

class Controller {
  constructor(onAxes, onStatus) {
    this.onAxes = onAxes;
    this.onStatus = onStatus;
    this.readers = new Map();
    this.enabled = false;
    this.lastReport = 0;
    this.sent = '';
    this.failed = new Map();
  }

  get live() { return Date.now() - this.lastReport < 250; }

  setEnabled(enabled) {
    if (enabled === this.enabled) return;
    this.enabled = enabled;
    clearInterval(this.timer);
    if (enabled) {
      this.sent = '';
      this.failed.clear();
      this.scan();
      this.timer = setInterval(() => this.scan(), 2000);
    } else {
      // sg runs the reader as its own child. Closing the pipe ends that one too, at its next report.
      for (const child of this.readers.values()) { child.stdout.destroy(); child.kill(); }
      this.readers.clear();
      this.lastReport = 0;
    }
  }

  scan() {
    const found = find();
    for (const device of found) if (!this.readers.has(device.name) && (this.failed.get(device.name) || 0) < 3) this.open(device);
    if (!found.length) this.report('no controller found');
  }

  report(status) {
    if (status === this.status) return;
    this.status = status;
    this.onStatus(status);
  }

  open(device) {
    const attempts = [['cat', [device.file]],
      // Decky starts plugins without the user's extra groups, and the emulated controller belongs to "input".
      ['sg', ['input', '-c', `exec cat ${device.file}`]],
      ['systemd-run', ['--user', '--pipe', '--quiet', '--collect', 'cat', device.file]]];
    const next = (index) => {
      if (!this.enabled) return;
      if (index >= attempts.length) {
        this.readers.delete(device.name);
        this.failed.set(device.name, (this.failed.get(device.name) || 0) + 1);
        if (!this.live) this.report('controller not readable');
        return;
      }
      let data = Buffer.alloc(0);
      let received = false;
      const child = spawn(...attempts[index], { stdio: ['ignore', 'pipe', 'ignore'] });
      this.readers.set(device.name, child);
      child.stdout.on('data', (chunk) => {
        received = true;
        data = data.length ? Buffer.concat([data, chunk]) : chunk;
        const { size, starts, axes } = device.format;
        let at = 0;
        let latest;
        while (data.length - at >= size) {
          if (!starts(data, at)) { at += data.length % size === 0 && at % size === 0 ? size : 1; continue; }
          latest = axes(data, at);
          at += size;
        }
        data = data.subarray(at);
        if (latest) this.update(latest);
      });
      child.on('error', () => {});
      child.on('close', () => {
        if (this.readers.get(device.name) !== child) return;
        if (received) this.readers.delete(device.name);
        else next(index + 1);
      });
    };
    next(0);
  }

  update(values) {
    this.lastReport = Date.now();
    this.report('controller');
    const axes = values.map((value) => Math.abs(value) < dead ? 0 : Math.max(-1, Math.min(1, Math.round(value * 100) / 100)));
    const key = axes.join();
    if (key === this.sent) return;
    this.sent = key;
    this.onAxes(axes);
  }
}

module.exports = { Controller };
