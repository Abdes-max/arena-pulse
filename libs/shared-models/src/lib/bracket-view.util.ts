import { Match } from './models';
import {
  RoundLabelLang,
  placementMatchLabel,
  roundLabel,
  roundLabelPlural,
} from './round-label.util';

export interface BracketRound {
  round: number;
  label: string;
  // Singular form ("Quart de finale", not "Quarts de finale") -- used as the
  // base for each match's own per-card header (e.g. "Quart de finale 1"),
  // unlike `label` which names the round as a whole (a bracket column/tab
  // title, or the round-pager's current-round heading).
  singularLabel: string;
  matches: Match[];
}

/** One round of a placement sub-bracket ("Demi-finale places 5-8", "Pour la 5e place"). */
export interface PlacementSection {
  base: number;
  round: number;
  label: string;
  matches: Match[];
}

export interface BracketView {
  rounds: BracketRound[];
  thirdPlaceMatch: Match | null;
  // Bracket deciding every place: its placement matches other than the
  // 3rd-place one, best places first.
  placementSections: PlacementSection[];
}

/** Groups a knockout bracket's matches by round, each with its round label (French by default -- see round-label.util.ts's `lang` parameter). */
export function buildBracketView(
  matches: Match[],
  totalRounds: number,
  lang: RoundLabelLang = 'fr',
): BracketView {
  const thirdPlaceMatch = matches.find((match) => match.isThirdPlaceMatch) ?? null;
  const byRound = new Map<number, Match[]>();
  const placement = new Map<string, PlacementSection>();
  const bracketSize = 2 ** totalRounds;
  for (const match of matches) {
    if (match.isThirdPlaceMatch) {
      continue;
    }
    const base = match.placementBase ?? 1;
    if (base > 1) {
      const key = `${base}:${match.round}`;
      const section = placement.get(key) ?? {
        base,
        round: match.round,
        label: placementMatchLabel(bracketSize, match, lang),
        matches: [],
      };
      section.matches.push(match);
      placement.set(key, section);
      continue;
    }
    const list = byRound.get(match.round) ?? [];
    list.push(match);
    byRound.set(match.round, list);
  }
  const rounds = [...byRound.entries()]
    .sort(([a], [b]) => a - b)
    .map(([round, roundMatches]) => ({
      round,
      label: roundLabelPlural(totalRounds - round, lang),
      singularLabel: roundLabel(totalRounds - round, lang),
      matches: roundMatches.sort((a, b) => (a.bracketSlot ?? 0) - (b.bracketSlot ?? 0)),
    }));
  const placementSections = [...placement.values()]
    .sort((a, b) => a.base - b.base || a.round - b.round)
    .map((section) => ({
      ...section,
      matches: section.matches.sort((a, b) => (a.bracketSlot ?? 0) - (b.bracketSlot ?? 0)),
    }));
  return { rounds, thirdPlaceMatch, placementSections };
}
