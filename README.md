# YouTube Side Layout

A Firefox extension that rearranges the YouTube watch page into a
Shorts-style hybrid layout:

- **Video** stays in the main (left) column, with nothing under it except
  the recommended-videos grid.
- **Description panel** (top of the right sidebar), imitating the YouTube
  Shorts description panel: video title first, then the channel row
  (name + subscriber count + subscribe button), the action row
  (like/dislike/share/…) and the views / date / hashtags bar — all kept
  visible at all times — and the description text last, separated by a
  rule. The description stays collapsed until you press YouTube's
  "...more"; when expanded it scrolls inside its own box, so the
  channel/actions never move. No "How this was made" section.
- **Comments panel** (below the description): scrolls on its own inside
  a fixed-height sidebar. The "N Comments / Sort by" header and the
  add-a-comment box sit flat on the panel background — no extra grey
  box around them.
- **Watch next / recommended videos**: moved under the player in the
  left column as a responsive thumbnail grid — the whole card (thumbnail
  and title) is one link, so clicking either opens the video. Titles
  underneath, no channel/views clutter, no "All / Related / For you"
  filter chips, and YouTube keeps loading more videos as you scroll the
  page down. Roughly 4 columns on a 1440p monitor.
- **Subscribed state**: when the channel is already subscribed, the
  "Subscribed" button is hidden and only the notification bell is shown.

## Install (temporary, for testing)

1. Open Firefox and go to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on...**
3. Select `manifest.json` in this folder.
4. Open any YouTube video — the layout rearranges automatically.

> Note: temporary add-ons are removed when Firefox restarts. To reinstall,
> repeat the steps above.

## How it works

YouTube is a single-page app that re-renders constantly, so a pure CSS change
isn't enough — `content.js` physically moves the DOM elements. Every lookup
in `content.js` is scoped to the visible `ytd-watch-flexy` (`getWatchRoot()`):
when you arrive from the homepage, YouTube keeps the home/browse page hidden
in the DOM and it has its own `#primary` / `#secondary` elements — a
document-wide `querySelector("#secondary")` matched that hidden page and
moved the panel/comments/recommendations into an invisible tree, leaving the
watch page with just the player.

- A Shorts-style description panel (`#yt-side-desc-panel`) is built at the
  top of the right sidebar (`#secondary`): title (`h1`), channel row
  (`#owner`), action row (`#actions`), views/date/hashtags bar
  (`ytd-watch-info-text`, with the older `#metadata` as fallback) and
  finally the description block
  (`#description-inline-expander`) — all moved out from under the video.
  Once everything is moved, the now-empty `ytd-watch-metadata` wrapper is
  hidden so it can't leave a black gap between the player and the grid
  after a reload. Stale copies from a previous video are cleaned out
  automatically.
- The comments section (`ytd-comments`) is appended into the sidebar below
  the panel, with a small "nudge" (resize + scroll event) so YouTube's lazy
  loader fetches the comments immediately. The sidebar is a fixed-height
  flex column (content.css), so the comments scroll independently. The
  comments panel keeps a minimum height so it can never be squeezed away.
- On playlist / Mix watch pages, YouTube puts the playlist panel inside
  `#secondary-inner` between the description panel and the comments. It is
  capped at 25% of the viewport height (its own item list keeps scrolling)
  so the comments panel stays usable below it.
- The related-videos renderer (`ytd-watch-next-secondary-results-renderer`)
  is moved into the left column under the player. The item list is found
  structurally (the deepest element whose direct children each hold a video
  link), so the grid keeps working when YouTube renames or reshapes its
  markup. The "All / Related / For you" chip bar is hidden.
- Recommendation items are YouTube's own `<yt-lockup-view-model>` cards
  (the same component the homepage uses), kept natively so the thumbnail
  duration badge, "New" badges, channel avatar + name, verified badge,
  views + age, ⋮ menu, hover feedback box and hover preview all work. The
  extension swaps the lockup's layout classes from the sidebar
  "horizontal" set to the homepage "vertical" set and content.css forces
  the column layout (`yt-lockup-view-model[data-yt-card]` rules); the
  horizontal inline thumbnail width is cleared. An item counts as a single
  video when all its watch links point at the same video id. The grid uses
  `grid-auto-flow: dense` so a full-width row (a Shorts shelf) can never
  leave a hole in the row above it. (Older/other renderer shapes fall back
  to a simple card builder.)
