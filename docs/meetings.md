# Meetings

[Rukoo Voice](../voice/README.md) records your meetings on this computer: your microphone, the call audio and, if you want, the screen. Rukoo shows them as they happen, next to your agent. The **Meet** tab in the title bar, or `Ctrl+3`, replaces the message list and the reader with the meeting view.

Rukoo can't start Rukoo Voice. While Voice isn't running, the view says so and still shows the meetings Rukoo kept from before. With no meeting on screen it says where to open Voice and offers **Get Rukoo Voice**, the download for Windows or a Mac with Apple silicon from rukoo.io, and **Check again**, which looks for Voice for a few seconds. **Record a meeting** in the sidebar waits, with the reason under it. The sidebar's status line says Voice not running, Update needed when Rukoo or Voice is too old for the other (with **Check for updates** or **Update Rukoo Voice**), or Not connected when Rukoo refused Voice's connection file because other accounts on the computer can read it. Settings › Meetings & Voice offers the same steps. Choosing Meetings in the [setup wizard](setup.md) brings a step with Voice's downloads and install steps for Windows and macOS, and a card that turns green once Voice connects.

## Recording

There are three ways to start a recording:

- **Record a meeting** at the top of the sidebar in meeting mode.
- **Record with Rukoo Voice** on a calendar event's card, from 15 minutes before the event until it ends, while Voice is connected and nothing records yet. The meeting takes the event's title and is linked to it.
- Voice's own pill or tray. Rukoo opens the meeting as soon as Voice tells it.

Only a recording started from an event's card is linked to a calendar event from the start. Rukoo doesn't link the others by itself, also when one event overlaps their start, because a guess from the time can put a recording on the wrong meeting. Without a title from Voice, such a meeting is called after its start time, such as Meeting at 09:31, until you rename it or link an event with **Link** beside Calendar event in the meeting view.

### The screen

Voice can record the screen with the audio. Its Settings (Meetings, Screen recording) set the default: off, frames or video. Frames are still images, saved when the screen changes, with the text the system reads on them on this computer: Windows' text recognition on Windows, Vision on a Mac. Video adds a video of the screen, made by the computer's hardware video encoder; without one, Voice records frames only.

Record in the sidebar, Record in the empty meeting view and Record with Rukoo Voice on a calendar card use Voice's default. The arrow beside each of them chooses for this meeting: Voice's default (the menu says which), Audio only, Audio and screen frames, or Audio and screen video. A meeting started from Voice's pill or tray uses Voice's default.

Voice records one monitor: the one with the window you're working in, which skips Rukoo while Rukoo is hidden from screen recordings. In a recording meeting, **Screen recording** in the header lists the monitors and moves the recording to another one; Voice's pill has a button for the next monitor too. A move shows in the transcript.

When Voice starts a meeting itself, it waits up to half a second for Rukoo to hide its windows before it captures the first frame. Windows draws a coloured border around the recorded monitor while Voice captures it. On a Mac, the menu bar shows that the screen is being recorded, and stopping it there ends the screen part of the meeting while the audio keeps recording.

While a meeting records, a red dot and the meeting's clock sit in the title bar in every mode. A click opens the meeting. Its header has Mark, Pause or Resume, and Stop, and Screen recording when the meeting records the screen. Stop asks once more ("Stop recording?") before it stops, as Voice's pill does, because a meeting can't be recorded again.

Voice keeps recording when Rukoo quits or loses the connection. When Rukoo comes back, it asks Voice for everything it missed.

## The meeting view

Use the edit button beside the title, or **Rename meeting** in the sidebar's right-click menu, to rename a meeting. Enter saves, Escape cancels; titles have 1 to 200 characters. Rukoo keeps the title across restarts and uses it in meeting search and transcript tools. Voice keeps the original title; with bucket sync on, the new one reaches your other computers too ([Your other computers](#your-other-computers)).

