# DeepSeek Chat

English | [简体中文](README.zh-CN.md)

A chat client for DeepSeek and compatible model providers. The web app can connect directly to your configured API service.

Build and distribute this client for the web, Windows, and Android using the [distribution guide (Chinese)](docs/distribution.zh-CN.md). Add an API key below the message box or open Settings → Model connection.

[Open the web app](https://918822019.github.io/deepseek-chat/) · [Download packages](https://github.com/918822019/deepseek-chat/releases)

DeepSeek provides an [upstream web app](https://deepseek-ai.github.io/chat-demo/) and [upstream releases](https://github.com/deepseek-ai/deepseek-chat-demo/releases).

## Getting started

Install Node.js 22.12+ and pnpm, then run:

```sh
git clone https://github.com/918822019/deepseek-chat.git
cd deepseek-chat
pnpm install
pnpm dev
```

Open http://localhost:8090.

To build the static site:

```sh
pnpm build
```

The output is written to `dist/`. Deploy it to a static web server or open `dist/index.html` directly. Opening the file directly requires browser support for storage on `file://` pages and an API service that permits their cross-origin requests.

## Features

In **Study mode → Chinese civil service exam**, take a mock aptitude paper and submit your choices for an AI grade. The daily report collects that local date’s question-bank submissions and marked answers, plus civil service practice and mock scores from the selected branch of each chat. Preview and select the records, enter the recipient’s ID, and publish with your personal key. The recipient opens the URL and signs in with their own key. See the [Worker setup](proxy/history/README.md).

- Select **Study mode** in the chat composer to practice for the Chinese civil service exam, learn English, or study another subject. Choose an exercise and edit the prompt before sending, or bring your own question. Ask for a hint, an explanation, a similar exercise, or a review. Each chat remembers its study focus.
- Open **Study notebook** from the sidebar or study controls. Write notes, save a question and reply, or use the configured model to organize the current subject and branch into editable drafts. Search key concepts, mistakes, and vocabulary, then review them with the answer hidden. Notes are stored locally and survive deletion of their source chat. Export the filtered notebook as Markdown, or copy it on Android and macOS desktop.
- Multiple conversations with automatic titles, renaming, and deletion; edit prompts, regenerate replies, and switch between message branches.
- Streaming replies, deep thinking, smart search, link reading, and source citations; stop generation or continue eligible replies.
- Upload, paste, or drag and drop attachments; use voice input and read replies aloud. A live audio spectrum appears in the first row of the input area while recording on mobile.
- Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams.
- Simplified Chinese and English, light and dark themes, mobile layouts, location settings, and chat history import and export.

## Data and storage

Your API key and settings are stored in the browser's localStorage. Conversations and original attachments are stored in IndexedDB. Local data is isolated by browser profile and site origin. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments. See the [history import/export documentation (Chinese)](src/services/chat/history/README.md) for the archive format and preservation details.

Settings → Data → Delete all chats clears all local conversations, original attachments, and unsent drafts after confirmation. It stops ongoing replies and returns to a new chat. Your API key and settings are preserved; files already uploaded to the API service are not deleted.

## Development

| Command       | Description                  |
| ------------- | ---------------------------- |
| `pnpm dev`    | Start the development server |
| `pnpm build`  | Build into `dist/`           |
| `pnpm type`   | Run TypeScript type checks   |
| `pnpm lint`   | Lint with oxlint             |
| `pnpm format` | Format with oxfmt            |

[rspack.config.ts](rspack.config.ts) uses `https://api.deepseek.com` by default. Use `createConfig({ apiOrigin, devServer })` to customize the API origin and development server proxy.

Chat uses `deepseek-flash` by default through Anthropic-compatible Messages / Files APIs. Speech features use ASR / TTS endpoints. Requests include extensions for search, link reading, titles, and `latest_reminder`, so the configured service must support the corresponding capabilities. Supported attachment formats are determined by server-side validation.

```text
src/
  app/                 Application layout, themes, and global styles
  components/          Chat, settings, Markdown, and other UI components
  i18n/                English and Chinese translations
  services/
    api/               API requests, SSE, and protocol types
    chat/              Conversations, message branches, storage, and history import/export
    markdown/          Markdown parsing, syntax highlighting, and diagrams
    speech/            Audio recording and read-aloud playback
  utils/               Shared utilities
```

## License

[MIT](LICENSE). The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
