# Starkit Message Recall

A SillyTavern extension that sends earlier messages to the model together with the message you are about to send. Pick the messages you want the character to remember, from the chat you have open or from any other saved chat with the same character or group, type your message as usual, and the picked messages go along with it as quotes. Your saved chat keeps only what you typed.

## Installing

In SillyTavern open Extensions, choose "Install extension", and paste this link:

https://github.com/aware-maybe/starkit-message-recall

Alternatively, copy this folder into `data/<your-user>/extensions/` inside your SillyTavern folder (or `public/scripts/extensions/third-party/` to share it with every user) and reload. Nothing needs building and there is no server plugin.

## Picking messages

Open a message's "…" menu and tap the quote button to pick it; tap it again to take it back out. A picked message gets a coloured edge in the chat, and a bar appears above the chat box saying how many quotes are waiting, whether they go with your next message or with every message, and roughly how many tokens they add. Tap the bar to review them, or its × to clear them.

The picker finds messages by searching. Open it from the wand menu, from the "Pick messages" button in the extension's settings, or with Ctrl+Shift+M. With the search box empty it lists the latest messages of the open chat. Type to search the text of the messages; the sliders button opens the options, where "Search in" switches between this chat and every chat with the same character or group, switches turn on Match case and Whole word, and switches choose whether your messages, the character's messages and hidden or system messages are searched. Search is plain text, not regex, reads the swipe each message is showing, and stops at 300 results. Tap a result to pick it, tap its arrow to read the whole message, or press "Pick all" to pick every result. The refresh button searches again and reloads the other chats, which are otherwise kept in memory after the first search.

The tally at the bottom of the picker lists what you have picked. Tap it to see each quote with a button to take it out, and "Preview what the model gets" to read the exact text that will be sent. "Keep after sending" sits next to it.

The pick belongs to the chat you have open. Switching chats or reloading the page clears it. If you edit a picked message, the quote follows the edit; if you delete earlier messages, the pick moves with its message; if you delete a picked message, it leaves the pick and a notice says so. If the picked messages grow past about 24,000 characters the extension asks before adding more, since that much may not fit in the model's context.

## What the model gets

The quotes are added through SillyTavern's generation interceptor, which changes only the copy of the chat that is turned into the prompt. They start with a line telling the model these are earlier messages you brought back for reference, then list each message with its number, the speaker's name and whether it was you or the character, grouped by chat. Quotes from other chats come first and quotes from the open chat last, each in message order.

"Where the quotes go" in the settings decides where they sit. The default puts them in your message, in front of what you typed. The other choices send them as a separate message from you, placed right after your message or one, two or four messages back from the end. "Quote style" switches between the readable layout and one JSON object per quote, for prompts that work better with structured data.

Only a generation that answers a message you just sent takes the quotes. Swipes, regenerations, Continue, impersonation and background prompts from other extensions leave the pick alone, and so does pressing send with an empty box. In a group chat the first character to reply gets them. "Send the picked messages with" decides what happens next: "Next message", the default, clears the pick once it has been sent, and "Every message" keeps sending it with each message until you clear it. The pick counts as sent once the prompt has been built, even if the reply then fails or you stop it.

The quotes go to your API along with the rest of the prompt, so your context size, prompt order and world info all still apply. Messages you pick from near the end of the chat may already be in the prompt as normal chat history. The token count is an estimate of four characters per token.

## Look

This extension is part of the Starkit family and has three looks. Space Age, the default, is a retro '72 style with sunset stripes. Cosmic Arcade is neon mint, magenta and yellow on near-black, with pixel titles and a blinking cursor, buttons that press into hard drop shadows, and faint CRT scanlines. Both use fonts bundled in `fonts/` so they work offline (Righteous, Space Mono, Silkscreen and Space Grotesk, all under the SIL Open Font License, see `fonts/OFL.txt`). Classic follows your SillyTavern theme. There are two Look dropdowns at the bottom of this extension's settings, one for its settings panel and one for everything outside it (the picker, the quote bar and the marks on picked messages). These dropdowns change this extension only. The Starkit Hangar (https://github.com/aware-maybe/Starkit-Hangar) has the same two dropdowns for the whole family: changing them there restyles every Starkit extension at once and replaces the choice made here. Changes show straight away, and the choice is saved in `extensionSettings.starkit.ships.smr`.

## Coming from version 1

Version 2 is a rebuild. Your search scope, placement and "Keep after sending" choices carry over, and so does the look you had chosen, which now lives in the two Look dropdowns. "Follow Starkit" is gone: a look you have not set here follows the Hangar, as in every other Starkit extension.

## Files

`index.js` holds the logic and the markup, `recall.js` builds the quotes and puts them into the prompt, `style.css` holds the three looks, and `fonts/` holds the bundled fonts. The extension uses only `SillyTavern.getContext()`, SillyTavern's own events and its chat endpoints, so it does not depend on the folder it is installed into. `node tests/recall.test.mjs` (Node 22 or newer) checks the quote text, its order and placement, and that the saved chat is never changed.
