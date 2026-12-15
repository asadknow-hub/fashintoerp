"use client";

import { Camera, CameraOff, Check, CircleAlert, Info, LoaderCircle, PackageCheck, PackageX, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { findCode128, readCode128 } from "@/lib/barcode-read";
import type { Scanned } from "@/lib/scan";

// Scanning the barcode of our own airway bills: with the camera of a phone
// or a laptop held over the label, with a hand scanner (it types the number
// and presses Enter), or by typing the number. The camera reads the barcode
// wherever it is in its picture and whichever way it is turned: nobody has
// to line a parcel up. Each scan is given to
// `onScan`, and what came of it is said aloud by a sound, in colour, and in
// the list of what was scanned since the pop-up opened.

// (`red`: it was scanned the other way, in red.)
type Line = Scanned & { code: string; key: number; red?: boolean };

// A second way of scanning, shown in red so that nobody mixes the two up
// (Scan to pack's "This can't be packed"). Its button takes the place of
// "Take a photo of the barcode instead".
export type OtherWay = {
  on: boolean;
  set: (on: boolean) => void;
  // On the button that turns it on, and on the one that goes back.
  label: string;
  back: string;
  // Said in the red strip while it is on, and on the camera's picture.
  title: string;
  hint: string;
  // What a good scan counts as this way ("on hold").
  doneWord: string;
};

// What the browser's own barcode reader looks like, where there is one
// (Android phones have it; iPhones read with ours).
type Detector = {
  detect: (
    image: CanvasImageSource,
  ) => Promise<{ rawValue: string; boundingBox?: { x: number; y: number; width: number; height: number } }[]>;
};
type DetectorMaker = { new (options: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };

// What our labels say: "FL" and the order's number.
const OURS = /^FL\d{8}$/;
// A parcel still under the camera is not scanned again: only once it has
// been away this long.
const AWAY = 3000;
// A number that only one line across the picture read counts once the same
// number is read again within this long.
const AGAIN = 700;
// Between two looks at the camera's picture.
const REST = 60;

// What a promise comes to, or nothing when it takes longer than this. (A
// phone's own barcode reader can hang where its parts are not installed.)
const within = <T,>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<undefined>((done) => setTimeout(() => done(undefined), ms))]);

// The phone's own barcode reader, where it has one that reads our kind.
async function ownReader(): Promise<Detector | null> {
  try {
    const Maker = (window as unknown as { BarcodeDetector?: DetectorMaker }).BarcodeDetector;
    if (!Maker) return null;
    const formats = await within(Maker.getSupportedFormats?.() ?? Promise.resolve([]), 1500);
    return formats?.includes("code_128") ? new Maker({ formats: ["code_128"] }) : null;
  } catch {
    return null;
  }
}

// Whether this page may use the camera at all. (A page that was opened
// before the camera was allowed for the site has to be loaded again.)
function pageMayUseCamera() {
  try {
    const policy = (document as unknown as { featurePolicy?: { allowsFeature?: (name: string) => boolean } })
      .featurePolicy;
    return policy?.allowsFeature ? policy.allowsFeature("camera") : true;
  } catch {
    return true;
  }
}

const tones = {
  ok: "border-emerald-300 bg-emerald-50 text-emerald-900",
  note: "border-amber-300 bg-amber-50 text-amber-900",
  error: "border-rose-300 bg-rose-50 text-rose-900",
};
const kindOf = (line: Scanned) => (line.ok ? "ok" : line.note ? "note" : "error");