- Infinite scroll: YouTube's own continuation item is kept visible and laid
  out as a centred full-width row (needed for YouTube's auto-loader to
  fetch the next batch); content.js only nudges a visible idle "Show more"
  button when the page is near the bottom, never while a spinner is
  showing.
- A Shorts shelf embedded in the recommendations keeps YouTube's own
  carousel but is stretched to the full grid width from the left edge and
  its `hide-shelf-header` attribute is removed, so the header with the red
  Shorts icon and "Shorts" title shows like the home-page Shorts row.
- Promo shelf blocks under the player (`#below` children: tickets,
  shopping, music) that render nothing — e.g. an ad-blocked shelf — are
  flagged and collapsed, so they don't leave a blank band between the
  player and the recommended grid.
- The subscribe button collapses to just the notification bell once the
  channel is subscribed (`handleSubscribe` in `content.js`).
- The player is left at YouTube's own sizing: the video fills the full
  column width at 16:9. (No height cap — an earlier 58vh cap left the
  player letterboxed with dead space at both sides on wide maximised
  windows.)
- If an in-page navigation stalls and the watch page renders only the
  player + header (no panel ever built), the extension reloads the page
  once per video after 7 seconds — a full load always renders correctly.

- The arrangement is re-applied on `yt-navigate-finish` events, on DOM mutations
  (debounced), and every 2 seconds as a safety net, so it survives in-page
  navigation to other videos.
- Loading transitions: on `yt-navigate-start` the panel switches to a loading
  spinner, and the panel is only filled once `ytd-watch-flexy`'s `video-id`
  matches the URL (YouTube keeps the previous video's metadata in the DOM
  for a moment during SPA navigation — without this the previous video's
  description showed while loading). The old title/description nodes are
  hidden, not removed: YouTube updates them in place, and deleting them
  broke the metadata entirely after watch→watch navigation.
- Before the layout pass runs, CSS pre-hides pieces in their original
  locations (`ytd-watch-metadata`, comments, the related renderer) so the
  page doesn't visibly jump while the DOM is rearranged.
- Comments: YouTube sometimes creates an empty `ytd-comments#comments` shell
  while the real comments render into a second `ytd-comments` inside the
  engagement-panel tree; the extension picks whichever node actually has
  comment content and drops empty shells from the sidebar.
- Shorts cards in the embedded shelf get a hover preview: YouTube offers no
  preview asset for Shorts, so the extension fetches the Short's storyboard
  spec (cached per id) and animates its sprite frames over the thumbnail
  while hovered.
- Live streams: live chat replaces the comments panel and is sized with flex
  so the chat frame (including the input bar) fits the sidebar height; the
  layout also applies on `/@Channel/live` URLs.
- Split / narrow windows (<= 1500px wide): the video runs full width and the
  description panel sits beside the comments (or live chat) underneath it,
  with recommendations below. On YouTube's own single-column mode the chat
  is moved back into the sidebar.
- Wide (maximised) windows: a draggable divider between the video column and
  the sidebar — a light-grey line with a small `<>` chevron grip — resizes
  the two columns (saved in localStorage, double-click resets). While
  dragging, the page content turns into flat grey blocks that scale smoothly
  (no text re-wrap / player re-fit per frame); the real UI and player resize
  are restored on release.
- Short/quarter windows letterbox the player to the viewport height instead
  of YouTube's full-bleed height clamp cropping the video.

`content.css` handles the cosmetic bits: the two rounded sidebar panels, the
scrollable comments area (header and add-a-comment box kept flat on the
panel background), hiding the old metadata bar
under the title, and the responsive thumbnail grid for recommended videos
(`repeat(auto-fill, minmax(min(380px, 100%), 1fr))` — 4 columns at 1440p,
3 on narrower laptops). Text colors are written out explicitly for light and
dark YouTube (keyed off the `html[dark]` attribute) because YouTube no longer
defines the `--yt-spec-*` custom properties the old rules referenced, which
previously left titles black-on-black in dark mode.

## Known limitations

- YouTube changes its internal markup regularly. If the layout ever stops
  working, the selectors in `content.js` (`#secondary`, `ytd-comments`,
  `#description-inline-expander`, `ytd-watch-next-secondary-results-renderer`)
  are the places to check first.
- The sidebar keeps YouTube's default width (~400px).

## Files

| File            | Purpose                                    |
| --------------- | ------------------------------------------ |
| `manifest.json` | Extension manifest (Manifest V3)           |
| `content.js`    | DOM rearrangement logic                    |
| `content.css`   | Styling for the moved elements             |