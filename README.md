# love-of-truth-site

## Welcome-email offer

The homepage shows a one-time Kit subscription popup using the existing Kit form
(`960035c32a`). It is remembered in the visitor's browser after dismissal.

To complete the 15% welcome offer, create a 15%-off Stripe promotion code and
limit it to first-time customers, then create a Kit automation that sends that
code after a subscriber confirms their email. Stripe Checkout is configured to
display its promotion-code field automatically.

## Christmas offer

Customers enter `CHAYAHCHRISTMAS25` in the cart’s promo-code field before opening Stripe Checkout.
It takes 25% off the original prices of *Sailing to Chayah: A Desperate Journey*
in any format sold through this cart. Customers who also received the newsletter
welcome code can enter both in the same field, separated by a space. Both discounts use original
merchandise prices, so the book gets 40% off before tax.

The welcome code must be an active, storewide 15% Stripe promotion code for
first-time buyers, as in the existing welcome-email setup. Stripe still applies
that promotion and enforces its redemption restrictions. The Stripe key used by
the checkout function must be able to read promotion codes and coupons.

For checkout discount changes, calculate percentages from the original prices
in cents and round the payable merchandise total to the nearest cent. Send
Stripe only integer cent amounts per unit. Run `npm test` to check single-code
and stacked discounts, including carts with multiple copies and mixed books.

## Sermon archive and CMS

`sermons.html` contains the local sermon archive. The catalog currently lives in
`content/sermons.json`; audio continues to stream from the original New Covenant
OPC media URLs, so the repository does not contain hundreds of large MP3 files.

The free CMS is [Pages CMS](https://pagescms.org/), a GitHub-based editor configured
by `.pages.yml` in the repository root. To edit the archive:

1. Sign in at [app.pagescms.org](https://app.pagescms.org/) with the GitHub account
   that can edit this repository.
2. Give the Pages CMS GitHub App access to `mfgrasso2011-byte/love-of-truth-site`.
3. Open **Sermon archive**, edit or add an entry, and save. Pages CMS commits the
   updated JSON to GitHub and the normal Netlify deployment publishes it.

To refresh the catalog from a new set of downloaded WordPress speaker-feed pages,
run either migration script:

```sh
node scripts/migrate-sermons.js /path/to/feed-pages content/sermons.json
```

macOS also includes a Ruby-compatible version:

```sh
ruby scripts/migrate-sermons.rb /path/to/feed-pages content/sermons.json
```

After refreshing the feed data, collect the YouTube embeds from the individual
sermon pages (the second argument controls concurrent requests):

```sh
ruby scripts/migrate-sermon-videos.rb content/sermons.json 8
```

## YouTube teaching page

`teaching.html` loads the latest public non-Short uploads through a cached,
server-side YouTube Data API endpoint. The API key stays in the server environment
and is never sent to visitors' browsers.

The channel defaults to Love of Truth (`UC4DTiOj4ncwTFGFWB8Rybvw`). The live feed
uses the YouTube Data API, so set `YOUTUBE_API_KEY` in Netlify (and locally for
local development). To point the page at another channel without changing code,
set `YOUTUBE_CHANNEL_ID` locally or in Netlify.

### Preview without an API key

From the project directory, start any static file server and open the preview URL:

```sh
python3 -m http.server 8000
```

```text
http://localhost:8000/teaching.html?preview=1
```

Preview mode renders representative local data and the complete responsive page.
The sample cards open the existing Sailing to Chayah YouTube video, so playback
still requires an internet connection. The live public feed is available through
the Netlify function after deployment.


## Upcoming sermons

The Sermons page shows only the next scheduled service date above the Bible-book archive, including both AM and PM when present. Later dates remain stored in the archive data but hidden from both Upcoming and the library. After the last sermon for the displayed date finishes its 90-minute window, the next queued date appears automatically. The publisher includes the approved YouTube `scheduledStartTime` in each archive entry. A sermon moves into its book listing 90 minutes after that start, with Pacific time shown to visitors. The page checks the transition while open and when returning from sleep; no new deployment is needed after the service. This is a scheduled transition, not detection of the actual preaching or livestream completion. If a service moves, review and publish the corrected schedule through the publisher. Existing historical date-only entries stay in the archive.

Run `npm test` to check service boundaries, same-day AM/PM services, daylight saving and legacy entries.
