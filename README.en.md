# Free Pitch Editor

[한국어](README.md) | [English](README.en.md)

A free Chrome extension that changes the pitch of audio in the active tab while keeping playback speed unchanged. Audio is processed locally in your browser and is not sent to an external server.

## Features

- Adjust pitch by semitones, from -12 to +12.
- Choose vocal (WSOLA) or standard (Hann) processing.
- Adjust output volume and optionally enable vocal tone correction.
- Free to use, with no account, ads, analytics, or remote service.

## Installation

### Install from a GitHub release

1. Download and extract the `Free-Pitch-Editor` ZIP from the [latest release](https://github.com/Devleu0/pitch_editor/releases/latest).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. On a tab playing audio, open the extension and select **이 탭에 적용** (Apply to this tab).

### Install from source

Download and extract the repository ZIP, or clone the repository, then follow steps 2–5 above.

Chrome does not allow tab audio capture on browser-internal pages such as `chrome://` or on some protected media.

## Privacy

See the [Privacy Policy](privacy-policy.md). Audio is processed locally in your browser. The extension does not collect personal information or save or transmit audio.

## Permissions

- `tabCapture`: captures the current tab's audio after the user starts the extension.
- `offscreen`: runs Web Audio processing outside the service worker.
- `activeTab`: accesses the active tab in response to the user's interaction with the extension.

## License

Released into the public domain under [The Unlicense](LICENSE). You may use, modify, and redistribute it for any purpose, including commercially, without asking permission or providing attribution.
