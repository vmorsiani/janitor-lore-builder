---
title: Share a world, or get one
description: Copy a world that someone shared, or publish your own with git
since: "0.3"
---

# Share a world, or get one

## Get a world from a link

Someone gave you the address of a world on GitHub, such as `https://github.com/name/repo`:

1. On the start screen, or in the menu at the top left, choose **Get a world from a link**.
2. Paste the address, and click **Get it**.

![The window to get a world from a link](images/get-world.png)

You get your own copy, in a new folder. You need no account. To try it, use the address of Lore Builder itself, `https://github.com/vmorsiani/lore-builder`: it contains the demo world.

Your copy does not follow its author. To get their changes, get the world again: it goes to another folder, and yours is not touched.

## Share yours with a friend

The simple way: zip the folder of your world and send it. The start screen shows where that folder is. Your friend extracts the zip, then uses **Open existing world**.

This zip contains everything, with your drafts, your trash can and your backups.

## Publish with git

This part is for people who know **git** a little. It keeps a copy of your world online, for you or for everyone.

### Once, to set it up

1. Install [git](https://git-scm.com), and tell it your name in a terminal. The people who can read your repo see this name and this email. GitHub can give you an address that hides yours, in its settings, under **Emails**.

       git config --global user.name "Your name"
       git config --global user.email "you@example.com"

2. Create an empty repo, on GitHub or elsewhere.
3. Check that git can sign in: `git ls-remote` with the address of your repo must end without an error. Lore Builder signs in the same way, and never sees your password.
4. In Lore Builder, open the menu at the top left, **Settings…**, **Git**, and paste the address.

### Then, each time

Choose **Publish…** in the menu at the top left. The window shows each file that goes out, and whether the repo is public. Nothing is sent before you click **Publish**.

![The Publish window: the repo is public, and the files that go out are listed](images/publish.png)

### Private or public?

A repo is public or private as a whole.

- **To keep a copy of all your worlds**, use one **private** repo in the settings. Each world gets its own folder there.
- **To share one world**, give it its own **public** repo, in **World settings…**, in the menu at the top left. Then give its address to anyone.

> **What you publish stays in the history of the repo**, even if you remove it later. Do not publish what must stay private.

### Good to know

- The trash can, the backups and the exports are never sent.
- Drafts are only sent to a private repo, unless you tick **With the drafts**. Untick **With the bots** to keep your bots for you.
- If the repo changed since the last time, for example from your other computer, Lore Builder puts both sides together, after a backup of your world. If the same lines changed on both sides, nothing moves, and it tells you which cards.
- On a second computer, first copy the latest version of the world there. Otherwise, **Publish…** warns you that it would replace the one that is online.
