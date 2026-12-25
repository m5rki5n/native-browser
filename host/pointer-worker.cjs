// The sticks, on their own thread, so nothing the ad blocker or a page does can hold up the cursor.
const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { Controller } = require('./controller.cjs');

const interval = 3;
const dead = 0.17;
const say = (message) => parentPort.postMessage(message);

function curve(x, y) {
  const length = Math.hypot(x, y);
  if (length < dead) return [0, 0];
  const amount = ((Math.min(1, length) - dead) / (1 - dead)) ** 1.5;
  return [x / length * amount, y / length * amount];
}

// Writes to the virtual mouse the backend prepared. Events are Linux input_event structures.
const keys = { left: 0x110, right: 0x111 };
function mouse(...events) {
  const data = Buffer.alloc(24 * (events.length + 1));
  events.forEach(([type, code, value], i) => {
    data.writeUInt16LE(type, i * 24 + 16);
    data.writeUInt16LE(code, i * 24 + 18);
    data.writeInt32LE(value, i * 24 + 20);
  });
  try { fs.writeSync(workerData.mouse, data); } catch {}
}
const move = (x, y) => mouse(...[[2, 0, x], [2, 1, y]].filter(([, , value]) => value));

let axes = [0, 0, 0, 0];
let fromController = false;
let active = false;
let away = false;
let suspended = false;
let system = false;
let speed = 1;
let rest = [0, 0];
let smooth = [0, 0];
let travelled = 0;
let scrolling = 0;
let wheel = false;
let turned = 0;
let notch = 100;
let last = 0;
let timer;

const controller = new Controller((values) => setAxes(values, true), (status) => say({ t: 'input', status }));

function setAxes(values, controllerSent) {
  axes = values;
  fromController = controllerSent;
  if (timer || !active || suspended || !deflected()) return;
  last = performance.now() - interval;
  timer = setInterval(step, interval);
  step();
}

const deflected = () => Math.hypot(axes[0], axes[1]) >= dead || Math.abs(axes[3]) >= dead;

function setScroll(value) {
  if (value === scrolling) return;
  scrolling = value;
  say({ t: 'scroll', speed: value });
}

function stop() {
  clearInterval(timer);
  timer = undefined;
  rest = [0, 0];
  smooth = [0, 0];
  setScroll(0);
  if (travelled) { say({ t: 'travelled', distance: travelled }); travelled = 0; }
}

function step() {
  // A controller that went silent must not keep anything moving.
  if (!deflected() || (fromController && !controller.live)) { stop(); return; }
  const now = performance.now();
  const elapsed = Math.min(40, now - last);
  last = now;
  // The stick reports in small steps. Easing between them makes the movement flow, and is too quick to feel late.
  const target = curve(axes[0], axes[1]);
  const ease = 1 - Math.exp(-elapsed / 14);
  smooth = smooth.map((value, axis) => target[axis] ? value + (target[axis] - value) * ease : Math.abs(target[1 - axis]) ? value * (1 - ease) : 0);
  const [x, y] = smooth;
  setScroll(Math.round(curve(0, axes[3])[1] * 50) / 50);
  if (wheel && system && scrolling) {
    // Whole notches, like any ordinary mouse. The browser turns them into an even movement.
    turned += scrolling * 1.9 * elapsed / notch;
    const notches = Math.trunc(turned);
    turned -= notches;
    if (notches) { mouse([2, 11, -notches * 120], [2, 8, -notches]); say({ t: 'turned' }); }
  }
  if (!x && !y) return;
  if (!travelled) say({ t: 'used' });
  if (!system) { travelled += 1; say({ t: 'by', x: x * elapsed * 0.95 * speed, y: y * elapsed * 0.95 * speed }); return; }
  const wanted = [x, y].map((value, axis) => rest[axis] + value * elapsed * 1.35 * speed);
  const whole = wanted.map(Math.trunc);
  rest = wanted.map((value, axis) => value - whole[axis]);
  travelled += Math.abs(whole[0]) + Math.abs(whole[1]);
  if (whole[0] || whole[1]) move(...whole);
}

const actions = {
  stick: ({ v }) => { if (!controller.live) setAxes(v, false); },
  active: ({ on }) => { stop(); active = on; controller.setEnabled(on && !away); },
  // Another app is in front. Reading the sticks would only cost power.
  away: ({ on }) => { away = on; if (on) stop(); controller.setEnabled(active && !away); },
  suspend: ({ on }) => { suspended = on; if (on) stop(); else setAxes(axes, fromController); },
  system: ({ on }) => { system = on; },
  // The first notch comes soon, so that a short nudge does something
  wheel: ({ on, size }) => { if (size) notch = size; if (on === wheel) return; wheel = on; turned = Math.sign(scrolling) * 0.7; },
  speed: ({ value }) => { speed = value; },
  press: ({ button, down }) => {
    mouse([1, keys[button], down ? 1 : 0]);
    // In case Steam hid the cursor because of the button: it comes back with the next movement.
    if (!down) { setTimeout(move, 40, 1, 0); setTimeout(move, 60, -1, 0); }
  },
};
parentPort.on('message', (message) => actions[message.t]?.(message));
process.on('exit', () => controller.setEnabled(false));
