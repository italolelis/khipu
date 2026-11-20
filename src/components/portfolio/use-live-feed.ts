"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyEvent, applySeed, barsFromRest, KRAKEN_WS, readMessage, seedUrl, subscribeMessage,
  TABLE_RANGE, withPairs, type LiveCoin, type LiveEvent, type Seed,
} from "@/lib/prices/kraken-live";
import type { RangeKey } from "@/lib/time-range";

/* ---------------------------------------------------------------------------
   The live feed for a set of coins: one socket, the day's seed, and a way to
   ask for another range.

   A HOOK, BECAUSE TWO PLACES READ IT. The Crypto reading's hero states what the
   coins are worth now, and the table and chart below it are drawn from the same
   prices. One socket owned by the reading, handed down, is what makes the hero
   and the table's total the same figure; a socket each would be two
   subscriptions and two answers a tick apart.

   IN THE BROWSER, NOT THROUGH THE SERVER, and AGENTS.md § Performance is why:
   a poll through a server action re-renders the whole page on every tick.
   Nothing here is the reader's data — pair names go out, public bars come back.

   UPDATES ARE BATCHED, ONCE A SECOND. Thirty pairs can trade many times a
   second between them; frames are read as they arrive and folded into state on
   a one-second tick, which is faster than a reader can see.

   THE TIMERS ARE ARMED IN EVENT HANDLERS, never inside a state updater.
   `react-hazards.test.ts` explains the 3,254-request session that rule cost.
   Every updater here is `applyEvent`, `applySeed` or `withPairs`, all pure.
--------------------------------------------------------------------------- */

/** The feed heartbeats every second; this long without any frame is a dead socket. */
const STALE_MS = 30_000;
/** Reconnect backoff, doubling, and its ceiling. A venue in maintenance is not hammered. */
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** How often arriving frames are folded into what is drawn. */
const FLUSH_MS = 1_000;
/** Seed calls in flight at once. Thirty at once is a burst somebody else's rate limit pays for. */
const SEED_CONCURRENCY = 4;
/** A throttled or failed seed is retried after this long, this many times, then given up on. */
const SEED_RETRY_MS = 2_000;
const SEED_ATTEMPTS = 3;

export type FeedStatus = "connecting" | "live" | "reconnecting" | "unsupported";

export type LiveFeed = {
  state: Record<string, LiveCoin>;
  status: FeedStatus;
  /** Bumped on every (re)connection, so a range seeded elsewhere can be re-seeded after an outage. */
  connection: number;
  /** Seed one range for some pairs. Stable across renders; abort with the signal. */
  seed: (pairs: string[], range: RangeKey, signal: AbortSignal) => void;
};

/**
 * `pairKey` is the pairs joined by commas, largest holding first — a string,
 * so a parent re-render with an equal list does not reconnect.
 */
