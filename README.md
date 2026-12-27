# Site Assistant

[Try the demo](https://site-assistant.bezrabotnyi.com/) · [Explore visitor goals (RU)](https://site-assistant.bezrabotnyi.com/landing) · [Setup (RU)](docs/setup.md) · [Product specification (RU)](docs/site-assistant.md)

Add a chat assistant to an existing website with one script tag. Visitors can ask how to use a form, follow a visible pointer, or have the assistant fill it in their current tab.

- No browser extension or remote browser needed.
- Visitors can stop an action, take over, or decline a proposed submission.
- Site owners can select a model, limit tokens and compare human and assistant clicks.

## Try it locally

From a checkout with a PostgreSQL database, Node.js 24, a current stable Rust toolchain, and Ollama serving `qwen3.5:4b`:

```sh
export DATABASE_URL="postgresql://site_assistant:password@localhost/site_assistant"
npm ci && cargo run --locked
```

Open [the local demo](http://127.0.0.1:37878/). The example UI is in Russian. Choose **Попробовать в чате**, then **Отправить**. The assistant fills in the example without saving it.

To use it on your own site, [configure the owner console](docs/setup.md), register the site's origin and copy its script tag into your page template.

## License and contributions

Site Assistant is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). Noncommercial forks, modifications and redistribution are welcome under its terms. Commercial use requires a separate license from the project owner. Third-party components retain their own licenses, including [BezBrowser (MIT)](vendor/LICENSE).

[Pull requests are welcome](CONTRIBUTING.md). Please read the contribution terms before submitting code.
