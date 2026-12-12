# Message Recall for SillyTavern

A standalone, client-side extension for manually bringing past messages into the next model prompt without posting duplicate chat messages or editing history. Visual inspiration: [aware-maybe/Sillytavern-search](https://github.com/aware-maybe/Sillytavern-search). This is an independent implementation, not a fork or an official Starkit release.

## Install locally

1. Extract the ZIP into your SillyTavern installation's `public/scripts/extensions/third-party/` directory. The resulting path should be `public/scripts/extensions/third-party/ST-Message-Recall/manifest.json` (no additional nested folder).
2. Restart SillyTavern or refresh its page. If your installation uses per-user extensions, put the folder in `data/<user-handle>/extensions/` instead (for example `data/default-user/extensions/`). Use one installation location, not both.
3. Check Extensions > Manage extensions to ensure Message Recall is enabled.
4. Open a character or group chat. Click the magic wand menu and choose **Message Recall**, or press **Ctrl+Shift+M**. On installations where the wand menu is not present at startup, a small fallback button is added to the page.

## Install from GitHub

Open SillyTavern's Extensions > Install extension, paste `https://github.com/aware-maybe/starkit-message-recall.git`, and install. Refresh SillyTavern if necessary. No additional dependencies or server plugins are required.

## Use

- Type a word or phrase. The panel searches the current chat by default. Change Scope to search all saved chats for the current character or group. Search is literal, case-insensitive by default; match-case and whole-word filters are available.
- Check individual results or choose Select results. Expand Full message to read each original message. Change your query as often as you want: selected messages remain in the tray until removed or the chat changes. System/hidden messages are excluded by default; alternate swipes are not searched.
- Expand Selected messages to remove individual selections. Preview outgoing context shows the exact injection string before SillyTavern's own prompt processing. The token figure is an approximate character-count estimate, not a tokenizer measurement.
- Choose an injection depth (0 is nearest the end of chat context). Click **Send with next reply** to arm the selected excerpts. Then send your usual chat message, regenerate, or continue normally. Arming alone does not generate a reply.
- By default the injection is cleared when the next ordinary generation ends, including a stopped generation; in a group chat this can mean the first member's response. Enable Keep armed until cleared if you want the same context for multiple replies, including a group turn. Quiet and impersonation requests are excluded. If generation never starts or never reports completion, use Clear armed context manually.
- Clear selection only clears the draft tray; Clear armed context removes an already-applied prompt. Changing the selection does not change the armed snapshot until you click Send with next reply again. The tray and armed prompt are cleared when switching chats or reloading the page. No selections are saved to disk by this extension.
- Use Look to choose Space Age, Cosmic Arcade, or Classic. Follow Starkit (default) reads the reference extension's theme classes or shared Starkit style when available. Font faces are reused if installed by another Starkit extension; otherwise system font fallbacks are used. No fonts are bundled. The reference extension is not required.

## Technical details and limits

Uses `SillyTavern.getContext()`, `setExtensionPrompt()` with in-chat positioning (1), default system role, and world-info scanning disabled. The injection is a block of historical quotations with source chat, message index, speaker, role and full text serialized as JSON lines. It is not a reconstruction of original API message roles, and the model may interpret it differently. The selected texts are snapshots, so later edits to source messages do not update an already selected excerpt automatically. Deselect and reselect for a fresh copy. Excerpts are sorted by source filename and message index. The original chat data is not written or modified. The outgoing context follows SillyTavern's standard prompt processing and context budget; large selections can be truncated or leave less room for normal chat history. Existing messages still inside the context may appear twice. The extension warns before arming over 24,000 characters but does not enforce a model-specific token budget.

Saved-chat search uses SillyTavern's authenticated local chat endpoints, caching loaded archives in memory for the current chat. Refresh clears the cache. There is a 300-result limit per search; narrow the query to find additional results. Searches do not span unrelated characters or groups. No external service is called by the extension; selected text is sent to your chosen model provider as part of ordinary prompt generation.

## Validation

JavaScript syntax checked with Node. Tested in Chromium with mocked SillyTavern context, events and chat endpoints: current and saved chat searches, whole-word filtering, selected full text, injection depth, clearing after generation, persistent mode, quiet generation exclusion, chat switching, and theme switching at mobile viewport size. A real SillyTavern server and model were not available for end-to-end testing. API/version differences are possible. To confirm prompt delivery on your installation, use SillyTavern's Prompt Inspector or the prompt display for a generated message and search for `Recalled conversation excerpts`.

References: [SillyTavern UI extension docs](https://docs.sillytavern.app/for-contributors/writing-extensions/), [SillyTavern context API](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/st-context.js), [SillyTavern Search reference](https://github.com/aware-maybe/Sillytavern-search).