When Voice couldn't finish the transcript, for example because its transcription model or key was wrong, the header says **Transcript incomplete**; hover it for Voice's reason. Fix the cause in Voice's Settings, then use **Transcribe again** in the header or in the sidebar's right-click menu. Voice transcribes the audio it kept, the state changes to **Finishing the transcript**, and the missing lines arrive. Voice also tries again by itself each time it starts. When the audio is gone or Voice's Settings still don't allow transcription, Rukoo says so. An older Voice needs an update first.

The header menu and sidebar offer **Delete meeting** once recording and processing have finished. The confirmation names the data being removed: audio, screen recordings, transcript, notes, speaker names and corrections. Deletion is permanent on this computer. Voice queues a bucket index tombstone, including while offline, so the meeting cannot be restored after the next connection, and your other computers that sync to the bucket delete it too the next time they look; encrypted objects remain subject to the bucket's lifecycle rules. Chats stay and show **Meeting deleted**. An older Voice needs an update before it can delete a meeting.

While recording or paused, **Screen recording** in the header and the pill's screen button offer **Off**, **Frames**, **Video** and a monitor. These choices affect the current meeting. Off stops screen capture while audio continues; selecting Frames or Video starts it again, including in a meeting that began with audio only. The transcript marks each change. Before capture starts, every connected Rukoo must confirm its windows are protected. A failed confirmation leaves the previous mode unchanged. Live mode controls require the updated Voice; older Voice keeps the existing recording behavior.

The transcript fills the view. Each line has its meeting time in the margin, and the voice's name shows once per stretch. Lines you dictated into another app during the meeting are greyed out and tagged Dictation: the call heard them, but they weren't part of the conversation. Gaps in the audio, a device that came back and your marks sit between the lines.

In a meeting that records the screen, each frame sits at the moment the screen changed: a thumbnail with the first line of the text on it. A click on the thumbnail, or Enter on the row, opens it at up to 360 pixels high with all of its text, which you can select and copy; a screen full of text scrolls within the frame; **Text on screen** does the same. Rukoo asks Voice for an image when its row comes within one screen of the part in view, so scrolling finds it there, and keeps the last 60 of the meeting on screen. An image that Voice fetches back from your bucket shows a spinner and "Loading from your bucket…" until it arrives. Marks say when Voice stopped the video or the whole screen recording to keep the audio, when it moved to another monitor, and when there were no frames for a while, for example while the computer was locked.

Screen frames with nearly unchanged text fold into one transcript row, even when people spoke between them. The +count button opens the other frames in a strip. A new slide or document gets its own row at its time. The **Frames** switch above the transcript hides all frames and remembers your choice on this device. This only changes the view: the meeting tools can still read every saved frame.

The header says what the meeting records of the screen (Screen: frames or Screen: video). While it records with Rukoo not hidden from screen recordings, **Visible in screen recordings** warns that Rukoo can show in the frames.

Double-click a line, or press Enter on it, to correct its text; Enter saves and Esc cancels. The right-click menu brings back what Voice recognized. In the transcript the arrow keys move between lines.

Beside the transcript:

- **Calendar event**: the event the meeting is linked to, or "Not linked to an event". **Link**, or **Change** once there is one, lists the events within 15 minutes of the start; picking one links it, and a meeting without a title of its own takes the event's. Change also unlinks it, and a click on the title opens the event in the calendar.
- **People**: the voices Voice heard, under At your microphone and On the call. Your microphone is You, and anyone next to you speaks into it too. With speaker labels on in Rukoo Voice, each voice on the call gets its own row, Speaker 1, Speaker 2 and so on; without them the whole call is one voice, Speaker 1. Pick who each one is from the linked event's guests, or type a name. A guest you already picked for another voice is marked. Rukoo fills in a name by itself only when the call has one voice and the event exactly one other guest; when a second voice turns up later, Rukoo asks you to check that name. A name stays on its voice for the whole meeting, also when Voice settles later who said a passage.
- **Hear a voice**: the play button on a voice opens its player, which plays a passage of that voice and marks it in the transcript. Previous and next pick its other passages, and Assign gives it a name and moves on to the next voice without one. **Hear each voice** above the list starts with the first of those. In the player, Space plays and pauses, Left and Right pick a passage and Escape closes it. Rukoo Voice serves the audio, so it has to run. While a meeting records the player shows the words without sound: Voice records everything the computer plays, so a clip would land in the call's audio and the other side would hear it.
- **Split into voices**: once a meeting has ended, this asks Rukoo Voice to tell apart the people who shared your microphone using the diarization model chosen in Voice's Settings. They become Speaker A, Speaker B under At your microphone, and their passages move to them. Voice takes the voice that spoke most, or the one heard while you dictated, for you; **This is me** on another voice corrects that. **Show as one voice** in your row's menu shows the microphone as You again, and the voices come back from the button under it.
- **Identify speakers**: once a meeting has ended, this asks Rukoo Voice to tell apart the voices on the call with the diarization provider and model chosen in Voice's Settings (Nemotron on this computer or pyannoteAI in the cloud). **Re-identify speakers** runs it again on an already-labelled call, for example after switching models; voices it no longer hears are removed with their names, while your corrections and notes stay.
- **Your notes**: use the composer's formatting toolbar and shortcuts for headings, lists, bold text and links. Web addresses become links as you paste or type them, as [in mail](mail.md#writing). Notes save as Markdown a moment after you stop typing and when you leave the editor. The wider side editor keeps the transcript visible; the Notes tab gives you the full width. Your agent reads the saved Markdown.

