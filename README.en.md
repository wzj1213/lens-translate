# Lens Translate

[Download v1.2.0 for Chrome (ZIP, about 10 MB)](https://raw.githubusercontent.com/wzj1213/lens-translate/main/downloads/lens-translate-1.2.0.zip) · [中文说明](README.md) · [Build and test status](https://github.com/wzj1213/lens-translate/actions/workflows/check.yml)

Read a translation directly below each paragraph. Translate a selection or a single paragraph, or let Lens translate a site as you scroll. It also handles drafts in text fields, YouTube captions, PDFs, scans and screenshots.

![Example article with English paragraphs and their Chinese translations. The floating button sits on the right.](docs/images/bilingual-reading.png)

## Install or upgrade

1. Download the built ZIP above and extract it into a folder you plan to keep. Open the folder and check that `manifest.json` is right there. You can install this build without Node.js.
2. In desktop Chrome 114 or later, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose that folder.
3. Open the puzzle-piece menu, pin **Lens Translate** and refresh tabs you opened before installation.

**Upgrading an unpacked copy?** Export your settings from **Settings → Backup** first. Move the old folder aside for safekeeping and extract the new version to the original path, taking care to avoid an extra nested folder. Click Reload on the existing Lens card in `chrome://extensions` and refresh your tabs. Keep the existing installation to retain its settings.

<details>
<summary>Verify the SHA-256 digest of v1.2.0</summary>

`184f31f0c3f07b2f4ab4681d5c921e2a6314e46bec8b374632cf97a93bd64a93`

Run `shasum -a 256 lens-translate-1.2.0.zip` on macOS, `sha256sum lens-translate-1.2.0.zip` on Linux or `Get-FileHash .\lens-translate-1.2.0.zip -Algorithm SHA256` in Windows PowerShell. If the digest differs, download the file again.

</details>

## Translate your first page

Try the **Chrome on-device** engine in desktop Chrome 138 or later. You can start without an API key. Open an [English article](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Introduction), click Lens and select your **Reading language**. The default is Simplified Chinese. Click **Translate this page**. If Chrome prompts you, click **Download language pack** on the page. Look for translations below the paragraphs. Click **Show original** to restore the page.

<img src="docs/images/open-settings-en.png" width="358" alt="Lens popup with the reading language, translation controls and a settings gear at the top right">

On-device translation needs a secure page and a supported language pair. Availability depends on the browser, device and policy. Open the gear at the top right, choose **Access** and click **Test connection** to check your language pair. [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api)

## Connect your own model

Use a local server or a cloud service for contextual word explanations, consistent terminology across a long article or languages unavailable in Chrome. **Open the gear → Access → Active engine → Configured model** to reveal the provider fields.

| Provider preset | Before you start | Default endpoint | Model |
| --- | --- | --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/) | [Create a key](https://platform.deepseek.com/api_keys) and check your account balance | `https://api.deepseek.com/chat/completions` | `deepseek-flash` is prefilled. You can select another available ID. |
| [Ollama](https://docs.ollama.com/api/openai-compatibility) | [Install and start Ollama](https://ollama.com/download), then pull a model | `http://localhost:11434/v1` | Use the exact installed name |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) | Load a model and start the local server | `http://localhost:1234/v1` | Choose the ID served by your instance |

1. Choose a preset, check the endpoint and port, and enter the key if your service requires one. Leave it blank for an unauthenticated local server. Cloud providers can bill both test requests and translations.
2. Click **Load models** and choose an ID, or enter the ID manually. Lens fetches the list only when requested. You can still type the model ID if the provider has no listing API.
3. Choose **Test connection**. When you see a sample translation, click **Save settings** and return to the article. To switch back, select **Chrome on-device translation** under **Active engine** and save.

![DeepSeek selected in Access. The URL and model are prefilled and the key field is empty.](docs/images/provider-setup-en.png)

<details>
<summary>First Ollama download and HTTP 403 troubleshooting</summary>

On the computer running Chrome, download a model and check its full name. This example uses [qwen2.5:7b](https://ollama.com/library/qwen2.5:7b).

```sh
ollama pull qwen2.5:7b
ollama ls
```

If Ollama returns `403`, copy Lens's extension ID from `chrome://extensions`. Add `chrome-extension://YOUR_EXTENSION_ID` to `OLLAMA_ORIGINS` and restart Ollama. Preserve any other allowed origins in the same comma-separated value. See [allowed origins](https://docs.ollama.com/faq#how-can-i-allow-additional-web-origins-to-access-ollama) and [environment variables](https://docs.ollama.com/faq#how-do-i-configure-ollama-server).

</details>

For other services, choose the matching preset or **Custom**. Lens supports OpenAI-compatible Chat Completions and Anthropic Messages. Enter an API base URL or full request endpoint and verify the path shown below the form. Switching to a different service origin clears the key field.

## Pages, captions and writing

| Task | How to do it |
| --- | --- |
| Translate a page | Click the floating button or press `Alt+T`. Repeat to restore. Drag the button to move it, or re-enable **Floating button** in the popup after hiding it. |
| Read long articles | Reopen the popup for progress. **Stop** keeps completed passages. Choose **Retry failed passages** after fixing an error. **Bilingual** and **Translation only** reuse existing results. |
| Translate one paragraph | Point at the paragraph and tap Alt. Tap again to remove it. Choose Shift or turn this off under **Translate**. |
| Look up a word | Select text and click **Translate selection** or press `Alt+S`. Copy or listen to the result. A model can explain a word in context when you enable the sentence option. Chrome translates the selection and sentence separately. |
| Change languages | Choose one of 22 presets in the popup, or **More languages…** to enter a tag such as `pt-BR`. A model can also use a language name. Reading and writing have separate defaults. |
| Read GitHub discussions | On issue and pull request pages, Lens targets titles, descriptions and comments, skipping code and diffs. |
| Keep terminology consistent | Under **Translate → Glossary**, enter up to 200 pairs, one per line, such as `cache=缓存`. Lines starting with `#` are comments. Only matching terms go to the model. Your entries take precedence. |
| Translate a draft | Right-click a field and choose **Translate the focused input box**. The writing default is English. Use `/ja See you tomorrow` to translate one draft into Japanese. Editing cancels pending replacement. Press Esc or **Restore original draft** to undo the last unchanged replacement. |
| Watch YouTube | Turn on CC for a captioned video and choose **Bilingual captions** in Lens. Seeking discards stale translations. The video needs captions. Lens does not transcribe audio. |

Use Option on macOS. Customize the shortcuts or assign commands for restoring originals, translating a draft or opening the selection toolbar at `chrome://extensions/shortcuts`.

### Automatic translation and exceptions

Automatic translation is off by default. Enable **Auto-translate** next to a site's domain to translate new paragraphs as you scroll. **Show original** pauses automatic translation on the current page. Choose **Resume on this page** to resume. For a lasting change, use the site switch or add, find and delete rules in **Settings → Sites**. Site changes save immediately.

- Page rules apply to a domain and its subdomains. You can paste a URL. Lens keeps only its hostname. In the example below, `example.com` translates automatically, while the more specific `news.example.com` stays in its original language.
- Selection toolbar exceptions use an exact origin, including scheme and port. With **Manual**, select text and choose **Open selection toolbar** from the context menu. **Off** leaves `Alt+S` available.

![Sites with an automatic translation rule, a subdomain exception and a manual selection toolbar for an HTTPS origin](docs/images/site-rules-en.png)

## PDFs, scans and screenshots

Choose **PDF & image reader** in the popup, then open or drop a PDF up to 100 MB or an image up to 24 MB. For recognized PDF links the popup offers **Open this PDF in Lens**. Save restricted files locally before opening them.

- **PDFs with selectable text** support clicking a paragraph or choosing **Translate page** for the current page. Use the left and right arrows to navigate, enter a page number and press Enter, or click the zoom percentage to fit the width.
- **Scans and images** use local English, Simplified Chinese or Japanese recognition. Choose **Recognize text** on a scan, or **Scan this page** for images on a page with text. Right-click an image on a website and choose **Read and translate image**. By default, recognition triggers translation. To review text first, enable **Review recognized text before translating images or scanned pages** under **Translate → Model requests and OCR**.
- **Pasted screenshots** always wait for review. Edit the recognized text, then press `Ctrl+Enter` or `⌘+Enter`. Use **Cancel** or Esc to stop. The language beside the result applies to this file only. Opening another file restores your reading language.

![A paragraph selected in a PDF, with the original layout on the left and an editable source, language selector and translation on the right](docs/images/pdf-reader-en.png)

<details>
<summary>See a scanned page after recognition</summary>

![The reader recognizes three lines in an image and shows an example translation below the editable text](docs/images/scan-en.png)

</details>

Screenshots use sample pages, a custom PDF and illustrative translations. Results depend on image quality, language pair and engine.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Missing manifest | Extract the built ZIP and select the folder directly containing `manifest.json`. For a source checkout, build it and choose `dist/`. |
| No translation appears | Refresh the tab and try a regular paragraph in another language. Lens skips text it recognizes as the target language by default. Chrome internal pages and the Web Store restrict extensions. |
| Language pack stalls | Check your connection, Chrome version and device policy. Test another pair or select a model manually. Lens does not switch to a cloud provider automatically. |
| `401`, `403` or model missing | Verify account permissions, provider, API key and model ID. Check allowed origins for Ollama. Save after testing. |
| Local connection fails | Start the server, check its port and verify the displayed request path. Use the final API address. Model requests reject redirects. |
| `429` or timeouts | Reduce concurrency under **Translate → Speed & concurrency**. For a local model, start with 1 and increase the timeout if the model takes time to load. |
| Empty recognition result | Check the recognition language or try a clearer PNG or JPEG. For inaccessible web images, paste a screenshot or open a local file. |

## Data and permissions

- **Chrome on-device translation** runs locally. Chrome downloads its language packs. PDF parsing and OCR run locally too. When fetching an online file, the reader contacts its source without browser login credentials.
- **Configured models** receive the text to translate, target language and applicable terms directly at the endpoint you choose. For images and PDFs, the provider receives extracted or selected text. Under **Translate → Model requests and OCR**, you can independently disable page context (title, hostname and the sentence around a selection) and long-page terminology. The latter can send an additional sample of up to 5,500 characters to extract a topic and up to 12 terms.
- **Contact details** matching common email and phone formats are masked by default and restored in their corresponding translations. Pattern matching cannot catch every personal detail. Choose an appropriate local engine and review sensitive text before translating.
- **Storage** stays in the current browser profile. The extension stores the API key locally and makes model requests in its background worker. Translation caching defaults to 30 days and 8,000 entries. Inspect usage, disable caching or clear it under **Translate → Cache**.
- **Backup** exports saved preferences and site rules. It omits cached translations and excludes the API key by default. Explicitly including the key writes it in plain text. Review the provider, key handling and automatic translation rules before confirming a replacement. On a new device, re-enter your key. Check endpoints, terms and domains before sharing a backup.
- **Permissions** let Lens read HTTP and HTTPS pages, display translations in the current tab, reach the selected provider, show context menus and the side panel, and store preferences and a larger local cache. [View the manifest](static/manifest.json)

## Build from source

Use [Node.js](https://nodejs.org/en/download) 22.13 or later. CI uses Node.js 24. Run these commands at the repository root.

```sh
npm ci
npm run check
```

`check` runs type checking, unit tests and a production build. Load `dist/` as an unpacked extension. For development, use `npm run watch`, reload Lens on the extensions page and refresh your test tab.

```sh
npx playwright-core install --no-shell chromium
npm run test:browser
npm run package
```

The browser tests use a temporary profile, sample pages and a loopback model fixture. No personal keys are needed. You can also set `CHROMIUM_PATH` to the executable for Chromium or Chrome for Testing. Packaging rebuilds the extension, compares every ZIP entry with `dist/` and prints the SHA-256 digest. CI tests the extracted archive.

To contribute a site profile, edit [siteProfiles.json](src/features/translate/content/siteProfiles.json). Use `host`, `path`, `include` and `exclude` to identify the site, URL path, content and exceptions. Include a reproducible URL and the expected behavior in your pull request.

[MIT license](LICENSE) · [Third-party components and licenses](THIRD_PARTY_NOTICES.md)
