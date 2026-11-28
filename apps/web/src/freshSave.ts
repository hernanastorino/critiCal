import { type Dispatch, useEffect, useRef, useState } from "react";
import { useSync } from "./Connected.js";

/**
 * Saving from a form that was brought back from a draft: what the draft was written against may be
 * old (another device renamed, added or deleted something), so, signed in, the data is read
 * again from the database first and the save runs on that (SPEC §18.21). Offline, or in the
 * demo, it runs on what is here. Anything else saves at once.
 *
 * `existing`: the form edits something that is already saved (a place, a subject, a routine, a
 * task): then every save reads first, because another tab may have deleted it, and the form's
 * `submit` must not write it back (SPEC §18.25).
 *
 * `submit` is the form's own save, with its checks; it is called after the fresh data reached the
 * screen, so a name now taken or a place now gone stops it in its own field as usual.
 */
export function useFreshSave<T>(
  restored: boolean,
  submit: Dispatch<T>,
  existing = false,
): Dispatch<T> {
  const sync = useSync();
  const stale = useRef(restored);
  const latest = useRef(submit);
  latest.current = submit;
  const [waiting, setWaiting] = useState<{ arg: T } | null>(null);
  const [ready, setReady] = useState<{ arg: T } | null>(null);
  useEffect(() => {
    if (!ready) return;
    setReady(null);
    latest.current(ready.arg);
  }, [ready]);
  return (arg: T) => {
    if (!(stale.current || existing) || !sync || waiting) {
      if (!waiting) latest.current(arg);
      return;
    }
    stale.current = false;
    const pending = { arg };
    setWaiting(pending);
    // A refresh that fails (no network) is no reason to stop: it is saved on what is here.
    void sync
      .refresh()
      .catch(() => undefined)
      .finally(() => {
        setWaiting(null);
        setReady(pending);
      });
  };
}
