# Lore Builder

Write your lorebook card by card, for [JanitorAI](https://janitorai.com) and [SillyTavern](https://github.com/SillyTavern/SillyTavern), in a page that runs on your own computer. Free and unofficial, not affiliated with either.

**[Read the guide](https://vmorsiani.github.io/lore-builder/)** · **[Download](https://github.com/vmorsiani/lore-builder/releases/latest)** for Windows, Mac or Linux

![The editor: the tree of cards on the left, the open card in the middle, the simulator and the checks on the right](docs/images/tree.png)

- **A real tree** instead of a flat list: a town contains its harbor, the harbor its inn. Each entry is a readable Markdown file.
- **A simulator** shows which cards a message triggers, and why. Checks warn about what could go wrong.
- **Back and forth with JanitorAI**: every setting is kept, and if a text changed on both sides, you choose.
- **SillyTavern too**, for the lorebook and for the characters you chat with.
- **Optional: AI drafts a card** from your idea, with your own API key or a model on your computer.
- **Get a world from a link**, or publish yours with git.
- **No account and no database**: your worlds are folders on your computer.

## Start

Get the zip for your system from the [latest release](https://github.com/vmorsiani/lore-builder/releases/latest), extract it, and double-click `start.bat` (Windows), `start.command` (Mac) or `start.sh` (Linux). The [guide](https://vmorsiani.github.io/lore-builder/install.html) explains each step, and the warnings of Windows and macOS.

A question or a bug? See [Something doesn't work?](https://vmorsiani.github.io/lore-builder/help.html), or [open an issue](https://github.com/vmorsiani/lore-builder/issues).

## For developers

Requires Node.js 22.2 or later.

    npm install          # also compiles the tool
    npm run demo         # opens the demo world in the browser
    npx lore start       # opens the last world, or the start screen
    npm test

The [technical reference](docs/reference.md) describes the files, the settings and the command line. The guide is in `docs/`, and GitHub publishes it at every push: a change in the tool and its page of the guide go together. [ROADMAP.md](ROADMAP.md) says what comes next.

TypeScript without a framework or a bundler. `src/core` holds the logic shared by the command line (`src/cli.ts`) and the local server (`src/server.ts`); `src/web/app.ts` is the page.

`npm run package` builds the ready-to-run zips in `release/`. To publish a new version:

    npm version minor        # or patch; updates package.json, commits and tags
    git push --follow-tags

GitHub Actions then builds the zips, starts them on Windows, macOS (Apple silicon) and Linux, and publishes the release if everything works.

## License

[Beerware](LICENSE): do whatever you want with it, and if we meet some day, you can buy me a beer. 🍺