**Keep on this computer**, in the header menu and the sidebar's right-click menu of a finished meeting, asks Rukoo Voice to download all of the meeting's audio, screen frames and video from your bucket and keep them here, for use without a connection. The header shows how far the download got, or that it waits for the bucket. Voice remembers the choice across restarts; turning it off lets Voice's limit on fetched media apply to the meeting again, and deleting the meeting forgets it. It needs bucket sync in an up-to-date Voice; otherwise the menu doesn't offer it.

The Transcript, Notes and Details tabs are available at every width. In a narrow window each tab takes the whole view.

Notes have a 100,000-character limit on saved Markdown, including its formatting and escaping. If a save exceeds it, Rukoo keeps the last saved copy and shows "Not saved: shorten the notes". The unsaved text stays in the editor while the app is open, including when you switch meetings. Shorten it before closing the app to save your changes.

The sidebar lists the meetings by day, newest first. With the chat open the sidebar becomes a rail, where each meeting shows its day of the month.

## The agent

With the chat open in meeting mode, the chat is about the meeting on screen: the panel opens that meeting's newest chat, or starts a new one about it. Its quick actions are Catch me up, What did they ask me?, Write the notes and Draft the follow-up email.

In meeting chats, `get_context` returns meeting metadata and points to `read_meeting_transcript`; an email left open in Mail does not appear as the open message.

