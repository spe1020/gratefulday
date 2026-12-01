/**
 * Editions approved for Daily Readers, by the `quoteSource.translator`
 * string the data uses. Seth approved these on 2026-11-27 (decision
 * 58d27316, remediation plan §0 r2 item 6), each on condition that the
 * specific edition is verified before publication.
 *
 * A leftover flag can only be cleared for an item from one of these
 * (Chief P268 condition 2). Add an edition here only with Seth's approval,
 * citing the decision.
 */
export const APPROVED_TRANSLATORS: ReadonlySet<string> = new Set([
  'World English Bible', // WEB, eBible.org
  'King James Version', // KJV, 1769 Oxford text
  'Jewish Publication Society (1917)', // JPS 1917
  'Marmaduke Pickthall', // The Meaning of the Glorious Koran, 1930
  'Bhikkhu Sujato', // SuttaCentral, CC0
  'James Legge', // SBE 39-40, 1891
  'Herbert A. Giles', // Chuang Tzu, 1889
  // Approved Stoic translations
  'George Long',
  'Elizabeth Carter',
  'Thomas Wentworth Higginson',
  'Richard M. Gummere',
  'John W. Basore', // Moral Essays vol. I (1928) only; the schema rejects vol. II's 1932
  'Walter Miller',
]);

/**
 * Editions that are public domain by their translators' dedication, not by
 * age, so public-domain-us is allowed with a year after 1930. The World
 * English Bible: "dedicating it to the Public Domain"
 * (https://ebible.org/engwebp/copyright.htm). The name is eBible.org's
 * trademark; it may be used for unchanged text, which verify-quotes enforces.
 */
export const PD_BY_DEDICATION: ReadonlySet<string> = new Set(['World English Bible']);
