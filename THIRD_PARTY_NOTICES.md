# Third-party notices

## Daily Readers

The Daily Readers passages (`src/lib/data/teachings.json`) are quoted word for word from the editions below. Each passage records its edition, URL and rights basis in its `quoteSource`. `scripts/teachings/verify-quotes.ts` checks every passage against a sha256-pinned copy of its edition (`scripts/teachings/sources/manifest.json`).

| Edition | Rights basis | Passages |
|---|---|---|
| World English Bible (eBible.org `engwebp`, updated 2026-10-30) | Public domain, dedicated by its translators (https://ebible.org/engwebp/copyright.htm). "World English Bible" is a trademark of eBible.org and is used here for unchanged text. | 28 |
| King James Version (1769 Oxford standard text, eBible.org `kjv`) | Public domain in the US | 13 |

Items marked `flagged` show no passage; see each item's `verification.note`.
