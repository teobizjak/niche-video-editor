# Niche Video Editor

Desktop app (Windows first) that turns a found clip into the meme Shorts format:

- white banner with a bold **hook title**, one word in red, and emojis
- the clip under it, cropped and zoomed to the shape you pick
- word-style **captions** with a black outline
- **black & white moments** for the punchline (clip goes grey and a bit darker)
- an optional **watermark** (you choose the text, position and opacity, or turn it off)
- export as a 1080x1920 MP4 for YouTube Shorts

Coming next (see the plan): meme and sound library, AI auto edit with the Claude API, full timeline editor.

## Get the Windows app

Every push to `main` builds the app on GitHub. Open the **Actions** tab, click the latest
"Build Windows app" run, and download `niche-video-editor-windows` at the bottom. Inside are:

- `Niche Video Editor Setup x.y.z.exe`: normal installer
- `Niche Video Editor-x.y.z-portable.exe`: runs without installing

Windows may show a SmartScreen warning because the app isn't code-signed yet. Click
"More info" then "Run anyway".

## Run from source

Needs [Node.js 22](https://nodejs.org/).

```bash
npm install
npm start
```

## How to use

1. **Open clip…** (or drag a video onto the preview).
2. Type the hook. Put `*stars*` around the word that should be red: `Bro took that as a *challenge* 💀💔`.
3. Play the clip and press **+ Add at playhead** to add captions, then type the text and fix the start and end times.
   You can also import an `.srt` file.
4. At the punchline, press **+ Add from playhead** under *Black & white moments*.
5. Turn the watermark on or off and set its text.
6. **Export MP4**. **Save project** keeps everything so you can come back later.

Space plays and pauses.

## For developers

- `src/core/`: project format, layout/drawing (shared by preview and export), FFmpeg export
- `src/main/`: Electron main process and preload
- `src/renderer/`: editor UI
- `npm test`: unit tests plus a real end-to-end render
- `npm run render -- project.json out.mp4`: render a saved project without the UI

The preview and the exporter use the same drawing code (`src/core/draw.js`), so what you see is what you get.
Fonts: Montserrat (SIL Open Font License). Emoji: Twemoji (CC-BY 4.0).
