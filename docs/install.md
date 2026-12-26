---
title: Install and start
description: Download Lore Builder and start it on Windows, Mac or Linux
---

# Install and start

There is nothing to install: you download a zip, open it, and double-click a file.

## 1. Download the zip for your computer

Open the [latest version](https://github.com/vmorsiani/lore-builder/releases/latest). Under **Assets**, click the zip whose name ends with your system:

| Your computer | The zip |
|---|---|
| Windows | `windows` |
| Mac with an Apple chip (M1 or later) | `mac-apple-silicon` |
| Mac with an Intel processor | `mac-intel` |
| Linux | `linux` |

On a Mac, the Apple menu > **About This Mac** says which one you have.

> **How well is it tested?** Each version is started automatically on Windows, Linux and a Mac with an Apple chip before it is published. Mac is much less used by hand, and nobody has tested the Intel Mac zip yet. If it does not start on yours, please [tell us](https://github.com/vmorsiani/lore-builder/issues).

## 2. Extract the zip

Extract the whole zip first. Lore Builder does not work from inside it. On Windows, right-click the zip, then **Extract All**. Put the folder where you like, for example in your documents.

## 3. Start it

### Windows

Double-click `start.bat`. The first time, Windows may show **Windows protected your PC**: click **More info**, then **Run anyway**.

### Mac

Double-click `start.command`. The first time, macOS blocks it:

1. Open **System Settings**, then **Privacy & Security**.
2. Scroll down and click **Open Anyway**.
3. If macOS then blocks `node` too, do the same for it.

### Linux

Right-click `start.sh`, then **Run as a program**. In a terminal, `./start.sh` does the same.

> **Why these warnings?** Windows and macOS show them for any program whose author has not paid for a certificate. The code of Lore Builder is public, so anyone can check it.

## 4. Two windows open

- A **small black window**, which runs Lore Builder. Keep it open while you work, and close it when you are done.
- A **page in your browser**, where you do everything.

![The start screen: create a new world, open one, get one from a link, or explore the demo world](images/home.png)

If the page does not open by itself, the small window gives its address. It is usually <http://localhost:4545>.

## Updating

1. Close the small window.
2. Delete the old Lore Builder folder, and extract the new zip.

Your worlds are in another folder, so they stay, and so do your settings. Only if you come from version 0.2 or earlier and changed the file `config.yaml`: copy it from the old folder to the new one before you start.

The version you have is at the top right of the page.
