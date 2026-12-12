# Message Recall for SillyTavern

Pick earlier messages and send them to the model with your next message. Your saved chat shows only what you typed. Message Recall works independently and matches [SillyTavern Search](https://github.com/aware-maybe/Sillytavern-search).

<img src="docs/space-age.png" width="50%" alt="Space Age panel with two messages selected"> <img src="docs/cosmic-arcade.png" width="31%" alt="Cosmic Arcade on mobile with search and placement options open">

## Install

Open **Extensions → Install extension** in SillyTavern and enter `https://github.com/aware-maybe/starkit-message-recall.git`. To install the version in a pull request, enter its branch name in **Branch or tag name**. Refresh the page after installing.

For a local install, extract the extension into `data/<user-handle>/extensions/starkit-message-recall/` or `public/scripts/extensions/third-party/starkit-message-recall/`. Choose one location. Check that `manifest.json` is directly inside the extension folder. No build or server plugin is needed.

## On a phone

Open **Extensions → Message Recall → Choose messages**. You can also change the search scope, placement, look and **Keep after sending** directly in the Extensions drawer.

Tap a preview to select it. Tap its chevron to read the full message. The two-line limit only applies to the preview. Tap the selected count to review your quotes, then **Done** to return to chat. Turn on **Keep** to reuse them on future sends.

<img src="docs/extensions.png" width="40%" alt="Message Recall in SillyTavern’s Extensions drawer"> <img src="docs/phone.png" width="40%" alt="Compact message picker with five previews on a phone">

## Send a quote

1. Open **…** on any earlier user or character message and tap the **quote** icon. Tap again to deselect. You can also open **Message Recall** from the wand menu or press **Ctrl+Shift+M** to browse and search.
2. Check the count above the composer. Tap it to review the selected messages, remove individual quotes or **Preview outgoing context**. Selection changes take effect immediately. Closing the panel keeps the selection.
3. Type your new message and send it normally. The default **With my message** placement puts the full quotes before your new text inside the same outgoing user message. Quotes are grouped by source chat and ordered by message number.

By default, one send uses the selection. **Keep after sending** reuses it with each new message in this chat. The **×** above the composer clears it. Switching chats or reloading clears all selections. Edits, swipes and deletions that invalidate a selected message in the current chat remove it from the selection.

## Search and appearance

- The empty search shows recent messages from the open chat. Open the sliders button to change filters. Choose **All related chats** and enter a phrase to search saved chats for the same character or group. Results are limited to 300 per search. Refresh clears the in-memory archive cache.
- Search uses literal text with optional match-case and whole-word filters. Hidden and system messages are excluded unless you enable them. The extension reads the active swipe only.
- **Follow Starkit** uses Search’s settings-panel look for the Extensions drawer and its outside-panel look for the picker. Each falls back to the shared Starkit style, then Space Age. You can also choose Space Age, Cosmic Arcade or Classic independently. The bundled Righteous, Space Mono, Silkscreen and Space Grotesk fonts come from the Search repository under the [SIL Open Font License](fonts/OFL.txt).

## What reaches the model

The extension uses SillyTavern’s generation interceptor to modify the working copy of the chat. Each quote includes the source chat filename, message number, speaker, role and full text. For a separate user-role block, choose a depth in the sliders menu. Depth 0 puts it after the latest message, depth 1 just before it.

The selection is consumed when SillyTavern builds the request, even if generation later fails or stops. Quiet requests, impersonation, swipes, retries and previews without a new user message do not consume it. In groups, the first reply generated with the new user message receives the quotes.

Selected text goes to your configured provider with the rest of your prompt. SillyTavern’s prompt processing, world info and context limits still apply. Recent quotes may also appear in normal chat history. The token count is an estimate based on character count. The extension asks for confirmation above 24,000 characters.

## Verification

Run `node tests/recall.test.mjs` with Node 22.7 or newer. The tests cover ordering, quote contents, history isolation and depth placement. To verify delivery in SillyTavern, inspect the generated reply’s prompt and look for `Recalled conversation excerpts`. With **Keep after sending** off, the next ordinary send should omit that block.
