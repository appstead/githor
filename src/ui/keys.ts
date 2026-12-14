// Inside Claudestrator: the editor never sees a key pressed in this page, a frame of another origin. A shortcut the page
// does not handle itself goes to Claudestrator, which passes it on to the editor's keybindings; typing stays here.

/** A key with Ctrl, Cmd or Alt, or a function key. */
const shortcut = (e: KeyboardEvent): boolean => e.ctrlKey || e.metaKey || e.altKey || /^F\d{1,2}$/.test(e.key);

export function passShortcuts(): void {
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !shortcut(e)) return;
    window.parent.postMessage({ type: 'claudestrator:keydown', key: e.key, code: e.code, keyCode: e.keyCode, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, repeat: e.repeat }, '*');
  });
}
