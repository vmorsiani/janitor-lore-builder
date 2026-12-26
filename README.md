# lore-builder

Manage a [JanitorAI](https://janitorai.com) lorebook as a folder of Markdown cards instead of one flat JSON file, with a local web editor. This is an unofficial tool, not affiliated with JanitorAI.

![The editor: the tree of cards on the left, the open card in the middle, the simulator and the checks on the right](docs/images/tree.png)

- One readable file per entry, in a real tree: a faction can contain characters, a character items, a location other locations... JanitorAI only has a flat list
- An editor with a card tree, live checks and a simulator that shows which entries a message triggers
- Bots next to the world: write the character you chat with, field by field, then copy it or download it for SillyTavern
- Export to SillyTavern too, as a World Info file
- Import and export of the JanitorAI JSON that keeps every setting of your entries: ids, activation scripts, and even the settings this tool does not know
- Optional: AI drafts a card from your idea, with your own API key or a model on your computer
- Get a world that someone shared from its link, or publish yours with git
- No database and no account: it reads and writes your files, and only listens on your own machine, unless you let other devices in

**Type a message to see which entries it triggers, and why:**

![The simulator lists the entries triggered by a message, with the matching keys and their size in tokens](docs/images/simulator.png)

**Edited the same card here and on JanitorAI? You choose what to keep:**

![An import shows both versions of a text side by side, with the differences underlined](docs/images/import.png)

**Write the characters you chat with too, and take them to SillyTavern with their lorebook:**

![A bot, field by field, each with its size in tokens and a Copy button](docs/images/bots.png)

## Download

No installation needed: get the zip for your system from the [latest release](https://github.com/vmorsiani/lore-builder/releases/latest), extract it, and follow `START-HERE.txt`. In short: double-click `start.bat` (Windows) or `start.command` (Mac), and the editor opens in your browser.

Windows and macOS warn about it the first time, because the zips are not signed. `START-HERE.txt` explains what to click. Your worlds are kept in their own folders, so updating the tool does not touch them.

Found a bug? [Open an issue](https://github.com/vmorsiani/lore-builder/issues) with the version, which is at the top right of the page and in the small window that starts the tool.

## Quick start for developers

Requires Node.js 22.2 or later.

    npm install          # also compiles the tool
    npm run demo         # opens the demo world in the browser

Or start without a world, and create or open one in the page:

    npx lore start

The same tool from the command line:

    npx lore check  ~/my-world                    # consistency checks
    npx lore build  ~/my-world                    # cards -> dist/lorebook.json
    npx lore sim    ~/my-world "a message"        # which entries trigger, and why
    npx lore import ~/my-world export.json        # JanitorAI JSON -> cards

## The editor

The first time, choose **Create new world** or **Open existing world**. **Explore the demo world** opens a small finished world, to see what the tool does: it is your own copy, in `world-builder/Saltmere demo` in your home folder, so try anything. Delete that folder to start the demo again. Later, the last world opens by itself. The menu under the world's name, at the top left, has everything else: new and recent worlds, a full check, the settings, the backups and the import.

To start from an existing lorebook, create a world, then use **Import JSON**: paste the JSON from JanitorAI's `<>` view, or load a file. Each card goes to the section of its type, which is its JanitorAI tag. Cards without a tag arrive in the inbox, at the bottom of the tree. Then drag the cards into each other to build your tree. Texts and ids are not changed, except that a card gets an automatic list of what is inside it at the end, `{{children}}`, as soon as there is something. If its text already listed it by hand, remove that part.

The tree is only for you: JanitorAI still gets a flat list, and its keywords decide what triggers. Any card can contain cards of any type, at any depth, and each card is in one place only. Its emoji shows its type. The sections, one for each type, hold the cards that are not inside another one. **Characters** and **Locations** are always there, the + of the world adds another section, and an import adds the ones it needs.

- The **+** of a section adds a card of its type. The **+** of a card adds one inside it, and asks for its type.
- **Drag a card onto another one** to put it inside, with everything it contains. Its type does not change.
- **Drag it onto the name of a section** to take it out of the tree. It gets the type of that section.
- **Type** and **Place in the tree**, in the card, do the same without dragging.
- The arrows close a card or a section, and the one next to the filter closes them all. The filter shows the matching cards with the ones that contain them.

`Ctrl+S` saves the open card. The checks and the simulator use your unsaved text.

**Drafts** are cards you are not ready to publish. They are exported with `enabled: false`, so nothing is missing from the JSON but they never trigger. Create one with the +, or drag a card there. To publish it, drag it to a section or to a card, change its place, or turn it on, which sends it to the inbox. It is always enabled once it leaves the drafts. If a draft was enabled on JanitorAI, the next import asks whether to publish it. The inbox is only for sorting, its cards are exported like the others.

The **Enabled** switch of a card turns it off without moving it, to try things out: it is greyed out, exported with `enabled: false`, and leaves the list of the card that contains it. A card that is off turns off everything inside it too, but each one keeps its own switch: when the card comes back on, the ones you had turned off yourself stay off. If a card was turned on or off on JanitorAI, the next import does the same here, or asks if you had also changed it.

Files may change on disk while the editor is open: the page follows, and asks what to do if you were editing the same card. **Remove** asks what to do with the cards inside: remove them too, or move them to the inbox. Removed cards go to the **Trash can**, at the bottom left, where you can restore them, with what was inside, or empty it for good. On disk, it is `.trash/` in the world's folder, and it is never exported.

**Back up world**, in the menu, copies the whole world to `.backup/` in its folder, under the date and time. **Restore backup…** lists these copies by date and puts the world back as it was, after a copy of its current state, so that you can always come back. The export history and the trash can are restored too. Backups are never exported. They stay on the same disk: copy them elsewhere to be safe.

**Delete world…**, in the menu, asks for the name of the world first. Its files are moved to a `Deleted worlds` folder next to it, with its backups, and nothing is erased: **Deleted worlds…**, in the menu and on the start screen, brings a world back. Only what this tool made is moved, so any other file in the world's folder stays where it is. To free the space, delete the folder in `Deleted worlds` yourself.

**Export to** offers two targets, each with **Copy to clipboard** and **Download**:

- **JanitorAI**: the JSON to paste in its `<>` view.
- **SillyTavern**: a World Info file, to import from its World Info panel, which only takes a file. Take the one whose name ends with `SillyTavern`: with the JSON of JanitorAI, SillyTavern reports no error but shows an empty world. Activation scripts and placement have no equivalent there, and the editor lists the cards concerned. An option lets the text of a card trigger other cards: a card with a list can then bring everything in it. This export is one-way: importing from SillyTavern is not supported.

`{{char}}` and `{{user}}` are the same on both sides. The pronouns of JanitorAI, `{{sub}}`, `{{obj}}`, `{{poss}}`, `{{poss_p}}` and `{{ref}}`, are not: after an export, for a world as for a bot, the editor lists where they are. Replace them with words, or use the [SillyTavern-Pronouns](https://github.com/SillyTavern/SillyTavern-Pronouns) extension with its JanitorAI compatibility macros. It needs SillyTavern 1.17 or later, with the Experimental Macro Engine turned on.

### Bots

The **Bots** tab, above the filter, holds the characters you chat with. A bot is not part of the lorebook: the model gets it with every message, while a card only comes with its keys. A world can have any number of them, or none.

- The fields have the names that SillyTavern gives them, each with its size in tokens and a **Copy** button. The total at the top is what every message costs.
- **Make a bot from this card**, on a character card, starts the description with the text of that card.
- **Make a character from this bot** does the opposite: the character joins the world, for your chats with the other bots. The new card gets the name and the description of the bot, once: shorten it to what the others know about them, and add its keys. Later changes on one side do not reach the other.
- **Character's Note** is for what the model must keep in mind in a long chat, such as the pace, or when to stop and let you answer. SillyTavern puts it again near the latest messages at every reply. **Insert a starter note** gives one that suits most bots, to adapt. It is `character_note` in the file.
- **Recommended persona** tells people who the bot is written for, if you want: they are free to play someone else. **Insert an outline** gives lines to fill in, and those left empty are not exported. The export to SillyTavern adds it at the end of the Creator's Notes, which people see and the model does not get. It is `recommended_persona` in the file.
- Drop an image on the bot, PNG, JPEG or WebP, to make it its avatar.
- **Export to SillyTavern** makes a character file, with the lorebook inside if you want: a PNG to drag onto the SillyTavern page, or a JSON if the bot has no image. Anyone who gets the file can read all that is inside. SillyTavern then offers to import that lorebook when you open the character.
- **To update a bot that is already in SillyTavern**, and keep its chats, open the character there and choose **More… > Replace / Update > Replace with File**. Then choose **Import Card Lore** in the same menu: until then, the character has no lorebook. What you changed in this character in SillyTavern is lost.
- **Leave out this bot's own card**, in that export, is on by default when there is a card about the same character: one made from the bot, or that the bot was made from, even if you rename them, or else one with the same name: the description of the bot already says who the character is, so their card would only repeat it. The card stays in the world, and those inside it are still exported. This lorebook is then named after the bot too, so that SillyTavern does not replace the whole world with it.

Bots are included in the backups, and a removed one goes to the trash can.

## Write with AI

Optional: without it, nothing changes and no text leaves your computer. **Write with AI**, at the top of a card, drafts its text from an idea in one sentence, or changes the text that is there. A character or a location is written in sections, such as Overview and Atmosphere: untick **Organize into sections** to keep plain text. It also proposes a short description and more keys, with a warning on those that may trigger too often: tick the ones you want. The suggestion is shown next to the current text. You can edit it, ask again, or take it with **Use this**, which puts it in the form. As with any change, it is only in the file once you **Save**.

**Language**, in **World settings…**, is the one AI writes in, for the text, the short description and the keys. The same list in **Write with AI** changes it for one card. **Auto** follows the text of the card, or else what you ask, and the rest of the world last. With another choice, a text in another language is translated. The headings of the sections stay in English, because the editor recognizes them. A bot can read cards in one language and answer in another, but a key only works in the language of the chat: choose the one you chat in.

To set it up, open **Settings…** in the menu at the top left, then **AI**:

- **Provider**: [OpenRouter](https://openrouter.ai), which gives access to many models with one key, some of them free. Or any other one that speaks the format of OpenAI, including a model on your own computer, with Ollama (`http://localhost:11434/v1`) or LM Studio (`http://localhost:1234/v1`).
- **API key**: it is saved in `ai.json`, in the folder `.lore-builder` of your home folder, readable, so keep that file to yourself. It is never in a world, a backup or an export, and the page never gets it back. Set a spending limit at the provider.
- **Model**: its name at the provider. **Test** sends it a very short question.

What is sent: your request, the card, the cards that contain it, the card of the world, and the short description of the cards that are mentioned, or the start of their text. The window shows that text before you send it. The provider may charge for each request, and has its own rules on what it keeps and on what may be written.

## Share a world, or get one

### Get a world from a link

**Get a world from a link**, on the start screen and in the menu, takes the address of a public repo on GitHub, such as `https://github.com/name/repo`, and gives you your own copy of the world, in a new folder of `world-builder` in your home folder. No account is needed, and git neither. If the repo has several worlds, you choose one. The address of a folder of the repo works too.

Your copy does not follow its author. To get their changes, get the world again: it goes to another folder, and yours is not touched.

### Publish with git

Optional, and for those who know git a little. **Publish…**, in the menu of a world, sends it to a git repo, on GitHub or any other host, to keep a copy elsewhere or to share it. The cards are Markdown files, so they can be read on the site of the repo.

1. Install [git](https://git-scm.com) if you do not have it, and tell it your name once. Readers of the repo see this name and email. GitHub gives an address that hides yours, in its settings, under **Emails**.

       git config --global user.name "Your name"
       git config --global user.email "you@example.com"

2. Create an empty repo on the site of your host, private or public.
3. Check that git can sign in, with an SSH key or over https: `git ls-remote <address of the repo>` must end without an error. Lore Builder signs in the same way, and never sees your password or your token.
4. Put the address in **Settings… > Git**. Each world goes to its own folder in this repo.
5. Choose **Publish…** in the menu of the world. It shows whether the repo is public, and each file that goes out. Nothing is sent before you confirm.

**A repo is public or private as a whole.** Keep the one of the settings private, as a copy of all your worlds. To share a world, give it its own public repo, in **World settings…**: it is then at the top of that repo, and anyone can get it from its link.

- **What is sent**: the cards, the settings of the world, and the bots if you leave **With the bots** ticked. The trash can, the backups and the exports are never sent.
- **Drafts** are left out by default, except in a private repo. **With the drafts** changes it for this world.
- **What was published stays in the history of the repo**, even after you remove a card or a bot. Do not publish what must stay private.
- **If the repo changed in the meantime**, for example from your other computer, both sides are put together, and the world is backed up before it changes. If the same lines changed on both sides, nothing moves, and the cards are listed: change one side, or take yours.
- On a second computer, the first **Publish…** finds a world that it does not know in the repo, and asks before it replaces it. Copy the latest version of the world there first.

Your worlds stay where they are, without any git folder. Lore Builder has its own copy of the repo, in `.lore-builder/repos` in your home folder. Only the computer that runs Lore Builder can publish.

## From another device

By default, only your computer can open the editor. **Settings… > Network**, in the menu at the top left, changes this. A device that was refused is listed there, so that you can allow it in one click. Only the computer that runs Lore Builder can change the settings.

The same settings are in `config.yaml`, which you can also edit by hand. It is in the folder `.lore-builder` of your home folder, which is hidden on most systems: **Open folder** in the settings shows it, and the window of Lore Builder gives its path.

1. Set `listen: true` and start Lore Builder again. Its window shows the address to open on the other device.
2. Open that address there. The device is refused, and shows its own address.
3. Add that address under `whitelist`, or a range such as `192.168.1.0/24`, and start again:

       listen: true
       whitelist:
         - 192.168.1.20

If the page does not open at all, the firewall of your computer may be blocking the port, 4545 by default. `address` and `port` are in the same file.

An allowed device can do everything you can: change and delete your worlds, see the names of the folders of your computer, and use your AI provider if you set one up. Only add devices you trust, on a network you trust: the connection is not encrypted.

**Never open the port to the internet.** From outside, use a VPN, or a tunnel **that asks for a login**. Through a tunnel such as Cloudflare Tunnel, every visitor looks like the computer that runs the tunnel, so the whitelist stops nobody. Without a login, for example with Cloudflare Access, anyone could change or delete your worlds. Set up the login first, then add the name of the tunnel under `hosts`: other names are refused. If the tunnel runs on the same computer, `listen` can stay `false`.

An update keeps the settings. Until version 0.2, `config.yaml` was next to the start script. If you changed it, copy it next to the new one before you start it: Lore Builder brings it over, once.

## A world on disk

    my-world/
      world.yaml                            name and settings; makes the folder a world
      world/                                the cards, the only source
        _index.md                           the world itself (optional)
        characters/*.md                     one folder for each section
        locations/harbor.md                 a card...
        locations/harbor/*.md               ...and the cards inside it, which can have their own folder too
        items/*.md, factions/*.md...        the other sections
        _inbox/*.md                         imported, to be sorted
        _drafts/*.md                        exported as disabled
      bots/*.yaml                           the bots, one file each, and a .png of the same name for their image
      dist/lorebook.json                    the generated export for JanitorAI
      dist/sillytavern/*.json               the one for SillyTavern
      dist/ids.json                         the known ids
      dist/sync.json                        what was exchanged with JanitorAI, to merge online edits
      .backup/<date and time>/              the backups

See [demo/](demo) for a complete example. Keep your own worlds outside this repository.

## Cards

One Markdown file is one entry: a YAML header, then the text sent to the model.

| Field | Role |
|---|---|
| `name`, `keys` | name and trigger words |
| `summary` | its short description in the list of the card that contains it (directly in a section, of the world) |
| `rank` | its position in that list |
| `order` | position in the lorebook (becomes `priority` and `insertion_order`); without it, last |
| `secondary` + `logic` | secondary keys: `and_any`, `not_any`, `and_all`, `not_all` |
| `tags` | the first one is its type; implied by the section folder at any depth, only needed when different |
| `bots` | the files of the bots about the same character; not exported |
| `id` | assigned by JanitorAI and added by `import`; never write or change it |

Other JanitorAI fields (`probability`, `constant`, `enabled`, `activationScript`...) can be added as they are when they differ from the default.

No setting of an entry is lost on the way. Scripts, inclusion groups and extensions are kept in the card and exported unchanged. Fields that this tool does not know go under `janitor:` in the card and are exported exactly as they came. The editor shows them under **Advanced**. Only an entry with an empty text is left out of the export.

### Sections of a character or a location

A blank page is a hard start. In a character or a location, **Insert sections** under the text adds headings to fill in, without changing what is already written:

- a character: Identity, Appearance, Voice & behavior, Ties
- a location: Overview, Atmosphere, People, What happens here

They are ordinary Markdown headings (`## Identity`), and nothing makes you use them. One that you leave empty is not exported, and the editor reminds you what it is for.

### Cards that mention each other

Write the name of another card in a text, and the editor links them: **Mentions** and **Mentioned by**, under the text, open the other card. There is nothing to fill in, and nothing changes in the files or in the export. A nickname counts if it is one of the keys. The words too common to be a key are left out, and a key of one word only counts with a capital in the middle of a sentence.

When you rename a card, the editor shows where the former name still is in the other texts, and replaces it where you want.

### The list of what is inside

`{{children}}` is replaced with the enabled cards directly inside the card, with their `summary` if they have one, under the name of their type:

    Characters:
    - Ines Corran: Bookkeeper of the guild, who forgets nothing
    Locations:
    - Ticket booth: Painted hut at the end of the quay, open at dawn and at dusk

To choose what goes where, `{{children:character}}` lists only the characters, `{{children:location}}` only the locations, and so on with any type. A text can have several lists. In the editor, the **?** above the text explains them, and **Insert a list** under it writes them for you. The checks warn about a type that does not exist.

When a list has a single type, a line written just above it is used as the heading instead. In the card of the world, `{{children}}` lists all the cards directly in the sections, which can be long: a new world starts with `{{children:location}}`.

A card with cards inside always has a list: the editor and `import` add `{{children}}` at the end of the text, or before these sections, when there is none of either form. A card **without a text** is only a line in that list. **With a text and `keys`**, it is also an entry.

## Sections and tags

A section is a folder of `world/`, and it stands for a JanitorAI tag: moving a card to another section changes its tag, and changing its tag moves it. A card can have several tags. The first one is its type, the others are kept and exported as they are. "Important" and "Secret" only count when there is no other tag. A card inside another one stays there, whatever its tags.

A tag that this tool does not know gets its own section. Only the spelling of the tags `character` and `location` was checked in a real export. The others are assumed to be the names in JanitorAI's menu, in lower case; if your cards have another spelling, it is kept.

## Ids

JanitorAI recognizes an entry by its `id`. `import` and `build` therefore record the known ids in `dist/ids.json`.

- `check` and `build` fail if an id was changed, erased or is gone.
- `import` refuses a JSON with missing or duplicate ids, and stops if a local id was changed. Nothing is written in that case.
- For an intended deletion: in the **Checks** of the editor, choose **Yes, I deleted it**, or **Restore the card** if it is still in the trash can. From the command line, `lore build <world> --accept-ids` accepts all of them.

A new card has no id, which does not block the build:

1. Build, then upload the JSON to JanitorAI, which assigns the ids.
2. Download the JSON again and import it: each id is linked to its card, by name and then by text.

If JanitorAI changed a known id, the import stops; `import --accept-ids` accepts the new ones.

## Editing on JanitorAI too

You can upload the export, change entries on JanitorAI (scripts, for example), then import the JSON again: the cards are updated in place, wherever they are in the tree.

- Only the fields changed online are updated. What you changed here in the meantime is kept.
- If the same field changed on both sides, the editor shows both versions and asks. On the command line, use `--keep local` or `--keep online`. A text that you do not keep goes to the trash can.
- The card that comes with a new world is not asked about as long as you have not edited it: it takes what JanitorAI has. If that entry has no text there, the card keeps its own, because a card without a text is not exported.
- `{{children}}` and the lists of one type stay in place, unless the generated list itself was edited online: you are asked then too.
- If an entry's card is in the trash can, you are asked whether to restore it (on the command line, `--skip-trashed` leaves it there).
- Entries created online go to the section of their tag, or to `world/_inbox` without a tag. `import` never deletes a card, it only reports the ones missing online.

This relies on `dist/sync.json`. Without it, any difference is asked for, because nothing tells which side changed.

## Worlds from an earlier version

The first worlds used to have areas (`areas/<name>/_index.md`) with places (`poi/*.md`), and the lists `{{areas}}` and `{{pois}}`. They are converted the first time they are opened: areas and places become ordinary locations, still inside each other, and the lists become `{{children}}`, or `{{children:location}}` in the card of the world. Ids and settings do not change. A copy of the world as it was is kept in its `.backup/` folder, with the other backups. `layout` in `world.yaml` tells that it is done.

## Limits

The checks warn when a card is longer than 400 tokens. **Settings… > Cards** changes this limit for all the worlds, and **World settings…** for one of them (`max_tokens`, in `config.yaml` and in `world.yaml`).

Tokens are estimated (4 characters = 1 token), always on the text as the model gets it, with its lists. The simulator imitates JanitorAI without guaranteeing the same behavior: it does not run scripts, treats a key as plain text even if it is a regular expression, and ignores scan depth, `minMessages`, `probability` and the token budget.

## Development

TypeScript without a framework or a bundler. `src/core` holds the logic shared by the CLI (`src/cli.ts`) and the local server (`src/server.ts`); `src/web/app.ts` is the page.

    npm test

`npm run package` builds the ready-to-run zips in `release/`. To publish a new version:

    npm version minor        # or patch; updates package.json, commits and tags
    git push --follow-tags

GitHub Actions then builds the zips, starts them on Windows, macOS (Apple silicon) and Linux, and publishes the release if everything works.

## License

[Beerware](LICENSE): do whatever you want with it, and if we meet some day, you can buy me a beer. 🍺
