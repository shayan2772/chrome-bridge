# Publishing on the Chrome Web Store

[← Back to the README](../README.md)

Checked against Google's own pages on 18 December 2026 (linked at the end). Only the extension goes in the store.
People still install the local server with `./setup.sh`, so the listing has to say that clearly.

## Settle these first

1. **The name has to change.** Google doesn't allow its trademarks in an extension's name without written permission,
   and "Chrome" is one. Use a name of your own and say "for Google Chrome™" in the description.
2. **The extension gets a new ID.** The store makes its own key, and the private half of ours was not kept. The
   server only trusts known IDs, so the store's ID has to be added to `EXTENSION_IDS` in `server/src/config.js`.
3. **A public privacy policy page.** Required for any extension that handles user data, and this one reads pages.
4. **The Update button.** The store updates the extension itself. In the store version the button should only update
   the server.

## Steps

1. **Open a developer account** at the [developer dashboard](https://chrome.google.com/webstore/devconsole): accept the
   agreement, pay the one-time fee, verify a contact email, and turn on 2-Step Verification. The account's email can
   never be changed later, so pick one you will keep.
2. **Make the zip.** Work on a copy of `extension/`: put in the new name, remove the `key` line from `manifest.json`,
   and zip the contents so `manifest.json` is at the top level, not inside a folder.
3. **Upload it as a draft** (Add new item). Don't submit yet.
4. **Copy the store's key.** In the Package tab, choose View public key and put it in `extension/manifest.json` as
   `key`. Add the new ID to the server. The store version and the GitHub version then share one ID. Everyone who
   already loaded the extension by hand has to load it again once, and their settings start fresh.
5. **Fill in Store listing**: description, category, language, the 128 × 128 icon, and 1 to 5 screenshots at
   1280 × 800. A small promo tile (440 × 280) is optional, but listings without one rank lower.
6. **Fill in Privacy** with the text below, plus the link to the privacy policy.
7. **Add test instructions.** A reviewer sees nothing happen without the server, so give them the setup steps and a
   short video.
8. **Choose Unlisted first** (Distribution tab). Anyone with the link can install it, and it passes the same review.
   Switch to Public when a few people have used it.
9. **Submit.** Google says most reviews take a few days and some take weeks. Expect the long end: new developers,
   access to every site and powerful permissions all get a closer look. Untick automatic publishing if you want to
   choose the launch moment (you then have 30 days).

## Text for the Privacy tab

**Single purpose**: Lets a coding agent running on your own computer operate this browser for you.

| Permission | Why it is needed |
|---|---|
| `debugger` | Sends real clicks and keys, takes screenshots, reads console and network output and emulates screen sizes in the tabs the agent was given |
| Host access, all sites | The user decides which site the agent works on, so it can't be known beforehand |
| `scripting` | Reads the page's structure and fills in forms |
| `tabs`, `tabGroups` | Keeps each agent session inside its own tab group, away from the user's tabs |
| `webNavigation` | Finds the iframes on a page |
| `storage` | Saves the user's settings and the activity log on this computer |
| `downloads` | Tells the agent where a file it downloaded was saved |
| `notifications`, `offscreen` | Alerts the user, with a sound, when the agent needs them |
| `alarms` | Reconnects to the local server |

**Remote code**: answer **Yes**. The local agent can run JavaScript in a page through the Debugger API. Google's
Manifest V3 rules name that API as a permitted way to do this, and not declaring it is a reason for rejection.

**Data use**: tick website content, web history and user activity. Be exact about where data goes: the extension sends
page content only to the server on the same computer, but that server hands it to the coding agent the user chose,
which may send it to its own AI provider. The privacy policy must say the same, and include: *"The use of information
received from Google APIs will adhere to the Chrome Web Store User Data Policy, including the Limited Use
requirements."*

## Google's pages

[Register](https://developer.chrome.com/docs/webstore/register) ·
[Publish](https://developer.chrome.com/docs/webstore/publish) ·
[Names and branding](https://developer.chrome.com/docs/webstore/branding) ·
[Privacy tab](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy) ·
[Manifest V3 rules](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) ·
[Keeping one ID](https://developer.chrome.com/docs/extensions/reference/manifest/key) ·
[Review times](https://developer.chrome.com/docs/webstore/review-process)
