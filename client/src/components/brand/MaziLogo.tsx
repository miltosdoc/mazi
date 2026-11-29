/**
 * The Mazi logo, drawn inline so it takes the theme's colours: AgoraX's
 * network mark and the letters MAZI, drawn on the same grid and stroke as
 * AgoraX's own letters. The M takes the theme's ink and the mark and the
 * other letters its accent, so the logo belongs to every theme and follows a
 * data-accent wrapper too. There is no line underneath; `tagline` is still
 * accepted so callers need not change.
 *
 * tone: 'paper' sits on the page's own background;
 *       'ink' sits on a bg-ink surface such as the footer, in its text colour;
 *       'current' takes the CSS color around it (one ink).
 */
import { cn } from '@/lib/utils';
import { LETTERS_A, LETTERS_B, MARK } from './logo-paths';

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

/** The mark and the letters. */
export function MaziLogo({ tone = 'paper', className, title }: Props & { tagline?: boolean }) {
  const [a, b, soft] = INKS[tone];
  return (
    <svg viewBox="0 0 831.16 229.76" width="831.16" height="229.76" className={cn('block', className)} focusable="false" {...a11y(title)}>
      <path d={MARK + LETTERS_A} style={{ fill: a }} />
      <path d={LETTERS_B} style={{ fill: b, fillOpacity: soft }} />
    </svg>
  );
}

/** The network mark alone, for square places. */
export function MaziMark({ tone = 'paper', className, title }: Props) {
  return (
    <svg viewBox="0 0 204.8 229.76" width="204.8" height="229.76" className={cn('block', className)} focusable="false" {...a11y(title)}>
      <path d={MARK} style={{ fill: INKS[tone][0] }} />
    </svg>
  );
}