The agent reads the meeting through [Rukoo's meeting tools](agents.md#rukoos-tools). Each turn says how many lines are new since the agent last read the transcript; the transcript itself never goes into the turn. Everyone in a meeting is a third party, so the tools hand the transcript over as untrusted text. In a meeting that records the screen, the agent can look at the frames at a moment or over a stretch; anything can be on a screen, so their text is untrusted too, and a video clip's file path goes only to an agent on this computer. No tool starts or stops a recording.

The agent can also get a link to the meeting's audio, one frame or up to five minutes of its video, which works for five minutes and only from where it asked. Agents on another computer, such as Clark, get video this way. Rukoo Voice serves the media, so it must be running; with bucket sync on, Voice fetches media back from your bucket when this computer no longer has it.

## Your other computers

With bucket sync on in Rukoo Voice, every computer that syncs to the same bucket with the same encryption key shows the meetings the others recorded. A meeting appears once it finished on its own computer: Voice looks every 5 minutes, and at once when you open the meetings here. It opens like any other meeting, with its transcript, the text on its screen and its speakers. Its audio, frames and video stay in your bucket until you need them. Voice fetches a frame image when its row comes near the view, and the meeting's other frames in the background each time you open it, within the limit below; a voice's clip comes when you play it and starts once the first part of its audio is here, and while one plays, the next passage comes ahead. While Voice isn't running or can't reach the bucket, the transcript, notes and frame text work as usual, and the frames and the voice player say the media is in your bucket and loads once Voice can reach it.

What comes back stays on this computer within a limit, 5 GB unless you choose 2 or 20 GB in Voice's Settings, Storage; past it, Voice removes what you used longest ago. A meeting you keep on this computer doesn't count, and Voice never removes media that isn't in the bucket.

When another computer changes a meeting's transcript, for instance by splitting its microphone into voices, the change reaches this computer too. If two computers change one meeting's transcript before either heard of the other's change, both keep the change that reached the bucket last. A meeting deleted on one computer is deleted on the others.

What you add in Rukoo reaches your other computers the same way: a renamed title, your notes, the names you gave speakers, your corrections, the linked calendar event, and which voice at your microphone is you. Rukoo hands them to Voice a moment after you change something, and Voice keeps them, encrypted, in your bucket. Each change wins over an earlier one, field by field. When you change a meeting's notes on two computers before either heard of the other's change, both computers show the later notes, and the others wait above the notes field: **Show it** shows them, **Use it instead** makes them the notes, with the notes it replaced waiting in their place, and **Dismiss** lets them go. What you changed before this version of Rukoo goes to your other computers too, the first time it starts; a change made since wins over it. A calendar link made on another computer opens the event here when this computer has the same calendar. A meeting's data travels as one message of up to 1 MB: past that, its oldest corrections stay on the computer where you made them.

### The same bucket on another computer

With a [Rukoo account](account.md), Rukoo sets up the bucket on your other computers for you:

1. On the computer that syncs, turn on **Use this bucket on my other computers** under Settings → Meetings & Voice → Your other computers. Rukoo asks Rukoo Voice for the bucket's details, its secret and the encryption key, and keeps them in your Rukoo account, encrypted on this computer like every record, so the account's server can't read them, and encrypted once more for Rukoo versions that know them, so an older Rukoo or the Android app signed in to the account holds only encrypted bytes. While the switch is on, Rukoo writes them again when they change in Rukoo Voice. Turning it off removes them from the account, also when another computer shares the same bucket: that one shares it again only after its bucket changes or you turn its switch on again. The switch stays there to turn off while Rukoo Voice isn't running.
2. On another computer signed in to the same account, with Rukoo Voice running, the same place says **Your other computer syncs meetings to a bucket**. **Use it here too** hands the details to Rukoo Voice there, which tests the connection and turns sync on. Rukoo Voice tests the connection before it changes anything. When the test fails, or that Rukoo Voice already uploaded meetings with its own encryption key, nothing changes there and Rukoo says why. When Rukoo Voice stops halfway, it puts back what it had at its next start.

After you used it once on a computer, Rukoo applies later changes there by itself, such as a new secret or a moved bucket, so your computers don't stop syncing one by one. When that fails for a reason that may pass, such as Rukoo Voice not running or the bucket out of reach, Rukoo tries again later, waiting longer each time up to an hour; when Rukoo Voice refuses the bucket, Rukoo waits until the bucket changes on the other computer. Changing or turning off sync in Rukoo Voice on that computer ends this, and Rukoo offers the bucket again. Rukoo Voice doesn't hand over its keys while a meeting records the screen, nor while it is still switching to a bucket or putting back the one it had; Rukoo then shares nothing and looks again a little later. Signing out removes the bucket's details and these choices from the computer; the switch starts off again at the next sign-in.

Without an account, set up the other computer in Rukoo Voice's Settings › Storage: fill in the bucket's details and secret, and paste the encryption key you saved.

## Settings

Settings → Meetings & Voice shows whether Rukoo Voice is connected, and while Rukoo can't use it, the same steps as the meeting view. There, as in the view, **Check again** has Rukoo look for Voice right away and then for a few seconds more. It also has the bucket for [your other computers](#the-same-bucket-on-another-computer) and two switches, both on by default:

- **Hide Rukoo from screen recordings during a meeting.** While a meeting records, every Rukoo window is left out of screen capture.
  - Windows 10 2004 and later: screen recordings and screen shares in apps such as Teams and Zoom leave Rukoo out. Remote access tools that capture the screen show Rukoo's windows black; Remote Desktop still shows them.
  - macOS: Rukoo Voice and older screen recorders leave Rukoo out. On macOS 15 and later, other apps' screen shares still show it. Turned off, Rukoo shows in Rukoo Voice's frames and video, as a demo needs; changed during a meeting, it takes effect in that meeting within about a second. The meeting's header and Settings say "Visible in screen recordings" once Voice confirms Rukoo is in its recording, and "Hidden from screen recordings" once it confirms Rukoo is out; until Voice has applied a change they say Hiding… or Showing…. Turned on during a meeting, Voice records nothing of the screen until Rukoo is out; the video file ends there and a new one starts. If Rukoo Voice quits or stops responding, Rukoo is out of the recording within 5 seconds. An older Rukoo Voice leaves Rukoo out of its recordings whatever the switch says, and so does a meeting's screen recording that an older Rukoo Voice started before you updated it; Settings and the meeting's header say so.
  - Linux has no way to hide a window. Keep Rukoo on a monitor you don't share or record.
- **Agents can read meetings.** Off, the meeting tools give agents nothing from your meetings, and a new chat about a meeting is named after your first message instead of the meeting.

While a meeting records the screen, Rukoo holds back its mail and booking notifications, so their text stays out of the frames. It also holds them back while the mode is uncertain, including during reconnection or a switch. The badge still counts new mail. Off allows notifications again; enabling capture holds them back before the first frame. Notifications held earlier are not shown later. Calendar reminders still show, because a missed reminder costs more than its title on the screen.

In meeting mode, the status line at the bottom of the sidebar says how Voice is, and opens these settings.

## Limits

- Rukoo shows the meetings of the Rukoo Voice on this computer. With bucket sync on in Voice, those include the finished meetings of your other computers that sync to the same bucket with the same encryption key ([Voice's storage](../voice/README.md#storage)). The phone has no meetings.
- Speaker labels tell voices apart, not people. Voice can hear one person as two voices or two similar voices as one. It labels the people who share your microphone only when you split it, after the meeting.
- Without headphones your microphone also hears the call, so a split can show someone on the call as a voice at your microphone too.
- Rukoo keeps a copy of each transcript in its profile, so the view and the tools work while Voice is closed. Voice's automatic media retention leaves transcripts and notes intact. An explicit meeting deletion also removes your notes and other owned data.
- Frame images stay with Voice. Rukoo keeps their text, so while Voice isn't running a frame's row shows its text, and an image only when Rukoo loaded it before. After Voice removed the meeting's screen media with its audio, the rows keep their text and say the image is gone, unless your bucket still has it.
- A frame or a clip that comes from your bucket takes as long as the bucket needs: usually under a second, longer on a slow connection. Rukoo asks for a frame for about a minute and then says it is in the bucket; while the meeting stays open it asks again now and then, from 5 seconds up to a minute apart, so the image comes once Voice can reach the bucket again.
- Rukoo doesn't play a meeting's video. Agents can get a clip or a link to it (see [the meeting tools](agents.md#rukoos-tools)).
- On Windows, the capture border stays around the recorded monitor; Voice doesn't hide it.
- Other apps' notifications and pop-ups on the recorded monitor end up in the frames. Rukoo holds back only its own.
- With Rukoo's hide switch off, a meeting started from Rukoo records Rukoo's monitor, because Rukoo is the window you're working in. Move it with Screen recording in the header or with the pill's monitor button.
- When the system doesn't hide a Rukoo window, the meeting's header says "Visible in screen recordings" and Rukoo tries again every second. Until a try works, Rukoo can show in the frames: a meeting Voice starts gets no confirmation from Rukoo and starts its frames after half a second.
- On Windows, a Rukoo that isn't connected to Voice when a meeting starts from Voice can show in that meeting's first frames. Voice waits up to 5 seconds only for a Rukoo it has seen since Voice started, so right after Voice restarts it doesn't wait at all. On a Mac, Voice leaves Rukoo out until a connected Rukoo says it may show, so with the switch off Rukoo joins the frames once it has connected.
- Native file dialogs and system notifications can't be hidden from screen capture.
- Media links need Rukoo Voice running on this computer.
