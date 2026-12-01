# Third-party notices

## Daily Readers

The Daily Readers passages (`src/lib/data/teachings.json`) are quoted word for word from the editions below. Each passage records its edition, URL and rights basis in its `quoteSource`. `scripts/teachings/verify-quotes.ts` checks every passage against a sha256-pinned copy of its edition (`scripts/teachings/sources/manifest.json`).

| Edition | Rights basis | Passages |
|---|---|---|
| World English Bible (eBible.org `engwebp`, updated 2026-10-30) | Public domain, dedicated by its translators (https://ebible.org/engwebp/copyright.htm). "World English Bible" is a trademark of eBible.org and is used here for unchanged text. | 28 |
| King James Version (1769 Oxford standard text, eBible.org `kjv`) | Public domain in the US | 13 |
| Jewish Publication Society (1917), *The Holy Scriptures According to the Masoretic Text: A New Translation*, via Sefaria | Public domain in the US (published 1917; Sefaria lists it as Public Domain) | 30 |
| Bhikkhu Sujato, translations on SuttaCentral (2018–2021) | CC0 1.0, dedicated to the public domain (https://suttacentral.net/licensing) | 30 |
| James Legge, *The Tao Teh King* (Sacred Books of the East vol. 39, 1891), Project Gutenberg #216 | Public domain in the US (published 1891) | 15 |
| Herbert A. Giles, *Chuang Tzu: Mystic, Moralist, and Social Reformer* (1889), Project Gutenberg #59709 | Public domain in the US (published 1889) | 15 |
| Marmaduke Pickthall, *The Meaning of the Glorious Koran* (1930; Knopf and George Allen & Unwin printings, archive.org scans) | Public domain in the US (published 1930; US term ended 2025-12-31) | 30 |
| George Long, *The Thoughts of the Emperor Marcus Aurelius Antoninus* (1862) and *A Selection from the Discourses of Epictetus with the Encheiridion* (1877), Project Gutenberg #15877 and #10661 | Public domain in the US (published 1862 and 1877) | 30 |

Items marked `flagged` show no passage; see each item's `verification.note`.
