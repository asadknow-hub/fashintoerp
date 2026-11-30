// Has the person moved from one screen of the system to another since it
// was opened in this tab? Only then is there a "screen before this one" to
// go back to: right after opening a page directly (a new tab, a reload, a
// link from elsewhere) the browser's Back would leave the system.
let moves = 0;

export const noteMove = () => {
  moves++;
};

export const cameFromInside = () => moves > 0;
