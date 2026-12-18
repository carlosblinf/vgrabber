# Privacy Policy — Video Grabber

_Last updated: 2026-12-18_

## Summary

Video Grabber **does not collect, permanently store or transmit any personal data**. Everything happens in your browser.
There are no servers, accounts, analytics or advertising.

## What data the extension touches, and why

| Data | Purpose | Where it stays |
|---|---|---|
| URLs and headers of the network responses of your tabs | Detect videos and audio (files and streaming playlists) | In memory and in `chrome.storage.session` (cleared when the browser closes). **Never** sent to anyone |
| `<video>`/`<audio>` elements and the page or player title | Show the list and suggest the file name | Same as above |
| File name you type | Name the download | Draft in `chrome.storage.session` until you download or close the tab |
| Video content | Download it | Fetched **directly from the site to your computer**. It never goes through any server of ours |
| Site cookies | Sent to the site itself when requesting the video, as the browser normally would | Not read, copied or stored |

## What we do NOT do

- No servers of our own and no accounts.
- No analytics, telemetry, advertising or tracking.
- No data is sold or shared with third parties.
- Data is not used for anything other than the extension's single purpose (detecting and downloading the media you choose), nor for advertising, nor to determine creditworthiness or lending.
- No code downloaded from the internet is executed.
- Nothing is saved with `storage.local` or `storage.sync`.
- Nobody reads your data: it never leaves your browser.

## Permissions

- **Access to all sites and network observation (`webRequest`):** only to find the videos you are watching in the tab. Detected addresses never leave your computer.
- **Downloads (`downloads`):** to save the file to your downloads folder.
- **Storage (`storage`):** `storage.session` only, temporary, to remember the list for the current session.
- **Offscreen document (`offscreen`):** to assemble streaming downloads without blocking the browser.

To respect sites' terms of use, the extension does not detect or download content from some restricted sites.

## Responsible use

The extension does not circumvent DRM. Only download content you have the right to save. You are responsible for how you use it.

## Changes and contact

If this policy changes, it will be updated here and in the store listing, with a new date.
Contact: [carlosblinf@gmail.com](mailto:carlosblinf@gmail.com)
