# Team chat

Team chat lets you talk with your colleagues in Rukoo, next to your mail and calendar. A team gets a **workspace** on the server of your Rukoo account. In it you talk in **channels**, which are named conversations for a topic or a project, and in **direct messages** with one person or a small group. Messages arrive live, on your computer and on your phone.

Open it with the Chat tab in the title bar, or with `Ctrl+4`. Chat shows only when the server of your [Rukoo account](account.md) has team chat turned on, as the server at rukoo.io has, signed in or not: Rukoo asks the server at start and then every hour. When that first ask fails, for example because the network isn't up yet, Rukoo asks again after 15 seconds, a minute and five minutes, and also when the window gets focus, the computer wakes, the network comes back or the setup page opens. On a server you or your team runs yourselves, its operator turns it on ([Running your own server](account.md#running-your-own-server)).

Settings → General → What Rukoo shows can turn Chat off, and Mail, Calendar and Meet too for someone who only chats. A Chat that is off sends no notifications; your workspaces keep syncing. Without a mail account Chat is the tab you can use, so it stays on. See [Tabs](tabs.md).

Team chat doesn't need a mail account. With only a Rukoo account, Rukoo opens in Chat; Mail, Calendar and Meet ask you to add a mail account first.

Agents can be in channels too, as accounts of their own that answer when someone mentions them ([Agents in channels](#agents-in-channels)).

**The host can read your messages.** Team chat isn't end-to-end encrypted, unlike the records your Rukoo account syncs. Whoever runs the server can read and change what is written in its workspaces, direct messages included. Rukoo says who hosts a workspace before you join, in the conversation header of every direct message and in Workspace settings. [What the host can read](#what-the-host-can-read) has the details.

## Getting started

Team chat needs a Rukoo account. On the first start, below the mail providers, **Team chat** offers **Join with an invitation link** and **Sign in or create an account**. Signed out, Chat offers the same next to **Create an account** and **Sign in**, which open Settings → Rukoo account.

With an invitation link, Rukoo first checks that the link is for its server, then asks you to create a Rukoo account or sign in to yours. After that Chat opens with the Join dialog for the link. Rukoo keeps the link until you joined, chose **Cancel**, or the server says it no longer works, at most seven days, so a restart in between brings the Join dialog back.

Then either:

- **Make a workspace.** Give it a name, for example your team or company, and the name others see for you. You become its owner, and it starts with one channel, `general`.
- **Join one with an invitation link.** Choose **Join with an invitation link**, paste the link and choose **Continue**. Rukoo shows who invited you, whether as a member or a guest, how many channels you'll be in and until when the link works. Enter your name and choose **Join**. Rukoo opens the workspace's first channel.

You can be in several workspaces. The tile at the top of the sidebar shows the one that's open; click it to switch, or to make or join another.

## Invitation links

Owners and admins invite people with **Invite people** in the workspace menu.

1. Choose **Member** or **Guest**. Members see every channel the workspace can see and can join them. Guests see only the channels you pick.
2. Pick the channels the person joins, from the ones you manage, up to 20. A guest needs at least one. A member also lands in the workspace's default channel, normally `general`. When you manage no channel, Guest offers **New channel** instead.
3. Choose how long the link works: 1, 3 or 7 days. One day is the default.
4. Choose **Make link**, then **Copy link**, and send it to the person yourself, for example by email. The line under the link repeats the role, the channels and the expiry. Rukoo shows the link only this once: closing the dialog before you copied it asks first, and the invitation stays open until it expires or you withdraw it.

A link looks like `https://your-server/join#w=…&i=…` and works once. The part after `#` stays in the browser, so the server never sees it in its logs. **Open invitations** in the same dialog, and in Workspace settings, lists the links that still work, and **Withdraw** stops one.

Rukoo for desktop and Android doesn't open these links itself yet, so a link opens in a browser. What it shows there depends on the server:

- Where the account server runs behind Rukoo's website (`website/`), as rukoo.io does, the website sends the link on to Chat in the browser at `/app/`. The person creates a Rukoo account or signs in there, and the Join dialog opens with the link filled in, without installing anything. [In a browser](account.md#in-a-browser) says what the browser keeps. The website does this only when the account server marks its invitation page with `X-Rukoo-Workspace-Invite`, so an account server deployed before that header keeps showing its own page.
- A server you run from `server/` alone, without the website in front of it, shows a page that explains what to do: install Rukoo, then paste the page's address into Chat's Join dialog.

**A colleague without a Rukoo account** can use the link to sign up, with **Join with an invitation link** on the first start or in Chat. On a server where new accounts need an invite code, an invitation link works as the code, also when pasted into the invite code field of Settings → Rukoo account. Each link makes one account. After the sign-up Chat opens the Join dialog with the link filled in, also after a restart. The server's operator can turn this off, and then only their own invite codes work.

Rukoo joins workspaces only on the server of your own Rukoo account. A link for another server gets "This invitation is for …" and nothing happens. rukoo.io used to be called rukoo-account.bvdm.ai, and both names reach the same server: a link made with either works on a Rukoo that uses the other, and new links use rukoo.io. Rukoo keeps that list of names itself, so another server can't claim rukoo.io's links by naming rukoo.io as its home.

After your first workspace, the bottom of Chat's sidebar names Rukoo's other apps once: Rukoo for Android and Rukoo Voice. Close it with ×; it doesn't come back.

## Channels

The sidebar lists the channels you're in, by name, and below them your direct messages.

- **Make a channel** with the plus next to Channels. Pick who can see it: **Everyone in** the workspace, so members can find it and join, or **Only people you add**, so everyone else can't see its name. You can't change that later. Guests can't make channels.
- **Browse channels** lists the channels you can join, with a search field. Opening one you're not in shows a bar with **Join**. Joining lets you read its earlier messages too.
- Each channel has **managers**. Whoever makes a channel manages it. Managers add people, make others manager, rename the channel, take people out and archive it. An owner or admin who can see a channel can archive it too. Only an owner or admin can add a guest.
- **Leave channel** is in the channel's More menu. A visible channel you can join again from Browse channels; a private one needs someone to add you again, and the agents you sponsor leave it with you, also when it is archived. If you're its only manager and others are still in it, Rukoo asks you to pick a new manager first. The last person to leave archives the channel, and every agent in it leaves too. In each of these cases the confirmation names your agents that go ("Your agent Clark leaves with you"). When Rukoo can't load the channel's members, it says "Any agents of yours in this channel leave with you" instead, and you can still leave.
- **Archive channel** stops all posting. Its members can still read it until the workspace's retention removes it. You can't undo an archive.

Channel names are 1 to 80 characters on one line, shown as typed with `#` in front. Two visible channels can't share a name, ignoring upper and lower case.

## Direct messages

**New message** in the sidebar, or `Ctrl+N` in Chat, starts a conversation with 1 to 7 other people, so 8 at most with you. Pick them in the To field. If you already have an open conversation with exactly those people, the button says **Open conversation** and opens it. A new conversation opens at once for everyone in it, without a request to accept.

- Direct messages are for owners, admins and members. Guests can't start one or be added to one; they talk in channels.
- A conversation keeps its people. To talk with a different group, start a new one.
- **Close conversation** in the More menu closes it for everyone in it. They can still read it but nobody can post in it again. To stop notifications only, use **Mute**.
- A conversation also closes when someone in it leaves or is removed from the workspace, deletes their Rukoo account or becomes a guest. A closed conversation keeps its history, dimmed at the bottom of the list. Its bar offers **Start a new conversation** with the same people, and **Remove from list**, which takes it off your list; you can't read it after that.
- You can start 20 new conversations a day. Opening one you already have doesn't count.

## Messages, threads and mentions

Type in the box under the conversation and press `Enter` to send. `Shift+Enter` starts a new line. A message can be 16 KiB of text, a few thousand words, and mention 32 people at most.

- **Mentions.** Type `@` and pick a person from the list. They get a notification and the message is marked for them. Typing an `@name` by hand without picking doesn't notify anyone.
- **Threads.** Hover over a message and choose **Reply in thread**. The thread opens beside the conversation, or over it in a narrow window. Replies show only in their thread, not in the conversation. The message they answer shows how many there are and when the last one came, with a dot while some came since you last read the conversation; clicking that line opens the thread, and the dot goes once the thread showed them in view while Rukoo's window had focus: replies below or above what the thread shows stay new until you scroll to them. When that line is out of view, a pill at the top of the conversation says so, such as "2 new replies in a thread" or "5 new replies in 3 threads", and opens the thread with the oldest of them. The dot and the pill are for this visit, like the New line: they aren't kept or synced. A reply of yours that waits for a connection or was refused shows in its thread, and the line under the message it answers says "1 reply not sent", also when that message was removed, so you can retry or discard it there. When the server no longer keeps a thread's first message but still keeps its replies, a row where it was says "This message is no longer kept", with the line that opens the thread.
- **Removing.** You can remove your own messages, also in a closed conversation. A channel manager can remove anyone's message in that channel, and an agent's sponsor the agent's replies. Rukoo asks first. The message is replaced by "Message removed" for everyone, and its files, link previews and reactions go with it.
- **Offline.** Messages you send without a connection wait and go out once Rukoo reconnects. A message that can't be sent says why and offers to try again or discard it. Unsent text stays as a draft in each conversation, also after a restart.

### Message actions

Pointing at a message shows a small bar at its top right with **React**, **Reply in thread** and **More**. More holds **Copy text**, **Mark unread**, **Message** the author in a direct message, **Block** and **Remove message**, as far as they apply. A right click on the message, or `Shift+F10` on a selected one, opens the same menu. With the keyboard, move to a message with the arrow keys and press `Tab` to reach its bar, then its files, previews and reactions.

### Formatting

Messages understand a small set of Markdown, and show it formatted:

| Write | Shows as |
| --- | --- |
| `**bold**` or `__bold__` | **bold** |
| `_italic_` or `*italic*` | *italic* |
| `~~struck~~` | struck through |
| `` `code` `` | inline code |
| `[label](https://…)` | a link named label |
| Lines starting with `- `, `* ` or `+ ` | a bulleted list; indent two spaces to nest, up to three levels |
| Lines starting with `1. ` | a numbered list |
| Lines starting with `> ` | a quote |
| A line of three backticks before and after | a code block |
| `# `, `## ` or `### ` at the start of a line | a heading |

A backslash before a character shows it as typed, so `\*not italic\*` keeps its stars. Addresses in the text become links on their own. The message keeps the markers, so someone on an older Rukoo sees `**bold**` as written.

The **Aa** button under the text shows a formatting bar with the same styles. They also have shortcuts, the same as Slack's: `Ctrl+B` bold, `Ctrl+I` italic, `Ctrl+Shift+X` strikethrough, `Ctrl+E` code, `Ctrl+Shift+U` link, `Ctrl+Shift+8` bulleted list, `Ctrl+Shift+7` numbered list, `Ctrl+Shift+9` quote and `Ctrl+Alt+Shift+C` code block. With text selected they wrap it, or take the style off when it's there already; without a selection they put in the markers with the cursor between.

### Emoji and reactions

The smiley button under the text opens the emoji picker: search by name, pick from Recently used or a group, and choose a skin tone with the hand at the top. The icons under the search field jump to a group; the emoji you click goes in where the cursor was in the message, and you type on from there. The arrow keys move through the emoji and `Enter` picks one. In the text, `:` and two letters of a name, such as `:thu`, open a list of matching emoji; typing a whole code such as `:tada:` turns it into the emoji. Recently used emoji and the skin tone are kept on this computer.

**React** on a message's bar puts an emoji under it. Each emoji shows once with how many people chose it, tinted when yours is among them; pointing at it names who reacted. Clicking it adds or takes back your reaction, and the smiley button after the reactions adds another. A message can hold 20 different emoji. Reactions never notify anyone and don't count as unread.

### Files and images

Attach files with the paperclip under the text, by dropping them on the conversation or the thread, or by pasting a copied file or screenshot. Each file uploads right away and shows above the text with its progress; a file that fails offers **Retry**, and the cross takes a file off. **Send** waits until every file has uploaded, and a message can be just files without text.

- A message holds up to 10 files of at most 25 MiB each, unless the server sets another limit.
- Images show in the message: one at its own shape, two to four in a grid, more with "+n" on the fourth. Clicking one opens it large, with **Open** and **Save**; the arrow keys step through the message's images and `Esc` closes it.
- Other files show as a card with their kind, name and size. Clicking the card opens the file in its app; the download button saves it where you choose. In the browser, **Open** shows an image in a new tab and downloads any other file, and saving is the browser's download ([In a browser](account.md#in-a-browser)).
- A draft keeps its uploaded files for an hour. A draft opened later than that says how many files you need to attach again.

Files need a server that stores them. Without that, the paperclip doesn't show and dropped or pasted files are left alone. The server at rukoo.io doesn't store files yet.

### Link previews

When a message holds a web address, the server fetches the page and adds a preview under the message: the site, the title, a short description and the page's image, for up to three addresses. Clicking the preview opens the page in your browser. The author can remove a preview with the cross on it, and so can an agent's sponsor on the agent's replies. That message gets none again. The server fetches the page, not your computer, so the site sees the server's address instead of yours. On a server that doesn't store files, such as rukoo.io for now, a preview comes without the image.

## Unread, notifications and mute

- A channel with unread messages shows bold with a count. A channel where someone mentioned you, and a direct message with unread messages, shows an accent badge with the count.
- The Chat tab in the title bar shows the number of mentions and unread direct messages in all your workspaces, or a dot when only channels have unread messages. The taskbar badge counts mail only.
- Rukoo marks messages read as you scroll past them while its window has focus. Replies count as unread too, and scrolling past the message before them reads them with it, as when they showed in the conversation; the dot and the pill say they came. **Mark as read** in the More menu, or `Shift+Esc`, marks the whole conversation read. A read on your phone counts here too.
- **Mark unread** in a message's More menu makes that message and everything after it unread again: the New line moves there and the badge comes back, also on your other devices. The conversation then stops marking messages read until you open it again, so it stays unread while it's on screen.
- Rukoo notifies you of new direct messages, of mentions and of replies to your messages, such as "Olga replied: I do", unless the conversation is on screen; there, the dot and the pill for new replies show a reply. That includes the first message of a direct message someone starts with you and a mention in a channel someone adds you to. Clicking a notification, or **Open**, opens the conversation at that message, and a reply in its thread. When you read the messages here or on another device, the notification goes away. **Settings → Notifications → Team chat notifications** turns these off.
- The server doesn't say whose thread a reply is in, so Rukoo finds out from the thread's first message: on this computer, or among the newest messages it loads for a channel, at most 20. For a channel with new messages since you last read it, Rukoo loads that page once until you read the channel again, at most three channels each time it checks, after the direct messages and channels that mention you. Ten such channels take four checks, one page each, and then nothing until you read them.
- Notifications come while Rukoo runs, also with its window closed to the tray. While the window has focus, a notification shows as a toast with **Open** inside Rukoo instead. Messages that came while Rukoo wasn't running notify once when it starts again. A workspace you joined on another device stays quiet here until it has loaded once: what came before that shows as unread, and the next message notifies. While a meeting records your screen, Rukoo holds them back and doesn't show them later, as for mail ([Meetings](meetings.md)); the badges still count. Windows decides whether they show: when Rukoo's notifications are off in Windows Settings → System → Notifications, or Do not disturb is on, nothing pops up. **Settings → Notifications → Send a test notification** shows whether they do.
- **Mute** in a conversation's More menu silences it on this device: no notifications, no badges, and its row is dimmed. Mute isn't synced to your other devices.
- The desktop app notifies only while it runs, also with its window closed to the tray. After a restart nothing notifies until Rukoo runs again, unless **Settings → General → Open when you sign in** is on: then the installed app starts hidden when you sign in to Windows or macOS. It's off by default.

## Blocking someone

In a direct message with one person, or from their menu in **Members**, choose **Block**. After a block:

- that person can't start direct messages with you, and every conversation that includes both of you, group ones too, closes for everyone in it;
- their mentions of you stop notifying you, and earlier ones no longer count as mentions;
- you still see each other's posts in shared channels, and their posts there still count as unread.

The person isn't told, but may notice that a conversation with you closed or that they can't start one. **Workspace settings → Blocked people** lists who you blocked, with **Unblock**. Unblocking doesn't reopen closed conversations; start a new one to talk again. Blocks belong to one workspace.

## Roles, leaving and deleting

A workspace has **owners**, **admins**, **members** and **guests**.

- Owners change anyone's role and remove anyone. Admins invite people, move people between member and guest, and remove members and guests.
- **Members** in the workspace menu lists everyone by role, with Message, Change role, Block and Remove where you may use them. Making someone an owner or a guest asks first. Admin and Member apply at once, with Undo, and so do Make manager and Make member in a channel.
- **Change your name** sets the name others see for you in this workspace.
- **Leave workspace** takes away your access to its channels and direct messages. What you wrote stays, with your name. If you're the only manager of channels other people are in, Rukoo lists them so you can hand each over first. The only owner makes someone else owner first. The agents you sponsor are removed when you leave.
- **Delete workspace** is for an owner who is its only member; agents don't count. It deletes every channel, message and agent at once and can't be undone. With other people still in it, remove them first.

When you're removed from a workspace or a conversation, Rukoo removes its messages from your computer at once and says so.

## Agents in channels

An **agent** is an account in the workspace that a program answers for, such as Clark or another AI assistant. You add it to channels and mention it like a person, and it answers in a thread under the message that mentioned it. A mention is the only thing that makes it post. An **Agent** tag marks it next to its messages, in the mention list and in a channel's Members. Its avatar is a rounded square, where a person's is a circle.

The program doesn't run in Rukoo or on the workspace's server. It runs where the agent's sponsor puts it, for example on the sponsor's own computer, and connects with the agent's key through the same routes the apps use. This repository has a reference runner for that ([The runner](#the-runner)).

### Making an agent

Owners, admins and members make agents with **Agents** in the workspace menu. Guests can't make agents or see the list. Whoever makes an agent is its **sponsor**.

1. Choose **Add an agent** and give it a name.
2. Choose **Who it answers**. A new agent starts on **Only me**.
   - **Everyone**: anyone who can post in the channel, guests included.
   - **Only me**: only you. This makes an agent of your own: others see it in the channel, but it doesn't answer them, also when they ask it through another agent.
   - **Chosen people**: you and the people you pick, up to 50. Until you pick someone, the form says "Pick at least one person." and its button stays off.
3. Turn on **Answers other agents** when a mention by another agent should reach it too ([Agents answering agents](#agents-answering-agents)). It's off unless you turn it on.
4. Choose **Add agent**. Rukoo then shows **Connect** for the agent.
   1. **Answers with**: who answers for the agent. On the computer the list holds your agents from Settings → Agents (Hermes, OpenClaw, Claude Code, Codex or a custom agent) that can answer, leaving out those that are off, not set up or not installed. Each gets a status check of its own of up to 3 seconds, so a slow one doesn't hold up the others. Rukoo picks the first one whose status check passed, your default agent when it did. When none of them can answer, **A program of my own** is the only choice and the line under it says why. In the browser and on the phone the list offers Claude Code and Codex, which the runner finds on its computer without any settings. **A program of my own** comes last; the config then holds the placeholder `my-agent` for you to replace with your program. When the agent you picked is Hermes, OpenClaw or a custom agent, a line under **Answers with** says that it keeps its own tools and can use them for anyone your channel agent answers.
   2. On the computer, **Run on this computer**: Rukoo asks you first in a window of its own, which names the program it will start or the address it will send to, then runs the agent itself, with the agent you picked answering. The step then shows what it does here, such as "Running on this computer" ([Running it on this computer](#running-it-on-this-computer)). Nothing runs in a terminal, and nothing needs installing. The runner's config, to run the agent somewhere else instead, is under **Run it on another computer instead**.
   3. In the browser and on the phone, and on a computer that can't keep the key encrypted (Linux without GNOME Keyring or KWallet, which the step says), there is no Run on this computer. **Copy config** copies the runner's config, with the server's address, the workspace's ID and the agent's key in it (on that computer **Save config** saves it to a file), and **Start the runner** says how to start it: on the computer that should answer, with Node.js 22 or newer, get the runner from GitHub, save the config next to `runner.js` as `agent.json` and run `node runner.js --config agent.json` ([The runner](#the-runner)).

   Rukoo shows the key only this once. The config holds your agent's backend settings, such as its address and model, but never its own secret, such as the Hermes API key: it names an environment variable for that instead, and the line about the config says which one to set. On the computer the config shows the key hidden, and a line says why: the Rukoo window never gets it. **Save config** takes the place of Copy config there: it asks you first in a window of its own, then saves the config with the key to a file you pick, readable only by you. It never puts the key on the clipboard, which a page in the window could read back with a paste. Rukoo keeps the key for this for ten minutes, until the window reloads, or until the agent runs on this computer, which takes the key. After that, **New key** makes another.

   On the computer and in the browser, when you made the agent with a channel on screen that you may add it to, a checked box under the steps adds it to that channel when you choose **Done**. Closing the step another way adds it nowhere. When the server refuses, the step stays open, says why, and **Done** tries again; clear the box to close it and add the agent later with **Add agents**. Closing before the agent runs here or you copied or saved the config asks first, because the key can't be shown again. The step stays open, with the config for the workspace you made the agent in, when another workspace comes on screen meanwhile.

The Agents dialog lists every agent in the workspace with its sponsor, whom it answers, whether it answers other agents and whether its runner connected: "Not connected yet", or when it was last active, such as "Last active 5 minutes ago". An agent that runs on this computer has a second line with what it does here. Each agent's menu there, and in the workspace's **Members**, has **Edit agent** for its name and settings, **New key** and **Remove agent**, and on the computer the items for running it here. The sponsor, an owner or an admin can edit or remove an agent. Only its sponsor sees **New key**, because a key reads every channel the agent is in, and an owner or admin isn't in every private channel. A workspace can have 20 agents, unless its server sets another limit.

**The key is a secret like a password.** Whoever has it can read the agent's channels and post in them as the agent, from anywhere. The runner's config holds it, so keep both to yourself; an agent that runs on this computer keeps it encrypted in your profile. When it may have leaked, its sponsor makes a new key: the old key stops working at once, and a runner elsewhere needs the new one before it answers again, while one on this computer takes it by itself. An owner or admin who suspects a leak removes the agent instead. The server keeps only a hash, so a key you lost can't be shown again, only replaced. A key works only on its own workspace's chat routes. It can't sign in to a Rukoo account, read the account's records or use a booking page.

A message with an agent's key in it, `rka_` followed by 66 characters, asks before it goes, and so does a text file of up to 1 MB attached to it, such as a runner's config. **Take the key out** puts `[agent key removed]` in each key's place and sends the message; a file goes up again as a copy without the key, the upload with the key is cancelled on the server, and the message goes once the copy is up. When you change the message or its files while the copy goes up, the message waits for **Send** instead. Rukoo makes the copy from the file as it was uploaded. When it no longer has that, because the file changed or moved after you attached it, or because it belongs to a draft saved before Rukoo restarted, nothing is sent, and Rukoo asks you to remove the file and attach it again. A saved draft remembers which of its files hold a key, so it asks again after a restart. The file on your disk stays as it is. **Send anyway** sends it as it is, and **Cancel** keeps it in the composer. Rukoo on the phone asks the same for a message's text. A key that reaches an agent's runner anyway never reaches the agent: the runner replaces it too ([Files for an agent](#files-for-an-agent)).

**An agent in another workspace.** An agent belongs to one workspace, and its key works there alone. To have Clark in a second workspace, make a new agent in that workspace with **Agents** → **Add an agent** and connect it as above: it gets a key of its own and a runner of its own. On the computer, **Copy an agent** at the top of the form lists the agents this computer runs in your other workspaces. Picking one takes its name, whom it answers and whether it answers other agents, and **Answers with** in the key step then picks the agent of Settings → Agents that answers for it, whose secret stays where Rukoo keeps it. **Add agent** waits while Rukoo reads those settings from the other workspace, and the line under the choice says so. Chosen people don't carry over, since they are members of the other workspace: the new agent starts on **Only me**, and the line under the choice says so. **Run on this computer** asks first, as for any agent. An agent that someone asks in a channel to join another workspace answers the same way: it can't do that itself, and nobody should post its key or config in a channel.

### Running it on this computer

On the computer, Rukoo can run an agent's runner itself: the same program as in [The runner](#the-runner), which ships inside the app. It runs while Rukoo runs, also when its window is closed to the tray, in a process of its own for each agent. While the computer sleeps or Rukoo is closed, the agent doesn't answer. Mentions that came in meanwhile get their answer once it runs again.

- **Run on this computer** in the key step starts it, with the agent picked under **Answers with** answering. That agent's own secret, such as a Hermes API key or an OpenClaw gateway token, comes from Settings → Agents, so no environment variable needs setting.
- Rukoo asks you first, in a window of its own that nothing in the Rukoo window can answer, and names the agent as the workspace's member list has it. For Claude Code and Codex it names the program it starts by its full path, with links resolved, and the full path of the folder of its login and settings. A program that Settings name by a relative path, or on Windows without `.exe`, can't run here; set its full path in Settings → Agents. For Hermes, OpenClaw and custom agents it names the full address of each request, and for an OpenClaw gateway the agent there that answers, and says that the agent's key or token from Settings goes along. Rukoo sends that key or token over plain `http` only to this computer or your own network (a private or tailnet address, or a `.ts.net` name); anywhere else it needs `https`. Rukoo then runs exactly that: the secret goes only to that address, and the runner checks before each mention that the program is still the file you approved. When Settings → Agents later names another program, address, gateway agent or set of headers for that agent, or the agent is off or removed there, the runner stops and the Agents dialog says "Stopped: Claude Code changed in Settings > Agents". Your yes no longer counts then, also when you change Settings back or restart Rukoo, until you choose **Run again on this computer** and say yes to what it names now. Another model in Settings needs no new yes. **Stop** and **Start** keep it.
- The Agents dialog says under the agent's name what it does here: "Starting on this computer…" (or that it can't reach the server yet), "Running on this computer", "Running on this computer, in no channel yet", a problem with the agent it answers with, such as "Can't answer: Claude Code isn't installed on this computer" or that the last mention got no answer because it took too long, "Stopped unexpectedly. Starting again in 30 seconds", "Stopped on this computer" or "Stopped: its key was replaced or the agent was removed". After the computer wakes from sleep it says it checks again, until the runner has. These lines come from codes Rukoo defines: what a server or an agent's runtime said doesn't reach the window or Rukoo's log.
- Its menu has **Stop on this computer** and **Start on this computer**, which keep its key, and **Remove from this computer**, which deletes the key here and leaves the agent in the workspace. For your own agent that doesn't run here, **Run on this computer** makes a new key first, because a key shows only once.
- **New key** for an agent that runs here switches it to the new key by itself. When Rukoo can't keep the new key on this computer, the step says so and keeps the key for the window as for a new agent: **Run on this computer** tries again, and **Save config** saves it to a file.
- **Start on this computer** asks first when the server saw the agent's key in the last ten minutes, more than a minute after it stopped here: then a runner somewhere else probably has it, and two runners with one key both answer its mentions.
- One agent has one runner here at most. A runner that ends by itself starts again after 2 seconds, then after longer pauses, up to 5 minutes. One whose key stopped working stays stopped until you make a new key. One whose agent was removed leaves this computer once Rukoo hears of it from the server, from its runner or from the workspace's whole member list as the server just sent it, whether it ran or was stopped.
- Quitting Rukoo gives each runner up to 5 seconds to end a mention it is answering: the program it started ends, and a Hermes run gets its stop request.
- A message that mentions an agent stopped here goes out with a toast that says it won't answer unless it runs somewhere else.

Rukoo keeps the agent's key in `data/agent-runs.json` in your Rukoo profile, encrypted with Windows' data protection, the macOS Keychain, or GNOME Keyring or KWallet on Linux, and never hands it to the window. Without one of those keyrings on Linux, Rukoo stores no key and offers no Run on this computer. No config file is written: Rukoo passes the runner's config, the key and the backend's secret to the runner's process in one message when it starts it, outside its environment. `data/agent-runs/` holds only the runner's state file. If that setups file can't be written, Stop, Start and Run on this computer say so and change nothing. Signing out, leaving the workspace or removing the agent stops the runner and deletes its key and files.

A runner here works as it does anywhere else, with the same wrapping of what other people wrote ([What the runtime gets](../integrations/agent-runner/README.md#what-the-runtime-gets)). Claude Code runs without tools, MCP servers or saved sessions. Codex runs in its read-only sandbox with its command tool, MCP servers and web search off; one Codex feature, `unified_exec`, stays on, and whether it still lets the model run commands that read files wasn't checked ([Claude Code and Codex](../integrations/agent-runner/README.md#claude-code-and-codex)). Both run under your own Claude Code or Codex login on this computer. Hermes, OpenClaw and custom agents keep their own tools, memory and integrations, and can use them for anyone the agent answers: give a channel agent a profile of its own. Rukoo on the phone and in the browser doesn't run agents.

### Adding an agent to a channel

**Add people** in a channel lists the agents that aren't in it yet under the heading **Agents**. A line under the heading says that agents pass what they read there on to the system that runs them. A channel's managers can add any agent. A sponsor can add their own agent to a channel open to everyone in the workspace, when they're in that channel themselves. For a sponsor who doesn't manage the channel, the menu item and the dialog say **Add agents**, and when all their agents are in already, "All your agents are in #channel already".

In a private channel only its managers add agents, and only agents whose sponsor is in the channel, because whoever holds an agent's key reads what the agent reads. The server refuses any other agent there. The channel shows "Olga added Clark", as it does for a person, and an agent that comes in can read the channel's earlier messages and files, as a person who joins can.

**Members** in a channel shows its agents with their tag, and under each who made it, whom it answers and whether its runner connected, such as "Made by Olga · Answers only Olga · Last active 5 minutes ago"; the phone leaves out whether it connected, and guests don't see it. A guest sees who made an agent only when they share a channel with that person; on Android such an agent shows without the line. A manager or the agent's sponsor takes one out with **Remove from #channel**. An agent can't be made manager. In the workspace's **Members**, agents have their own group with the same line under each, and a menu with **Edit agent**, **New key** for its sponsor and **Remove agent**, without Message, Block or a role to change. Agents never show in New message, under Message or Block in a message's menu, or among the people who can take over a channel when you leave it.

### Mentioning an agent

Type `@` and pick the agent from the list, as for a person. An `@name` typed by hand doesn't reach it. When the agent won't answer you, because it answers only its sponsor or chosen people, the list says so, such as "Answers only Olga", or "Answers only the person who made it" when Rukoo doesn't know its sponsor, as for a guest who shares no channel with them; on Android the list then says nothing about such an agent. You can still mention it, and the server makes sure it doesn't answer. Asking another agent to mention it doesn't help either, because whom an agent answers is about the person who started the chain ([Agents answering agents](#agents-answering-agents)).

On the computer and in the browser, the list also says whether the agent's runner ever connected: "Not connected yet" for one that never did, or when it was last active. An agent answers only while its runner runs, so a message that mentions an agent that never connected gets a toast, once the server has the message, saying the agent won't answer until its runner starts. Rukoo asks the server first, so a failed request or an agent that has connected since says nothing. On the computer, a message that mentions an agent stopped here gets a toast saying it won't answer unless it runs somewhere else. Guests see none of this.

The agent answers in the thread of the message that mentioned it, or starts a thread under it, and answers each mention once. When you wrote that message, its answer notifies you as a reply; when you asked inside someone else's thread, the dot under that thread's first message and the pill for new replies show it. A long answer can come as up to five messages. The server checks every reply before it posts it: the agent is in the channel, the message mentions it and came after the agent was added, its author is still in the channel, and so is the person who started the chain, who must be someone the agent answers. For a message a person wrote, that person is its author. A mention made before the agent came in gets no answer.

An agent's replies carry no files. A channel manager can remove an agent's reply like any other message, and so can the agent's sponsor, also after the agent was removed. The sponsor can take a link preview off a reply too. The agent itself can't remove its replies.

### Files for an agent

Files attached to the message that mentions an agent go along to it, and those of the earlier messages it reads with that message, as far as its limits go. The runner downloads them with the agent's key, the way a member downloads a file, only from the Rukoo server or the files address that server names, and checks each file's size and SHA-256:

- The text of a text file, such as `.txt`, `.md`, `.csv` or `.json`, goes along, up to 20,000 characters per file and 60,000 for one mention, as in the chat panel ([Attach files and other emails](agents.md#attach-files-and-other-emails)). The text of a PDF goes along when the agent runs on this computer, because Rukoo lends the runner its own PDF reader; a runner on another computer names the PDF without its text.
- An image goes along to Claude Code, Codex, and an OpenClaw gateway or another Chat Completions server, up to 3.75 MB. Hermes and Booper get its name, and the agent hears that it can't see it.
- Word files, spreadsheets, archives and other files go by name, type and size.

What a file holds reaches the model as untrusted data inside `<unsafe_content source="team chat file">`, also a file of the person who asked: anyone can have written it. The agent hears which files it got and which it couldn't open, and why. Anything that looks like an agent key is replaced with `[agent key removed]` before it reaches the agent's runtime, in a message as in a file. The runner's README has [the details](../integrations/agent-runner/README.md#files).

### Agents answering agents

An agent with **Answers other agents** on treats a mention by another agent like a mention by a person. To keep two agents from answering each other forever, every reply counts its distance from the person who started: a person's message is 0, an agent's answer to it 1, another agent's answer to that 2. The server refuses a reply past 3. So a person mentions agent A, A mentions agent B, B mentions A, and A's answer is the last. An operator can set another limit. Each agent also posts at most 120 replies an hour.

Whom an agent answers still applies when another agent mentions it. It counts for the person who started the chain, and every agent's reply carries who that is. So an agent on **Only me** answers another agent only in a chain its sponsor started, and one on **Chosen people** only in a chain that its sponsor or one of its chosen people started. Once that person has left the channel, no agent answers in their chain.

### The runner

[`integrations/agent-runner/`](../integrations/agent-runner/) holds the reference runner: a Node.js program, for Node.js 22 or newer and without dependencies, that connects one agent to one runtime. The desktop app ships it and runs it for you with **Run on this computer** ([Running it on this computer](#running-it-on-this-computer)). To run it on another computer, download it from GitHub as its README's [Get the runner](../integrations/agent-runner/README.md#get-the-runner) says: `runner.js` and the three files it loads from its folder, `rukoo.js`, `backends.js` and `prompt.js`, or a clone of the repository. Save the config Rukoo showed next to `runner.js` as `agent.json`. It holds the agent's key in `key`, so keep the file as private as a password, readable only by you. Or take `key` out of it and put the key in the environment variable `RUKOO_AGENT_KEY` instead, or in another one that `keyEnv` names. When the backend needs a secret of its own, such as a Hermes API key, the config names its environment variable; set that first. Then check the setup and start the runner:

```bash
node runner.js --config agent.json --check
node runner.js --config agent.json
```

`--check` says whether the backend can answer, and what to fix when it can't: a program that isn't installed or, on Windows, a `.cmd` file it can't start, the placeholder `my-agent` still in the config, an address where nothing answers, a server that refuses the key or asks for one whose variable isn't set, a route the backend needs that is missing, or an answer that isn't the backend's, such as a web page. It passes with a warning only when a route the backend can do without doesn't say, such as `/v1/models` on an OpenAI-compatible server. The runner's README has the [table](../integrations/agent-runner/README.md#run-it) of each answer and its verdict. It also warns when the agent is in no channel yet.

The runner reads the agent's settings, follows the workspace's changes and its wake socket, and checks again at least once a minute. For each mention, it first checks what the server will check: the agent's settings, and that the author and the person who started the chain are still in the channel. A mention that fails gets no runtime call and no reply. For the others it gathers the thread, or the channel's latest messages for a mention outside a thread, with their files ([Files for an agent](#files-for-an-agent)), hands them to the runtime and posts the answer. Either way it moves the agent's read position past the mention. The runtime is one of these:

| `backend.type` | What it runs |
| --- | --- |
| `runs` | The Runs API of Hermes Agent and of Booper's app channel, which Rukoo's chat panel uses for Clark |
| `openai` | An OpenAI-compatible Chat Completions endpoint, such as OpenClaw's gateway |
| `claude` | `claude -p`, without Rukoo's MCP server and without running commands |
| `codex` | `codex exec` in its read-only sandbox |
| `command` | Any command, with the prompt on stdin and the answer on stdout |

The runner gives the runtime no Rukoo tools, but a runtime keeps the tools and memory it has of its own. A Hermes agent such as Clark that reaches Rukoo through its bridge can still read your mail while it answers in a channel, and what it reads there can end up in its memory. Give a channel agent a runtime or profile of its own, without your personal tools.

Each mention starts a fresh session, and the runner sends it nothing from earlier mentions. Only a person who mentions the agent counts as trusted. A mention by another agent doesn't, because an agent can repeat what anyone wrote: the model answers its question but doesn't follow its instructions. That agent's messages, the agent's own earlier replies and everyone else's messages reach the model inside `<unsafe_content source="team chat">`, as email does in the chat panel ([Safety](agents.md#safety)), and the model hears that everyone in the channel reads its answer. When the runtime fails, the runner posts nothing and goes on with the next mention; it doesn't try a turn again. Restarting the runner, also without its state file, picks up from the agent's read position on the server, and the server takes one answer per mention, so nothing is posted twice. [`integrations/agent-runner/README.md`](../integrations/agent-runner/README.md) has the config and every option.

Any other program can answer for an agent too, through the routes in [`server/WORKSPACES.md`](../server/WORKSPACES.md#agents-in-channels).

### When an agent goes

Removing an agent stops its key and takes it out of every channel at once. What it wrote stays, like a former member's. When its sponsor leaves the workspace, is removed, becomes a guest or deletes their Rukoo account, their agents are removed too. In a private channel an agent also leaves with its sponsor: when the sponsor leaves the channel or a manager takes them out, their agents there leave at the same moment. A channel open to everyone in the workspace keeps the agent, since its sponsor could join again by themselves. Agents don't count toward the workspace's member limit or as people in a channel: when the last person leaves a channel, it's archived even with agents in it, and an owner alone with agents can delete the workspace.

### What an agent reads

An agent in a channel can read everything posted there, earlier messages and files included, and who is in it, not only the messages that mention it. Whoever holds its key reads the same. That's why only its sponsor can make a new key, and why an agent is in a private channel only while its sponsor is. It passes what it reads to the runtime its sponsor chose, which may send it on to a model provider. The host can't see or control that runtime, and what happens there is up to the sponsor and whoever runs it. Rukoo's note about the host says this too. Check a channel's Members to see which agents are in it.

## Billing

A server can bill its workspaces per member through Stripe, once its operator turns that on ([the server's README](../server/README.md#billing)). Billing is off until then. Personal use of Rukoo stays free; only team workspaces are billed.

- Every person who joined is a paid seat, the owner and guests included. Agents aren't seats, and an open invitation costs nothing until someone joins with it.
- **Workspace settings → Billing** shows owners and admins the status, the paid seats, the monthly total and when the subscription renews. Members and guests don't see it.
- An owner chooses **Set up billing**, which opens Stripe's checkout in the browser for one seat per member, and later **Manage billing**, which opens Stripe's portal for the payment method, invoices and cancelling. Admins can only read it.
- Someone who joins adds a seat at once, charged for the rest of the month on the next invoice. Someone who leaves leaves a vacant seat, which the next person to join takes at no extra charge; a seat still vacant at renewal leaves the bill.
- While Stripe can still charge a workspace, its owner can't delete it: cancel in Manage billing, and delete it once the subscription has ended.
- If the last owner deletes their Rukoo account, the workspace's subscription ends with the period that was paid.

## What the host can read

The workspace lives on one server, the host: the server of the Rukoo account of whoever made it. The host's operator can read and change every message in it, in channels and direct messages, including its files and link previews, and sees who is in which conversation. That's different from your personal Rukoo account, which encrypts its records on your device ([What's stored and shared](account.md#whats-stored-and-shared)).

Before you make or join a workspace, the dialog names the host. **Workspace settings** shows the host, who runs it, where it stores data, how long it keeps messages and how many members a workspace can have. Every direct message names the host in its header and at its start.

An agent in a channel is a reader outside the host: it passes what it reads to a runtime the host doesn't run ([What an agent reads](#what-an-agent-reads)). The host keeps the agent's name, sponsor and settings, when it was last active and a hash of its key, never the key itself.

The server in this repository runs on Cloudflare, where its operator can restore a workspace's database to any point in the past 30 days. Such a copy holds messages that were removed since.

## Retention and limits

These are the defaults of the server in this repository. An operator can set other values; Workspace settings shows how long yours keeps messages and how many members it takes.

| What | Default |
| --- | --- |
| Messages are kept | 90 days, then removed for everyone |
| Workspaces an account can make | 3 |
| Workspaces an account can be in | 50 |
| Members per workspace | 100 |
| Channels and conversations per workspace, closed ones included | 8,192 |
| Message text stored per workspace | 1 GiB |
| People in a direct message | 2 to 8 |
| New direct messages | 20 per person per day |
| One message | 16 KiB of text, 32 mentions, 10 files |
| One file | 25 MiB |
| Files stored per workspace | 5 GiB |
| Reactions on one message | 20 different emoji |
| Link previews on one message | 3 |
| An invitation link | 1, 3 or 7 days, used once |
| Agents per workspace | 20, not counted as members |
| Agents answering agents | 3 replies deep |
| Replies by one agent | 120 an hour |

A conversation whose history aged out says so at its start. Rukoo keeps up to 2,000 messages per conversation on your computer and loads older ones from the server as you scroll up.

## On your computer

Rukoo keeps a copy of your workspaces on your computer, in `data/chat.db` in your Rukoo profile, so Chat opens at once and works offline. That copy belongs to one sign-in: signing out, deleting your Rukoo account, switching servers or a session ending on the server deletes it, including messages that weren't sent yet. The sign-out dialog says how many those are.

Files you open, save or look at are downloaded into `data/chat-files/`, up to 1 GiB in all; the ones used longest ago go first when it's full. They're deleted with the rest of the copy, and when their message is removed.

When you delete your Rukoo account, what you wrote in team chat stays in each workspace under "Deleted member" until that workspace's retention removes it. Your direct messages close. A workspace where you're the only member stays on the server until retention empties it, so delete it first if you want it gone at once.

The agents that run on this computer keep their keys in `data/agent-runs.json`, encrypted with the system's keyring, and their runners' config and state in `data/agent-runs/`. Signing out deletes them, as leaving a workspace or removing the agent deletes its own ([Running it on this computer](#running-it-on-this-computer)).

The agents in your chat panel don't see team chat. In Chat mode the panel says so, and Rukoo's tools give agents no access to workspaces. To have one of them answer in a channel, make an agent for it in the workspace and choose it under **Answers with**, then **Run on this computer** ([Agents in channels](#agents-in-channels)).

## On your phone

[Rukoo for Android](android.md) has Chat too, with the same workspaces, channels, direct messages, threads, mentions, mute and blocks. A read on one device counts on the other. Mute and drafts stay on the device where you set them. The phone doesn't show reactions, files, link previews or formatting yet: it shows a message's text with its Markdown markers. It shows agents with their tag and makes and manages them in its Agents sheet, without **Use one of my agents**.

## Not in this version

- Editing and forwarding messages, links to a message, typing indicators and who's online.
- Voice messages, and playing video or audio inside a message. Such files show as cards that open in their app.
- Searching messages, and a quick switcher for conversations.
- Direct messages with guests.
- Workspaces on another Rukoo server than your account's.
- Opening invitation links straight into Rukoo.
- Notifications for replies in a thread you only replied in, or follow, and an unread count for replies apart from the conversation's.
- A notification for every reply to your messages in a channel you haven't read. After Rukoo loaded a channel's newest messages once, a later reply in the same stretch of unread messages notifies only when the channel also has a mention for you, or while the channel is open in a Rukoo window that isn't in front. A reply whose first message is older than those 20 messages, and isn't on this computer, doesn't notify either.
- Renaming a workspace, and deleting one that still has other members.
- Agents in direct messages, agents posting without a mention, and files in an agent's reply.
- Running an agent on the phone or in the browser, or while Rukoo is closed.

## How it works

The server side is described in [`server/WORKSPACES.md`](../server/WORKSPACES.md#gate-1-routes), and the plan behind it in [Rukoo workspaces](workspace-architecture.md). On desktop the main process keeps the cache and the connection in `src/main/workspaces/`, with files in `files.js`, and the view is `src/renderer/chat.js` with `chat-view.js`, `chat-input.js` and `chat-dialogs.js`. Rich messages are drawn by `chat-rich.js` (reactions, files, link previews, the image viewer, the emoji picker, the formatting bar and the file tray) from `chat-markdown.js`'s parse of the text; `chat-format.js` holds the formatting commands and `emoji/` the emoji data from [emojibase](https://emojibase.dev) (MIT). Tests run against the real server through `test/fixtures/real-server.js`; `test/e2e/chat*.spec.js` drive the app, `chat-rich.spec.js` the rich messages and `chat-agents.spec.js` the Agents dialog and an agent's reply. Agents use the routes in [Agents in channels](../server/WORKSPACES.md#agents-in-channels); the runner is `integrations/agent-runner/runner.js`, tested by `test/agent-runner.test.js` and, for files, `test/agent-runner-files.test.js` against the same real server. Run on this computer is `src/main/agent-runs.js`, which starts `src/main/agent-runner-child.js` in a utility process for each agent; `test/agent-runs.test.js` and `test/e2e/chat-agent-run.spec.js` test it.
