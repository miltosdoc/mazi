/**
 * The AgoraX logo, drawn inline so it takes the theme's colours: the
 * network mark, the ΑΓΟΡΑ letters and, where there is room to read it, the
 * line underneath («Πλατφόρμα Ψηφιακής Δημοκρατίας»). The designer drew it
 * in two inks; here the mark and most letters take the theme's accent and
 * the rest its ink, so it belongs to every theme (navy and blue, lime on
 * Spray, gold on Parliament) and follows a data-accent wrapper too.
 *
 * tone: 'paper' sits on the page's own background;
 *       'ink' sits on a bg-ink surface such as the footer, in its text colour;
 *       'current' takes the CSS color around it (one ink).
 */
import { cn } from '@/lib/utils';
import { MARK } from './logo-paths';

type Tone = 'paper' | 'ink' | 'current';

// [accent part, ink part, opacity of the ink part]
const INKS: Record<Tone, [string, string, number]> = {
  paper: ['var(--kyanos)', 'var(--ink)', 1],
  ink: ['var(--paper)', 'var(--paper)', 0.72],
  current: ['currentColor', 'currentColor', 1],
};

interface Props {
  tone?: Tone;
  className?: string;
  /** The accessible name; leave empty where a link or text around says it. */
  title?: string;
}

function a11y(title?: string) {
  return title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true as const };
}

/**
 * The mark and the name. Mazi keeps AgoraX's network mark and sets its own
 * name in the theme's display face until it has drawn letters of its own;
 * AgoraX's letter and tagline paths stay in logo-paths.ts, unused here.
 * `tagline` is accepted so callers need not change, and draws nothing.
 */
export function AgoraLogo({ tone = 'paper', className, title }: Props & { tagline?: boolean }) {
  const [a, b, soft] = INKS[tone];
  return (
    <svg viewBox="0 0 1000 229.76" width="1000" height="229.76" className={cn('block', className)} focusable="false" {...a11y(title)}>
      <path d={MARK} style={{ fill: a }} />
      <text
        x="262"
        y="176"
        textLength="600"
        lengthAdjust="spacingAndGlyphs"
        style={{ fill: b, fillOpacity: soft, fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 168, letterSpacing: 8 }}
      >
        MAZI
      </text>
    </svg>
  );
}

/** The network mark alone, for square places. */
export function AgoraMark({ tone = 'paper', className, title }: Props) {
  return (
    <svg viewBox="0 0 204.8 229.76" width="204.8" height="229.76" className={cn('block', className)} focusable="false" {...a11y(title)}>
      <path d={MARK} style={{ fill: INKS[tone][0] }} />
    </svg>
  );
}
