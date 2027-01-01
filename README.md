# Free Pitch Editor

A free Chrome extension for changing the pitch of audio in the active tab while keeping playback speed unchanged.

- Adjust pitch by semitones, from -12 to +12.
- Choose vocal (WSOLA) or standard (Hann) processing.
- Adjust output volume and optionally enable vocal tone correction.
- Audio is processed locally in your browser; the extension does not send audio to a server.

## Install from source

1. Download this repository as a ZIP and extract it, or clone the repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the extracted project folder.
5. Play audio in a tab, open the Free Pitch Editor toolbar button, and choose **이 탭에 적용**.

Chrome does not allow tab audio capture on browser-internal pages such as `chrome://` or on some protected media.

## Release ZIP

The GitHub release ZIP should contain the extension files at its root (including `manifest.json` and the `icons` directory). Install it by extracting the archive and loading the extracted folder through **Load unpacked** on `chrome://extensions`.

## Privacy

See [Privacy Policy](privacy-policy.md). Audio processing happens locally and no account, analytics, advertising, or remote service is used.

## Permissions

- `tabCapture`: capture audio from the tab only after the user starts the extension.
- `offscreen`: run Web Audio processing outside the service worker.
- `activeTab`: access the active tab in response to the user opening and using the extension.

