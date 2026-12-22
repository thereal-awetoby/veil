import { useEffect, useMemo, useRef, useState } from 'react';
import { Fact, type ActionProps } from './Actions';
import { EXPLORER_URL, RETIRED } from './config';
import type { Market } from './lib/chain';
import { loadEntry, loadTrail, type Entry, type Step } from './lib/history';
import { formatDay, formatRounded, toInputText } from './lib/units';
import { CopyButton, IconOut, TokenMark } from './ui';

/** A transaction sent from this page, until the history has it. */
export type Activity = {
  id: number;
  label: string;
  mode: ActionProps['mode'];
  status: 'signing' | 'pending' | 'confirmed' | 'failed';
  hash?: string;
};

const STATUS_TEXT: Record<Activity['status'], string> = {
  signing: 'Waiting for wallet',
  pending: 'Waiting for network',
  confirmed: 'Confirmed',
  failed: 'Failed',
};

/** Shown at first, and more with each press. */
const PAGE = 8;
/** Receipts asked for at once, so a public node does not turn us away. */
const AT_ONCE = 4;
/** Past this many transactions the totals are left out: they would need every receipt. */
const COUNTED = 150;
const RETRY_AFTER = 20_000;

/** True from the first time the element is on screen. The history costs a few dozen reads, so it waits for that. */
function useSeen() {
  const ref = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (seen || !node) return;
    if (!('IntersectionObserver' in window)) return setSeen(true);
    const watch = new IntersectionObserver((list) => {
      if (list.some((e) => e.isIntersecting)) setSeen(true);
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [seen]);
  return { ref, seen };
}

type Told = Entry | 'other' | 'failed';

/** Everything the acting address did in Veil, newest first, with what is still on its way on top. */
export function History(p: ActionProps & { every: ActionProps[]; activity: Activity[]; worth: bigint | null }) {
  const { holder, mode, every, activity, state } = p;
  const { ref, seen } = useSeen();
  const [trail, setTrail] = useState<Step[] | 'failed' | null>(null);
  const [told, setTold] = useState<Record<string, Told>>({});
  const [shown, setShown] = useState(PAGE);
  const [tries, setTries] = useState(0);

  // The market lists are rebuilt on every render; what matters is which markets they are.
  const names = every.map((m) => m.market.yt).join();
  const markets = useMemo<Market[]>(() => {
    const live = every.map((m) => m.market);
    return RETIRED && live.length > 0 ? [...live, { ...live[0], ...RETIRED }] : live;
  }, [names]);
  const rate = useRef(state.rate);
  rate.current = state.rate;

  // Look again whenever something this address holds has changed.
  const holdings = every.map(({ held }) => held && [held.strk, held.xstrk, held.pt, held.yt, held.lp, held.sy].join(':')).join();
  useEffect(() => {
    if (!seen || !holder || markets.length === 0) return;
    let live = true;
    let timer = 0;
    loadTrail(markets, holder).then(
      (steps) => {
        if (live) setTrail(steps);
      },
      () => {
        if (!live) return;
        // Keep what is on screen if looking again fails.
        setTrail((now) => (Array.isArray(now) ? now : 'failed'));
        timer = window.setTimeout(() => setTries((n) => n + 1), RETRY_AFTER);
      },
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [seen, holder, markets, holdings, tries]);

  // Read the receipts that are missing, a few at a time, newest first.
  const steps = Array.isArray(trail) ? trail : [];
  const wanted = steps.length <= COUNTED ? steps : steps.slice(0, shown);
  const missing = wanted.filter((s) => told[s.tx] === undefined).slice(0, AT_ONCE);
  const asking = missing.map((s) => s.tx).join();
  useEffect(() => {
    if (!holder || missing.length === 0) return;
    let live = true;
    void Promise.all(
      missing.map(async (s) => [s.tx, await loadEntry(s, markets, holder, rate.current).then((e) => e ?? 'other', () => 'failed' as const)] as const),
    ).then((read) => {
      if (live) setTold((all) => ({ ...all, ...Object.fromEntries(read) }));
    });
    return () => {
      live = false;
    };
  }, [asking, holder, markets]);

  // One that could not be read is asked for again later.
  const failed = wanted.some((s) => told[s.tx] === 'failed');
  useEffect(() => {
    if (!failed) return;
    const id = window.setTimeout(
      () => setTold((all) => Object.fromEntries(Object.entries(all).filter(([, t]) => t !== 'failed'))),
      RETRY_AFTER,
    );
    return () => window.clearTimeout(id);
  }, [failed]);

  const entries = steps.flatMap((s) => {
    const e = told[s.tx];
    return e === undefined || e === 'other' || e === 'failed' ? [] : [e];
  });
  const complete = steps.length <= COUNTED && steps.every((s) => told[s.tx] !== undefined && told[s.tx] !== 'failed');
  const visible = steps.slice(0, shown).filter((s) => told[s.tx] !== 'other');
  // Sent from this page and not in the history yet.
  const pending = activity.filter((a) => a.mode === mode && !(a.hash && steps.some((s) => BigInt(s.tx) === BigInt(a.hash ?? '0'))));

  if (!holder) return null;
  return (
    <section className="list history" aria-label="History" ref={ref}>
      <div className="list-head">
        <h2 className="list-title">History</h2>
        {complete && entries.length > 0 && <CopyButton text={asCsv(entries)} label="Copy as CSV" done="Copied" />}
      </div>
      {complete && entries.length > 1 && <Totals entries={entries} worth={p.worth} />}
      {pending.map((a) => (
        <div key={a.id} className="activity-row">
          <span className={`dot ${a.status}`} aria-hidden="true" />
          <div className="token-name">
            <span>{a.label}</span>
            <span className="faint">{STATUS_TEXT[a.status]}</span>
          </div>
          {a.hash && <TxLink tx={a.hash} />}
        </div>
      ))}
      {visible.map((s) => {
        const e = told[s.tx];
        if (typeof e !== 'object') {
          return (
            <div key={s.tx} className="activity-row">
              <span className="dot" aria-hidden="true" />
              <div className="token-name">
                <span className="faint">{e === 'failed' ? 'Could not be read' : 'Reading…'}</span>
              </div>
              <TxLink tx={s.tx} />
            </div>
          );
        }
        return (
          <div key={s.tx} className="activity-row">
            <TokenMark kind={e.mark} />
            <div className="token-name">
              <span>{e.title}</span>
              <span className="faint">{e.detail}</span>
            </div>
            <div className="token-side">
              {e.money !== 0n && (
                <span className="num">
                  {e.money > 0n ? '+' : '−'}
                  {formatRounded(e.money > 0n ? e.money : -e.money, 2)} <span className="unit">STRK</span>
                </span>
              )}
              <TxLink tx={s.tx} label={formatDay(e.time)} />
            </div>
          </div>
        );
      })}
      {steps.length > shown && (
        <button type="button" className="text-button more" onClick={() => setShown((n) => n + PAGE * 2)}>
          Show older
        </button>
      )}
      {steps.length === 0 && (
        <p className="fine flush">
          {trail === null
            ? 'Reading the history…'
            : trail === 'failed'
              ? 'The history is not available from this network node right now.'
              : pending.length === 0 && 'Nothing yet. What you do in Veil shows here, on any device.'}
        </p>
      )}
    </section>
  );
}

const TxLink = ({ tx, label = 'Voyager' }: { tx: string; label?: string }) => (
  <a className="icon-link" href={`${EXPLORER_URL}/tx/${tx}`} target="_blank" rel="noreferrer" aria-label={`${label}, see it on Voyager`}>
    {label} <IconOut size={16} />
  </a>
);

/** What went in, what came out and what is still there. */
function Totals({ entries, worth }: { entries: Entry[]; worth: bigint | null }) {
  const into = entries.reduce((sum, e) => (e.money < 0n ? sum - e.money : sum), 0n);
  const out = entries.reduce((sum, e) => (e.money > 0n ? sum + e.money : sum), 0n);
  const result = worth === null || entries.some((e) => e.outside) ? null : out + worth - into;
  return (
    <>
      <dl className="facts split">
        <Fact term="Put in">{formatRounded(into, 2)}</Fact>
        <Fact term="Taken out">{formatRounded(out, 2)}</Fact>
        {worth !== null && <Fact term="Still in Veil">{formatRounded(worth, 2)}</Fact>}
        {result !== null && (
          <Fact term="Result so far">
            <span className={result < 0n ? 'loss' : undefined}>
              {result < 0n ? '−' : '+'}
              {formatRounded(result < 0n ? -result : result, 2)}
            </span>
          </Fact>
        )}
      </dl>
      <p className="fine flush">In STRK, before network fees. xSTRK counts at its rate on the day.</p>
    </>
  );
}

/** One line for each transaction, for a spreadsheet. */
function asCsv(entries: Entry[]): string {
  const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  const signed = (v: bigint) => (v < 0n ? `-${toInputText(-v)}` : toInputText(v));
  const lines = entries.map((e) =>
    [new Date(e.time * 1000).toISOString(), e.title, e.detail, signed(e.money), e.tx].map(cell).join(','),
  );
  return ['Time (UTC),What,Detail,STRK in or out,Transaction', ...lines].join('\n');
}