export function useLiveFeed(pairKey: string): LiveFeed {
  const [state, setState] = useState<Record<string, LiveCoin>>(() => withPairs({}, pairsOf(pairKey)));
  const [status, setStatus] = useState<FeedStatus>("connecting");
  const [connection, setConnection] = useState(0);

  /* WHAT THIS CONNECTION HAS ALREADY BEEN TOLD, so switching the chart between
     ranges, or between one coin and all of them, does not re-fetch thirty seeds
     it holds. Keyed by connection: a reconnect starts a new set, because what
     happened while the socket was down is exactly what a re-seed is for.
     Recorded when an answer is APPLIED, not when it is asked for — an aborted
     request leaves nothing behind, so switching back asks again. */
  const answered = useRef(new Set<string>());
  const generation = useRef(0);
  const seed = useCallback((pairs: string[], range: RangeKey, signal: AbortSignal) => {
    const gen = generation.current;
    const key = (pair: string) => `${gen}|${range}|${pair}`;
    const missing = pairs.filter((p) => !answered.current.has(key(p)));
    runSeeds(missing, range, signal, (pair, answer) => {
      /* A GIVE-UP IS NOT REMEMBERED: switching back to the range asks again,
         and a later answer with bars clears it. */
      if (!("gaveUp" in answer && answer.gaveUp)) answered.current.add(key(pair));
      setState((s) => applySeed(s, pair, range, answer));
    });
  }, []);

  useEffect(() => {
    const list = pairsOf(pairKey);
    if (!list.length) return;
    // A coin a sync added while this was open: make room before its ticks arrive.
    setState((s) => withPairs(s, list));
    if (typeof WebSocket === "undefined") { setStatus("unsupported"); return; }

    let stopped = false;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = RETRY_MIN_MS;
    let lastFrame = Date.now();
    let pending: LiveEvent[] = [];
    let sawTick = false;
    const aborts = new AbortController();
    const pairs = list.map((p) => p.pair);

    const connect = () => {
      if (stopped) return;
      const sock = new WebSocket(KRAKEN_WS);
      ws = sock;
      /* RESET HERE, NOT ONLY ON OPEN. After an outage longer than the watchdog's
         limit, `lastFrame` is still the last frame of the DEAD socket, and the
         next tick would close this one while it was still handshaking. */
      lastFrame = Date.now();
      sock.onopen = () => {
        lastFrame = Date.now();
        generation.current += 1;
        sock.send(subscribeMessage(pairs));
        /* THE TABLE'S DAY, for every coin, on every connection — after a
           reconnect it is also whatever happened while the socket was down. */
        seed(pairs, TABLE_RANGE, aborts.signal);
        setConnection((n) => n + 1);
      };
      sock.onmessage = (e) => {
        lastFrame = Date.now();
        const events = readMessage(String(e.data));
        if (!events.length) return;
        pending.push(...events);
        /* LIVE MEANS A PRICE ARRIVED, not that the socket spoke. Heartbeats and
           refusals are frames too. The backoff resets on the same condition, so
           a socket that only ever heartbeats does not reconnect at full speed. */
        if (events.some((ev) => ev.kind === "tick")) { sawTick = true; delay = RETRY_MIN_MS; }
      };
      sock.onclose = () => {
        if (stopped) return;
        setStatus("reconnecting");
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, RETRY_MAX_MS);
      };
      // An error is always followed by a close, which is where the retry lives.
      sock.onerror = () => {};
    };
    connect();

    const flush = setInterval(() => {
      if (!pending.length) return;
      const batch = pending;
      pending = [];
      setState((s) => batch.reduce(applyEvent, s));
      if (sawTick) { sawTick = false; setStatus("live"); }
    }, FLUSH_MS);

    /* A SILENT SOCKET IS NOT A LIVE ONE. A laptop that slept, a proxy that
       dropped the stream: the socket stays OPEN and nothing arrives. */
    const watchdog = setInterval(() => {
      if (Date.now() - lastFrame > STALE_MS) ws?.close();
    }, STALE_MS / 3);

    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(flush);
      clearInterval(watchdog);
      aborts.abort();
      ws?.close();
    };
  }, [pairKey, seed]);

  return { state, status, connection, seed };
}

/** The coin is the pair's base, read from the key itself so nothing else is depended on. */
function pairsOf(pairKey: string): Array<{ coin: string; pair: string }> {
  return pairKey ? pairKey.split(",").map((pair) => ({ pair, coin: pair.split("/")[0]! })) : [];
}

/**
 * Seed one range for a list of pairs, at most `SEED_CONCURRENCY` at a time.
 *
 * A RETRY REJOINS THE QUEUE; IT DOES NOT START A WORKER. Starting one per retry
 * let more than the cap run at once — a burst, at exactly the moment the venue
 * was already throttling. A worker is started for a retry only when fewer than
 * the cap are running, which is the case once the others have drained.
 *
 * GIVING UP IS AN ANSWER, AND IT SAYS SO. After the last attempt the range is
 * recorded as answered and `gaveUp`, so a coin whose seed never landed stops
 * being waited for — otherwise one failing coin would hold the whole holding's
 * line back for ever — and is named as left out rather than drawn from the
 * minutes the socket has folded since the page opened.
 */
function runSeeds(
  pairs: string[], range: RangeKey, signal: AbortSignal,
  apply: (pair: string, answer: Exclude<Seed, { throttled: true }>) => void,
) {
  const queue = pairs.map((pair) => ({ pair, attempt: 1 }));
  let running = 0;

  const work = async (): Promise<void> => {
    running++;
    try {
      for (let job = queue.shift(); job && !signal.aborted; job = queue.shift()) {
        const current = job;
        const answer = await fetchSeed(current.pair, range, signal);
        if (signal.aborted) return;
        if (answer && !("throttled" in answer)) { apply(current.pair, answer); continue; }
        if (current.attempt >= SEED_ATTEMPTS) { apply(current.pair, { bars: [], gaveUp: true }); continue; }
        setTimeout(() => {
          if (signal.aborted) return;
          queue.push({ pair: current.pair, attempt: current.attempt + 1 });
          if (running < SEED_CONCURRENCY) void work();
        }, SEED_RETRY_MS);
      }
    } finally {
      running--;
    }
  };
  for (let i = 0; i < Math.min(SEED_CONCURRENCY, queue.length); i++) void work();
}

/**
 * One range's seed, or null when the request itself failed.
 *
 * NULL IS RETRIED LIKE A THROTTLE, because from here the two can be the same
 * thing: the feed's error responses carry no CORS header, so the browser
 * reports a rate limit as a failed fetch and the body that would have said so
 * is never readable. An abort is null too, and the caller checks for it.
 */
async function fetchSeed(pair: string, range: RangeKey, signal: AbortSignal) {
  try {
    const r = await fetch(seedUrl(pair, range, Date.now()), { signal });
    return barsFromRest(await r.json(), range);
  } catch {
    return null;
  }
}
