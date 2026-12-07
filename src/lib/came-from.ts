// Where the person was before the screen they are on now, in this browser
// tab. The back button of a screen goes there: to the screen they really
// came from, not to a fixed one. Only when there is none (the page was
// opened directly: a new tab, a link from elsewhere) does it go to the
// screen it names.
//
// The screens gone through are kept with the tab, the last one being the
// one shown ("/orders?view=board"). Going back opens the screen before
// afresh (never an old copy of it) and takes the ones after it off the list.
const KEY = "fashinto:trail";
let trail: string[] | null = null;
// Has the person moved from one screen of the system to another since it
// was opened in this tab? Only then would the browser's own Back stay
// inside the system.
let moves = 0;

function screens() {
  if (trail) return trail;
  trail = [];
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(saved)) trail = saved.filter((one): one is string => typeof one === "string").slice(-80);
  } catch {}
  return trail;
}
const keep = () => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(trail ?? []));
  } catch {}
};

// Told of every screen that is shown (see NavProgress).
export const noteScreen = (url: string) => {
  const list = screens();
  const last = list[list.length - 1];
  if (last === url) return;
  if (last !== undefined) moves++;
  // (The browser's own Back: the screen before is the last one again.)
  if (list[list.length - 2] === url) list.pop();
  else list.push(url);
  if (list.length > 80) list.shift();
  keep();
};

export const cameFromInside = () => moves > 0;

type Router = { push: (href: string, options?: { scroll?: boolean }) => void };

// Not a screen to go back to: signing in, and a form to add something (it
// was either saved or left).
const outside = (path: string) => /^\/(login|recover)(\/|$)/.test(path);
const form = (path: string) => /\/new$/.test(path);

// The screen before this one: the last one gone through that is another
// page than the one shown (the same page with another filter, tab or trip
// picked is still this page).
export function screenBefore(): { path: string; go: (router: Router, options?: { scroll?: boolean }) => void } | null {
  if (typeof window === "undefined") return null;
  const here = window.location.pathname;
  const list = screens();
  for (let index = list.length - 2; index >= 0; index--) {
    const url = list[index];
    const [path] = url.split("?");
    if (outside(path)) break;
    if (path === here || form(path)) continue;
    return {
      path,
      go: (router, options) => {
        list.length = index + 1;
        keep();
        router.push(url, options);
      },
    };
  }
  return null;
}
