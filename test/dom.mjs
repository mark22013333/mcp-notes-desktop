import { Window } from 'happy-dom';

const win = new Window();
globalThis.window = win;
for (const key of ['document', 'navigator', 'Node', 'Element', 'HTMLElement', 'Text', 'DocumentFragment', 'MutationObserver', 'DOMParser', 'ClipboardEvent', 'DataTransfer', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (!(key in globalThis)) globalThis[key] = typeof win[key] === 'function' && /^[a-z]/.test(key) ? win[key].bind(win) : win[key];
}

export const mount = () => document.body.appendChild(document.createElement('div'));
