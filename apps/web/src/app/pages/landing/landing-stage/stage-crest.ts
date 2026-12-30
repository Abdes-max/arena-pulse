import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Sample clubs of the landing illustration -- invented crests, no real club. */
export type StageClub = 'aigles' | 'olympe' | 'riviere' | 'colline';

/**
 * A fictional club crest drawn in SVG (shield or roundel, club colours and an
 * emblem), so the match-day illustration looks like a real tournament.
 */
@Component({
  selector: 'app-stage-crest',
  template: `
    <svg viewBox="0 0 64 72" aria-hidden="true">
      <defs>
        <linearGradient [attr.id]="'gloss-' + club()" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fff" stop-opacity="0.35" />
          <stop offset="0.55" stop-color="#fff" stop-opacity="0" />
        </linearGradient>
      </defs>
      @switch (club()) {
        @case ('aigles') {
          <path d="M32 2 60 10v24c0 18-13 30-28 36C17 64 4 52 4 34V10Z" fill="#f5b942" />
          <path
            d="M32 7 55 13.5V34c0 15-10.5 25.5-23 31C19.5 59.5 9 49 9 34V13.5Z"
            fill="#1e3a8a"
          />
          <path
            d="M29 30 9 17l3 7-5-1 5 6-5 1 6 4-3 2 8 2 11 2ZM35 30l20-13-3 7 5-1-5 6 5 1-6 4 3 2-8 2-11 2Z"
            fill="#f5b942"
          />
          <path d="M28 30h8l-1 14 3 6h-12l3-6Z" fill="#f5b942" />
          <path
            d="M27 50l-3 5m8-5v6m5-6 3 5"
            stroke="#f5b942"
            stroke-width="2"
            stroke-linecap="round"
          />
          <circle cx="32" cy="24" r="5" fill="#f5b942" />
          <path d="M36.5 23.5 41 25l-4.5 1.5Z" fill="#fb923c" />
          <circle cx="33.6" cy="23" r="1.1" fill="#1e3a8a" />
          <text x="32" y="64" text-anchor="middle" font-size="6.5" font-weight="800" fill="#f5b942">
            AFC
          </text>
        }
        @case ('olympe') {
          <path d="M32 2 60 10v24c0 18-13 30-28 36C17 64 4 52 4 34V10Z" fill="#fff" />
          <path d="M32 6 56 13v21c0 16-11 26.5-24 32C19 60.5 8 50 8 34V13Z" fill="#dc2626" />
          <path d="M18 9.5h7v53l-7-6Zm21 0h7v47l-7 6Z" fill="#fff" opacity="0.92" />
          <rect x="27" y="24" width="10" height="26" rx="1" fill="#fff" />
          <rect x="24" y="20" width="16" height="4" rx="1" fill="#fff" />
          <rect x="24" y="50" width="16" height="4" rx="1" fill="#fff" />
          <path
            d="M32 9l1.6 3.4 3.6.4-2.7 2.4.8 3.6L32 17l-3.3 1.8.8-3.6-2.7-2.4 3.6-.4Z"
            fill="#facc15"
          />
        }
        @case ('riviere') {
          <circle cx="32" cy="36" r="30" fill="#15803d" />
          <circle cx="32" cy="36" r="25" fill="none" stroke="#fff" stroke-width="2" />
          <path
            d="M14 33q4.5-5 9 0t9 0 9 0 9 0M14 41q4.5-5 9 0t9 0 9 0 9 0M17 49q4-4.5 8 0t7.5 0 7.5 0 8 0"
            fill="none"
            stroke="#bbf7d0"
            stroke-width="2.6"
            stroke-linecap="round"
          />
          <text x="32" y="25" text-anchor="middle" font-size="8" font-weight="800" fill="#fff">
            FCR
          </text>
        }
        @case ('colline') {
          <path d="M32 2 60 10v24c0 18-13 30-28 36C17 64 4 52 4 34V10Z" fill="#0f172a" />
          <path d="M8 13 32 6l24 7v21c0 3-.4 6-1.2 8.6H9.2C8.4 40 8 37 8 34Z" fill="#ea580c" />
          <circle cx="44" cy="22" r="5" fill="#fde68a" />
          <path d="M8 46l14-20 9 12 9-15 16 23c-3 9-11 17-24 22C20 64 12 56 8 46Z" fill="#fff" />
          <path d="M18 54h28" stroke="#0f172a" stroke-width="2" />
          <text x="32" y="64" text-anchor="middle" font-size="6.5" font-weight="800" fill="#0f172a">
            USC
          </text>
        }
      }
      <path
        d="M32 2 60 10v24c0 18-13 30-28 36C17 64 4 52 4 34V10Z"
        [attr.fill]="'url(#gloss-' + club() + ')'"
      />
    </svg>
  `,
  styles: `
    :host {
      display: inline-block;
      width: 1em;
      height: 1.125em;
      filter: drop-shadow(0 4px 8px rgb(0 0 0 / 35%));
    }
    svg {
      display: block;
      width: 100%;
      height: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StageCrest {
  readonly club = input.required<StageClub>();
}
