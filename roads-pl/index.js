import alphabet from './letters.json' with { type: 'json' };
import signs from './signs.json' with { type: 'json' };
import markings from './markings.json' with { type: 'json' };
import glyphs from './glyphs.json' with { type: 'json' };
import compact from './compact.json' with { type: 'json' };

/** An independent copy used by the host. A change of viewing distance never changes a traffic instruction. */
export function manifest(detail = 'full') {
  if (detail !== 'full' && detail !== 'compact') throw new RangeError('Unknown road marking detail');
  const { patterns, ...rules } = markings;
  const outlines = detail === 'compact' ? { ...glyphs, ...compact } : glyphs;
  return structuredClone({
    ...rules, signs: { ...signs, alphabet, segments: signs.resolution[detail] },
    patterns: { ...patterns, glyphs: outlines },
  });
}
