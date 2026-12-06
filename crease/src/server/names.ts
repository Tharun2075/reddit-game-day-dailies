import {
  englishDataset,
  englishRecommendedTransformers,
  RegExpMatcher,
} from 'obscenity'

const matcher = new RegExpMatcher({
  ...englishDataset.build(),
  ...englishRecommendedTransformers,
})

/**
 * Maker puzzle name for a post title: one line, no markup, 28 chars. Returns
 * null when it fails the word filter or carries a link or mention.
 */
export function cleanMakerName(raw: unknown): string | null {
  const name =
    String(raw ?? '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/[<>()[\]]/g, '')
      .trim()
      .slice(0, 28) || 'Untitled fold'
  if (/https?:|www\.|\.(com|net|org|io)\b|\br\/|\bu\//i.test(name)) return null
  if (matcher.hasMatch(name)) return null
  return name
}
