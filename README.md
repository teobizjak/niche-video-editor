# Niche Video Editor

Desktop app (Windows first) that turns a found clip into the meme Shorts format:

- white banner with a bold **hook title**, one word in red, and emojis
- the clip under it, cropped and zoomed to the shape you pick
- word-style **captions** with a black outline
- **black & white moments** for the punchline (clip goes grey and a bit darker)
- an optional **watermark** (you choose the text, position and opacity, or turn it off)
- a **meme and sound library** you build over time, with tags
- **memes** that cover the clip or sit on it see-through (black and white by default), and **sound effects**, mixed with the clip audio
- export as a 1080x1920 MP4 for YouTube Shorts

- **✨ Auto edit**: the app listens to the clip (speech recognition runs on the computer), then Claude writes the hook with its red word and emojis,
  the captions, the black and white punchline, and picks memes and sounds from the library by their tags. Everything stays editable.

Coming next (see the plan): full timeline editor.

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
6. Add memes and sounds (see below).
7. **Export MP4**. **Save project** keeps everything so you can come back later.

Space plays and pauses.

### Auto edit (AI)

1. Click **⚙ Settings**, paste a Claude API key (from console.anthropic.com → Settings → API keys), press **Test key**, then **Save**.
   The key is stored encrypted on that computer only. You can also pick a cheaper model there.
2. Open a clip, click **✨ Auto edit**, optionally write one line about what's funny, and press **Start**.
3. In a few seconds you get a draft. Play it, fix anything, export. **Undo auto edit** brings back what you had before.

Speech recognition (Whisper base, English) is built into the Windows app and runs offline. Only a few still frames, the transcript text
and your library's names and tags are sent to Claude. Without an API key you can still press **🎙 From speech** under Captions to get captions.
Each auto edit costs roughly a few cents of Claude API usage.

### Meme and sound library

The left panel is your library. It lives in `Documents\Niche Video Editor\Library` (change it with the **⋯** button).

- **+ Add** (or drop files on the panel) copies memes (mp4, gif, png, jpg…) or sounds (mp3, wav…) into the library.
- Click an item to rename it and give it **tags** such as `shock, scream` or `sad, prayer`. The auto edit will use tags to choose memes.
- Click a tag chip to filter, or search by name or tag. Hover a meme to preview it, press ▶ to hear a sound.
- **Add at playhead** (or double-click, or drag it onto the video) puts it on the video at the current time.
  **As see-through** puts a meme on top of the clip half transparent, like a flashback.

**🔥 Trending** fills the library for you: Claude searches the web for the reaction memes and sound effects that are viral
right now (skipping ones you already have), you tick the ones you want, and the app downloads a short copy of each from YouTube
with [yt-dlp](https://github.com/yt-dlp/yt-dlp), trims it (sounds start at the first loud moment), and adds it with a name and
mood tags. yt-dlp is downloaded on first use and refreshed weekly. Each item remembers the YouTube link it came from.
Memes and sounds belong to their owners, so a posted video can get a copyright claim.

On the right, under **Memes & sounds**, set when each one starts, how long it lasts, black and white, see-through amount,
volume, and whether the clip's own sound is muted while it plays (on by default for memes that have sound).

## For developers

- `src/core/`: project format, layout/drawing (shared by preview and export), FFmpeg export, library
- `src/main/`: Electron main process and preload
- `src/renderer/`: editor UI
- `npm test`: unit tests plus a real end-to-end render
- `npm run fetch-model`: download the Whisper model into `models/` (the Windows build does this automatically)
- `npm run render -- project.json out.mp4`: render a saved project without the UI

The preview and the exporter use the same drawing code (`src/core/draw.js`), so what you see is what you get.
Fonts: Montserrat (SIL Open Font License). Emoji: Twemoji (CC-BY 4.0).
