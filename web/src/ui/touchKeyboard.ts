// touchKeyboard marks a touch-primary device, read once at module scope so key
// and press handling never re-evaluate it: a virtual keyboard has no Shift, so
// Enter means newline, and submit presses keep the keyboard open.
export const touchKeyboard = window.matchMedia('(pointer: coarse)').matches
