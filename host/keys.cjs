'use strict';
// Turns what an on-screen keyboard says into the key events a real one would make.

const named = {
  Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46,
};
const signs = {
  ' ': ['Space', 32], ';': ['Semicolon', 186], ':': ['Semicolon', 186], '=': ['Equal', 187], '+': ['Equal', 187], ',': ['Comma', 188], '<': ['Comma', 188],
  '-': ['Minus', 189], _: ['Minus', 189], '.': ['Period', 190], '>': ['Period', 190], '/': ['Slash', 191], '?': ['Slash', 191], '`': ['Backquote', 192], '~': ['Backquote', 192],
  '[': ['BracketLeft', 219], '{': ['BracketLeft', 219], '\\': ['Backslash', 220], '|': ['Backslash', 220], ']': ['BracketRight', 221], '}': ['BracketRight', 221],
  "'": ['Quote', 222], '"': ['Quote', 222],
};
')!@#$%^&*('.split('').forEach((sign, digit) => { signs[sign] = [`Digit${digit}`, 48 + digit]; });

/** The commands for the browser that press one key */
function press(key) {
  if (typeof key !== 'string' || !key || key.length > 64) return [];
  if (Object.hasOwn(named, key)) {
    const event = { key, code: key, windowsVirtualKeyCode: named[key] };
    const text = key === 'Enter' ? '\r' : undefined;
    return [['Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...event, ...(text && { text, unmodifiedText: text }) }], ['Input.dispatchKeyEvent', { type: 'keyUp', ...event }]];
  }
  // Names of keys this does not know, such as VKClose
  if (/^[A-Z][A-Za-z]+\d*$/.test(key)) return [];
  if (key.length > 1) return [['Input.insertText', { text: key }]];
  const [code, number] = signs[key] ?? (/[a-z]/i.test(key) ? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)] : /\d/.test(key) ? [`Digit${key}`, key.charCodeAt(0)] : ['', 0]);
  const event = { key, ...(code && { code, windowsVirtualKeyCode: number }) };
  return [['Input.dispatchKeyEvent', { type: 'keyDown', ...event, text: key, unmodifiedText: key }], ['Input.dispatchKeyEvent', { type: 'keyUp', ...event }]];
}

module.exports = { press };
