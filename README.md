# Watch LaYTer

Firefox Manifest V3 browser extension for managing a personal YouTube Watch Later queue with playback progress tracking and configurable resume rewind.

## Features

- **Quick add with Shift + middle-click**: Hold `Shift` and middle-click any video card on YouTube to save it to your queue without opening a new tab. Regular middle-click keeps opening videos in a new tab as usual.
- **Priority queue**: Pin important videos to the top of the list either from the button below the YouTube video player or directly inside the toolbar popup.
- **Automatic progress tracking**: Periodically saves your current playback position (ignoring YouTube ads) when watching videos from your queue.
- **Smart resume rewind**: Opening a saved video jumps back by a configurable number of seconds (10s by default) so you immediately regain context.
- **Toolbar popup**: Displays your queue in priority and insertion order with progress bars, channel names, and a Watched button (with a short Undo bar).
- **Customization & localization**: Configurable rewind offset, 4 theme modes (Auto, Dark, Midnight, Light), custom accent color, and automatic language detection across 11 languages (English, Polish, German, Spanish, Turkish, Italian, French, Arabic with RTL support, Mandarin Chinese, Czech, and Slovak).

## Project Structure

```text
.
├── manifest.json
├── LICENSE
├── README.md
├── icons/
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   └── icon128.png
└── src/
    ├── background/
    │   └── background.js
    ├── content/
    │   ├── youtube.css
    │   └── youtube.js
    ├── popup/
    │   ├── popup.css
    │   ├── popup.html
    │   └── popup.js
    └── shared/
        ├── i18n-core.js
        ├── storage.js
        └── utils.js
```

## Installation (Temporary Add-on in Firefox)

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select the `manifest.json` file in this repository.
4. Pin the extension icon to the Firefox toolbar. If prompted in the popup, allow site access for `youtube.com`.

## Installation via the Firefox Addon Store
soon

## Permissions

- `storage`: Stores your queue, playback progress, and settings locally on your device.
- `activeTab`: Reads the active YouTube tab URL and title when opening the toolbar popup to offer quick-add buttons.
- `host_permissions` (`youtube.com`, `m.youtube.com`): Enables the Shift + middle-click listener, player action bar, progress tracking, and oEmbed title fallback.

No personal data is collected or sent to external servers.

## License

[MIT](LICENSE)
