import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { APP_NAME } from './config';
import strk from './tokens/strk.webp';
import xstrk from './tokens/xstrk.webp';

type IconProps = { size?: number };

function Svg({ size = 20, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** Veil's star. Four equal sweeps around a four-pointed star, on the disc styled as `.logo`. */
export const Logo = () => (
  <svg className="logo" viewBox="-24 -24 48 48" role="img" aria-label={APP_NAME}>
    <path
      fillRule="evenodd"
      d="M-0.17 -14.41L6.08 -14.41A14.49 14.49 0 0 0 14.41 -0.17L14.41 6.08A14.49 14.49 0 0 0 0.17 14.41L-6.08 14.41A14.49 14.49 0 0 0 -14.41 0.17L-14.41 -6.08A14.49 14.49 0 0 0 -0.17 -14.41Z M0 -12.42A14.49 14.49 0 0 0 12.42 0A14.49 14.49 0 0 0 0 12.42A14.49 14.49 0 0 0 -12.42 0A14.49 14.49 0 0 0 0 -12.42Z"
    />
  </svg>
);

export const IconLock = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
    <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
  </Svg>
);

export const IconStack = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4 3.5 8.5 12 13l8.5-4.5L12 4Z" />
    <path d="m3.5 12.5 8.5 4.5 8.5-4.5" />
    <path d="m3.5 16.5 8.5 4.5 8.5-4.5" />
  </Svg>
);

export const IconChart = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 19h16" />
    <path d="m5 15 4.5-5 3.5 3 6-7" />
  </Svg>
);

export const IconCheck = (p: IconProps) => (
  <Svg {...p}>
    <path d="m5.5 12.5 4.3 4.3 8.7-9.3" />
  </Svg>
);

/** The eye, closed. */
export const IconEyeOff = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 9.5c1.9 3 4.9 5 9 5s7.1-2 9-5" />
    <path d="m5.6 13-1.8 2.3M9.7 14.4 9 17.2M14.3 14.4l.7 2.8M18.4 13l1.8 2.3" />
  </Svg>
);

export const IconEye = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="2.8" />
  </Svg>
);

/** Fine diagonal threads: the veil drawn over an identity. */
export const IconVeil = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="m7 17.5 9.5-9.5M5.2 13.8l8.6-8.6M10.2 18.8l8.6-8.6" />
  </Svg>
);

export const IconChevron = (p: IconProps) => (
  <Svg {...p}>
    <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />
  </Svg>
);

export const IconArrowDown = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M6.5 13.5 12 19l5.5-5.5" />
  </Svg>
);

export const IconClose = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
  </Svg>
);

export const IconCopy = (p: IconProps) => (
  <Svg {...p}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
    <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
  </Svg>
);

export const IconOut = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V14" />
    <path d="M13.5 4.5h6v6M19.5 4.5 11 13" />
  </Svg>
);

export type TokenKind = 'strk' | 'xstrk' | 'sy' | 'pt' | 'yt' | 'lp';

/** The letter on each of Veil's own tokens. */
const LETTER: Partial<Record<TokenKind, string>> = { sy: 'S', pt: 'P', yt: 'Y', lp: 'L' };

/**
 * Token marks: STRK and xSTRK have their own logos. Veil's tokens are made from xSTRK, so each has
 * that logo with a letter on it. PT's letter is on a solid disc and YT's in a ring: the fixed part
 * and the part that moves.
 */
export function TokenMark({ kind, size = 32 }: { kind: TokenKind; size?: number }) {
  return (
    <span className="mark" style={{ width: size, height: size, fontSize: size * 0.32 }} aria-hidden="true">
      <img src={kind === 'strk' ? strk : xstrk} alt="" />
      {LETTER[kind] && <span className={`mark-letter mark-${kind}`}>{LETTER[kind]}</span>}
    </span>
  );
}

/** PT and YT together, which is what one xSTRK splits into. */
export function PairMark({ size = 32 }: { size?: number }) {
  return (
    <span className="mark mark-pair" style={{ width: size, height: size, fontSize: size * 0.32 }} aria-hidden="true">
      <img src={xstrk} alt="" />
      <span className="mark-letter mark-pt">P</span>
      <span className="mark-letter mark-yt">Y</span>
    </span>
  );
}

/**
 * A modal panel: a bottom sheet on phones, a centred dialog on wider screens. It is drawn at the
 * top of the app, because a frosted pane around it would hold a fixed overlay inside the pane.
 */
export function Sheet(props: { title: string; onClose: () => void; children: ReactNode }) {
  const scrim = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const { onClose } = props;
  // Read through a ref, so the effect runs once: a refresh behind the sheet must not move the
  // focus out of the field being typed in, which closes the keyboard on a phone.
  const close = useRef(onClose);
  close.current = onClose;
  // A press that starts in the sheet, such as selecting text, must not close it by ending outside.
  const pressedOutside = useRef(false);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // Nothing behind the sheet can be reached until it closes. Messages stay in reach above it.
    const behind = [...(scrim.current?.parentElement?.children ?? [])].filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el !== scrim.current && !el.inert && !el.classList.contains('toast'),
    );
    for (const el of behind) el.inert = true;
    sheet.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !scrim.current?.inert) close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      for (const el of behind) el.inert = false;
      previous?.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      className="scrim"
      ref={scrim}
      onPointerDown={(e) => {
        pressedOutside.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressedOutside.current) onClose();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1} ref={sheet}>
        <div className="sheet-head">
          <h2>{props.title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </div>
        {props.children}
      </div>
    </div>,
    document.querySelector('.app') ?? document.body,
  );
}

/** How the page moves when it scrolls for you: at once for people who asked for less motion. */
export const glide = (): ScrollBehavior =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

/** Copies `text`. Wallet browsers can refuse the clipboard, so the older way is tried as well. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const before = document.activeElement as HTMLElement | null;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;opacity:0';
    (document.querySelector('.sheet') ?? document.body).append(field);
    field.select();
    const ok = document.execCommand('copy');
    field.remove();
    before?.focus();
    return ok;
  }
}

export function CopyButton({ text, label, done, plain }: { text: string; label: string; done: string; plain?: boolean }) {
  const [state, setState] = useState<'copied' | 'refused' | null>(null);
  useEffect(() => {
    if (state === null) return;
    const id = window.setTimeout(() => setState(null), 2500);
    return () => window.clearTimeout(id);
  }, [state]);
  return (
    <button
      type="button"
      className={plain ? 'text-button' : 'pill'}
      onClick={() => void copyText(text).then((ok) => setState(ok ? 'copied' : 'refused'))}
    >
      {!plain && <IconCopy size={16} />} <span aria-live="polite">{state === 'copied' ? done : state === 'refused' ? 'Copying is blocked' : label}</span>
    </button>
  );
}

/** Keeps a message and a way back on screen if the app itself fails, instead of a blank page. */
export class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app">
        <div className="empty stopped">
          <p>Something on this page stopped working. Reload to carry on. Transactions you already sent are not affected.</p>
          <button type="button" className="primary compact" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