export function Scanner({
  onScan,
  onShow,
  doneWord,
  other,
}: {
  onScan: (code: string) => Promise<Scanned>;
  // Shows an order that was scanned on the screen behind (its "Show" button).
  onShow?: (id: string) => void;
  // What a good scan counts as, in the line above the list ("packed").
  doneWord: string;
  other?: OtherWay;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [camera, setCamera] = useState<"starting" | "on" | "denied" | "none" | "stale">("starting");
  // Raised to try the camera again.
  const [tries, setTries] = useState(0);
  // A photo of the barcode is being read.
  const [reading, setReading] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  // A mouse and keys (a laptop, where a hand scanner types): the box to
  // type in keeps the cursor. On a phone it would bring up the keyboard.
  const [desk] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches);
  const working = useRef(false);
  const sound = useRef<AudioContext | null>(null);
  const scan = useRef(onScan);
  const red = other?.on ?? false;
  const inRed = useRef(red);
  useEffect(() => {
    scan.current = onScan;
    inRed.current = red;
  });

  // A short sound for each scan: high for done, two low ones for refused.
  const beep = (kind: "ok" | "note" | "error") => {
    try {
      const context = (sound.current ??= new AudioContext());
      const play = (pitch: number, from: number, long: number) => {
        const tone = context.createOscillator();
        const loud = context.createGain();
        tone.frequency.value = pitch;
        loud.gain.value = 0.12;
        tone.connect(loud).connect(context.destination);
        tone.start(context.currentTime + from);
        tone.stop(context.currentTime + from + long);
      };
      if (kind === "ok") play(1040, 0, 0.12);
      else if (kind === "note") play(520, 0, 0.18);
      else {
        play(240, 0, 0.18);
        play(240, 0.25, 0.25);
      }
      navigator.vibrate?.(kind === "ok" ? 60 : [120, 80, 120]);
    } catch {
      // No sound on this device: the colours say it too.
    }
  };

  // Typed or read by a hand scanner while the one before is still being
  // saved: kept in turn, so that a fast packer loses none.
  const waiting = useRef<string[]>([]);
  const send = async (code: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    let result: Scanned;
    // (Which way it was scanned: the one that was on when it was read.)
    const wasRed = inRed.current;
    try {
      result = await scan.current(code);
    } catch {
      result = { error: "Not saved. Check the connection and scan it again." };
    }
    beep(kindOf(result));
    setLines((was) => [{ ...result, code, key: (was[0]?.key ?? 0) + 1, red: wasRed }, ...was].slice(0, 40));
    working.current = false;
    setBusy(false);
    if (desk) field.current?.focus();
    // What a hand scanner read meanwhile goes next.
    const next = waiting.current.shift();
    if (next) void sendNow.current(next);
  };
  const sendNow = useRef(send);
  useEffect(() => {
    sendNow.current = send;
  });

  // The camera, and the look at its picture a few times a second.
  useEffect(() => {
    let gone = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const canvas = document.createElement("canvas");
    // The number last read and when (one that a single line read is taken
    // only when it is read again soon after), and when each parcel was last
    // under the camera.
    let last = { code: "", at: 0 };
    const seen = new Map<string, number>();
    let detector: Detector | null = null;
    let silent = 0;
    let turn = 0;

    const look = async () => {
      const film = video.current;
      if (gone || !film) return;
      if (!working.current && film.readyState >= 2 && film.videoWidth > 0) {
        // All of the picture that is on the screen (it fills its box, so
        // its edges are cut off: a parcel lying there is not the one meant).
        const fill = Math.max(film.clientWidth / film.videoWidth, film.clientHeight / film.videoHeight) || 1;
        const wide = Math.min(film.videoWidth, Math.round(film.clientWidth / fill) || film.videoWidth);
        const high = Math.min(film.videoHeight, Math.round(film.clientHeight / fill) || film.videoHeight);
        const scale = Math.min(1, 1280 / Math.max(wide, high));
        const width = Math.max(1, Math.round(wide * scale));
        const height = Math.max(1, Math.round(high * scale));
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const paper = canvas.getContext("2d", { willReadFrequently: true });
        if (paper) {
          paper.drawImage(film, (film.videoWidth - wide) / 2, (film.videoHeight - high) / 2, wide, high, 0, 0, width, height);
          let text: string | null = null;
          // (Read by two lines across the picture, or by the phone's own reader twice.)
          let sure = false;
          if (detector) {
            try {
              const found = await within(detector.detect(canvas), 800);
              // No answer twice: it is left alone, and ours reads instead.
              if (found === undefined && ++silent >= 2) detector = null;
              // The one nearest the middle, when more than one label is in the picture.
              const ours = (found ?? [])
                .map((one) => ({
                  code: one.rawValue.trim().toUpperCase(),
                  far: one.boundingBox
                    ? Math.hypot(
                        one.boundingBox.x + one.boundingBox.width / 2 - width / 2,
                        one.boundingBox.y + one.boundingBox.height / 2 - height / 2,
                      )
                    : 0,
                }))
                .filter((one) => OURS.test(one.code))
                .sort((a, b) => a.far - b.far);
              text = ours[0]?.code ?? null;
            } catch {
              detector = null;
            }
          }
          if (!text) {
            const read = findCode128(paper.getImageData(0, 0, width, height), turn++);
            text = read?.text ?? null;
            sure = read?.sure ?? false;
          }
          const code = text?.trim().toUpperCase() ?? "";
          if (gone) return;
          if (code && OURS.test(code)) {
            const now = Date.now();
            const before = seen.get(code);
            if (before !== undefined && now - before < AWAY) seen.set(code, now);
            else if (sure || (code === last.code && now - last.at < AGAIN)) {
              seen.set(code, now);
              // (Counted from the answer too: a slow answer with the parcel
              // still under the camera is not a second scan.)
              void sendNow.current(code).then(() => seen.set(code, Date.now()));
            }
            last = { code, at: now };
          }
        }
      }
      timer = setTimeout(look, REST);
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera("none");
        return;
      }
      if (!pageMayUseCamera()) {
        setCamera("stale");
        return;
      }
      // The camera is asked for first: this is what makes the phone ask
      // "Allow the camera?". The back camera, or any camera there is.
      try {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          });
        } catch (err) {
          if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")) throw err;
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        }
      } catch (err) {
        if (!gone) {
          setCamera(
            err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError")
              ? "denied"
              : "none",
          );
        }
        return;
      }
      const film = video.current;
      if (gone || !film) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      film.srcObject = stream;
      // Kept sharp by itself, where the camera can: parcels come and go fast.
      try {
        const track = stream.getVideoTracks()[0];
        const can = track?.getCapabilities?.() as { focusMode?: string[] } | undefined;
        if (can?.focusMode?.includes("continuous")) {
          void track
            .applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] })
            .catch(() => {});
        }
      } catch {
        // (It focuses the way it always did.)
      }
      try {
        await film.play();
      } catch {
        // (It plays once the picture is there.)
      }
      if (gone) return;
      setCamera("on");
      void look();
      // (The phone's own reader joins in when it is ready; ours reads meanwhile.)
      void ownReader().then((reader) => {
        if (!gone) detector = reader;
      });
    };
    void start();
    return () => {
      gone = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [tries]);
  // (The sounds end with the pop-up.)
  useEffect(
    () => () => {
      void sound.current?.close().catch(() => {});
      sound.current = null;
    },
    [],
  );

  // A photo of the barcode, taken with the phone's own camera app: it needs
  // no permission, so it works where the camera can't be turned on here.
  const readPhoto = async (file: File) => {
    if (working.current) return;
    setReading(true);
    let code: string | null = null;
    try {
      const photo = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      const paper = canvas.getContext("2d", { willReadFrequently: true });
      const reader = await ownReader();
      // At full size first, then smaller (a small picture reads a blurred one better).
      for (const most of [2200, 1100, 640]) {
        if (!paper || code) break;
        const scale = Math.min(1, most / Math.max(photo.width, photo.height));
        canvas.width = Math.max(1, Math.round(photo.width * scale));
        canvas.height = Math.max(1, Math.round(photo.height * scale));
        paper.drawImage(photo, 0, 0, canvas.width, canvas.height);
        if (reader) {
          try {
            const found = await within(reader.detect(canvas), 2500);
            code = found?.map((one) => one.rawValue.trim().toUpperCase()).find((one) => OURS.test(one)) ?? null;
          } catch {
            // (Ours reads it.)
          }
        }
        const picture = paper.getImageData(0, 0, canvas.width, canvas.height);
        // Whichever way the photo was taken: two lines across it have to agree.
        for (const turn of [0, 1]) {
          if (code) break;
          const found = findCode128(picture, turn);
          if (found?.sure) code = found.text;
        }
        const read: string | null = code ?? readCode128(picture, { sideways: true, all: true });
        code = read && OURS.test(read.trim().toUpperCase()) ? read.trim().toUpperCase() : null;
      }
      photo.close();
    } catch {
      code = null;
    }
    setReading(false);
    if (code) void send(code);
    else {
      beep("error");
      setLines((was) =>
        [
          {
            error: "No barcode found in that photo. Take it closer, with the whole barcode sharp and flat.",
            code: "Photo",
            key: (was[0]?.key ?? 0) + 1,
          },
          ...was,
        ].slice(0, 40),
      );
    }
  };

  const latest = lines[0];
  const count = lines.filter((line) => line.ok && !line.red).length;
  const redCount = lines.filter((line) => line.ok && line.red).length;
  // Done the red way: in solid red, so it never reads as "packed".
  const toneOf = (line: Line) =>
    line.ok && line.red ? "border-rose-600 bg-rose-600 text-white" : tones[kindOf(line)];
  return (
    <div
      className={
        "space-y-3 p-4 " +
        (red ? "bg-rose-50 shadow-[inset_0_0_0_4px_#e11d48,inset_0_0_42px_rgba(225,29,72,.45)]" : "")
      }
      data-scanner
      data-scan-camera={camera}
      {...(other ? { "data-scan-way": red ? "red" : "plain" } : {})}
    >
      {red && other && (
        <p
          role="status"
          data-scan-red
          className="flex items-center gap-2 rounded-xl bg-rose-600 px-3 py-2.5 text-sm font-extrabold text-white shadow-[0_0_18px_rgba(225,29,72,.7)]"
        >
          <PackageX className="size-5 shrink-0" />
          <span className="min-w-0 flex-1">{other.title}</span>
        </p>
      )}
      <div
        className={
          "relative aspect-[4/3] max-h-[42dvh] w-full overflow-hidden rounded-xl bg-stone-900 " +
          (red ? "ring-4 ring-rose-600 shadow-[0_0_26px_4px_rgba(225,29,72,.75)]" : "")
        }
      >
        <video ref={video} playsInline muted className="size-full object-cover" />
        {camera === "on" ? (
          <>
            <p className="pointer-events-none absolute inset-x-0 bottom-2 text-center" data-scan-hint>
              <span
                className={
                  "rounded-full px-2.5 py-1 text-xs font-bold text-white " + (red ? "bg-rose-600" : "bg-black/60")
                }
              >
                {red && other ? other.hint : "Show the barcode to the camera. Any angle works."}
              </span>
            </p>
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 overflow-y-auto px-5 py-2 text-center text-xs font-semibold text-stone-200 sm:text-sm">
            {camera === "starting" ? (
              <>
                <LoaderCircle className="size-6 animate-spin" />
                Turning the camera on…
              </>
            ) : (
              <>
                <CameraOff className="size-6" />
                <span data-scan-why>
                  {camera === "denied"
                    ? other
                      ? "The camera is not allowed for this app yet. Press Turn the camera on and choose Allow. If nothing asks, use a hand scanner, or type the number below."
                      : "The camera is not allowed for this app yet. Press Turn the camera on and choose Allow. If nothing asks, take a photo of the barcode instead, or type the number below."
                    : camera === "stale"
                      ? "This screen was opened before the camera was added. Press Refresh, then scan again."
                      : other
                        ? "No camera could be turned on here. Use a hand scanner, or type the number below."
                        : "No camera could be turned on here. Take a photo of the barcode instead, use a hand scanner, or type the number below."}
                </span>
                <button
                  type="button"
                  data-scan-retry
                  onClick={() => {
                    if (camera === "stale") window.location.reload();
                    else {
                      setCamera("starting");
                      setTries((was) => was + 1);
                    }
                  }}
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-sm font-bold text-stone-900"
                >
                  <RotateCw className="size-4" />
                  {camera === "stale" ? "Refresh" : "Turn the camera on"}
                </button>
              </>
            )}
          </div>
        )}
        {busy && (
          <span className="absolute top-2 right-2 rounded-full bg-white/90 p-1.5">
            <LoaderCircle className="size-4 animate-spin text-brand" />
          </span>
        )}
      </div>

      {latest && (
        <p
          key={latest.key}
          role="status"
          data-scan-result={kindOf(latest)}
          {...(latest.red ? { "data-scan-result-red": true } : {})}
          className={"flex items-center gap-2.5 rounded-xl border px-3 py-3 text-base font-extrabold " + toneOf(latest)}
        >
          {latest.ok && latest.red ? (
            <PackageX className="size-6 shrink-0" />
          ) : latest.ok ? (
            <Check className="size-6 shrink-0" />
          ) : latest.note ? (
            <Info className="size-6 shrink-0" />
          ) : (
            <CircleAlert className="size-6 shrink-0" />
          )}
          <span className="min-w-0 flex-1">{latest.ok ?? latest.note ?? latest.error}</span>
          {onShow && latest.id && (
            <button
              type="button"
              data-scan-show
              onClick={() => onShow(latest.id!)}
              className="shrink-0 cursor-pointer rounded-lg bg-white px-2.5 py-1.5 text-xs font-bold text-stone-900 shadow-sm"
            >
              Show
            </button>
          )}
        </p>
      )}

      {other ? (
        <button
          type="button"
          data-scan-other={red ? "on" : "off"}
          aria-pressed={red}
          onClick={() => {
            other.set(!red);
            if (desk) field.current?.focus();
          }}
          className={
            "flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-extrabold transition " +
            (red
              ? "border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700"
              : "border-rose-500 bg-white text-rose-700 hover:bg-rose-50")
          }
        >
          {red ? <PackageCheck className="size-4" /> : <PackageX className="size-4" />}
          {red ? other.back : other.label}
        </button>
      ) : (
      <label
        className={
          "flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-stone-300 bg-white px-3 py-2.5 text-sm font-bold text-stone-800 hover:bg-stone-50 " +
          (reading ? "pointer-events-none opacity-60" : "")
        }
      >
        {reading ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className="size-4" />}
        {reading ? "Reading the photo…" : "Take a photo of the barcode instead"}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          data-scan-photo
          disabled={reading}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void readPhoto(file);
          }}
        />
      </label>
      )}

      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const code = typed.trim();
          if (!code) return;
          setTyped("");
          if (working.current) {
            if (waiting.current.length < 30) waiting.current.push(code);
          } else void send(code);
        }}
      >
        <input
          ref={field}
          {...(desk ? { "data-autofocus": true } : {})}
          data-scan-typed
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Or type the AWB number (FL…) or the order's number"
          aria-label="AWB number"
          autoComplete="off"
          autoCapitalize="characters"
          enterKeyHint="go"
          className="input min-w-0 flex-1"
        />
        <button type="submit" disabled={!typed.trim()} className="btn shrink-0" data-scan-go>
          Go
        </button>
      </form>

      {lines.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-bold text-stone-600" data-scan-count>
            {count} {doneWord}
            {other && redCount > 0 ? ` · ${redCount} ${other.doneWord}` : ""} now
          </p>
          <ul className="max-h-40 divide-y divide-stone-100 overflow-y-auto rounded-xl border border-stone-200 text-sm" data-scan-list>
            {lines.map((line) => (
              <li
                key={line.key}
                className={"flex items-center gap-2 px-3 py-1.5 " + (line.ok && line.red ? "bg-rose-50 font-semibold text-rose-900" : "")}
                data-scan-line={kindOf(line)}
                {...(line.red ? { "data-scan-line-red": true } : {})}
              >
                {line.ok && line.red ? (
                  <PackageX className="size-3.5 shrink-0 text-rose-600" />
                ) : (
                  <span
                    className={
                      "size-2 shrink-0 rounded-full " +
                      (line.ok ? "bg-emerald-500" : line.note ? "bg-amber-500" : "bg-rose-500")
                    }
                  />
                )}
                <span className="min-w-0 flex-1 truncate">{line.ok ?? line.note ?? line.error}</span>
                <span className="shrink-0 text-xs text-stone-500 tabular-nums">{line.code.toUpperCase()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
