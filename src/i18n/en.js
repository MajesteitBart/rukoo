// English source catalog with translator context.
(function (root) {
  const messages = {
  "errors.invite.unreadable": {
    "message": "Rukoo can't read this calendar file.",
    "description": "An .ics file or an email's calendar part holds no event Rukoo can show. src/main/calendar/invitations.js; src/main/main.js (openIcsFile)"
  },
  "errors.invite.notAnswerable": {
    "message": "Rukoo can't answer this invitation.",
    "description": "The invitation was cancelled, is the user's own, or is not a request. src/main/calendar/invitations.js"
  },
  "errors.invite.noOrganizer": {
    "message": "This invitation doesn't say who sent it, so Rukoo can't answer it.",
    "description": "The invitation has no ORGANIZER to email the answer to. src/main/calendar/invitations.js"
  },
  "errors.invite.noAccount": {
    "message": "None of your accounts is invited, so Rukoo can't send your answer.",
    "description": "An .ics file invites an address none of the user's accounts has. src/main/calendar/invitations.js"
  },
  "errors.invite.irregular": {
    "message": "Some occurrences of this series were moved or cancelled, so Rukoo can't copy it to a calendar.",
    "description": "Add to calendar on a recurring invitation whose occurrences differ from its rule: a copy made from the rule would be wrong. src/main/calendar/invitations.js"
  },
  "errors.invite.cancelled": {
    "message": "This event was cancelled.",
    "description": "Add to calendar on a cancelled event. src/main/calendar/invitations.js"
  },
  "invite.card.label": {
    "message": "Calendar invitation",
    "description": "Accessible name of the card. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.from": {
    "message": "Invitation from {name}",
    "description": "Line above the title. {name}: the organizer. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.updatedFrom": {
    "message": "Updated invitation from {name}",
    "description": "Line above the title for a changed event (SEQUENCE above 0). {name}: the organizer. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.cancelledBy": {
    "message": "Cancelled by {name}",
    "description": "Line above the title of a cancelled event. {name}: the organizer. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.cancelled": {
    "message": "Cancelled",
    "description": "Pill beside a cancelled event, and the line above its title when it names no organizer. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.event": {
    "message": "Event",
    "description": "Line above the title of an event that isn't an invitation, such as an .ics file from a ticket shop. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.replied.accepted": {
    "message": "{name} accepted",
    "description": "Line above the title of a guest's answer to the user's own event. {name}: the guest. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.replied.tentative": {
    "message": "{name} might come",
    "description": "Line above the title of a guest's answer Maybe. {name}: the guest. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.replied.declined": {
    "message": "{name} declined",
    "description": "Line above the title of a guest's answer No. {name}: the guest. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.you": {
    "message": "you",
    "description": "The user in the list of guests, lower case inside the list. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.looking": {
    "message": "Looking in your calendars…",
    "description": "Note while Rukoo looks for the event in the user's calendars. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.viaCalendar": {
    "message": "This event is in your calendar, which sends your answer to the organizer.",
    "description": "Note when the answer goes through Google Calendar or a CalDAV server. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.byEmail": {
    "message": "Your answer goes to {address} by email.",
    "description": "Note when no calendar can answer: Rukoo emails the organizer. {address}: the organizer's email address. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.answeredByEmail": {
    "message": "Your answer went to {address} by email.",
    "description": "Note after the user answered by email; another answer goes the same way. {address}: the organizer's email address. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.organizer": {
    "message": "organizer",
    "description": "After the organizer's name in the list of guests, in brackets and lower case: \"Joris Bakker (organizer)\". Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.inCalendar": {
    "message": "This event is in your calendar.",
    "description": "Note for an event in the user's calendar that needs no answer. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.addedNote": {
    "message": "You added this event to your calendar.",
    "description": "Note after Add to calendar. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.notInCalendar": {
    "message": "This event isn't in your calendars.",
    "description": "Note for an event in none of the user's calendars. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.open": {
    "message": "Open in calendar",
    "description": "Button: shows the event in Rukoo's calendar. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.add": {
    "message": "Add to calendar",
    "description": "Button: opens a menu of the user's calendars to put a copy of the event in. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file, where it is the filled button in the footer. src/renderer/invite.js"
  },
  "invite.addWithoutAnswer": {
    "message": "Add without answering",
    "description": "Quiet link beside the answers (Yes, Maybe, No) on an invitation the user can answer: opens a menu of the user's calendars to put a copy of the event in, without telling the organizer anything. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.added": {
    "message": "Added to {calendar}",
    "description": "Toast after Add to calendar. {calendar}: the calendar's name. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.noCalendar": {
    "message": "There's no calendar to add it to.",
    "description": "Toast for Add to calendar without a writable calendar. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.card.sent": {
    "message": "Your answer went to {address}",
    "description": "Toast after an answer was emailed to the organizer. {address}: their address. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.dialog.title": {
    "message": "Calendar file",
    "description": "Title of the dialog for an .ics file opened with Rukoo or from an attachment. Invitation card above an email that carries a calendar invitation, and in the dialog for an .ics file. src/renderer/invite.js"
  },
  "invite.reply.subject.accepted": {
    "message": "Accepted: {title}",
    "description": "Subject of the answer Yes. {title}: the event's title. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "invite.reply.subject.tentative": {
    "message": "Tentatively accepted: {title}",
    "description": "Subject of the answer Maybe. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "invite.reply.subject.declined": {
    "message": "Declined: {title}",
    "description": "Subject of the answer No. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "invite.reply.body.accepted": {
    "message": "{name} has accepted this invitation: {title}",
    "description": "Text of the answer Yes. {name}: the user. {title}: the event's title. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "invite.reply.body.tentative": {
    "message": "{name} might attend: {title}",
    "description": "Text of the answer Maybe. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "invite.reply.body.declined": {
    "message": "{name} has declined this invitation: {title}",
    "description": "Text of the answer No. The email Rukoo sends to an invitation's organizer when the user answers it and no calendar of theirs can (an iTIP REPLY); in the user's language. src/main/calendar/invitations.js"
  },
  "mailbox.sidebar.accountCount": {
    "message": { "one": "{count} account", "other": "{count} accounts" },
    "description": "Sidebar account switcher: number of accounts below the All accounts label."
  },
  "mailbox.sidebar.draftCount": {
    "message": { "one": "{count} draft", "other": "{count} drafts" },
    "description": "Sidebar Drafts count: accessible name for the count badge."
  },
  "mailbox.sidebar.unreadCount": {
    "message": "{count} unread",
    "description": "Sidebar folder count: accessible name for the unread count badge."
  },
  "reader.unsubscribe.unknownSender": {
    "message": "this sender",
    "description": "Unsubscribe confirmation: fallback when no sender name or address is available."
  },
  "composer.quote.excludedPill": {
    "message": "··· excluded",
    "description": "Composer: collapsed previous-message pill when the quoted email is excluded from sending."
  },
  "agent.actions.brief.description": {
    "message": "Who this is and what you should know",
    "description": "Chat panel slash command menu: one-line description of the brief quick action."
  },
  "agent.actions.brief.label": {
    "message": "Brief me",
    "description": "Chat panel quick action chip: the agent explains who the sender is and what to know before replying."
  },
  "agent.actions.reply.description": {
    "message": "Write a reply in the composer",
    "description": "Chat panel slash command menu: one-line description of the reply quick action."
  },
  "agent.actions.reply.label": {
    "message": "Draft a reply",
    "description": "Chat panel quick action chip and slash command label: the agent writes a reply into the composer."
  },
  "agent.actions.summary.description": {
    "message": "The email and its thread in three bullets",
    "description": "Chat panel slash command menu: one-line description of the summary quick action."
  },
  "agent.actions.summary.label": {
    "message": "Summarize",
    "description": "Chat panel quick action chip: the agent summarizes the email and its thread."
  },
  "agent.actions.tasks.description": {
    "message": "Turn the email into tasks",
    "description": "Chat panel slash command menu: one-line description of the follow-ups quick action."
  },
  "agent.actions.tasks.label": {
    "message": "Plan follow-ups",
    "description": "Chat panel quick action chip: the agent turns the email into follow-up tasks."
  },
  "agent.actions.team.description": {
    "message": "Share the key points with your team",
    "description": "Chat panel slash command menu: one-line description of the tell-the-team quick action."
  },
  "agent.actions.team.label": {
    "message": "Tell the team",
    "description": "Chat panel quick action chip: the agent writes a short message for the team instead of forwarding."
  },
  "agent.actions.triage.description": {
    "message": "Go through the inbox, most urgent first",
    "description": "Chat panel slash command menu: one-line description of the inbox overview quick action."
  },
  "agent.actions.triage.label": {
    "message": "What needs me today?",
    "description": "Chat panel quick action chip when no email is open: the agent goes through the inbox."
  },
  "agent.actions.unsubscribe.description": {
    "message": "Stop mail from this sender",
    "description": "Chat panel slash command menu: one-line description of the unsubscribe quick action."
  },
  "agent.actions.unsubscribe.label": {
    "message": "Unsubscribe",
    "description": "Chat panel quick action chip, shown for newsletters: the agent unsubscribes after approval."
  },
  "agent.actions.update.description": {
    "message": "Record it in your CRM, notes or tasks",
    "description": "Chat panel slash command menu: one-line description of the update-systems quick action."
  },
  "agent.actions.update.label": {
    "message": "Update systems",
    "description": "Chat panel quick action chip: the agent records the email in CRM, notes or task systems."
  },
  "agent.approval.changeFiles": {
    "message": "{name} wants to change files",
    "description": "Chat transcript approval card title: the agent asks to write or edit files. name: agent name."
  },
  "agent.approval.command": {
    "message": "{name} wants to run a command",
    "description": "Chat transcript approval card title: the agent asks to run a shell command. name: agent name."
  },
  "agent.approval.permissions": {
    "message": "{name} wants more permissions",
    "description": "Chat transcript approval card title: the agent asks for extra sandbox permissions (network, writing files). name: agent name."
  },
  "agent.approval.readFile": {
    "message": "{name} wants to read a file",
    "description": "Chat transcript approval card title: the agent asks to read a file on this computer. name: agent name."
  },
  "agent.approval.tool": {
    "message": "{name} wants to use {tool}",
    "description": "Chat transcript approval card title for any other tool. name: agent name; tool: the tool, for example \"todoist · add_task\"."
  },
  "agent.approval.web": {
    "message": "{name} wants to open a web page",
    "description": "Chat transcript approval card title: the agent asks to fetch a web page. name: agent name."
  },
  "agent.approval.field.after": {
    "message": "New text",
    "description": "Chat transcript approval card field label: the text an edit puts in."
  },
  "agent.approval.field.before": {
    "message": "Old text",
    "description": "Chat transcript approval card field label: the text an edit replaces."
  },
  "agent.approval.field.command": {
    "message": "Command",
    "description": "Chat transcript approval card field label: the shell command to run."
  },
  "agent.approval.field.content": {
    "message": "Content",
    "description": "Chat transcript approval card field label: what the agent writes into a file."
  },
  "agent.approval.field.diff": {
    "message": "Changes",
    "description": "Chat transcript approval card field label: the diff of a file change."
  },
  "agent.approval.field.file": {
    "message": "File",
    "description": "Chat transcript approval card field label: the file the agent wants to read or change."
  },
  "agent.approval.field.folder": {
    "message": "Folder",
    "description": "Chat transcript approval card field label: the folder a command runs in."
  },
  "agent.approval.field.path": {
    "message": "Path",
    "description": "Chat transcript approval card field label: a file or folder path."
  },
  "agent.approval.field.pattern": {
    "message": "Pattern",
    "description": "Chat transcript approval card field label: the search pattern of a file search."
  },
  "agent.approval.field.query": {
    "message": "Search",
    "description": "Chat transcript approval card field label: what the agent wants to search for."
  },
  "agent.approval.field.reason": {
    "message": "Reason",
    "description": "Chat transcript approval card field label: why the agent asks."
  },
  "agent.approval.field.url": {
    "message": "Web address",
    "description": "Chat transcript approval card field label: the web page the agent wants to open."
  },
  "agent.approval.showAll": {
    "message": "Show all",
    "description": "Chat transcript approval card: unfolds a long command or file content."
  },
  "agent.approval.showLess": {
    "message": "Show less",
    "description": "Chat transcript approval card: folds a long value again."
  },
  "agent.approval.truncated": {
    "message": { "one": "{shown} more character not shown", "other": "{shown} more characters not shown" },
    "description": "Chat transcript approval card, under a value Rukoo had to shorten (over 20,000 characters). shown: the number, formatted."
  },
  "agent.choices.accept": {
    "message": "Allow",
    "description": "Chat transcript approval button: allow this command or change."
  },
  "agent.choices.acceptForSession": {
    "message": "Allow for this chat",
    "description": "Chat transcript approval button: allow similar requests for the rest of this chat."
  },
  "agent.choices.allow": {
    "message": "Allow",
    "description": "Chat transcript approval button: let the agent do it."
  },
  "agent.choices.always": {
    "message": "Always allow",
    "description": "Chat transcript approval button: allow this from now on."
  },
  "agent.choices.approve": {
    "message": "Approve",
    "description": "Chat transcript approval button for a proposed action."
  },
  "agent.choices.cancel": {
    "message": "Cancel",
    "description": "Chat transcript approval button: cancel the request."
  },
  "agent.choices.decline": {
    "message": "Decline",
    "description": "Chat transcript approval button that turns down a proposed action."
  },
  "agent.choices.deny": {
    "message": "Deny",
    "description": "Chat transcript approval button: do not let the agent do it."
  },
  "agent.choices.once": {
    "message": "Allow once",
    "description": "Chat transcript approval button: allow this one time."
  },
  "agent.choices.session": {
    "message": "Allow for this turn",
    "description": "Chat transcript approval button: allow until the agent finishes this answer."
  },
  "agent.draft.forward": {
    "message": "Wrote a forward",
    "description": "Chat transcript draft card title: the agent wrote a forwarded email."
  },
  "agent.draft.gone": {
    "message": "That draft is no longer open.",
    "description": "Toast when you use Show or Undo on a draft card but the composer was closed."
  },
  "agent.draft.cannotUndo": {
    "message": "Can't undo this draft anymore",
    "description": "Tooltip on the disabled Undo button of a draft card: its composer closed or the agent wrote again after your edits."
  },
  "agent.draft.new": {
    "message": "Wrote a new email",
    "description": "Chat transcript draft card title: the agent wrote a new email."
  },
  "agent.draft.reply": {
    "message": "Wrote a reply",
    "description": "Chat transcript draft card title: the agent wrote a reply in the composer."
  },
  "agent.draft.replyAll": {
    "message": "Wrote a reply to all",
    "description": "Chat transcript draft card title: the agent wrote a reply to all."
  },
  "agent.draft.show": {
    "message": "Show",
    "description": "Chat transcript draft card button that shows the draft in the composer."
  },
  "agent.draft.undone": {
    "message": "Undone",
    "description": "Chat transcript draft card: state after you undid the draft."
  },
  "agent.empty.body": {
    "message": "Looks things up and writes the draft. Sending stays with you.",
    "description": "Chat panel empty state line under the heading while an email is open."
  },
  "agent.empty.bodyCalendar": {
    "message": "Find an open time or ask about an upcoming event.",
    "description": "Chat panel empty state in Calendar (renderEmpty in agent/panel.js)."
  },
  "agent.empty.bodyLeftOut": {
    "message": "Add the email to work on it, or start with what needs you today.",
    "description": "Chat panel empty state line after you left the open email out of the new chat; Add this email is the chip above the input (renderEmpty in agent/panel.js)."
  },
  "agent.empty.bodyNoEmail": {
    "message": "Open an email to work on it, or start with what needs you today.",
    "description": "Chat panel empty state line under the heading without an open email."
  },
  "agent.empty.setupBody": {
    "message": "Rukoo needs a few details before it can reach {name}.",
    "description": "Chat panel empty state line when the agent is not set up; Set up {name} and Chat with buttons for ready agents are below it (renderEmpty in agent/panel.js)."
  },
  "agent.empty.setupTitle": {
    "message": "Set up {name} to start",
    "description": "Chat panel empty state heading when the agent is not set up or installed."
  },
  "agent.empty.setupBodyDraft": {
    "message": "Rukoo needs a few details before it can reach {name}. Your message stays here until you set up {name} or pick another agent.",
    "description": "Chat panel empty state line instead of agent.empty.setupBody when the person already wrote or attached something for this agent and it then stopped taking messages; the input is hidden meanwhile, and the message is not sent anywhere else. name: the agent's name (renderEmpty in agent/panel.js)."
  },
  "agent.empty.removedTitle": {
    "message": "{name} was removed",
    "description": "Chat panel empty state heading when the agent of the chat being written was removed in Settings > Agents (a custom agent). name: the agent's name (renderEmpty in agent/panel.js)."
  },
  "agent.empty.removedBody": {
    "message": "{name} is no longer in Settings → Agents. Pick another agent for this chat. Anything you wrote stays here.",
    "description": "Chat panel empty state line under agent.empty.removedTitle; Chat with buttons for ready agents are below it. name: the agent's name (renderEmpty in agent/panel.js)."
  },
  "agent.empty.chatWith": {
    "message": "Chat with {name}",
    "description": "Chat panel empty state: button on the card of an agent that isn't set up or can't be reached; it switches this new chat to another agent that is ready, as the agent menu under the input does. name: that agent's name, e.g. Claude (emptyActions in agent/panel.js)."
  },
  "agent.empty.offlineTitle": {
    "message": "{name} can't be reached",
    "description": "Chat panel empty state heading when Rukoo couldn't reach the agent's server or program the last time it checked. name: the agent's name (renderEmpty in agent/panel.js)."
  },
  "agent.empty.offlineBody": {
    "message": "Rukoo couldn't reach {name} the last time it checked. The quick actions come back once it answers.",
    "description": "Chat panel empty state line under agent.empty.offlineTitle; the quick action chips are hidden while the agent can't be reached. name: the agent's name (renderEmpty in agent/panel.js)."
  },
  "agent.empty.tryAgain": {
    "message": "Try again",
    "description": "Chat panel empty state: primary button on the card of an agent that can't be reached; Rukoo tests the connection again (checkAgain in agent/panel.js)."
  },
  "agent.empty.checking": {
    "message": "Checking...",
    "description": "Chat panel empty state: the Try again button while Rukoo tests the agent's connection (emptyActions in agent/panel.js)."
  },
  "agent.empty.checkSettings": {
    "message": "Check settings",
    "description": "Chat panel empty state: button on the card of an agent that can't be reached; it opens Settings > Agents at that agent's card (emptyActions in agent/panel.js)."
  },
  "agent.empty.title": {
    "message": "What should {name} do with this email?",
    "description": "Chat panel empty state heading while an email is open; name is the agent."
  },
  "agent.empty.titleCalendar": {
    "message": "Ask {name} about your calendar",
    "description": "Chat panel empty state heading in Calendar. {name} is the agent's display name."
  },
  "agent.empty.titleNoEmail": {
    "message": "Ask {name} about your mail",
    "description": "Chat panel empty state heading without an open email; name is the agent."
  },
  "agent.empty.titleChat": {
    "message": "{name} doesn't see team chat",
    "description": "Agent panel: empty-state title in Chat mode, where the agent can't read team chat. {name}: the agent's name. src/renderer/agent/panel.js"
  },
  "agent.empty.bodyChat": {
    "message": "Rukoo keeps workspace messages away from your personal agents. Paste what you want help with, or ask anything else.",
    "description": "Agent panel: empty-state text in Chat mode, under agent.empty.titleChat. src/renderer/agent/panel.js"
  },
  "agent.effort.button": {
    "message": "Effort: {effort}",
    "description": "Chat panel input: tooltip and accessible name of the effort button beside the model button; effort is the chosen level or Default (refreshPickers in agent/panel.js)."
  },
  "agent.effort.default": {
    "message": "Default",
    "description": "Chat panel effort menu: first row, the agent decides how much effort to spend; also the effort button's name while nothing is picked (effortItems and refreshPickers in agent/panel.js)."
  },
  "agent.effort.high": {
    "message": "High",
    "description": "Chat panel effort menu: effort level high (effortName in agent/panel.js)."
  },
  "agent.effort.low": {
    "message": "Low",
    "description": "Chat panel effort menu: effort level low (effortName in agent/panel.js)."
  },
  "agent.effort.max": {
    "message": "Max",
    "description": "Chat panel effort menu: effort level max, the most effort (effortName in agent/panel.js)."
  },
  "agent.effort.medium": {
    "message": "Medium",
    "description": "Chat panel effort menu: effort level medium (effortName in agent/panel.js)."
  },
  "agent.effort.minimal": {
    "message": "Minimal",
    "description": "Chat panel effort menu: effort level minimal, less than low (effortName in agent/panel.js)."
  },
  "agent.effort.title": {
    "message": "Effort",
    "description": "Chat panel effort menu: heading above the effort levels; effort is how much the model thinks before it answers (effortItems in agent/panel.js)."
  },
  "agent.effort.ultra": {
    "message": "Ultra",
    "description": "Chat panel effort menu: effort level ultra, above max, offered by some Codex models (effortName in agent/panel.js)."
  },
  "agent.effort.xhigh": {
    "message": "Extra high",
    "description": "Chat panel effort menu and button: effort level xhigh, between high and max (effortName in agent/panel.js)."
  },
  "agent.errors.busy": {
    "message": "{name} is still working on the last message.",
    "description": "Chat panel error: a message was sent while the agent was still busy."
  },
  "agent.errors.disabled": {
    "message": "{name} is turned off in Settings.",
    "description": "Chat panel error: the agent is switched off."
  },
  "agent.errors.removed": {
    "message": "{name} is no longer in Settings, so your message wasn't sent. Pick another agent.",
    "description": "Chat panel error: Rukoo refused to start a chat with an agent that was removed in Settings > Agents (a custom agent), instead of sending the message to another agent. The message stays in the input. name: the agent's name."
  },
  "agent.errors.not-configured": {
    "message": "{name} isn't set up yet.",
    "description": "Chat panel error: the agent has no address or key."
  },
  "agent.errors.not-installed": {
    "message": "{name} isn't installed on this computer.",
    "description": "Chat panel error: the agent program was not found."
  },
  "agent.errors.offline": {
    "message": "Can't reach {name}.",
    "description": "Chat panel error: the agent server or program did not answer; name is the agent."
  },
  "agent.errors.protocol": {
    "message": "{name} sent something Rukoo didn't understand.",
    "description": "Chat panel error: unexpected response from the agent."
  },
  "agent.errors.rate-limited": {
    "message": "{name} is getting too many requests. Try again in a moment.",
    "description": "Chat panel error: the agent answered with a rate limit."
  },
  "agent.errors.spawn-failed": {
    "message": "{name} didn't start.",
    "description": "Chat panel error: the agent program could not be started or stopped unexpectedly."
  },
  "agent.errors.stopped": {
    "message": "Stopped.",
    "description": "Chat panel: shown when the turn was stopped."
  },
  "agent.errors.timeout": {
    "message": "{name} took too long to answer.",
    "description": "Chat panel error: the agent did not answer in time."
  },
  "agent.errors.unauthorized": {
    "message": "{name} didn't accept the key or token.",
    "description": "Chat panel error: authentication with the agent failed."
  },
  "agent.errors.unknown": {
    "message": "Something went wrong.",
    "description": "Chat panel error: fallback when the cause is not known."
  },
  "agent.files.adding": {
    "message": "Adding {name}",
    "description": "Chat panel, accessible name of a file chip while the file is still being read and handed to main; name is the file name (pendingChip in agent/panel.js)."
  },
  "agent.files.blocked": {
    "message": "{name} is a program or script. Rukoo doesn't hand those to agents.",
    "description": "Chat panel notice after you attach a program or script (.exe, .js and the like) to a chat message; name is the file name (takeFiles and refusal in agent/panel.js)."
  },
  "agent.files.emailGone": {
    "message": "An email you added is no longer here. Your message was not sent; the other attachments are still there.",
    "description": "Chat panel notice when you send a message with an email attached that was moved or deleted meanwhile (send in agent/panel.js)."
  },
  "agent.files.folder": {
    "message": "{name} is a folder. Add the files in it instead.",
    "description": "Chat panel notice after you drop a folder on the chat; name is the folder name (addFiles in agent/panel.js)."
  },
  "agent.files.full": {
    "message": "{name} didn't fit: Rukoo already holds as many files as it keeps for unsent messages. Send or remove some first.",
    "description": "Chat panel notice when a file can't be attached because the files waiting in unsent chat messages already take the room Rukoo keeps for them (30 files or 120 MB); name is the file name (refusal in agent/panel.js)."
  },
  "agent.files.gone": {
    "message": {
      "one": "{count} file you attached was no longer ready to send, so your message was not sent. Attach it again; the other attachments are still there.",
      "other": "{count} files you attached were no longer ready to send, so your message was not sent. Attach them again; the other attachments are still there."
    },
    "description": "Chat panel notice when you send a message with files Rukoo let go of (after two hours); only their chips are removed. count: how many (send in agent/panel.js)."
  },
  "agent.files.tooBig": {
    "message": "{name} is larger than 10 MB, so it can't go to the agent.",
    "description": "Chat panel notice after you attach a file over 10 MB to a chat message; name is the file name (takeFiles, addFiles and refusal in agent/panel.js)."
  },
  "agent.files.tooMany": {
    "message": "A message takes up to {count} files.",
    "description": "Chat panel notice when you attach more files to one chat message than it takes; count is the maximum (takeFiles and addFiles in agent/panel.js)."
  },
  "agent.files.tooManyEmails": {
    "message": "A message takes up to {count} emails.",
    "description": "Chat panel notice when you drag more emails onto one chat message than it takes; count is the maximum (addEmails in agent/panel.js)."
  },
  "agent.files.unreadable": {
    "message": "{name} could not be read.",
    "description": "Chat panel notice when Rukoo could not read a file you attached; name is the file name (refusal and addFiles in agent/panel.js)."
  },
  "agent.notices.approval-too-long": {
    "message": "Declined without asking: {title}. Part of it is too long to show here, so you could not check it.",
    "description": "Chat transcript info line: Rukoo declined an approval request itself because a value was too long to show in full; title is the request."
  },
  "agent.notices.kept-approval": {
    "message": "Not done yet: {title}. {name} hears about your approval with your next message.",
    "description": "Chat transcript info line: you approved a proposal, but the follow-up turn could not start (for example the app quit). title is the proposal, name the agent."
  },
  "agent.notices.auto-approved": {
    "message": "Allowed without asking: {title}",
    "description": "Chat transcript info line: the agent proposed an action in another system (propose_action) and the chat's permission level is Full permission, so Rukoo let it go ahead without an approval card. title is what the agent said it will do, e.g. \"Add 2 tasks to Todoist\" (tools.js proposeAction, agent/panel.js localizeNotice)."
  },
  "agent.notices.new-session": {
    "message": "{name} started a new session",
    "description": "Chat panel info line (agent/panel.js localizeNotice): Claude Code or Hermes no longer had this chat's session, so it started a new one (claude.js ClaudeAdapter.turn, hermes.js HermesAdapter.session). Rukoo sends that session the email and a recap of the chat. name is the agent name."
  },
  "agent.notices.new-thread": {
    "message": "{name} started a new thread",
    "description": "Chat panel info line (agent/panel.js localizeNotice): Codex could not reopen this chat's thread, so it started a new one (codex.js CodexAdapter.ensureThread). Rukoo sends that thread the email and a recap of the chat. name is the agent name."
  },
  "agent.errors.window": {
    "message": "Rukoo's main window is closed.",
    "description": "Chat panel error: an agent needed the main window, which was closed."
  },
  "agent.items.approved": {
    "message": "Approved",
    "description": "Chat transcript approval card: state after you approved."
  },
  "agent.items.denied": {
    "message": "Declined",
    "description": "Chat transcript approval card: state after you declined or denied."
  },
  "agent.items.emailSource": {
    "message": "Email",
    "description": "Chat transcript: label on a source card that points to an email in Rukoo."
  },
  "agent.items.plan": {
    "message": "Plan",
    "description": "Chat transcript: heading of a plan card when the agent gave it no title."
  },
  "agent.items.sources": {
    "message": "Sources",
    "description": "Chat transcript: heading of the sources card when the agent gave it no title."
  },
  "agent.items.expired": {
    "message": "Expired",
    "description": "Chat transcript approval card: the request ended before you answered."
  },
  "agent.items.thinking": {
    "message": "Thinking",
    "description": "Chat transcript: shimmering label while the agent reasons."
  },
  "agent.items.thoughtFor": {
    "message": "Thought for {count}s",
    "description": "Chat transcript: label after the agent reasoned; count is seconds."
  },
  "agent.items.waiting": {
    "message": "Waiting for you",
    "description": "Chat transcript approval card: state while the agent waits for your answer."
  },
  "agent.items.working": {
    "message": "{name} is working on it...",
    "description": "Chat transcript: shown after you send a message, before the agent responds."
  },
  "agent.items.youApproved": {
    "message": "You approved",
    "description": "Chat transcript: compact line before the title of something you approved."
  },
  "agent.items.youDeclined": {
    "message": "You declined",
    "description": "Chat transcript: compact line before the title of something you declined."
  },
  "agent.mail.unsubscribeEmailMany": {
    "message": "Opened {count} unsubscribe emails. Send them to finish.",
    "description": "Chat transcript notice: senders only offer unsubscribing by email, so Rukoo opened that many prepared emails for you to send."
  },
  "agent.mail.unsubscribeEmailOne": {
    "message": "Opened an unsubscribe email to {address}. Send it to finish.",
    "description": "Chat transcript notice: the sender only offers unsubscribing by email; Rukoo opened a prepared email to address for you to send."
  },
  "agent.mail.unsubscribePageMany": {
    "message": "Opened {count} unsubscribe pages in your browser. Finish there; Rukoo Mail can't tell whether they worked.",
    "description": "Chat transcript notice: the senders' unsubscribe links are web pages, so Rukoo opened that many in the browser; the user may still have to confirm on each."
  },
  "agent.mail.unsubscribePageOne": {
    "message": "Opened the unsubscribe page for {name} in your browser. Finish there; Rukoo Mail can't tell whether it worked.",
    "description": "Chat transcript notice: the sender's unsubscribe link is a web page, so Rukoo opened it in the browser; the user may still have to confirm there. name is the sender's name or address."
  },
  "agent.mail.archive": {
    "message": { "one": "Archived {count} email", "other": "Archived {count} emails" },
    "description": "Chat transcript notice after Rukoo archived mail for an agent; count is the number of emails."
  },
  "agent.mail.mark_read": {
    "message": { "one": "Marked {count} email as read", "other": "Marked {count} emails as read" },
    "description": "Chat transcript notice after Rukoo marked mail as read for an agent."
  },
  "agent.mail.mark_unread": {
    "message": { "one": "Marked {count} email as unread", "other": "Marked {count} emails as unread" },
    "description": "Chat transcript notice after Rukoo marked mail as unread for an agent."
  },
  "agent.mail.move": {
    "message": { "one": "Moved {count} email to {folder}", "other": "Moved {count} emails to {folder}" },
    "description": "Chat transcript notice after Rukoo moved mail for an agent; folder is the folder path."
  },
  "agent.mail.star": {
    "message": { "one": "Starred {count} email", "other": "Starred {count} emails" },
    "description": "Chat transcript notice after Rukoo added a star to mail for an agent."
  },
  "agent.mail.trash": {
    "message": { "one": "Moved {count} email to Trash", "other": "Moved {count} emails to Trash" },
    "description": "Chat transcript notice after Rukoo deleted mail for an agent (moved to the trash)."
  },
  "agent.mail.undo": {
    "message": { "one": "Put {count} email back", "other": "Put {count} emails back" },
    "description": "Chat transcript notice after you undid a mail action from the chat."
  },
  "agent.mail.unstar": {
    "message": { "one": "Removed the star from {count} email", "other": "Removed the star from {count} emails" },
    "description": "Chat transcript notice after Rukoo removed stars for an agent."
  },
  "agent.model.button": {
    "message": "Model: {model}",
    "description": "Chat panel input: tooltip and accessible name of the model button beside the agent picker; model is the model name or Default model (refreshPickers in agent/panel.js)."
  },
  "agent.model.default": {
    "message": "Default",
    "description": "Chat panel model menu: first row, the chat uses the agent's default model from Settings, else the agent's own (modelItems in agent/panel.js)."
  },
  "agent.model.defaultButton": {
    "message": "Default model",
    "description": "Chat panel input: text of the model button while the chat follows the agent's default and Settings name no model (refreshPickers in agent/panel.js). Keep it short: at the panel's usual 380px it shares the row with the agent, the effort dial and the permission level."
  },
  "agent.model.failed": {
    "message": "Could not load the models",
    "description": "Chat panel model menu: disabled row when the agent did not list its models; the menu still offers the default (modelItems in agent/panel.js)."
  },
  "agent.model.loading": {
    "message": "Loading models...",
    "description": "Chat panel model menu: disabled row while the agent's model list loads (modelItems in agent/panel.js)."
  },
  "agent.model.routes": {
    "message": "Model routes",
    "description": "Chat panel model menu: heading above the Hermes model_routes aliases, short names a Hermes server maps to a model (modelItems in agent/panel.js)."
  },
  "agent.model.title": {
    "message": "Model",
    "description": "Chat panel model menu: heading at the top of the menu (modelItems in agent/panel.js)."
  },
  "agent.panel.addContext": {
    "message": "Add this email",
    "description": "Chat panel input: dashed chip in the email chip's place after you left the email out of a new chat; clicking it puts the email back (contextChip and attach in agent/panel.js)."
  },
  "agent.panel.addToChat": {
    "message": "Add to chat",
    "description": "Item in an email's menu (the reader's More button, a right-click on the list) and in the menu for checked emails: adds the email or emails to the message being written in the chat panel, as dragging them onto the panel does, and opens the panel if it is closed (addToChatItem in app.js)."
  },
  "agent.panel.inChatAlready": {
    "message": {
      "one": "That email is in the chat already.",
      "other": "Those emails are in the chat already."
    },
    "description": "Chat panel notice after Add to chat (email menus) when every email picked is already the chat's own email, a newer email the chat was continued from, or added to the message being written; count: how many were picked (addEmails in agent/panel.js)."
  },
  "agent.panel.attach": {
    "message": "Attach files",
    "description": "Chat panel input: tooltip and label of the paperclip button before the email chip, and the title of the file dialog it opens (pickFiles in agent/panel.js, chatComposer in agent/bui.js, agentPickFiles in main.js)."
  },
  "agent.panel.close": {
    "message": "Close chat",
    "description": "Chat panel header: tooltip of the button that closes the panel."
  },
  "agent.panel.continueChat": {
    "message": "Continue the chat about the earlier message",
    "description": "Chat panel empty state: quiet row under the quick actions when the open email has no chat but an earlier email in its thread has one; the agent and the chat's date are under it (renderEmpty and continueChat in agent/panel.js)."
  },
  "agent.panel.dropHere": {
    "message": "Drop files or emails here to add them to your message",
    "description": "Chat panel: text in the dashed area that appears while you drag files from Explorer or emails from the list over the panel (localizeChrome in agent/panel.js)."
  },
  "agent.panel.history": {
    "message": "Recent chats",
    "description": "Chat panel header: tooltip of the bell button that lists the chats, newest message first, while none has news (renderNews in agent/panel.js)."
  },
  "agent.panel.historyFrom": {
    "message": "From \"{title}\"",
    "description": "Chat panel, list of chats under the bell: heading above the chats about one email or meeting, which are listed by what you asked. title is the email subject or meeting title (chatItems in agent/panel.js)."
  },
  "agent.panel.historyOther": {
    "message": "Other chats",
    "description": "Chat panel, list of chats under the bell: heading above chats that are about no email or meeting (chatItems in agent/panel.js)."
  },
  "agent.panel.historyNews": {
    "message": "Recent chats, {count} new",
    "description": "Chat panel header: tooltip and accessible name of the bell button while chats have news: an answer you have not seen, or an agent waiting for your approval. count: how many chats (renderNews in agent/panel.js)."
  },
  "agent.panel.chatWorking": {
    "message": "Working…",
    "description": "Chat panel, list of chats under the bell: second line of a chat whose agent is working on an answer, after the agent's name (chatItems in agent/panel.js)."
  },
  "agent.panel.chatReady": {
    "message": "Reply ready",
    "description": "Chat panel, list of chats under the bell: second line of a chat whose agent answered while you were looking at another chat or had the panel closed, after the agent's name. Next to a blue dot (chatItems in agent/panel.js)."
  },
  "agent.panel.chatFailed": {
    "message": "Stopped with an error",
    "description": "Chat panel, list of chats under the bell: second line of a chat whose agent hit an error while you were looking at another chat, after the agent's name. Next to a red dot (chatItems in agent/panel.js)."
  },
  "agent.panel.jump": {
    "message": "Go to the latest message",
    "description": "Chat panel: tooltip of the arrow that scrolls back down after you scrolled up."
  },
  "agent.panel.label": {
    "message": "Agent chat",
    "description": "Chat panel: accessible name of the side panel where you chat with an agent."
  },
  "agent.panel.needsEmail": {
    "message": "Open an email first.",
    "description": "Chat panel toast: an email quick action was picked while no email is attached."
  },
  "agent.panel.removeAttachment": {
    "message": "Remove {name}",
    "description": "Chat panel input: label of the x on a file or email chip you attached to the message; name is the file name or the email subject (fileChip and emailChip in agent/panel.js)."
  },
  "agent.panel.skillMissing": {
    "message": "Rukoo can't find the skill /{name} anymore.",
    "description": "Chat panel toast (panel.js send): you picked a skill from the slash command menu, but its folder is gone or no longer valid. name is the skill name."
  },
  "agent.panel.needsYou": {
    "message": "An agent is waiting for your approval",
    "description": "Toast when an agent asks for approval in a chat that is not on screen."
  },
  "agent.panel.draftBlocked": {
    "message": "{name} has a draft for you. Finish or close the email you're writing first.",
    "description": "Toast when a chat that is not on screen wants to write a draft while you are writing another email. name: agent name."
  },
  "agent.panel.new": {
    "message": "New chat",
    "description": "Chat panel header: tooltip of the plus button that starts a new conversation."
  },
  "agent.panel.newChat": {
    "message": "New chat",
    "description": "Chat panel header: title line for a conversation without a title yet, and history fallback."
  },
  "agent.panel.newerMessage": {
    "message": "Newer message",
    "description": "Chat panel input: grey text in the second email chip, next to the subject of the newer email you continued an earlier chat from, while that email is open (contextChip in agent/panel.js)."
  },
  "agent.panel.newerPending": {
    "message": "You continued this chat from this newer message. It goes to {name} with your next message.",
    "description": "Chat panel input: tooltip of Newer message in the second email chip, before the agent has had that email; name is the agent (contextChip in agent/panel.js)."
  },
  "agent.panel.newerSent": {
    "message": "You continued this chat from this newer message. {name} has it.",
    "description": "Chat panel input: tooltip of Newer message in the second email chip, once a message took that email to the agent; name is the agent (contextChip in agent/panel.js)."
  },
  "agent.panel.noHistory": {
    "message": "No chats yet",
    "description": "Chat panel history menu: shown when there are no earlier conversations."
  },
  "agent.panel.noMatches": {
    "message": "No matching commands",
    "description": "Chat panel slash command menu: shown when no command matches what you typed."
  },
  "agent.panel.editShortcuts": {
    "message": "Edit quick actions",
    "description": "Chat panel empty state: tooltip and accessible name of the round button after the quick action chips (suggestionEdit in agent/bui.js); it opens Settings > Agents > Shortcuts."
  },
  "agent.panel.skillsLoading": {
    "message": "Loading skills…",
    "description": "Chat panel input, $ menu: shown while Rukoo asks the agent for its own skills (Hermes, Claude Code or Codex)."
  },
  "agent.panel.noSkills": {
    "message": "No skills found",
    "description": "Chat panel input, $ menu: the agent answered, but has no skills installed."
  },
  "agent.panel.skillsFailed": {
    "message": "Couldn't load {name}'s skills",
    "description": "Chat panel input, $ menu: Rukoo could not get the list of the agent's own skills, for a reason it has no sentence for. name: the agent (Hermes, Claude, Codex)."
  },
  "agent.panel.skillsOf": {
    "message": "{name}'s skills",
    "description": "Chat panel input, $ menu: grey heading above the list of the agent's own skills. name: the agent (Hermes, Claude, Codex)."
  },
  "agent.panel.skillChip": {
    "message": "Skill {name}",
    "description": "Chat panel: what a screen reader says for the chip of one of the agent's own skills, in the input and in a sent message. name: the skill as the chip shows it (Babysit, Meeting Prep)."
  },
  "agent.panel.pickAgent": {
    "message": "Choose agent",
    "description": "Chat panel input: label of the agent picker (Hermes, Claude Code, Codex)."
  },
  "agent.panel.placeholder": {
    "message": "Ask {name}...",
    "description": "Chat panel input placeholder without an email; name is the agent name."
  },
  "agent.panel.placeholderEmail": {
    "message": "Ask {name} about this email...",
    "description": "Chat panel input placeholder while an email is attached; name is the agent name."
  },
  "agent.panel.removeContext": {
    "message": "Leave this email out",
    "description": "Chat panel input: tooltip of the x on the email chip of a chat that has not started yet; the chat then starts without the email (contextChip and detach in agent/panel.js)."
  },
  "agent.panel.send": {
    "message": "Send",
    "description": "Chat panel input: label of the button that sends your chat message (not an email)."
  },
  "agent.panel.leftOutFiles": {
    "message": { "one": "New chat left out {count} file you added.", "other": "New chat left out {count} files you added." },
    "description": "Chat panel, above the input after New chat: the files you had attached to the message you were writing did not come along. Put back attaches them again (newChat in agent/panel.js)."
  },
  "agent.panel.leftOutEmails": {
    "message": { "one": "New chat left out {count} email you added.", "other": "New chat left out {count} emails you added." },
    "description": "Chat panel, above the input after New chat: the emails you had added to the message you were writing did not come along. Put back adds them again (newChat in agent/panel.js)."
  },
  "agent.panel.leftOutBoth": {
    "message": "New chat left out {count} files and emails you added.",
    "description": "Chat panel, above the input after New chat: the files and emails you had added to the message you were writing did not come along. count is the total, 2 or more. Put back adds them again (newChat in agent/panel.js)."
  },
  "agent.panel.putBack": {
    "message": "Put back",
    "description": "Chat panel: button on the line above the input after New chat; it attaches the files and emails New chat left out again (newChat in agent/panel.js)."
  },
  "agent.panel.setUp": {
    "message": "Set up {name}",
    "description": "Chat panel: link-style button above the disabled input and primary button on the empty state's card; it opens Settings, Agents at that agent's card. name is the agent name."
  },
  "agent.panel.show": {
    "message": "Show",
    "description": "Toast action that opens the chat with the waiting approval."
  },
  "agent.panel.sourceGone": {
    "message": "That email is no longer in Rukoo. It may have been deleted, or moved to a folder Rukoo has not downloaded.",
    "description": "Chat panel toast: you clicked a source card for an email that Rukoo can no longer find."
  },
  "agent.panel.stop": {
    "message": "Stop",
    "description": "Chat panel input: label of the button that stops the agent while it works."
  },
  "agent.panel.steer": {
    "message": "Steer",
    "description": "Chat panel input, while the agent works: the way of sending that hands your message to the agent during its current turn, so it can change course. Label of the main part of the split send button and of its menu row (chatComposer in agent/bui.js). Short verb."
  },
  "agent.panel.steerHint": {
    "message": "{name} reads it before its next step",
    "description": "Chat panel, while the agent works: what Steer does, under Steer in the send menu and in the button's tooltip; also the line under a steered message that the agent has not read yet. name is the agent name."
  },
  "agent.panel.queue": {
    "message": "Queue",
    "description": "Chat panel input, while the agent works: the way of sending that holds your message until the agent's current turn is over and then sends it. Menu row in the send menu, and the main button for an agent that can't take a message during its turn. Short verb."
  },
  "agent.panel.queueHint": {
    "message": "Sends when {name} is done",
    "description": "Chat panel, while the agent works: what Queue does, under Queue in the send menu and in the button's tooltip; also the line under a queued message at the end of the conversation. name is the agent name."
  },
  "agent.panel.cantSteer": {
    "message": "{name} can't read messages while it works",
    "description": "Chat panel send menu: why Steer is off for this agent (OpenClaw, or a Hermes server without the steer route); its messages are queued instead. name is the agent name."
  },
  "agent.panel.sendOptions": {
    "message": "Send options",
    "description": "Chat panel input, while the agent works: accessible name and tooltip of the chevron beside the send button, which opens the menu with Steer and Queue."
  },
  "agent.queue.list": {
    "message": "Messages waiting to be sent",
    "description": "Chat panel: accessible name of the list at the end of the conversation with the messages you sent while the agent worked that are not in the conversation yet (showQueue in agent/panel.js)."
  },
  "agent.queue.fallback": {
    "message": "{name} can't read messages while it works. This one sends when {name} is done.",
    "description": "Chat panel: line under a message you meant to steer, which waits instead because the agent can't take a message during its turn. name is the agent name."
  },
  "agent.queue.held": {
    "message": "Not sent yet",
    "description": "Chat panel: line under a waiting message once the agent stopped working without sending it (you pressed Stop, the turn failed, or Rukoo restarted). It waits until you send it, edit it or remove it."
  },
  "agent.queue.sendNow": {
    "message": "Send now",
    "description": "Chat panel: button under a waiting message, while the agent is idle, that sends it as the next message."
  },
  "agent.queue.steerNow": {
    "message": "Steer now",
    "description": "Chat panel: button under a queued message, while the agent works, that hands it to the agent during the current turn instead of after it."
  },
  "agent.queue.edit": {
    "message": "Edit",
    "description": "Chat panel: button under a waiting message that takes it out of the queue and puts its text and attachments back in the input."
  },
  "agent.queue.editFull": {
    "message": "This message keeps waiting: the one you're writing has no room for its attachments. A message takes up to {files} files and {emails} emails.",
    "description": "Chat panel notice after you click Edit under a waiting message whose files or emails don't fit next to those already in the input; the message stays in the queue. files and emails are the maximums per message (editQueued in agent/panel.js)."
  },
  "agent.queue.remove": {
    "message": "Remove",
    "description": "Chat panel: button under a waiting message that takes it out of the queue without sending it."
  },
  "agent.panel.toggle": {
    "message": "Chat with {name} (Ctrl+J)",
    "description": "Title bar: tooltip and accessible name of the agent chip that opens or closes the chat panel, while the agent has no news and isn't working. name is the agent the panel shows (setAgentPresence in app.js)."
  },
  "agent.panel.toggleWorking": {
    "message": "{name} is working (Ctrl+J)",
    "description": "Title bar: tooltip and accessible name of the agent chip while an agent works on an answer; the chip shows a spinning ring and the seconds. name is the agent (setAgentPresence in app.js)."
  },
  "agent.panel.toggleUnread": {
    "message": "New answer from {name} (Ctrl+J)",
    "description": "Title bar: tooltip and accessible name of the agent chip while the panel is closed and an answer came in that you haven't seen; the chip shows a blue dot. name is the agent that answered (setAgentPresence in app.js)."
  },
  "agent.panel.toggleWaiting": {
    "message": "{name} is waiting for you (Ctrl+J)",
    "description": "Title bar: tooltip and accessible name of the agent chip while the panel is closed and one chat waits for your approval; the chip shows an orange 1. name is the agent that waits (setAgentPresence in app.js)."
  },
  "agent.panel.toggleWaitingMany": {
    "message": "{count} chats are waiting for you (Ctrl+J)",
    "description": "Title bar: tooltip and accessible name of the agent chip while the panel is closed and several chats wait for your approval; the chip shows the orange count. count is 2 or more (setAgentPresence in app.js)."
  },
  "agent.panel.tooLong": {
    "message": {
      "one": "This message is {shown} character too long. Shorten it or send it in parts.",
      "other": "This message is {shown} characters too long. Shorten it or send it in parts."
    },
    "description": "Chat panel notice when you press Send on a message longer than a chat takes (20,000 characters). Nothing is sent and the text stays in the input. count: how many characters too many; shown: that number, formatted (send in agent/panel.js)."
  },
  "agent.panel.transcript": {
    "message": "Conversation",
    "description": "Chat panel: accessible name of the list of messages in the conversation."
  },
  "agent.panel.waitFiles": {
    "message": "Wait until the files are added, then send.",
    "description": "Chat panel: why Send is off while a file you dropped, pasted or picked is still being added (tooltip of the Send button), and the notice when you pick a quick action or skill meanwhile (refreshHolding and runAction in agent/panel.js)."
  },
  "agent.permission.title": {
    "message": "Permission level",
    "description": "Chat panel: heading of the permission menu, opened from the shield button beside Send. The level decides which actions of the agent wait for your approval in this chat (permissionItems in agent/panel.js)."
  },
  "agent.permission.button": {
    "message": "Permission level: {level}",
    "description": "Chat panel: tooltip and accessible name of the shield button beside Send. level is the chat's level, e.g. \"Ask\" (refreshPickers in agent/panel.js)."
  },
  "agent.permission.default": {
    "message": "Default",
    "description": "Chat panel permission menu: first row, the chat follows the permission level in Settings > Agents. The level it comes down to shows beside it (permissionItems in agent/panel.js)."
  },
  "agent.permission.ask": {
    "message": "Ask first",
    "description": "Name of the permission level where every action that changes something waits for your approval. Chat panel permission menu and button, Settings > Agents > Permission level. Keep it short: the button beside Send shows it."
  },
  "agent.permission.auto": {
    "message": "Auto",
    "description": "Name of the permission level where the agent acts alone on safe, reversible actions and asks before anything others see. Chat panel permission menu and button, Settings > Agents > Permission level. Keep it short."
  },
  "agent.permission.full": {
    "message": "Full permission",
    "description": "Name of the permission level where nothing waits for your approval. Chat panel permission menu, Settings > Agents > Permission level."
  },
  "agent.permission.fullShort": {
    "message": "Full",
    "description": "Short name of the Full permission level, on the small button beside Send in the chat panel (refreshPickers in agent/panel.js)."
  },
  "agent.permission.askHint": {
    "message": "Asks before every action",
    "description": "Chat panel permission menu: second line under Ask. One short line; the menu is narrow."
  },
  "agent.permission.autoHint": {
    "message": "Asks before deleting or what others see",
    "description": "Chat panel permission menu: second line under Auto, e.g. it still asks before deleting mail, invitations and changes in other systems. One short line; the menu is narrow."
  },
  "agent.permission.fullHint": {
    "message": "Never asks, not even before sending",
    "description": "Chat panel permission menu: second line under Full permission. Sending covers messages and calendar invitations. One short line; the menu is narrow."
  },
  "agent.permission.onlyInSettings": {
    "message": "For {name}, only in Settings",
    "description": "Chat panel permission menu: second line under a level that can't be picked, in a chat of Hermes or OpenClaw, for a level looser than the one in Settings > Agents. That agent's chats can be stricter than Settings but not looser; the user can pick the level for all chats in Settings. name is the agent's name, e.g. \"Hermes\". One short line; the menu is narrow."
  },
  "agent.panel.width": {
    "message": "Chat panel width",
    "description": "Chat panel: accessible name of the divider that resizes the panel."
  },
  "agent.plan.done": {
    "message": "Done",
    "description": "Chat transcript plan rows: status of a finished step."
  },
  "agent.plan.failed": {
    "message": "Failed",
    "description": "Chat transcript plan rows: status of a step that did not work."
  },
  "agent.plan.proposed": {
    "message": "Proposed",
    "description": "Chat transcript plan rows: status of a proposed step."
  },
  "agent.plan.running": {
    "message": "In progress",
    "description": "Chat transcript plan rows: status of a step the agent is working on."
  },
  "agent.plan.skipped": {
    "message": "Skipped",
    "description": "Chat transcript plan rows: status of a step the agent skipped."
  },
  "agent.plan.todo": {
    "message": "To do",
    "description": "Chat transcript plan rows: status of a step that is planned."
  },
  "agent.setup.disabled": {
    "message": "{name} is turned off.",
    "description": "Chat panel, above the disabled input: the agent is switched off in Settings."
  },
  "agent.setup.missing": {
    "message": "{name} isn't installed on this computer.",
    "description": "Chat panel, above the disabled input: the agent program was not found."
  },
  "agent.setup.removed": {
    "message": "{name} was removed in Settings.",
    "description": "Chat panel, above the disabled input: the agent of the chat being written was removed in Settings > Agents; the agent menu beside it picks another. name: the agent's name (setupNote in agent/panel.js)."
  },
  "agent.setup.unauthorized": {
    "message": "{name} didn't accept the API key.",
    "description": "Chat panel, above the disabled input: the agent rejected the key."
  },
  "agent.setup.unconfigured": {
    "message": "{name} isn't set up yet.",
    "description": "Chat panel, above the disabled input: the agent needs an address or key; name is the agent."
  },
  "agent.status.disabled": {
    "message": "Turned off",
    "description": "Chat panel and Settings: agent status when it is switched off in Settings."
  },
  "agent.status.missing": {
    "message": "Not installed",
    "description": "Chat panel and Settings: agent status when its program is not found on this computer."
  },
  "agent.status.offline": {
    "message": "Can't be reached",
    "description": "Chat panel and Settings: agent status when its server or program does not answer."
  },
  "agent.status.ready": {
    "message": "Ready",
    "description": "Chat panel and Settings: agent status when it can take a message."
  },
  "agent.status.removed": {
    "message": "Removed",
    "description": "Chat panel: status of an agent that was removed in Settings > Agents (a custom agent), shown in the panel header for a chat being written for it or a chat with it."
  },
  "agent.status.starting": {
    "message": "Starting...",
    "description": "Chat panel and Settings: agent status while Rukoo connects to the agents."
  },
  "agent.status.unauthorized": {
    "message": "Key not accepted",
    "description": "Chat panel and Settings: agent status when the agent rejects the API key or token."
  },
  "agent.status.unavailable": {
    "message": "Agents aren't available",
    "description": "Chat panel header and input: shown when this build has no agent support."
  },
  "agent.status.unconfigured": {
    "message": "Not set up",
    "description": "Chat panel and Settings: agent status when the address or key is missing."
  },
  "agent.status.unknown": {
    "message": "Status unknown",
    "description": "Chat panel and Settings: agent status when Rukoo cannot tell."
  },
  "agent.tools.generic.command": {
    "message": "Ran a command",
    "description": "Chat transcript tool chip: the agent ran a shell or terminal command."
  },
  "agent.tools.generic.code": {
    "message": "Ran code",
    "description": "Chat transcript tool chip: the agent ran a piece of code."
  },
  "agent.tools.generic.webSearch": {
    "message": "Searched the web",
    "description": "Chat transcript tool chip: the agent ran a web search."
  },
  "agent.tools.generic.webPage": {
    "message": "Opened a web page",
    "description": "Chat transcript tool chip: the agent fetched or read a web page."
  },
  "agent.tools.generic.browser": {
    "message": "Used the browser",
    "description": "Chat transcript tool chip: the agent clicked or navigated in a browser."
  },
  "agent.tools.generic.readFile": {
    "message": "Read a file",
    "description": "Chat transcript tool chip: the agent read a file on its own machine."
  },
  "agent.tools.generic.changeFiles": {
    "message": "Changed files",
    "description": "Chat transcript tool chip: the agent wrote or edited files."
  },
  "agent.tools.generic.subagent": {
    "message": "Ran a subagent",
    "description": "Chat transcript tool chip: the agent handed part of the work to a helper agent."
  },
  "agent.tools.generic.findFiles": {
    "message": "Looked through files",
    "description": "Chat transcript tool chip: the agent searched or listed files."
  },
  "agent.tools.generic.todo": {
    "message": "Updated its to-do list",
    "description": "Chat transcript tool chip: the agent updated its own internal to-do list."
  },
  "agent.tools.generic.lookupTools": {
    "message": "Looked up its tools",
    "description": "Chat transcript tool chip: the agent looked up which tools it has."
  },
  "agent.tools.generic.memory": {
    "message": "Checked its memory",
    "description": "Chat transcript tool chip: the agent read or searched its long-term memory."
  },
  "agent.tools.generic.skill": {
    "message": "Read a skill",
    "description": "Chat transcript tool chip: the agent read one of its skills (instructions it keeps)."
  },
  "agent.tools.generic.pastChats": {
    "message": "Searched past chats",
    "description": "Chat transcript tool chip: the agent searched its earlier conversations."
  },
  "agent.tools.generic.schedule": {
    "message": "Scheduled a job",
    "description": "Chat transcript tool chip: the agent created or changed a scheduled job."
  },
  "agent.tools.generic.sendMessage": {
    "message": "Sent a message",
    "description": "Chat transcript tool chip: the agent sent a message on another channel such as WhatsApp or Slack."
  },
  "agent.tools.generic.image": {
    "message": "Made an image",
    "description": "Chat transcript tool chip: the agent generated an image."
  },
  "agent.tools.generic.vision": {
    "message": "Looked at an image",
    "description": "Chat transcript tool chip: the agent analysed an image."
  },
  "agent.tools.get_context": {
    "message": "Read the open email",
    "description": "Chat transcript tool chip in a chat about an email: the agent read the email and what goes with it in Rukoo (the thread, checked emails, the draft). Not a screenshot. Without an email: agent.tools.get_context_view."
  },
  "agent.tools.get_context_view": {
    "message": "Looked at what's open",
    "description": "Chat transcript tool chip in a chat about no email (a meeting, the calendar, a chat without an email): the agent read what Rukoo has open. Not a screenshot. With an email: agent.tools.get_context."
  },
  "agent.tools.get_draft": {
    "message": "Checked the draft",
    "description": "Chat transcript tool chip: the agent read the composer."
  },
  "agent.tools.mail_action": {
    "message": "Proposed a mail action",
    "description": "Chat transcript tool chip: the agent asked Rukoo to archive, move or mark mail."
  },
  "agent.tools.propose_action": {
    "message": "Asked for approval",
    "description": "Chat transcript tool chip: the agent proposed an action and waits for you."
  },
  "agent.tools.read_attachment": {
    "message": "Read an attachment",
    "description": "Chat transcript tool chip: the agent opened an attachment."
  },
  "agent.tools.read_chat_file": {
    "message": "Read an attached file",
    "description": "Chat transcript tool chip: the agent opened a file you attached to a message (read_chat_file)."
  },
  "agent.tools.read_skill": {
    "message": "Read a skill",
    "description": "Chat transcript tool chip (panel.js toolProps): the agent read one of Rukoo's skills with read_skill."
  },
  "agent.tools.read_message": {
    "message": "Read an email",
    "description": "Chat transcript tool chip: the agent read a full email."
  },
  "agent.tools.running.read_chat_file": {
    "message": "Reading an attached file...",
    "description": "Chat transcript tool chip while it runs: the agent reads a file you attached. Present tense; the done form is agent.tools.read_chat_file."
  },
  "agent.tools.search_mail": {
    "message": "Searched your mail",
    "description": "Chat transcript tool chip: the agent searched your mailboxes."
  },
  "agent.tools.show_plan": {
    "message": "Made a plan",
    "description": "Chat transcript tool chip: the agent showed a plan of steps."
  },
  "agent.tools.show_sources": {
    "message": "Gathered sources",
    "description": "Chat transcript tool chip: the agent showed the sources it used."
  },
  "agent.tools.unknown": {
    "message": "Used a tool",
    "description": "Chat transcript tool chip: fallback when the tool has no name."
  },
  "agent.tools.write_draft": {
    "message": "Wrote the draft",
    "description": "Chat transcript tool chip: the agent wrote into the composer."
  },
  "agent.tools.running.get_context": {
    "message": "Reading the open email...",
    "description": "Chat transcript tool chip while it runs, in a chat about an email: the agent reads the email and what goes with it. Present tense; the done form is agent.tools.get_context."
  },
  "agent.tools.running.get_context_view": {
    "message": "Looking at what's open...",
    "description": "Chat transcript tool chip while it runs, in a chat about no email: the agent reads what Rukoo has open. Present tense; the done form is agent.tools.get_context_view."
  },
  "agent.tools.running.get_draft": {
    "message": "Checking the draft...",
    "description": "Chat transcript tool chip while it runs: the agent reads the composer. Present tense; the done form is agent.tools.get_draft."
  },
  "agent.tools.running.mail_action": {
    "message": "Proposing a mail action...",
    "description": "Chat transcript tool chip while it runs: the agent asks to archive, move or mark mail. Present tense; the done form is agent.tools.mail_action."
  },
  "agent.tools.running.propose_action": {
    "message": "Asking for approval...",
    "description": "Chat transcript tool chip while it runs: the agent proposes an action. Present tense; the done form is agent.tools.propose_action."
  },
  "agent.tools.running.read_attachment": {
    "message": "Reading an attachment...",
    "description": "Chat transcript tool chip while it runs: the agent reads an attachment. Present tense; the done form is agent.tools.read_attachment."
  },
  "agent.tools.running.read_skill": {
    "message": "Reading a skill...",
    "description": "Chat transcript tool chip while it runs (panel.js toolProps): the agent reads one of Rukoo's skills. Present tense; the done form is agent.tools.read_skill."
  },
  "agent.tools.running.read_message": {
    "message": "Reading an email...",
    "description": "Chat transcript tool chip while it runs: the agent reads an email. Present tense; the done form is agent.tools.read_message."
  },
  "agent.tools.running.search_mail": {
    "message": "Searching your mail...",
    "description": "Chat transcript tool chip while it runs: the agent searches your mail. Present tense; the done form is agent.tools.search_mail."
  },
  "agent.tools.running.show_plan": {
    "message": "Making a plan...",
    "description": "Chat transcript tool chip while it runs: the agent shows a plan. Present tense; the done form is agent.tools.show_plan."
  },
  "agent.tools.running.show_sources": {
    "message": "Gathering sources...",
    "description": "Chat transcript tool chip while it runs: the agent shows its sources. Present tense; the done form is agent.tools.show_sources."
  },
  "agent.tools.running.unknown": {
    "message": "Using a tool...",
    "description": "Chat transcript tool chip while it runs: a tool without a name. Present tense; the done form is agent.tools.unknown."
  },
  "agent.tools.running.write_draft": {
    "message": "Writing the draft...",
    "description": "Chat transcript tool chip while it runs: the agent writes into the composer. Present tense; the done form is agent.tools.write_draft."
  },
  "agent.tools.running.generic.command": {
    "message": "Running a command...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a shell command. Present tense; the done form is agent.tools.generic.command."
  },
  "agent.tools.running.generic.code": {
    "message": "Running code...",
    "description": "Chat transcript tool chip while the agent's own tool runs: code execution. Present tense; the done form is agent.tools.generic.code."
  },
  "agent.tools.running.generic.webSearch": {
    "message": "Searching the web...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a web search. Present tense; the done form is agent.tools.generic.webSearch."
  },
  "agent.tools.running.generic.webPage": {
    "message": "Opening a web page...",
    "description": "Chat transcript tool chip while the agent's own tool runs: fetching a web page. Present tense; the done form is agent.tools.generic.webPage."
  },
  "agent.tools.running.generic.browser": {
    "message": "Using the browser...",
    "description": "Chat transcript tool chip while the agent's own tool runs: browser automation. Present tense; the done form is agent.tools.generic.browser."
  },
  "agent.tools.running.generic.readFile": {
    "message": "Reading a file...",
    "description": "Chat transcript tool chip while the agent's own tool runs: reading a file. Present tense; the done form is agent.tools.generic.readFile."
  },
  "agent.tools.running.generic.changeFiles": {
    "message": "Changing files...",
    "description": "Chat transcript tool chip while the agent's own tool runs: writing or editing files. Present tense; the done form is agent.tools.generic.changeFiles."
  },
  "agent.tools.running.generic.subagent": {
    "message": "Running a subagent...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a subagent. Present tense; the done form is agent.tools.generic.subagent."
  },
  "agent.tools.running.generic.findFiles": {
    "message": "Looking through files...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a file search. Present tense; the done form is agent.tools.generic.findFiles."
  },
  "agent.tools.running.generic.todo": {
    "message": "Updating its to-do list...",
    "description": "Chat transcript tool chip while the agent's own tool runs: the agent's own to-do list. Present tense; the done form is agent.tools.generic.todo."
  },
  "agent.tools.running.generic.lookupTools": {
    "message": "Looking up its tools...",
    "description": "Chat transcript tool chip while the agent's own tool runs: the agent looks up which tools it has. Present tense; the done form is agent.tools.generic.lookupTools."
  },
  "agent.tools.running.generic.memory": {
    "message": "Checking its memory...",
    "description": "Chat transcript tool chip while the agent's own tool runs: the agent's memory. Present tense; the done form is agent.tools.generic.memory."
  },
  "agent.tools.running.generic.skill": {
    "message": "Reading a skill...",
    "description": "Chat transcript tool chip while the agent's own tool runs: the agent reads one of its skills. Present tense; the done form is agent.tools.generic.skill."
  },
  "agent.tools.running.generic.pastChats": {
    "message": "Searching past chats...",
    "description": "Chat transcript tool chip while the agent's own tool runs: the agent searches its past conversations. Present tense; the done form is agent.tools.generic.pastChats."
  },
  "agent.tools.running.generic.schedule": {
    "message": "Scheduling a job...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a scheduled job. Present tense; the done form is agent.tools.generic.schedule."
  },
  "agent.tools.running.generic.sendMessage": {
    "message": "Sending a message...",
    "description": "Chat transcript tool chip while the agent's own tool runs: a message to another channel. Present tense; the done form is agent.tools.generic.sendMessage."
  },
  "agent.tools.running.generic.image": {
    "message": "Making an image...",
    "description": "Chat transcript tool chip while the agent's own tool runs: image generation. Present tense; the done form is agent.tools.generic.image."
  },
  "agent.tools.running.generic.vision": {
    "message": "Looking at an image...",
    "description": "Chat transcript tool chip while the agent's own tool runs: image analysis. Present tense; the done form is agent.tools.generic.vision."
  },
  "agent.tools.list_events": {
    "message": "Checked your calendar",
    "description": "Chat transcript tool chip: the agent read the events in your calendar (list_events). src/renderer/agent/panel.js (toolProps)."
  },
  "agent.tools.find_free_time": {
    "message": "Looked for free time",
    "description": "Chat transcript tool chip: the agent looked for open time in your calendars (find_free_time)."
  },
  "agent.tools.create_event": {
    "message": "Proposed an event",
    "description": "Chat transcript tool chip: the agent asked Rukoo to add an event to your calendar (create_event); Rukoo asks you first."
  },
  "agent.tools.get_booking_link": {
    "message": "Got your booking link",
    "description": "Chat transcript tool chip: the agent read the link to your booking page (get_booking_link)."
  },
  "agent.tools.running.list_events": {
    "message": "Checking your calendar...",
    "description": "Chat transcript tool chip while it runs: the agent reads your calendar. Present tense; the done form is agent.tools.list_events."
  },
  "agent.tools.running.find_free_time": {
    "message": "Looking for free time...",
    "description": "Chat transcript tool chip while it runs: the agent looks for open time in your calendars. Present tense; the done form is agent.tools.find_free_time."
  },
  "agent.tools.running.create_event": {
    "message": "Proposing an event...",
    "description": "Chat transcript tool chip while it runs: the agent asks Rukoo to add an event. Present tense; the done form is agent.tools.create_event."
  },
  "agent.tools.running.get_booking_link": {
    "message": "Getting your booking link...",
    "description": "Chat transcript tool chip while it runs: the agent reads the link to your booking page. Present tense; the done form is agent.tools.get_booking_link."
  },
  "agent.tools.read_meeting_transcript": {
    "message": "Read the meeting",
    "description": "Chat transcript tool chip: the agent read the transcript of a meeting Rukoo Voice recorded (read_meeting_transcript). src/renderer/agent/panel.js (toolProps)."
  },
  "agent.tools.search_meetings": {
    "message": "Searched your meetings",
    "description": "Chat transcript tool chip: the agent searched the transcripts of your recorded meetings, or listed them (search_meetings)."
  },
  "agent.tools.read_meeting_notes": {
    "message": "Read your meeting notes",
    "description": "Chat transcript tool chip: the agent read the notes you wrote about a meeting in Rukoo (read_meeting_notes)."
  },
  "agent.tools.get_meeting_frame": {
    "message": "Looked at the meeting's screen",
    "description": "Chat transcript tool chip: the agent looked at the screen Rukoo Voice recorded at a moment in a meeting (get_meeting_frame)."
  },
  "agent.tools.get_meeting_clip": {
    "message": "Looked at the meeting's screen over a stretch",
    "description": "Chat transcript tool chip: the agent looked at the frames, and perhaps a video clip, of the screen Rukoo Voice recorded between two moments of a meeting (get_meeting_clip)."
  },
  "agent.tools.get_meeting_media_link": {
    "message": "Got a link to the meeting's audio or screen",
    "description": "Chat transcript tool chip: the agent got a short-lived link to audio, a screen frame or screen video Rukoo Voice recorded in a meeting (get_meeting_media_link)."
  },
  "agent.tools.running.read_meeting_transcript": {
    "message": "Reading the meeting...",
    "description": "Chat transcript tool chip while it runs: the agent reads a meeting's transcript. Present tense; the done form is agent.tools.read_meeting_transcript."
  },
  "agent.tools.running.search_meetings": {
    "message": "Searching your meetings...",
    "description": "Chat transcript tool chip while it runs: the agent searches your recorded meetings. Present tense; the done form is agent.tools.search_meetings."
  },
  "agent.tools.running.read_meeting_notes": {
    "message": "Reading your meeting notes...",
    "description": "Chat transcript tool chip while it runs: the agent reads your notes about a meeting. Present tense; the done form is agent.tools.read_meeting_notes."
  },
  "agent.tools.running.get_meeting_frame": {
    "message": "Looking at the meeting's screen...",
    "description": "Chat transcript tool chip while it runs: the agent looks at the screen recorded in a meeting. Present tense; the done form is agent.tools.get_meeting_frame."
  },
  "agent.tools.running.get_meeting_clip": {
    "message": "Looking at the meeting's screen over a stretch...",
    "description": "Chat transcript tool chip while it runs: the agent looks at the screen recorded over a stretch of a meeting. Present tense; the done form is agent.tools.get_meeting_clip."
  },
  "agent.tools.running.get_meeting_media_link": {
    "message": "Getting a link to the meeting's audio or screen...",
    "description": "Chat transcript tool chip while it runs: the agent asks for a link to a meeting's audio or screen. Present tense; the done form is agent.tools.get_meeting_media_link."
  },
  "agent.tools.name_meeting_speaker": {
    "message": "Named a voice in the meeting",
    "description": "Chat transcript tool chip: the agent gave a voice in a meeting a name, or took the name away, as the People card in the meeting view does (name_meeting_speaker)."
  },
  "agent.tools.running.name_meeting_speaker": {
    "message": "Naming a voice in the meeting...",
    "description": "Chat transcript tool chip while it runs: the agent names a voice in a meeting. Present tense; the done form is agent.tools.name_meeting_speaker."
  },
  "agent.approval.calendarTitle": {
    "message": "{name} wants to add an event to your calendar",
    "description": "Chat transcript approval card title when an agent asks to add an event (create_event). name: agent name. src/renderer/agent/panel.js (localizeEvent)."
  },
  "agent.approval.calendarDecided": {
    "message": "Add \"{title}\" to your calendar",
    "description": "Chat transcript calendar approval card once you answered it: its title, next to Approved or Declined. title: the event's title."
  },
  "agent.approval.calendarFieldTitle": {
    "message": "Title",
    "description": "Chat transcript calendar approval card: label of the event's title."
  },
  "agent.approval.calendarFieldWhen": {
    "message": "When",
    "description": "Chat transcript calendar approval card: label of the event's date and times."
  },
  "agent.approval.calendarFieldCalendar": {
    "message": "Calendar",
    "description": "Chat transcript calendar approval card: label of the calendar the event goes in, shown as the calendar's name and its account."
  },
  "agent.approval.calendarFieldGuests": {
    "message": "Guests",
    "description": "Chat transcript calendar approval card: label of the people who get an invitation."
  },
  "agent.approval.calendarFieldVideo": {
    "message": "Video call",
    "description": "Chat transcript calendar approval card: label before \"Google Meet\" when the event gets a Meet link."
  },
  "agent.approval.calendarFieldLocation": {
    "message": "Location",
    "description": "Chat transcript calendar approval card: label of the event's place."
  },
  "agent.approval.calendarFieldDescription": {
    "message": "Description",
    "description": "Chat transcript calendar approval card: label of the event's notes, which guests see."
  },
  "agent.approval.calendarAllDay": {
    "message": "{days}, all day",
    "description": "Chat transcript calendar approval card: when an all-day event takes place. days: a date or a range of dates, such as \"Tue, 3 Nov 2026\"."
  },
  "agent.approval.calendarInvites": {
    "message": "Guests get an invitation from {address}.",
    "description": "Chat transcript calendar approval card: line under the title when the event has guests. address: the email account whose calendar sends the invitations."
  },
  "agent.approval.calendarCreate": {
    "message": "Create",
    "description": "Chat transcript calendar approval card: button that adds the event to the calendar."
  },
  "agent.calendar.created": {
    "message": "Added \"{title}\" to your calendar",
    "description": "Chat transcript notice after you approved an event an agent asked for and Rukoo added it. title: the event's title."
  },
  "agent.calendar.createdInvited": {
    "message": { "one": "Added \"{title}\" to your calendar and invited {count} guest", "other": "Added \"{title}\" to your calendar and invited {count} guests" },
    "description": "Chat transcript notice after Rukoo added an event an agent asked for, with guests who got an invitation from your calendar. title: the event's title; count: how many guests."
  },
  "agent.calendar.failed": {
    "message": "Couldn't add \"{title}\" to your calendar",
    "description": "Chat transcript notice when Rukoo couldn't add an event you approved; the calendar's error is shown under it. title: the event's title."
  },
  "calendar.title": {
    "message": "Calendar",
    "description": "Calendar view: accessible name of the section that replaces the message list and reader. src/renderer/app.js (renderShell)"
  },
  "calendar.mode.label": {
    "message": "Mail, calendar or meetings",
    "description": "Title bar: accessible name of the mode tabs beside the icon, which choose between the mailbox, the calendar and the meetings. src/renderer/app.js (renderModeSwitch)"
  },
  "calendar.mode.mail": {
    "message": "Mail",
    "description": "Title bar mode tabs: the tab that shows the mailbox. Short; the tabs share the title bar with the search. src/renderer/app.js (renderModeSwitch)"
  },
  "calendar.mode.mailShortcut": {
    "message": "Mail (Ctrl+1)",
    "description": "Tooltip of the Mail tab in the title bar's mode tabs, with its keyboard shortcut. A narrow window shows the tab as an icon, so this also names it. src/renderer/app.js (renderModeSwitch)"
  },
  "calendar.mode.calendar": {
    "message": "Calendar",
    "description": "Title bar mode tabs: the tab that shows the calendar. Short; the tabs share the title bar with the search. src/renderer/app.js (renderModeSwitch)"
  },
  "calendar.mode.calendarShortcut": {
    "message": "Calendar (Ctrl+2)",
    "description": "Tooltip of the Calendar tab in the title bar's mode tabs, with its keyboard shortcut. A narrow window shows the tab as an icon, so this also names it. src/renderer/app.js (renderModeSwitch)"
  },
  "calendar.sidebar.calendars": {
    "message": "Calendars",
    "description": "Calendar sidebar: accessible name of the list of calendars, grouped by account, that can be shown or hidden. src/renderer/calendar.js (sidebarHtml)"
  },
  "calendar.nav.today": {
    "message": "Today",
    "description": "Calendar toolbar button that goes back to the current day or week. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.todayShortcut": {
    "message": "Today (T)",
    "description": "Tooltip of the calendar's Today button, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.prev.day": {
    "message": "Previous day (←)",
    "description": "Tooltip of the calendar toolbar's back arrow in the day view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.prev.week": {
    "message": "Previous week (←)",
    "description": "Tooltip of the calendar toolbar's back arrow in the week view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.next.day": {
    "message": "Next day (→)",
    "description": "Tooltip of the calendar toolbar's forward arrow in the day view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.next.week": {
    "message": "Next week (→)",
    "description": "Tooltip of the calendar toolbar's forward arrow in the week view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.views.label": {
    "message": "Calendar view",
    "description": "Accessible name of the switch in the calendar toolbar that chooses between Day, Week, Month and Upcoming. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.day": {
    "message": "Day",
    "description": "Calendar toolbar switch: one day at a time. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.dayShortcut": {
    "message": "Day (D)",
    "description": "Tooltip of the Day segment, with its keyboard shortcut. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.week": {
    "message": "Week",
    "description": "Calendar toolbar switch: a week at a time, the default. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.weekShortcut": {
    "message": "Week (W)",
    "description": "Tooltip of the Week segment, with its keyboard shortcut. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.upcoming": {
    "message": "Upcoming",
    "description": "Calendar toolbar switch and title: a list of the events in the coming weeks, grouped by day. src/renderer/calendar.js (viewSwitch, headHtml)"
  },
  "calendar.views.upcomingShortcut": {
    "message": "Upcoming (U)",
    "description": "Tooltip of the Upcoming segment, with its keyboard shortcut. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.more": {
    "message": "Show more",
    "description": "Button under the Upcoming list that adds the next 30 days. src/renderer/calendar.js (listHtml)"
  },
  "calendar.sync.shortcut": {
    "message": "Sync calendars (F5)",
    "description": "Tooltip of the sync button in the calendar toolbar, with its keyboard shortcut. src/renderer/calendar.js (render)"
  },
  "calendar.dates.tomorrow": {
    "message": "Tomorrow",
    "description": "Day heading in the Upcoming list for the day after today. src/renderer/calendar.js (listHtml)"
  },
  "calendar.empty.title": {
    "message": "No calendars yet",
    "description": "Calendar view when none of the accounts has a calendar Rukoo can show. src/renderer/calendar.js (render)"
  },
  "calendar.empty.help": {
    "message": "Rukoo shows the calendars of Google accounts, and of other accounts with a CalDAV server in their Server settings. Add an account under Settings → Accounts.",
    "description": "Calendar view, under calendar.empty.title: which accounts have a calendar and where to add one. src/renderer/calendar.js (render)"
  },
  "calendar.empty.upcoming": {
    "message": { "one": "Nothing planned in the next {count} day", "other": "Nothing planned in the next {count} days" },
    "description": "Upcoming list when no shown calendar has an event in the period; count is the number of days. src/renderer/calendar.js (listHtml)"
  },
  "calendar.connect.title": {
    "message": "Show the calendar of {email}",
    "description": "Notice above the calendar for a Google account that hasn't given Rukoo access to its calendar; email is the account's address. src/renderer/calendar.js (noticesHtml)"
  },
  "calendar.connect.help": {
    "message": "Sign in to Google again and allow access to the calendar. Access to your mail stays as it is.",
    "description": "Notice above the calendar, under calendar.connect.title: what reconnecting does. src/renderer/calendar.js (noticesHtml)"
  },
  "calendar.connect.action": {
    "message": "Connect calendar",
    "description": "Button in the calendar notice and row in the calendar sidebar that starts the Google sign-in for calendar access. src/renderer/calendar.js (noticesHtml, sidebarHtml)"
  },
  "calendar.connect.later": {
    "message": "Not now",
    "description": "Button in the calendar notice that hides it for this account; the sidebar still offers calendar.connect.action. src/renderer/calendar.js (noticesHtml)"
  },
  "calendar.errors.openCloud": {
    "message": "Open Google Cloud",
    "description": "Button in the calendar notice when the Google Calendar API is turned off for the user's OAuth client; it opens the page that turns it on. src/renderer/calendar.js (noticesHtml)"
  },
  "calendar.errors.noWritable": {
    "message": "None of your calendars takes new events.",
    "description": "Toast when the user wants to create an event but every shown calendar is read-only. src/renderer/calendar.js (eventDialog)"
  },
  "calendar.errors.serverSettings": {
    "message": "Server settings",
    "description": "Button in the calendar notice of an account whose CalDAV server failed; it opens that account's Server settings. src/renderer/calendar.js (noticesHtml)"
  },
  "calendar.event.new": {
    "message": "New event",
    "description": "Calendar sidebar button that opens the dialog for a new event. src/renderer/calendar.js (sidebarHtml)"
  },
  "calendar.event.newShortcut": {
    "message": "New event (Ctrl+N)",
    "description": "Tooltip of the New event button, with its keyboard shortcut. src/renderer/calendar.js (sidebarHtml)"
  },
  "calendar.event.noTitle": {
    "message": "(No title)",
    "description": "Calendar: shown for an event without a title. src/renderer/calendar.js (titleOf)"
  },
  "calendar.event.allDay": {
    "message": "All day",
    "description": "Calendar: label of the all-day row, the all-day checkbox in the event dialog, and the time of an all-day event in the Upcoming list. src/renderer/calendar.js"
  },
  "calendar.event.from": {
    "message": "from {time}",
    "description": "Upcoming list: time of an event that starts on this day and ends on a later one; time is the start time. src/renderer/calendar.js (rowHtml)"
  },
  "calendar.event.until": {
    "message": "until {time}",
    "description": "Upcoming list: time of an event that started on an earlier day and ends on this one; time is the end time. src/renderer/calendar.js (rowHtml)"
  },
  "calendar.event.invitation": {
    "message": "Invitation",
    "description": "Upcoming list: pill on an invitation the user hasn't answered yet. src/renderer/calendar.js (rowHtml)"
  },
  "calendar.event.series": {
    "message": "Repeats",
    "description": "Event card: row for an event that is one of a recurring series. src/renderer/calendar.js (popHtml)"
  },
  "calendar.event.join": {
    "message": "Join video call",
    "description": "Event card: link to the event's video call, such as Google Meet. src/renderer/calendar.js (popHtml)"
  },
  "calendar.event.now": {
    "message": "Now",
    "description": "Upcoming list: under the time of an event that is happening at this moment. src/renderer/calendar.js (rowHtml)"
  },
  "calendar.event.videoCall": {
    "message": "Video call",
    "description": "Upcoming list: marks an event that has a video call link, such as Google Meet. src/renderer/calendar.js (rowHtml)"
  },
  "calendar.event.openGoogle": {
    "message": "Open in Google Calendar",
    "description": "Tooltip of the event card button that opens the event in Google Calendar in the browser. src/renderer/calendar.js (popHtml)"
  },
  "calendar.event.editShortcut": {
    "message": "Edit (E)",
    "description": "Tooltip of the event card's edit button, with its keyboard shortcut. src/renderer/calendar.js (popHtml)"
  },
  "calendar.event.deleteShortcut": {
    "message": "Delete (Delete)",
    "description": "Tooltip of the event card's delete button, with its keyboard shortcut. src/renderer/calendar.js (popHtml)"
  },
  "calendar.event.deleteTitle": {
    "message": "Delete this event?",
    "description": "Confirmation dialog title before an event is deleted. src/renderer/calendar.js (removeEvent)"
  },
  "calendar.event.deleteHelp": {
    "message": "\"{title}\" will be removed from the calendar.",
    "description": "Confirmation dialog text before an event is deleted; title is the event's title. src/renderer/calendar.js (removeEvent)"
  },
  "calendar.event.created": {
    "message": "Event created",
    "description": "Toast after a new event was saved in the calendar. src/renderer/calendar.js (eventDialog)"
  },
  "calendar.event.deleted": {
    "message": "Event deleted",
    "description": "Toast after an event was deleted. src/renderer/calendar.js (removeEvent)"
  },
  "calendar.guests.count": {
    "message": { "one": "{count} guest", "other": "{count} guests" },
    "description": "Event card: heading of the guest list; count includes the organizer and the user. src/renderer/calendar.js (popHtml)"
  },
  "calendar.guests.more": {
    "message": { "one": "and {count} more", "other": "and {count} more" },
    "description": "Event card: last line of a shortened guest list; count is the number of guests not shown. src/renderer/calendar.js (popHtml)"
  },
  "calendar.guests.organizer": {
    "message": "Organizer",
    "description": "Event card: label after the name of the guest who organizes the event. src/renderer/calendar.js (popHtml)"
  },
  "calendar.guests.organizedBy": {
    "message": "Organized by {name}",
    "description": "Event card: who organizes an event without a guest list; name is a person's name or address. src/renderer/calendar.js (popHtml)"
  },
  "calendar.response.needsAction": {
    "message": "No answer yet",
    "description": "Event card guest list and accessible event names: a guest, or the user, hasn't answered the invitation. src/renderer/calendar.js"
  },
  "calendar.response.accepted": {
    "message": "Going",
    "description": "Event card guest list: the guest accepted the invitation. src/renderer/calendar.js"
  },
  "calendar.response.tentative": {
    "message": "Maybe",
    "description": "Event card guest list and accessible event names: the guest, or the user, answered maybe. src/renderer/calendar.js"
  },
  "calendar.response.declined": {
    "message": "Not going",
    "description": "Event card guest list and accessible event names: the guest, or the user, declined. src/renderer/calendar.js"
  },
  "calendar.rsvp.question": {
    "message": "Going?",
    "description": "Event card: question before the three answers to an invitation. src/renderer/calendar.js (popHtml)"
  },
  "calendar.rsvp.accepted": {
    "message": "Yes",
    "description": "Event card: answer that accepts the invitation. src/renderer/calendar.js (popHtml)"
  },
  "calendar.rsvp.tentative": {
    "message": "Maybe",
    "description": "Event card: answer that accepts the invitation tentatively. src/renderer/calendar.js (popHtml)"
  },
  "calendar.rsvp.declined": {
    "message": "No",
    "description": "Event card: answer that declines the invitation. src/renderer/calendar.js (popHtml)"
  },
  "calendar.rsvp.status.accepted": {
    "message": "Going",
    "description": "Green status pill after the user accepted an invitation, before the line that says where the answer went. Invitation card in the reader and in the dialog for an .ics file (src/renderer/invite.js), and the event card in the calendar (src/renderer/calendar-event.js)"
  },
  "calendar.rsvp.status.tentative": {
    "message": "Maybe",
    "description": "Orange status pill after the user answered Maybe to an invitation, before the line that says where the answer went. Invitation card in the reader and in the dialog for an .ics file (src/renderer/invite.js), and the event card in the calendar (src/renderer/calendar-event.js)"
  },
  "calendar.rsvp.status.declined": {
    "message": "Not going",
    "description": "Grey status pill after the user declined an invitation, before the line that says where the answer went. Invitation card in the reader and in the dialog for an .ics file (src/renderer/invite.js), and the event card in the calendar (src/renderer/calendar-event.js)"
  },
  "calendar.rsvp.sent.accepted": {
    "message": "Invitation accepted",
    "description": "Toast after the user accepted an invitation; Google tells the organizer. src/renderer/calendar.js (respond)"
  },
  "calendar.rsvp.sent.tentative": {
    "message": "Answered maybe",
    "description": "Toast after the user answered maybe to an invitation; Google tells the organizer. src/renderer/calendar.js (respond)"
  },
  "calendar.rsvp.sent.declined": {
    "message": "Invitation declined",
    "description": "Toast after the user declined an invitation; Google tells the organizer. src/renderer/calendar.js (respond)"
  },
  "calendar.series.one": {
    "message": "This event",
    "description": "Choice for a recurring event: only the occurrence the user opened. src/renderer/calendar.js (seriesChoice)"
  },
  "calendar.series.all": {
    "message": "All events in the series",
    "description": "Choice for a recurring event: every occurrence of the series. src/renderer/calendar.js (seriesChoice)"
  },
  "calendar.series.deleteTitle": {
    "message": "Delete a recurring event",
    "description": "Title of the choice between deleting one occurrence or the whole series. src/renderer/calendar.js (removeEvent)"
  },
  "calendar.series.respondTitle": {
    "message": "Answer a recurring event",
    "description": "Title of the choice between answering one occurrence or the whole series. src/renderer/calendar.js (respond)"
  },
  "calendar.notify.updateTitle": {
    "message": "Send the change to the guests?",
    "description": "Dialog after the user changed an event they organize that has guests. src/renderer/calendar.js (notifyGuests)"
  },
  "calendar.notify.deleteTitle": {
    "message": "Tell the guests the event is cancelled?",
    "description": "Dialog before deleting an event the user organizes that has guests. src/renderer/calendar.js (notifyGuests)"
  },
  "calendar.notify.help": {
    "message": { "one": "Google emails {count} guest about it.", "other": "Google emails {count} guests about it." },
    "description": "Dialog text under calendar.notify.*Title; count is the number of guests besides the user. src/renderer/calendar.js (notifyGuests)"
  },
  "calendar.notify.send": {
    "message": "Send",
    "description": "Dialog button: save the change and let Google email the guests. src/renderer/calendar.js (notifyGuests)"
  },
  "calendar.notify.dontSend": {
    "message": "Don't send",
    "description": "Dialog button: save the change without emailing the guests. src/renderer/calendar.js (notifyGuests)"
  },
  "calendar.dialog.newTitle": {
    "message": "New event",
    "description": "Title of the dialog that creates an event. src/renderer/calendar.js (eventDialog)"
  },
  "calendar.dialog.editTitle": {
    "message": "Edit event",
    "description": "Title of the dialog that changes an event. src/renderer/calendar.js (eventDialog)"
  },
  "calendar.dialog.title": {
    "message": "Title",
    "description": "Event dialog: accessible name of the title field. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.titlePlaceholder": {
    "message": "Add a title",
    "description": "Event dialog: placeholder of the title field. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.starts": {
    "message": "Starts",
    "description": "Event dialog: label of the start date and time. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.ends": {
    "message": "Ends",
    "description": "Event dialog: label of the end date and time; for an all-day event the last day. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.calendar": {
    "message": "Calendar",
    "description": "Event dialog: label of the calendar the event goes in, grouped by account. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.location": {
    "message": "Location",
    "description": "Event dialog: label of the location field. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.description": {
    "message": "Description",
    "description": "Event dialog: label of the description field. src/renderer/calendar.js (formHtml)"
  },
  "calendar.dialog.seriesNote": {
    "message": "This event repeats. When you save, you choose which events change.",
    "description": "Event dialog: note when the user edits one occurrence of a recurring event; Save then asks this event, this and following, or all. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.dialog.missingTime": {
    "message": "Fill in when the event starts and ends.",
    "description": "Event dialog error when a date or time field is empty. src/renderer/calendar.js (readForm)"
  },
  "calendar.dialog.noCalendar": {
    "message": "Choose a calendar.",
    "description": "Event dialog error when no calendar is chosen. src/renderer/calendar.js (readForm)"
  },
  "calendar.dialog.endBeforeStart": {
    "message": "The event ends before it starts.",
    "description": "Event dialog error when the end is before or at the start. src/renderer/calendar.js (readForm)"
  },
  "calendar.dialog.changedElsewhere": {
    "message": "This event was changed elsewhere while you edited it. The form now shows the latest version with your changes; save again to keep them.",
    "description": "Event dialog notice after Save failed because the event changed in Google Calendar (or another app) after the dialog opened. The fields now hold the latest version with the user's own changes on top. src/renderer/calendar.js (eventDialog)"
  },
  "calendar.views.month": {
    "message": "Month",
    "description": "Calendar toolbar switch: a month at a time, as a grid of weeks. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.views.monthShortcut": {
    "message": "Month (M)",
    "description": "Tooltip of the Month segment, with its keyboard shortcut. src/renderer/calendar.js (viewSwitch)"
  },
  "calendar.nav.prev.month": {
    "message": "Previous month (←)",
    "description": "Tooltip of the calendar toolbar's back arrow in the month view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.next.month": {
    "message": "Next month (→)",
    "description": "Tooltip of the calendar toolbar's forward arrow in the month view, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.nav.panelShortcut": {
    "message": "{title} (A)",
    "description": "Tooltip of the calendar toolbar button that opens a side panel, with its keyboard shortcut; title is the panel's name, such as Availability. src/renderer/calendar.js (renderHead)"
  },
  "calendar.nav.notFound": {
    "message": "This event is no longer in your calendar.",
    "description": "Toast when a reminder, notification or search result points at an event that was deleted meanwhile. src/renderer/calendar.js (openEvent)"
  },
  "calendar.month.more": {
    "message": { "one": "+{count} more", "other": "+{count} more" },
    "description": "Month view: button at the bottom of a day that has more events than fit; count is how many are hidden. It opens that day. Keep it very short. src/renderer/calendar.js (monthWeekHtml)"
  },
  "calendar.month.moreLabel": {
    "message": { "one": "{count} more event on {date}", "other": "{count} more events on {date}" },
    "description": "Month view: accessible name of the +N more button; count is how many events are hidden, date the day, such as Tuesday 27 October. src/renderer/calendar.js (monthWeekHtml)"
  },
  "calendar.mini.prev": {
    "message": "Previous month",
    "description": "Tooltip of the back arrow of the small month calendar in the calendar sidebar and the Go to date dialog. src/renderer/calendar.js (miniHtml)"
  },
  "calendar.mini.next": {
    "message": "Next month",
    "description": "Tooltip of the forward arrow of the small month calendar in the calendar sidebar and the Go to date dialog. src/renderer/calendar.js (miniHtml)"
  },
  "calendar.goto.title": {
    "message": "Go to date",
    "description": "Title of the dialog that jumps the calendar to a chosen day; it opens with G or a click on the calendar's title. src/renderer/calendar.js (goToDate)"
  },
  "calendar.goto.shortcut": {
    "message": "Go to date (G)",
    "description": "Tooltip of the calendar's title in the toolbar, which opens the Go to date dialog, with its keyboard shortcut. src/renderer/calendar.js (headHtml)"
  },
  "calendar.goto.date": {
    "message": "Date",
    "description": "Label of the date field in the Go to date dialog. src/renderer/calendar.js (goToDate)"
  },
  "calendar.goto.show": {
    "message": "Show",
    "description": "Main button of the Go to date dialog: shows the chosen day in the calendar. src/renderer/calendar.js (goToDate)"
  },
  "calendar.goto.invalid": {
    "message": "Enter a date.",
    "description": "Error in the Go to date dialog when the date field is empty or incomplete. src/renderer/calendar.js (goToDate)"
  },
  "calendar.drag.moved": {
    "message": "Event moved",
    "description": "Toast after an event was dragged to another time or day; it offers Undo. src/renderer/calendar.js (saveChange)"
  },
  "calendar.drag.resized": {
    "message": "End time changed",
    "description": "Toast after an event's bottom edge was dragged to make it shorter or longer; it offers Undo. src/renderer/calendar.js (saveChange)"
  },
  "calendar.drag.undone": {
    "message": "Change undone",
    "description": "Toast after Undo put a dragged event back where it was. src/renderer/calendar.js (undoChange)"
  },
  "calendar.drag.seriesMove": {
    "message": "Move a recurring event",
    "description": "Title of the question which events of a series to move, after dragging one occurrence to another time. src/renderer/calendar.js (saveChange)"
  },
  "calendar.drag.seriesResize": {
    "message": "Change the length of a recurring event",
    "description": "Title of the question which events of a series to change, after dragging one occurrence's end. src/renderer/calendar.js (saveChange)"
  },
  "calendar.colors.heading": {
    "message": "Color",
    "description": "Calendar sidebar menu: accessible name of the row of color swatches for a calendar. src/renderer/calendar.js (calendarMenu)"
  },
  "calendar.colors.default": {
    "message": "Default color",
    "description": "Calendar sidebar menu: goes back to the calendar's own color (from Google or the server, else the account's) after one was picked. Shown with a dot in that color. src/renderer/calendar.js (calendarMenu)"
  },
  "calendar.colors.red": {
    "message": "Red",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.orange": {
    "message": "Orange",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.yellow": {
    "message": "Yellow",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.lime": {
    "message": "Lime",
    "description": "Name of a yellowish green color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.green": {
    "message": "Green",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.turquoise": {
    "message": "Turquoise",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.lightBlue": {
    "message": "Light blue",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.blue": {
    "message": "Blue",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.indigo": {
    "message": "Indigo",
    "description": "Name of a bluish purple color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.purple": {
    "message": "Purple",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.pink": {
    "message": "Pink",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.colors.grey": {
    "message": "Gray",
    "description": "Name of a color swatch in a calendar's sidebar menu, read out and shown as a tooltip. src/renderer/calendar.js (PALETTE)"
  },
  "calendar.sidebar.options": {
    "message": "Options for {name}",
    "description": "Tooltip and accessible name of the ⋯ button on a calendar in the calendar sidebar, which opens its color and availability menu; name is the calendar's name. src/renderer/calendar.js (sidebarHtml)"
  },
  "calendar.sidebar.availability": {
    "message": "Counts toward availability",
    "description": "Calendar sidebar menu: check item that decides whether this calendar's busy times count when Rukoo works out when you are free (availability panel, booking page). Hiding a calendar doesn't change it. src/renderer/calendar.js (calendarMenu)"
  },
  "calendar.sidebar.availabilityShared": {
    "message": "Not your own calendar: when it's busy, you count as busy too.",
    "description": "Calendar sidebar menu: second line under 'Counts toward availability' for a calendar shared by someone else or subscribed to. It says what turning it on does: that calendar's busy times then make you unavailable on the availability panel and the booking page. src/renderer/calendar.js (calendarMenu)"
  },
  "calendar.search.open": {
    "message": "Search events (/)",
    "description": "Tooltip of the search button in the calendar toolbar, with its keyboard shortcut. src/renderer/calendar.js (render)"
  },
  "calendar.search.placeholder": {
    "message": "Search events",
    "description": "Placeholder and accessible name of the search field in the calendar toolbar. src/renderer/calendar.js (searchFieldHtml)"
  },
  "calendar.search.close": {
    "message": "Close search (Esc)",
    "description": "Tooltip of the button that closes the calendar search and shows the calendar again, with its keyboard shortcut. src/renderer/calendar.js (searchFieldHtml)"
  },
  "calendar.search.hint": {
    "message": "Search titles, places, descriptions and guests.",
    "description": "Calendar search, before anything is typed: what the search looks through. src/renderer/calendar.js (searchHtml)"
  },
  "calendar.search.searching": {
    "message": "Searching…",
    "description": "Calendar search while the first results are on their way. src/renderer/calendar.js (searchHtml)"
  },
  "calendar.search.results": {
    "message": { "one": "{count} event found", "other": "{count} events found" },
    "description": "Calendar search: line above the results; count is the number of events. src/renderer/calendar.js (searchHtml)"
  },
  "calendar.search.empty": {
    "message": "No events match “{query}”",
    "description": "Calendar search when nothing matches; query is what the user typed. src/renderer/calendar.js (searchHtml)"
  },
  "calendar.search.failed": {
    "message": "Couldn't search {email}.",
    "description": "Calendar search: one account's calendar couldn't be searched, so its events are missing; email is the account's address. src/renderer/calendar.js (searchHtml)"
  },
  "calendar.notices.remindersTitle": {
    "message": "Event reminders",
    "description": "Title of the one-time notice above the calendar after the update that added desktop reminders. src/renderer/calendar.js (upgradeNotice)"
  },
  "calendar.notices.remindersNew": {
    "message": "Rukoo now reminds you of events. Change this in Settings → Calendar.",
    "description": "Text of the one-time notice above the calendar after the update that added desktop reminders. src/renderer/calendar.js (upgradeNotice)"
  },
  "calendar.notices.openSettings": {
    "message": "Open settings",
    "description": "Button in the reminders notice above the calendar that opens Settings → Calendar. src/renderer/calendar.js (upgradeNotice)"
  },
  "calendar.notices.dismiss": {
    "message": "Got it",
    "description": "Button in the reminders notice above the calendar that hides it for good. src/renderer/calendar.js (upgradeNotice)"
  },
  "calendar.requests.label": {
    "message": "Request",
    "description": "Small label on a dashed block in the calendar for a booking request that waits for the user to accept or decline it. Keep it short. src/renderer/calendar.js (requestHtml, monthChipHtml, requestRowHtml)"
  },
  "calendar.requests.aria": {
    "message": "Booking request, {when}",
    "description": "Accessible name of a booking request in the calendar when the guest's name isn't known; when is its day and time. src/renderer/calendar.js (requestLabel)"
  },
  "calendar.requests.ariaNamed": {
    "message": "Booking request from {name}, {when}",
    "description": "Accessible name of a booking request in the calendar; name is the guest's name, when its day and time. src/renderer/calendar.js (requestLabel)"
  },
  "calendar.requests.booked": {
    "message": "Booked through your booking page",
    "description": "Tooltip of the small icon on an event that someone booked through the user's booking page; also read out with the event. src/renderer/calendar.js (bookingMark, ariaLabel)"
  },
  "calendar.mode.calendarRequests": {
    "message": { "one": "Calendar, {count} booking request", "other": "Calendar, {count} booking requests" },
    "description": "Accessible name of the Calendar tab in the title bar's mode tabs while booking requests wait for an answer; count is how many. src/renderer/app.js (renderModeBadges)"
  },
  "calendar.event.duplicate": {
    "message": "Duplicate",
    "description": "Tooltip of the event card button that opens the event dialog as a new event with the same fields. src/renderer/calendar-event.js (popHtml)"
  },
  "calendar.dialog.more": {
    "message": "More",
    "description": "Event dialog: the button that opens and closes the section with repeat, reminders, time zone, show as and visibility; a short summary of what is set follows it. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.quick.more": {
    "message": "More options",
    "description": "Button in the quick popover for a new event that opens the full event dialog with what was typed. src/renderer/calendar-event.js (quickHtml)"
  },
  "calendar.guests.label": {
    "message": "Guests",
    "description": "Event dialog: label of the guest field, where guests show as chips. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.guests.add": {
    "message": "Add guests",
    "description": "Placeholder and accessible name of the field that adds guests by address, with suggestions from synced mail. src/renderer/calendar-event.js (guestsHtml)"
  },
  "calendar.guests.optional": {
    "message": "Optional",
    "description": "Marks a guest whose attendance is optional: on the guest's chip, as the checkbox item in the chip's menu, and after the name on the event card. src/renderer/calendar-event.js (chipHtml, bindGuests, popHtml)"
  },
  "calendar.guests.remove": {
    "message": "Remove {name}",
    "description": "Accessible name of the small x button on a guest's chip; name is the guest's name or address. src/renderer/calendar-event.js (chipHtml)"
  },
  "calendar.guests.removeGuest": {
    "message": "Remove guest",
    "description": "Item in a guest chip's menu that takes the guest off the event. src/renderer/calendar-event.js (bindGuests)"
  },
  "calendar.guests.invalid": {
    "message": "\"{text}\" isn't an email address.",
    "description": "Line under the guest field when what was typed isn't an address; text is what was typed. src/renderer/calendar-event.js (bindGuests)"
  },
  "calendar.guests.fix": {
    "message": "Check the guest addresses.",
    "description": "Error in the event dialog or quick popover when Save was pressed while the guest field holds something that isn't an address. src/renderer/calendar-event.js (readForm, quickCreate)"
  },
  "calendar.meet.add": {
    "message": "Google Meet video call",
    "description": "Switch in the event dialog and the quick popover that adds Google Meet to the event, or removes it when switched off; only on Google calendars that allow Meet. src/renderer/calendar-event.js (formHtml, quickHtml)"
  },
  "calendar.conflict.one": {
    "message": "Overlaps {title} {time}",
    "description": "Conflict line in the event dialog and quick popover: another busy event overlaps the times; title is its title, time its times such as 14:00–15:00, or calendar.conflict.allDay. src/renderer/calendar-event.js (conflictWatcher)"
  },
  "calendar.conflict.many": {
    "message": { "one": "Overlaps {title} {time} and {count} more event", "other": "Overlaps {title} {time} and {count} more events" },
    "description": "Conflict line when several busy events overlap the times; title and time are the first one's, count is how many more there are. src/renderer/calendar-event.js (conflictWatcher)"
  },
  "calendar.conflict.allDay": {
    "message": "(all day)",
    "description": "Conflict line: takes the place of the times when the overlapping event lasts all day. src/renderer/calendar-event.js (conflictWatcher)"
  },
  "calendar.conflict.unchecked": {
    "message": "Couldn't check {email}.",
    "description": "Conflict line: one account's calendar couldn't be read, so its events may overlap without showing; email is that account's address. src/renderer/calendar-event.js (conflictWatcher)"
  },
  "calendar.conflict.uncheckedMany": {
    "message": { "one": "Couldn't check {count} account.", "other": "Couldn't check {count} accounts." },
    "description": "Conflict line: several accounts' calendars couldn't be read; count is how many. src/renderer/calendar-event.js (conflictWatcher)"
  },
  "calendar.move.note": {
    "message": "Saving moves the event to {calendar}.",
    "description": "Event dialog: line under the calendar field once another calendar of the same account is chosen for an existing event; calendar is its name. src/renderer/calendar-event.js (bindForm)"
  },
  "calendar.move.seriesNote": {
    "message": "Saving moves the whole series to {calendar}.",
    "description": "Event dialog: as calendar.move.note, for a recurring event, which moves as a whole; calendar is the name of the calendar chosen. src/renderer/calendar-event.js (bindForm)"
  },
  "calendar.move.done": {
    "message": "Moved to {calendar}",
    "description": "Toast after an event moved to another calendar of its account; calendar is that calendar's name. src/renderer/calendar-event.js (saveEdit)"
  },
  "calendar.notify.createTitle": {
    "message": "Send invitations to the guests?",
    "description": "Dialog before a new event with guests is saved on a Google calendar; followed by calendar.notify.help. src/renderer/calendar-event.js (askInvite)"
  },
  "calendar.series.following": {
    "message": "This and following events",
    "description": "Choice for a recurring event: the occurrence opened and every later one. Offered only to the organizer. src/renderer/calendar-event.js (seriesChoice)"
  },
  "calendar.series.editTitle": {
    "message": "Change a recurring event",
    "description": "Title of the choice of which occurrences a change in the event dialog is for. src/renderer/calendar-event.js (saveEdit)"
  },
  "calendar.recurrence.label": {
    "message": "Repeat",
    "description": "Event dialog, More section: label of the repeat choice. src/renderer/calendar-event.js (repeatHtml)"
  },
  "calendar.recurrence.loading": {
    "message": "Loading…",
    "description": "Event dialog: the repeat choice while the series' rule is being read. src/renderer/calendar-event.js (repeatHtml)"
  },
  "calendar.recurrence.none": {
    "message": "Does not repeat",
    "description": "Repeat choice: a single event. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.daily": {
    "message": "Every day",
    "description": "Repeat choice: daily. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.weekdays": {
    "message": "Every weekday (Monday to Friday)",
    "description": "Repeat choice: Monday to Friday every week. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.weekly": {
    "message": "Weekly on {weekday}",
    "description": "Repeat choice: every week on the start's weekday; weekday is its name, such as Tuesday. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlyDay": {
    "message": "Monthly on day {day}",
    "description": "Repeat choice: every month on the start's day of the month; day is a number such as 27. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlyFirst": {
    "message": "Monthly on the first {weekday}",
    "description": "Repeat choice: every month on the first such weekday, when the start is one; weekday is its name. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlySecond": {
    "message": "Monthly on the second {weekday}",
    "description": "Repeat choice: every month on the second such weekday, when the start is one; weekday is its name. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlyThird": {
    "message": "Monthly on the third {weekday}",
    "description": "Repeat choice: every month on the third such weekday, when the start is one; weekday is its name. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlyFourth": {
    "message": "Monthly on the fourth {weekday}",
    "description": "Repeat choice: every month on the fourth such weekday, when the start is one; weekday is its name. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.monthlyLast": {
    "message": "Monthly on the last {weekday}",
    "description": "Repeat choice, offered when the start is in its month's last seven days: every month on the last such weekday; weekday is its name. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.yearly": {
    "message": "Yearly on {date}",
    "description": "Repeat choice: every year on the start's date; date is a day and month such as 27 October. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.custom": {
    "message": "Custom…",
    "description": "Repeat choice that opens the custom form: every N days, weeks, months or years, the weekdays, and when it ends. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.customSummary": {
    "message": "Custom repeat",
    "description": "Summary after the event dialog's More button when the event has a custom repeat. src/renderer/calendar-event.js (repeatSummary)"
  },
  "calendar.recurrence.kept": {
    "message": "Custom rule, kept",
    "description": "Repeat choice for a series whose rule, made in another app, is more than the editor can show; it is kept as it is unless another choice is made. src/renderer/calendar-event.js (repeatChoices)"
  },
  "calendar.recurrence.keptHelp": {
    "message": "Rukoo can't edit this rule. It stays as it is unless you choose another.",
    "description": "Line under the repeat choice when it shows calendar.recurrence.kept. src/renderer/calendar-event.js (repeatHtml)"
  },
  "calendar.recurrence.every": {
    "message": "Repeat every",
    "description": "Custom repeat form: text before the number field and the unit choice, as in 'Repeat every 2 weeks'. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.unitLabel": {
    "message": "Repeat unit",
    "description": "Custom repeat form: accessible name of the choice between days, weeks, months and years. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.unitDays": {
    "message": { "one": "day", "other": "days" },
    "description": "Custom repeat form: unit after the number in 'Repeat every 2 days'; count is that number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.unitWeeks": {
    "message": { "one": "week", "other": "weeks" },
    "description": "Custom repeat form: unit after the number in 'Repeat every 2 weeks'; count is that number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.unitMonths": {
    "message": { "one": "month", "other": "months" },
    "description": "Custom repeat form: unit after the number in 'Repeat every 2 months'; count is that number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.unitYears": {
    "message": { "one": "year", "other": "years" },
    "description": "Custom repeat form: unit after the number in 'Repeat every 2 years'; count is that number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onDays": {
    "message": "Repeat on",
    "description": "Custom repeat form: accessible name of the row of weekday buttons for a weekly repeat. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onMonthly": {
    "message": "Day of the month",
    "description": "Custom repeat form: accessible name of the choice which day of the month a monthly repeat falls on. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onDay": {
    "message": "On day {day}",
    "description": "Custom repeat form, monthly: on the start's day of the month; day is a number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onFirst": {
    "message": "On the first {weekday}",
    "description": "Custom repeat form, monthly: on the first such weekday of the month; weekday is its name. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onSecond": {
    "message": "On the second {weekday}",
    "description": "Custom repeat form, monthly: on the second such weekday of the month; weekday is its name. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onThird": {
    "message": "On the third {weekday}",
    "description": "Custom repeat form, monthly: on the third such weekday of the month; weekday is its name. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onFourth": {
    "message": "On the fourth {weekday}",
    "description": "Custom repeat form, monthly: on the fourth such weekday of the month; weekday is its name. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.onLast": {
    "message": "On the last {weekday}",
    "description": "Custom repeat form, monthly: on the last such weekday of the month; weekday is its name. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.ends": {
    "message": "Ends",
    "description": "Custom repeat form: label of the choice between never, on a date and after a number of times. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.never": {
    "message": "Never",
    "description": "Custom repeat form: the repeat doesn't end. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.on": {
    "message": "On",
    "description": "Custom repeat form: the repeat ends on the date in the field after it. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.untilLabel": {
    "message": "Last date",
    "description": "Custom repeat form: accessible name of the date the repeat ends on. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.after": {
    "message": "After",
    "description": "Custom repeat form: the repeat ends after the number of times in the field after it. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.countLabel": {
    "message": "Number of times",
    "description": "Custom repeat form: accessible name of the field with how many times the event happens. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.times": {
    "message": { "one": "time", "other": "times" },
    "description": "Custom repeat form: unit after the number field in 'After 10 times'; count is that number. src/renderer/calendar-event.js (customHtml)"
  },
  "calendar.recurrence.shortMonths": {
    "message": "Months with fewer than {day} days are skipped.",
    "description": "Warning under a monthly repeat on day 29, 30 or 31; day is that number. src/renderer/calendar-event.js (repeatHtml)"
  },
  "calendar.recurrence.badInterval": {
    "message": "Repeat every 1 to 99.",
    "description": "Event dialog error when the custom repeat's number is out of range. src/renderer/calendar-event.js (repeatProblem)"
  },
  "calendar.recurrence.noDays": {
    "message": "Choose at least one day.",
    "description": "Event dialog error when a custom weekly repeat has no weekday chosen. src/renderer/calendar-event.js (repeatProblem)"
  },
  "calendar.recurrence.badCount": {
    "message": "Repeat 1 to 999 times.",
    "description": "Event dialog error when the custom repeat's number of times is out of range. src/renderer/calendar-event.js (repeatProblem)"
  },
  "calendar.recurrence.badUntil": {
    "message": "The last date comes before the event.",
    "description": "Event dialog error when the custom repeat ends on a date before the event's start. src/renderer/calendar-event.js (repeatProblem)"
  },
  "calendar.reminders.label": {
    "message": "Reminders",
    "description": "Event dialog, More section: label of the event's reminders. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.add": {
    "message": "Add reminder",
    "description": "Event dialog: button that adds a reminder, up to five. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.remove": {
    "message": "Remove reminder",
    "description": "Event dialog: tooltip and accessible name of the x after a reminder. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.which": {
    "message": "Reminder {n}",
    "description": "Event dialog: accessible name of a reminder's choice; n is its number in the list. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.atStart": {
    "message": "At the start",
    "description": "Reminder choice for a timed event: when it starts. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.minutes": {
    "message": { "one": "{count} minute before", "other": "{count} minutes before" },
    "description": "Reminder choice for a timed event; count is the number of minutes before the start. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.hours": {
    "message": { "one": "{count} hour before", "other": "{count} hours before" },
    "description": "Reminder choice for a timed event; count is the number of hours before the start. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.days": {
    "message": { "one": "{count} day before", "other": "{count} days before" },
    "description": "Reminder choice for a timed event; count is the number of days before the start. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.weeks": {
    "message": { "one": "{count} week before", "other": "{count} weeks before" },
    "description": "Reminder choice for a timed event; count is the number of weeks before the start. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.before": {
    "message": "{time} before",
    "description": "Reminder set elsewhere to an uncommon time before a timed event; time is a length such as 45 min or 1 hr, 30 min. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.onTheDay": {
    "message": "On the day at {time}",
    "description": "Reminder choice for an all-day event: on its first day at a time such as 09:00. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.dayBefore": {
    "message": "The day before at {time}",
    "description": "Reminder choice for an all-day event: the day before at a time such as 09:00. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.daysBefore": {
    "message": { "one": "{count} day before at {time}", "other": "{count} days before at {time}" },
    "description": "Reminder choice for an all-day event; count is the number of days before its first day, time a time such as 09:00. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.weekBefore": {
    "message": "A week before at {time}",
    "description": "Reminder choice for an all-day event: a week before its first day at a time such as 09:00. src/renderer/calendar-event.js (reminderLabel)"
  },
  "calendar.reminders.email": {
    "message": "{when}, by email",
    "description": "Event dialog: an email reminder, shown as it is and kept; Rukoo doesn't change email reminders. when is a reminder label such as '1 day before'. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.useDefault": {
    "message": "Use the calendar's default reminders",
    "description": "Event dialog checkbox, only for calendars with default reminders (Google); the defaults follow in brackets for timed events. src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.none": {
    "message": "No reminders",
    "description": "Event dialog: the event has no reminders; also in the More section's summary. src/renderer/calendar-event.js (remindersHtml, moreSummary)"
  },
  "calendar.reminders.fallback": {
    "message": "Rukoo reminds you {when}, as set in Settings → Calendar.",
    "description": "Event dialog: a timed event without reminders of its own gets the default reminder from Settings → Calendar; when is a reminder label such as '10 minutes before' (calendar.reminders.minutes). src/renderer/calendar-event.js (remindersHtml)"
  },
  "calendar.reminders.count": {
    "message": { "one": "{count} reminder", "other": "{count} reminders" },
    "description": "Summary after the event dialog's More button; count is the number of reminders. src/renderer/calendar-event.js (moreSummary)"
  },
  "calendar.timezone.label": {
    "message": "Time zone",
    "description": "Event dialog, More section: label of the event's time zone, a field that searches the list of zones as you type. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.timezone.computer": {
    "message": "{offset}, this computer's time zone",
    "description": "Line under the time zone field when it is the computer's own zone; offset is like GMT+01:00. src/renderer/calendar-event.js (zoneHelp)"
  },
  "calendar.timezone.inZone": {
    "message": "{time} in {zone}",
    "description": "Event dialog: the event's times on its own zone's clock, when that isn't the computer's; time is like 03:00 – 04:00, zone a name such as America/New York. src/renderer/calendar-event.js (zoneNote)"
  },
  "calendar.timezone.invalid": {
    "message": "Choose a time zone from the list.",
    "description": "Event dialog error when the time zone field holds something that isn't a time zone. src/renderer/calendar-event.js (readForm)"
  },
  "calendar.timezone.unknown": {
    "message": "Not a time zone Rukoo knows. It stays as it is unless you choose another.",
    "description": "Line under the time zone field when the event's zone, set in another app, isn't one Rukoo knows. src/renderer/calendar-event.js (zoneHelp)"
  },
  "calendar.showAs.label": {
    "message": "Show as",
    "description": "Event dialog, More section: label of the choice between busy and free. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.showAs.busy": {
    "message": "Busy",
    "description": "Show-as choice: the event makes the user busy, also for availability and the booking page. src/renderer/calendar-event.js (formHtml, moreSummary)"
  },
  "calendar.showAs.free": {
    "message": "Free",
    "description": "Show-as choice: the event leaves the user free. New all-day events start as free. src/renderer/calendar-event.js (formHtml, moreSummary)"
  },
  "calendar.visibility.label": {
    "message": "Visibility",
    "description": "Event dialog, More section: label of who can see the event's details. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.visibility.default": {
    "message": "Default visibility",
    "description": "Visibility choice: as the calendar's sharing settings say. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.visibility.private": {
    "message": "Private",
    "description": "Visibility choice: people the calendar is shared with see only that the time is taken. src/renderer/calendar-event.js (formHtml, moreSummary)"
  },
  "calendar.visibility.public": {
    "message": "Public",
    "description": "Visibility set in another app: anyone who can see the calendar sees the details. Shown only for events that have it. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.visibility.confidential": {
    "message": "Confidential",
    "description": "Visibility set in another app (CalDAV CLASS:CONFIDENTIAL). Shown only for events that have it. src/renderer/calendar-event.js (formHtml)"
  },
  "calendar.booking.booked": {
    "message": "Booked through your booking page",
    "description": "Event card: first line of an event made from a booking; the meeting type follows under it. src/renderer/calendar-event.js (popHtml)"
  },
  "calendar.booking.noDetails": {
    "message": "The guest's details can't be read on this computer.",
    "description": "Booking or request card when the sealed guest details couldn't be opened here. src/renderer/calendar-event.js (guestRows)"
  },
  "calendar.booking.guestTime": {
    "message": "Guest's time: {time} ({zone})",
    "description": "Booking or request card: the meeting on the guest's clock; time is like 09:00 – 09:30, zone the guest's time zone such as Europe/London. src/renderer/calendar-event.js (guestRows)"
  },
  "calendar.booking.guestZone": {
    "message": "Guest's time zone: {zone}",
    "description": "Booking or request card: the guest's time zone, when it can't be used to show their time. src/renderer/calendar-event.js (guestRows)"
  },
  "calendar.booking.via": {
    "message": "Assistant: {via}",
    "description": "Booking or request card: who made the booking for the guest, as the booking said, such as an assistant's name. via is the guest's own text. src/renderer/calendar-event.js (guestRows)"
  },
  "calendar.booking.customLength": {
    "message": "Length changed in your calendar",
    "description": "Event card of a booked event whose length the host changed; the booking keeps its own length. src/renderer/calendar-event.js (popHtml)"
  },
  "calendar.booking.cancelShortcut": {
    "message": "Cancel booking (Delete)",
    "description": "Tooltip of the event card's delete button on a booked event, on the computer that handles bookings, with its keyboard shortcut. src/renderer/calendar-event.js (popHtml)"
  },
  "calendar.booking.cancelTitle": {
    "message": "Cancel this booking?",
    "description": "Title of the dialog before a booked event is deleted and its booking cancelled. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.cancelHelp": {
    "message": "{name} gets a cancellation for {when}.",
    "description": "Text in the cancel-booking dialog; name is the guest's name, when the event's day and times. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.cancelHelpNoName": {
    "message": "The guest gets a cancellation for {when}.",
    "description": "Text in the cancel-booking dialog when the guest's details can't be read; when is the event's day and times. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.message": {
    "message": "Message to the guest (optional)",
    "description": "Label of the field for a short message to the guest when a booking is cancelled or a request declined. src/renderer/calendar-event.js (cancelBooking, declineRequest)"
  },
  "calendar.booking.messageHelp": {
    "message": "It shows on the guest's confirmation page.",
    "description": "Line under the message field in the cancel-booking dialog. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.keep": {
    "message": "Keep booking",
    "description": "Button in the cancel-booking dialog that closes it without cancelling. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.cancel": {
    "message": "Cancel booking",
    "description": "Button in the cancel-booking dialog that deletes the event and cancels the booking. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.cancelled": {
    "message": "Booking cancelled",
    "description": "Toast after a booking was cancelled from its event card. src/renderer/calendar-event.js (cancelBooking)"
  },
  "calendar.booking.deleteTitle": {
    "message": "Delete this booked event?",
    "description": "Title of the confirmation before a booked event is deleted on a computer that doesn't handle the bookings. src/renderer/calendar-event.js (removeEvent)"
  },
  "calendar.booking.deleteElsewhere": {
    "message": "The booking is cancelled when {device}, which handles your bookings, syncs next.",
    "description": "Text of that confirmation; device is the name of the computer that handles bookings, or calendar.booking.otherComputer. src/renderer/calendar-event.js (removeEvent)"
  },
  "calendar.booking.otherComputer": {
    "message": "your other computer",
    "description": "Stands for the computer that handles bookings when its name isn't known, inside calendar.booking.deleteElsewhere and calendar.booking.requestElsewhere. src/renderer/calendar-event.js (bookingDevice)"
  },
  "calendar.booking.request": {
    "message": "Booking request",
    "description": "Title of a booking request's card when the guest's name can't be read. src/renderer/calendar-event.js (requestHtml)"
  },
  "calendar.booking.requestFrom": {
    "message": "Booking request from {name}",
    "description": "Title of a booking request's card; name is the guest's name. src/renderer/calendar-event.js (requestHtml)"
  },
  "calendar.booking.expires": {
    "message": "Lapses if not answered by {when}",
    "description": "Request card: when the request lapses unanswered; when is a day and time. src/renderer/calendar-event.js (requestHtml)"
  },
  "calendar.booking.accept": {
    "message": "Accept",
    "description": "Request card button that confirms the booking; the event goes into the calendar and the guest gets the invitation. src/renderer/calendar-event.js (requestHtml)"
  },
  "calendar.booking.decline": {
    "message": "Decline",
    "description": "Request card button, and the button in its dialog, that declines the booking request. src/renderer/calendar-event.js (requestHtml, declineRequest)"
  },
  "calendar.booking.accepted": {
    "message": "Request accepted",
    "description": "Toast after a booking request was accepted. src/renderer/calendar-event.js (acceptRequest)"
  },
  "calendar.booking.declined": {
    "message": "Request declined",
    "description": "Toast after a booking request was declined. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.declineTitle": {
    "message": "Decline this request?",
    "description": "Title of the dialog before a booking request is declined. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.declineHelp": {
    "message": "{name} sees on their confirmation page that the request was declined.",
    "description": "Text in the decline dialog; name is the guest's name. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.declineHelpNoName": {
    "message": "The guest sees on their confirmation page that the request was declined.",
    "description": "Text in the decline dialog when the guest's details can't be read. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.declineEmail": {
    "message": "Also email the message to the guest",
    "description": "Checkbox in the decline dialog, off by default; the email goes from the booking page's calendar account. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.declineEmailFrom": {
    "message": "Also email the message from {address}",
    "description": "As calendar.booking.declineEmail, with the address the email goes from. src/renderer/calendar-event.js (declineRequest)"
  },
  "calendar.booking.requestElsewhere": {
    "message": "{device} handles your bookings. Answer the request there.",
    "description": "Request card on a computer that doesn't handle bookings, instead of Accept and Decline; device is the name of the computer that does, or calendar.booking.otherComputer. src/renderer/calendar-event.js (requestHtml)"
  },
  "calendar.booking.requestGone": {
    "message": "This request was answered or has lapsed.",
    "description": "Toast when a booking request's card is asked for but the request is no longer pending. src/renderer/calendar-event.js (openRequest)"
  },
  "common.actions.add": {
    "message": "Add",
    "description": "common > actions. src/renderer/app.js (messageMenu); src/renderer/settings.js (render)"
  },
  "common.actions.archive": {
    "message": "Archive",
    "description": "common > actions. src/renderer/app.js (renderListTools); src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu); src/renderer/app.js (readerBar); src/renderer/app.js (renderReader)"
  },
  "common.actions.back": {
    "message": "Back",
    "description": "common > actions. src/renderer/settings.js (render); src/renderer/setup.js (showGrid); src/renderer/setup.js (showGoogle); src/renderer/setup.js (showLogin)"
  },
  "common.actions.cancel": {
    "message": "Cancel",
    "description": "common > actions. src/renderer/settings.js (promptDialog); src/renderer/settings.js (openSettings); src/renderer/setup.js (showGoogle); src/renderer/composer.js (insertLink); src/renderer/composer.js (close); src/renderer/ui.js (confirmDialog); src/renderer/ui.js (choiceDialog); src/main/main.js"
  },
  "common.actions.clear": {
    "message": "Clear",
    "description": "common > actions. src/renderer/app.js (renderListHead); src/renderer/app.js (itemHtml)"
  },
  "common.actions.close": {
    "message": "Close",
    "description": "common > actions. src/renderer/compose.js (init)"
  },
  "common.actions.delete": {
    "message": "Delete",
    "description": "common > actions. src/renderer/app.js (removeMessages); src/renderer/app.js (messageMenu); src/renderer/app.js (renderReader); src/renderer/settings.js (openSettings); src/renderer/composer.js (recipientsHtml); src/renderer/composer.js (mountComposer); src/renderer/composer.js (discard)"
  },
  "common.actions.moreOptions": {
    "message": "More options",
    "description": "common > actions. src/renderer/app.js (renderListHead); src/renderer/composer.js (template)"
  },
  "common.actions.move": {
    "message": "Move",
    "description": "common > actions. src/renderer/app.js (renderReader)"
  },
  "common.actions.ok": {
    "message": "OK",
    "description": "common > actions. src/renderer/ui.js (dialog); src/renderer/ui.js (confirmDialog)"
  },
  "common.actions.retry": {
    "message": "Retry",
    "description": "common > actions. Tries a failed fetch again. src/renderer/calendar.js (noticesHtml); src/renderer/app.js (downloadNoteHtml, beside reader.attachments.downloadFailed)"
  },
  "common.actions.save": {
    "message": "Save",
    "description": "common > actions. src/renderer/app.js (attachmentsHtml); src/renderer/settings.js (promptDialog); src/renderer/settings.js (render); src/renderer/settings.js (openSettings); src/renderer/composer.js (close)"
  },
  "common.actions.undo": {
    "message": "Undo",
    "description": "common > actions. src/renderer/app.js (offerUndo)"
  },
  "common.dates.today": {
    "message": "Today",
    "description": "common > dates. src/renderer/ui.js (groupLabel)"
  },
  "common.dates.yesterday": {
    "message": "Yesterday",
    "description": "common > dates. src/renderer/ui.js (groupLabel)"
  },
  "common.errors.invalidEmail": {
    "message": "Invalid email address",
    "description": "common > errors. src/renderer/settings.js (openSettings)"
  },
  "common.errors.invalidEmailValue": {
    "message": "Invalid email address: {address}",
    "description": "common > errors. src/renderer/composer.js (send); src/main/engine.js"
  },
  "common.status.saving": {
    "message": "Saving...",
    "description": "Progress status while a draft save is running, shown by src/renderer/composer.js (describeSaved). Separate from the Save action in native file dialogs."
  },
  "common.values.none": {
    "message": "None",
    "description": "common > values. src/renderer/settings.js; src/renderer/settings.js (render)"
  },
  "common.values.noneLower": {
    "message": "none",
    "description": "common > values. Account signature value when no general signature is configured."
  },
  "common.values.on": {
    "message": "On",
    "description": "A setting's value when it is turned on, at the end of its row, such as Rukoo for Android. src/renderer/settings.js"
  },
  "common.values.off": {
    "message": "Off",
    "description": "A setting's value when it is turned off, at the end of its row, such as Rukoo for Android. src/renderer/settings.js"
  },
  "composer.actions.addBcc": {
    "message": "Add Bcc",
    "description": "composer > actions. src/renderer/composer.js (mountComposer)"
  },
  "composer.actions.addCc": {
    "message": "Add Cc",
    "description": "composer > actions. src/renderer/composer.js (mountComposer)"
  },
  "composer.actions.closeShortcut": {
    "message": "Close (Esc)",
    "description": "composer > actions. src/renderer/composer.js (template)"
  },
  "composer.actions.discard": {
    "message": "Delete draft",
    "description": "composer > actions. src/renderer/composer.js (template); src/renderer/composer.js (mountComposer); src/renderer/composer.js (close)"
  },
  "composer.actions.editDraft": {
    "message": "Edit draft",
    "description": "composer > actions. src/renderer/app.js (messageMenu)"
  },
  "composer.actions.makeDefault": {
    "message": "Use as default account",
    "description": "composer > actions. Small link beside the From field of a new message, shown when the chosen account is not the default; new emails then start from it. src/renderer/composer.js (template)"
  },
  "composer.actions.popout": {
    "message": "Open in a separate window",
    "description": "composer > actions. src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "composer.actions.saveDraft": {
    "message": "Save to Drafts",
    "description": "composer > actions. src/renderer/composer.js (mountComposer)"
  },
  "composer.actions.send": {
    "message": "Send",
    "description": "composer > actions. src/renderer/composer.js (template); src/renderer/composer.js (send)"
  },
  "composer.actions.sendShortcut": {
    "message": "Send (Ctrl+Enter)",
    "description": "composer > actions. src/renderer/composer.js (template)"
  },
  "composer.actions.setUpEmail": {
    "message": "Set up email",
    "description": "Primary button in a compose window opened before any email account exists (composer.errors.noAccount): brings the main window forward on the page that adds an email account. The compose window stays open and becomes the editor once the account is there. src/renderer/compose.js (init)"
  },
  "composer.agent.drafted": {
    "message": "Drafted by {name}",
    "description": "Composer bar mark after an agent wrote the draft; name is the agent."
  },
  "composer.agent.draftedEdited": {
    "message": "Drafted by {name} · edited",
    "description": "Composer bar mark after an agent wrote the draft and you changed it."
  },
  "composer.agent.someone": {
    "message": "an agent",
    "description": "Composer bar mark: fallback when the agent has no name (\"Drafted by an agent\")."
  },
  "composer.agent.undo": {
    "message": "Undo",
    "description": "Composer bar link that restores what was there before the agent's draft."
  },
  "composer.agent.undoHelp": {
    "message": "Your own changes since then are undone too.",
    "description": "Composer confirmation text when undoing an agent draft you already edited."
  },
  "composer.agent.undoTitle": {
    "message": "Undo {name}'s draft?",
    "description": "Composer confirmation title when undoing an agent draft you already edited."
  },
  "composer.attachments.dropHint": {
    "message": "Drop to attach",
    "description": "Shown across the composer while files are dragged over it; letting go attaches them. src/renderer/composer.js (mountComposer); src/renderer/styles.css (.composer.drop-files)"
  },
  "composer.attachments.tooLarge": {
    "message": "{name} is larger than 50 MB. Save it to a folder first, then attach it from there.",
    "description": "Notice in the composer after you drop a file over 50 MB that isn't saved on disk, such as an attachment dragged from Outlook or a file inside a zip; it isn't attached. name is the file name. src/renderer/composer.js (dropFiles)"
  },
  "composer.attachments.unreadable": {
    "message": "{name} couldn't be read, so it isn't attached.",
    "description": "Notice in the composer after you drop a file that isn't saved on disk, such as an attachment dragged from Outlook or a file inside a zip, and Rukoo couldn't read it. name is the file name. Several such files get composer.attachments.unreadableCount. src/renderer/composer.js (dropFiles)"
  },
  "composer.attachments.unreadableCount": {
    "message": { "one": "{count} file couldn't be read, so it isn't attached.", "other": "{count} files couldn't be read, so they aren't attached." },
    "description": "Notice in the composer after you drop several files that aren't saved on disk and Rukoo couldn't read them. count is the number of files, always more than one. src/renderer/composer.js (dropFiles)"
  },
  "composer.attachments.image": {
    "message": "Insert image",
    "description": "composer > attachments. src/renderer/composer.js (template); src/main/main.js"
  },
  "composer.attachments.pick": {
    "message": "Attach files",
    "description": "composer > attachments. src/renderer/composer.js (template); src/main/main.js"
  },
  "composer.body.label": {
    "message": "Message body",
    "description": "composer > body. src/renderer/composer.js (template)"
  },
  "composer.body.placeholder": {
    "message": "Write your message",
    "description": "composer > body. src/renderer/composer.js (template)"
  },
  "composer.close.discard": {
    "message": "Don't save",
    "description": "composer > close. src/renderer/composer.js (close)"
  },
  "composer.close.help": {
    "message": "Save this message to Drafts to continue writing later.",
    "description": "composer > close. src/renderer/composer.js (close)"
  },
  "composer.close.title": {
    "message": "Save draft?",
    "description": "composer > close. src/renderer/composer.js (close)"
  },
  "composer.discard.savedHelp": {
    "message": "This draft will also be removed from Drafts.",
    "description": "composer > discard. src/renderer/composer.js (discard)"
  },
  "composer.discard.title": {
    "message": "Delete draft?",
    "description": "composer > discard. src/renderer/composer.js (discard)"
  },
  "composer.discard.unsavedHelp": {
    "message": "What you have written will be lost.",
    "description": "composer > discard. src/renderer/composer.js (discard)"
  },
  "composer.edit.cut": {
    "message": "Cut",
    "description": "Menu item: cuts the selected text to the clipboard. Context menu on the message text in the composer (right-click, the context menu key or Shift+F10). src/renderer/editmenu.js (open)"
  },
  "composer.edit.copy": {
    "message": "Copy",
    "description": "Menu item: copies the selected text to the clipboard. Context menu on the message text in the composer. src/renderer/editmenu.js (open)"
  },
  "composer.edit.paste": {
    "message": "Paste",
    "description": "Menu item: pastes what is on the clipboard, with its formatting. Context menu on the message text in the composer. src/renderer/editmenu.js (open)"
  },
  "composer.edit.pastePlain": {
    "message": "Paste as plain text",
    "description": "Menu item: pastes the clipboard's text without its formatting, so it takes on the style of the text around it. Context menu on the message text in the composer. src/renderer/editmenu.js (open)"
  },
  "composer.edit.selectAll": {
    "message": "Select all",
    "description": "Menu item: selects all of the message text. Context menu on the message text in the composer. src/renderer/editmenu.js (open)"
  },
  "composer.errors.autosave": {
    "message": "Autosave failed",
    "description": "composer > errors. src/renderer/composer.js (saveDraft)"
  },
  "composer.errors.missingAttachments": {
    "message": "The draft is in Drafts, but its attachments could not be found. Close this window and reopen the draft.",
    "description": "composer > errors. src/renderer/composer.js (settleAttachments)"
  },
  "composer.errors.noAccount": {
    "message": "Add an email account first",
    "description": "Title of the empty state in a compose window opened before any email account exists, by a mailto: link from another app or by New message in the tray. The text under it is composer.errors.noAccountHelp; the buttons are Close and Set up email (composer.actions.setUpEmail). src/renderer/compose.js (init)"
  },
  "composer.errors.noAccountHelp": {
    "message": "Rukoo needs an account to send this email from.",
    "description": "Text under 'Add an email account first' in a compose window opened before any email account exists. src/renderer/compose.js (init)"
  },
  "composer.errors.noRecipients": {
    "message": "Add at least one recipient",
    "description": "composer > errors. src/renderer/composer.js (send)"
  },
  "composer.errors.send": {
    "message": "Sending failed",
    "description": "composer > errors. src/renderer/composer.js (send)"
  },
  "composer.format.bold": {
    "message": "Bold (Ctrl+B)",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.format.bullets": {
    "message": "Bulleted list",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.format.clear": {
    "message": "Clear formatting",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.highlight": {
    "message": "Highlight",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.indent": {
    "message": "Increase indent",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.italic": {
    "message": "Italic (Ctrl+I)",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.format.label": {
    "message": "Formatting",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.link": {
    "message": "Link (Ctrl+K)",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.format.numbered": {
    "message": "Numbered list",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.format.outdent": {
    "message": "Decrease indent",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.textColor": {
    "message": "Text color",
    "description": "composer > format. src/renderer/composer.js (template)"
  },
  "composer.format.underline": {
    "message": "Underline (Ctrl+U)",
    "description": "composer > format. src/renderer/composer.js"
  },
  "composer.image.bestFit": {
    "message": "Best fit",
    "description": "composer > image. Button in the bar under a selected image in the text; sets the image to a width that fits a mail app's reading pane. src/renderer/editor-images.js"
  },
  "composer.image.options": {
    "message": "Image",
    "description": "composer > image. Accessible name of the bar under a selected image in the text, a toolbar with Small, Best fit, Original size and Remove. src/renderer/editor-images.js"
  },
  "composer.image.original": {
    "message": "Original size",
    "description": "composer > image. Button in the bar under a selected image in the text; shows the image at its own size again. src/renderer/editor-images.js"
  },
  "composer.image.remove": {
    "message": "Remove",
    "description": "composer > image. Button in the bar under a selected image in the text; takes the image out of the text. src/renderer/editor-images.js"
  },
  "composer.image.small": {
    "message": "Small",
    "description": "composer > image. Button in the bar under a selected image in the text; makes the image small. src/renderer/editor-images.js"
  },
  "composer.link.address": {
    "message": "Address",
    "description": "composer > link. Label of the address field in the signature editor's link bar. src/renderer/signature.js"
  },
  "composer.link.apply": {
    "message": "Apply",
    "description": "composer > link. Button in the link popover (Ctrl+K) that links the text. src/renderer/editor-links.js"
  },
  "composer.link.cantOpen": {
    "message": "Rukoo only opens web and email links.",
    "description": "composer > link. Toast after Go to link in the bubble under a link whose address Rukoo doesn't open, one that isn't http:, https: or mailto:, such as a javascript: or file: link from pasted HTML. src/renderer/editor-links.js"
  },
  "composer.link.change": {
    "message": "Change",
    "description": "composer > link. Button in the bubble under a link in the text; opens the link popover for that link. src/renderer/editor-links.js"
  },
  "composer.link.edit": {
    "message": "Edit link",
    "description": "composer > link. Accessible name of the link popover when it changes an existing link. src/renderer/editor-links.js (insertLink)"
  },
  "composer.link.insert": {
    "message": "Insert",
    "description": "composer > link. Button in the signature editor's link bar. src/renderer/signature.js"
  },
  "composer.link.open": {
    "message": "Go to link: {url}",
    "description": "composer > link. Tooltip and accessible name of the address in the bubble under a link in the text; opens the link in the browser. url is the link's address. src/renderer/editor-links.js (showBubble)"
  },
  "composer.link.options": {
    "message": "Link",
    "description": "composer > link. Accessible name of the bubble under a link in the text, a toolbar with Go to link, Change and Remove. src/renderer/editor-links.js"
  },
  "composer.link.remove": {
    "message": "Remove",
    "description": "composer > link. Button in the bubble under a link in the text; removes the link and keeps its text. src/renderer/editor-links.js"
  },
  "composer.link.text": {
    "message": "Text",
    "description": "composer > link. Label of the field in the link popover (Ctrl+K) for the text that shows as the link. src/renderer/editor-links.js"
  },
  "composer.link.title": {
    "message": "Insert link",
    "description": "composer > link. Accessible name of the link popover when it makes a new link. src/renderer/editor-links.js (insertLink)"
  },
  "composer.link.url": {
    "message": "Link",
    "description": "composer > link. Label of the field in the link popover (Ctrl+K) for the address the link opens. src/renderer/editor-links.js"
  },
  "composer.mentions.addedCc": {
    "message": "{name} added to Cc",
    "description": "Toast after picking someone to @-mention who wasn't a recipient yet: the composer adds them to Cc. {name} is the person's name, or their email address when there is none. src/renderer/mentions.js (pick)"
  },
  "composer.mentions.addsCc": {
    "message": "Adds to Cc",
    "description": "Read by screen readers for a person in the @-mention suggestions who isn't a recipient yet: picking them adds them to Cc. src/renderer/mentions.js (draw)"
  },
  "composer.mentions.hint": {
    "message": "People who aren't on the email yet go to Cc",
    "description": "Quiet line under the @-mention suggestions in the composer, shown while picking someone would add them as a recipient. src/renderer/mentions.js (draw)"
  },
  "composer.mentions.inBcc": {
    "message": "Already in Bcc",
    "description": "Tooltip of the Bcc tag on a person in the @-mention suggestions who is already a Bcc recipient, and read by screen readers. Picking them only inserts the mention. src/renderer/mentions.js (draw)"
  },
  "composer.mentions.inCc": {
    "message": "Already in Cc",
    "description": "Tooltip of the Cc tag on a person in the @-mention suggestions who is already a Cc recipient, and read by screen readers. Picking them only inserts the mention. src/renderer/mentions.js (draw)"
  },
  "composer.mentions.inTo": {
    "message": "Already in To",
    "description": "Tooltip of the To tag on a person in the @-mention suggestions who is already a To recipient, and read by screen readers. Picking them only inserts the mention. src/renderer/mentions.js (draw)"
  },
  "composer.mentions.label": {
    "message": "People to mention",
    "description": "Accessible name of the suggestion list that opens when you type @ and a name in the composer's text. src/renderer/mentions.js (draw)"
  },
  "composer.quote.date": {
    "message": "Date: {date}",
    "description": "composer > quote. src/renderer/composer.js (quoteHeader)"
  },
  "composer.quote.exclude": {
    "message": "Exclude from message",
    "description": "composer > quote. src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "composer.quote.from": {
    "message": "From: {sender}",
    "description": "composer > quote. src/renderer/composer.js (quoteHeader)"
  },
  "composer.quote.hide": {
    "message": "Hide previous messages",
    "description": "composer > quote. src/renderer/composer.js (mountComposer)"
  },
  "composer.quote.include": {
    "message": "Include in message",
    "description": "composer > quote. src/renderer/composer.js (mountComposer)"
  },
  "composer.quote.marker": {
    "message": "-------- Original message --------",
    "description": "composer > quote. Header inserted above quoted email when replying or forwarding."
  },
  "composer.quote.show": {
    "message": "Show previous messages",
    "description": "composer > quote. src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "composer.quote.subject": {
    "message": "Subject: {subject}",
    "description": "composer > quote. src/renderer/composer.js (quoteHeader)"
  },
  "composer.quote.title": {
    "message": "Previous message",
    "description": "composer > quote. src/renderer/composer.js (template)"
  },
  "composer.quote.to": {
    "message": "To: {recipients}",
    "description": "composer > quote. src/renderer/composer.js (quoteHeader)"
  },
  "composer.send.noSubjectHelp": {
    "message": "Send this email without a subject?",
    "description": "composer > send. src/renderer/composer.js (send)"
  },
  "composer.send.noSubjectTitle": {
    "message": "No subject",
    "description": "composer > send. src/renderer/composer.js (send)"
  },
  "composer.spelling.add": {
    "message": "Add to dictionary",
    "description": "Menu item: adds the right-clicked misspelled word to the spell checker's dictionary, so it is no longer underlined. Context menu on a misspelled word in the composer, under the spelling suggestions. src/renderer/editmenu.js (open)"
  },
  "composer.spelling.none": {
    "message": "No suggestions",
    "description": "Disabled menu row where the spelling suggestions go, when the spell checker has none for the right-clicked misspelled word. Context menu on a misspelled word in the composer. src/renderer/editmenu.js (open)"
  },
  "composer.status.defaultAccount": {
    "message": "{address} is now the default account",
    "description": "composer > status. Toast after composer.actions.makeDefault. {address} is the account's email address. src/renderer/composer.js (makeDefault)"
  },
  "composer.status.deleted": {
    "message": "Draft deleted",
    "description": "composer > status. src/renderer/composer.js (discard); src/renderer/composer.js (close)"
  },
  "composer.status.kept": {
    "message": "Draft kept in Drafts",
    "description": "composer > status. src/renderer/composer.js (close); src/renderer/composer.js (leave); src/renderer/composer.js (mountComposer)"
  },
  "composer.status.saved": {
    "message": "Draft saved",
    "description": "composer > status. src/renderer/composer.js (mountComposer)"
  },
  "composer.status.savedAt": {
    "message": "Saved at {time}",
    "description": "composer > status. src/renderer/composer.js (mountComposer)"
  },
  "composer.status.savedClosed": {
    "message": "Draft saved to Drafts",
    "description": "composer > status. src/renderer/composer.js (leave)"
  },
  "composer.status.savedToDrafts": {
    "message": "Saved to Drafts",
    "description": "composer > status. src/renderer/composer.js (saveDraft); src/renderer/composer.js (close)"
  },
  "composer.status.sending": {
    "message": "Sending...",
    "description": "composer > status. src/renderer/composer.js (send)"
  },
  "composer.status.sent": {
    "message": "Email sent",
    "description": "composer > status. src/renderer/composer.js (send); src/main/main.js"
  },
  "composer.titles.draft": {
    "message": "Draft",
    "description": "composer > titles. src/renderer/app.js (itemHtml); src/renderer/app.js (renderReader); src/renderer/composer.js"
  },
  "composer.titles.forward": {
    "message": "Forward",
    "description": "composer > titles. src/renderer/app.js (messageMenu); src/renderer/composer.js"
  },
  "composer.titles.new": {
    "message": "New message",
    "description": "composer > titles. src/renderer/app.js (renderSidebar); src/renderer/app.js (personMenu); src/renderer/composer.js; src/renderer/composer.js (template); src/renderer/composer.js (mountComposer); src/main/main.js (openComposeWindow)"
  },
  "composer.titles.newShortcut": {
    "message": "New message (Ctrl+N)",
    "description": "composer > titles. src/renderer/app.js (renderSidebar)"
  },
  "composer.titles.reply": {
    "message": "Reply",
    "description": "composer > titles. src/renderer/app.js (messageMenu); src/renderer/app.js (readerBar); src/renderer/composer.js"
  },
  "composer.titles.replyAll": {
    "message": "Reply all",
    "description": "composer > titles. src/renderer/app.js (messageMenu); src/renderer/composer.js"
  },
  "composer.undoSend.queued": {
    "message": "Email queued to send",
    "description": "Notice in the main window right after Send while Undo send (Settings > Mail) holds the email, with the seconds left (composer.undoSend.secondsLeft) and an Undo button. The email hasn't left yet: Rukoo keeps it for the chosen number of seconds, then sends it and 'Email sent' (composer.status.sent) follows. src/renderer/app.js (offerUndoSend)"
  },
  "composer.undoSend.secondsLeft": {
    "message": "{count} s",
    "description": "In the 'Email queued to send' notice, between its text and Undo: the seconds left before the email goes, counting down each second. Keep it short, an abbreviation for seconds. count is a whole number. src/renderer/app.js (offerUndoSend)"
  },
  "composer.undoSend.undone": {
    "message": "Sending undone",
    "description": "Notice after Undo in the 'Email queued to send' notice: the email was not sent and its editor is open again. src/renderer/app.js (undoSend)"
  },
  "composer.undoSend.late": {
    "message": "Too late to undo: the email is already on its way",
    "description": "Notice after Undo in the 'Email queued to send' notice when the waiting time had just run out and the email was being sent or was sent. src/renderer/app.js (undoSend)"
  },
  "composer.undoSend.quitUnsure": {
    "message": "Rukoo quit before it knew whether this email went. Check Sent before you send it again.",
    "description": "Shown under 'Sending failed' when Rukoo starts and opens an email that was still being sent when Rukoo last quit (Undo send). src/main/main.js (keepUnsent)"
  },
  "composer.undoSend.crashWaiting": {
    "message": "Rukoo closed before this email was sent. Send it again when it's ready.",
    "description": "Shown under 'Sending failed' when Rukoo starts and opens an email that was waiting out its Undo send notice when Rukoo last closed without quitting, as after a crash. It was not sent. src/main/main.js (reopenHeld)"
  },
  "composer.undoSend.quitFailed": {
    "message": "Rukoo couldn't send this email while it was quitting, or keep it in Drafts: {error}",
    "description": "Shown under 'Sending failed' in a compose window that opens an email the server refused while Rukoo was quitting, which couldn't be saved to Drafts either: at the next start, or at once when the quit was called off. error is the server's message. src/main/main.js (waitedMailFailed)"
  },
  "composer.undoSend.quitTitle": {
    "message": { "one": "{count} email is still waiting to be sent", "other": "{count} emails are still waiting to be sent" },
    "description": "Title of the question when you quit Rukoo while an email still waits out its Undo send notice. src/main/main.js (askQuitWithHeldMail)"
  },
  "composer.undoSend.quitHelp": {
    "message": "Send them now and quit, or stay in Rukoo so you can still undo.",
    "description": "Text under that question. src/main/main.js (askQuitWithHeldMail)"
  },
  "composer.undoSend.quitSend": {
    "message": "Send and quit",
    "description": "Button in that question: sends the waiting emails at once, then quits. src/main/main.js (askQuitWithHeldMail)"
  },
  "composer.undoSend.quitStay": {
    "message": "Don't quit",
    "description": "Button in that question: calls the quit off; the emails keep waiting. src/main/main.js (askQuitWithHeldMail)"
  },
  "errors.account.duplicate": {
    "message": "This account has already been added.",
    "description": "errors > account. src/main/engine.js"
  },
  "errors.account.identity": {
    "message": "This address does not belong to this account.",
    "description": "errors > account. src/main/engine.js"
  },
  "errors.account.invalidEmail": {
    "message": "Enter a valid email address.",
    "description": "errors > account. src/main/engine.js"
  },
  "errors.account.missing": {
    "message": "Account not found.",
    "description": "errors > account. src/main/engine.js"
  },
  "errors.account.password": {
    "message": "Enter your password.",
    "description": "errors > account. src/main/engine.js"
  },
  "errors.attachment.missing": {
    "message": "Attachment not found.",
    "description": "errors > attachment. src/main/engine.js"
  },
  "errors.image.unavailable": {
    "message": "Rukoo couldn't get this image.",
    "description": "Context menu on an image in an email: the image could not be downloaded, or is larger than 25 MB. src/main/mailimage.js"
  },
  "errors.image.unsupported": {
    "message": "Rukoo can't copy or save this kind of image.",
    "description": "Context menu on an image in an email: the image is not a PNG, JPEG, GIF, WebP, BMP or ICO file (an SVG, for example). src/main/mailimage.js"
  },
  "errors.connection.auth": {
    "message": "Sign-in failed. Check your email address and password or app password.",
    "description": "errors > connection. src/main/imap.js (friendlyError)"
  },
  "errors.connection.certificate": {
    "message": "The server certificate is not trusted.",
    "description": "errors > connection. src/main/imap.js (friendlyError)"
  },
  "errors.connection.closed": {
    "message": "The connection to the mail server was closed. Try again.",
    "description": "errors > connection. A mail command that was still waiting when the account's connection closed, because the account was removed, signed in again or moved to another server. Shown in the reader or a toast. src/main/imap.js (ImapAccount.drain)"
  },
  "errors.connection.googleAppPassword": {
    "message": "Google didn't accept this password. Gmail only works here with an app password, not your normal Google password. Create one and try again.",
    "description": "errors > connection. Shown in the setup form and under Server settings when Gmail turns down the password of an account that signs in with a password. The setup form shows a Create app password link under it. src/main/imap.js (friendlyError, verifyError)"
  },
  "errors.connection.host": {
    "message": "Server not found. Check the server name.",
    "description": "errors > connection. src/main/imap.js (friendlyError)"
  },
  "errors.connection.refused": {
    "message": "Connection refused. Check the server and port.",
    "description": "errors > connection. src/main/imap.js (friendlyError)"
  },
  "errors.connection.timeout": {
    "message": "The connection to the server timed out.",
    "description": "errors > connection. src/main/imap.js (friendlyError)"
  },
  "errors.connection.yahooAppPassword": {
    "message": "Yahoo didn't accept this password. Yahoo Mail only works here with an app password, not your normal Yahoo password. Create one and try again.",
    "description": "errors > connection. Shown in the setup form and under Server settings when Yahoo turns down the password of an account. The setup form shows a Create app password link under it. src/main/imap.js (friendlyError, verifyError)"
  },
  "errors.delete.noUidExpunge": {
    "message": "This mail server can't delete a single email for good.",
    "description": "errors > delete. The IMAP server lacks UIDPLUS, so it has no UID EXPUNGE: its only expunge removes every email in the folder marked for deletion, also ones another mail app marked. Rukoo then sends nothing, the email stays without a deletion mark and its row comes back. Shown in a notice after Delete forever, Empty Trash or a draft discard, and after mailbox.outcome.stayed when several emails were deleted. src/main/imap.js (deleteMany)"
  },
  "errors.delete.refused": {
    "message": "The mail server didn't delete the email.",
    "description": "errors > delete. The IMAP server turned down deleting an email for good (in Trash, or on an account without one), or discarding a draft, and the email is still there without a deletion mark. The email stays and its row comes back. Shown in a notice, also when the editor closes after Delete draft, and after mailbox.outcome.stayed when several emails were deleted. src/main/imap.js (deleteMany); src/main/demo.js (refuse); src/renderer/composer.js (dropDraft)"
  },
  "errors.delete.stillMarked": {
    "message": "The mail server didn't finish deleting the email. It's still marked for deletion.",
    "description": "errors > delete. The IMAP server didn't finish deleting an email for good, and the email still carries the \\Deleted flag, so another mail app may still expunge it. Rukoo takes that flag off only when the server shows (CONDSTORE) that this delete set it and nothing changed the email since; another mail app may have set it. The email's row comes back. Shown in a notice, and after mailbox.outcome.stayed when several emails were deleted. src/main/imap.js (deleteMany, deleteOne)"
  },
  "errors.delete.unknown": {
    "message": "Rukoo couldn't confirm whether the mail server deleted the email.",
    "description": "errors > delete. The IMAP server didn't confirm deleting an email for good, and Rukoo couldn't read the email back to see whether it is gone, for example because the connection closed. The email's row comes back and the folder syncs, which shows what happened. Shown in a notice. src/main/imap.js (deleteMany)"
  },
  "errors.flags.refused": {
    "message": "The mail server didn't save the change.",
    "description": "errors > flags. The IMAP server turned down marking emails read, unread, starred or answered, or the command didn't reach it. The emails go back to how they were. Shown in a notice, and after Mark all as read as the {error} of mailbox.actions.readSome. src/main/imap.js (setFlagsMany)"
  },
  "errors.folder.duplicate": {
    "message": "A folder with that name already exists.",
    "description": "errors > folder. src/main/engine.js"
  },
  "errors.folder.invalidName": {
    "message": "A folder name cannot contain / \\ % or *.",
    "description": "errors > folder. src/main/engine.js"
  },
  "errors.folder.nameRequired": {
    "message": "Enter a folder name.",
    "description": "errors > folder. src/main/engine.js"
  },
  "errors.folder.noArchive": {
    "message": "This account has no archive folder.",
    "description": "errors > folder. src/main/engine.js"
  },
  "errors.folder.noDrafts": {
    "message": "This account has no Drafts folder.",
    "description": "errors > folder. src/main/engine.js"
  },
  "errors.folder.rebuilt": {
    "message": "The folder was rebuilt on the server.",
    "description": "errors > folder. src/main/imap.js"
  },
  "errors.calendar.apiDisabled": {
    "message": "The Google Calendar API is turned off in the Google Cloud project of your OAuth client. Turn it on there, then try again.",
    "description": "Calendar notice when Google answers that the Calendar API isn't enabled for the user's own OAuth client. src/main/calendar/google.js"
  },
  "errors.calendar.busy": {
    "message": "Google Calendar is busy. Try again in a minute.",
    "description": "Calendar error when Google limits the number of requests. src/main/calendar/google.js"
  },
  "errors.calendar.changed": {
    "message": "This event was changed elsewhere after Rukoo loaded it, so Rukoo left it as it is.",
    "description": "Calendar error when a change or deletion was refused because the event changed in Google Calendar since Rukoo loaded it (HTTP 412), or Rukoo had no version of it to check. Shown in a toast after Delete, and in the event dialog when the latest version couldn't be loaded. src/main/calendar/google.js; src/main/calendar/index.js (unlessChanged)"
  },
  "errors.calendar.invalidResponse": {
    "message": "That isn't an answer to an invitation.",
    "description": "Calendar error when an RSVP has a value other than yes, maybe or no. src/main/calendar/index.js"
  },
  "errors.calendar.invalidTimes": {
    "message": "An event needs a start before its end.",
    "description": "Calendar error when a new or changed event has missing or reversed times. src/main/calendar/index.js"
  },
  "errors.calendar.noCalendar": {
    "message": "This calendar can't be found, or it doesn't take new events.",
    "description": "Calendar error when a new event names a calendar that is gone or read-only. src/main/calendar/index.js"
  },
  "errors.calendar.notFound": {
    "message": "This event no longer exists.",
    "description": "Calendar error when the event was deleted elsewhere in the meantime. src/main/calendar/google.js; src/main/calendar/index.js"
  },
  "errors.calendar.notInvited": {
    "message": "You aren't a guest of this event.",
    "description": "Calendar error when the user answers an event they aren't invited to. src/main/calendar/google.js; src/main/calendar/index.js"
  },
  "errors.calendar.readOnly": {
    "message": "You can't change this event.",
    "description": "Calendar error when the user changes an event on a read-only calendar or one organized by someone else. src/main/calendar/index.js"
  },
  "errors.calendar.request": {
    "message": "Google Calendar refused the request ({reason}).",
    "description": "Calendar error for any other refusal; reason is Google's own message or the HTTP status. src/main/calendar/google.js"
  },
  "errors.calendar.scope": {
    "message": "This account hasn't given Rukoo access to its calendar.",
    "description": "Calendar error when the Google grant doesn't cover the calendar. src/main/calendar/google.js"
  },
  "errors.calendar.signIn": {
    "message": "Google turned down the sign-in. Connect the calendar again.",
    "description": "Calendar error when Google rejects the account's access token. src/main/calendar/google.js"
  },
  "errors.calendar.tooMany": {
    "message": "This calendar has more events in this period than Rukoo can fetch.",
    "description": "Calendar error when Google keeps returning pages of events past Rukoo's limit, so the list would be incomplete. src/main/calendar/google.js"
  },
  "errors.calendar.unreachable": {
    "message": "Can't reach Google Calendar. Check your internet connection.",
    "description": "Calendar error when the request to Google fails or times out. src/main/calendar/google.js"
  },
  "errors.calendar.invalidRule": {
    "message": "Rukoo can't save this repeat rule.",
    "description": "Calendar error when an event's repeat rule isn't one Rukoo writes: an unknown part, COUNT together with UNTIL, or BYSETPOS without days. src/main/calendar/index.js (clean)"
  },
  "errors.calendar.invalidZone": {
    "message": "Rukoo doesn't know that time zone.",
    "description": "Calendar error when an event or a free time request names a time zone that isn't a known IANA zone. src/main/calendar/index.js"
  },
  "errors.calendar.invalidGuests": {
    "message": "One of the guests doesn't have a valid email address.",
    "description": "Calendar error when a guest added to, removed from or marked optional on an event has no valid address, or the list is too long. src/main/calendar/index.js (clean)"
  },
  "errors.calendar.invalidReminders": {
    "message": "Rukoo can't save these reminders. An event takes up to 5, each between its start and 4 weeks before it.",
    "description": "Calendar error when an event's reminders are more than 5, too early, or set after the start of a timed event or on the day of a Google all-day event. src/main/calendar/index.js, google.js"
  },
  "errors.calendar.invalidQuery": {
    "message": "Type something to search for, up to 200 characters.",
    "description": "Calendar search error when the search text is empty or longer than 200 characters. src/main/calendar/index.js (search)"
  },
  "errors.calendar.seriesDayChange": {
    "message": "This series repeats on several days, so it can't move to another day as a whole. Change its repeat days instead.",
    "description": "Calendar error when the user moves all events of a series that repeats on several weekdays to another day. src/main/calendar/google.js (moveRule)"
  },
  "errors.calendar.guestListPartial": {
    "message": "The calendar didn't give Rukoo the full guest list, so the guests can't be changed here.",
    "description": "Calendar error when Google leaves guests out of an event even when asked for all of them, so editing the list would drop them. src/main/calendar/google.js, index.js"
  },
  "errors.calendar.notOrganizer": {
    "message": "Only the organizer can make this change.",
    "description": "Calendar error when someone who isn't the organizer changes the guests, or changes or deletes this and following events of a series. src/main/calendar/index.js"
  },
  "errors.calendar.cannotMove": {
    "message": "This event can't move to another calendar. Only your own ordinary events can.",
    "description": "Calendar error when the user moves an event to another calendar that they don't organize, or that Google made itself (a birthday, a flight from Gmail). src/main/calendar/index.js (move)"
  },
  "errors.calendar.noMeet": {
    "message": "This calendar can't add Google Meet.",
    "description": "Calendar error when Google Meet is asked for on a calendar whose account doesn't allow it, or that isn't a Google calendar. src/main/calendar/index.js"
  },
  "errors.calendar.ruleKept": {
    "message": "A new repeat rule applies to this and following events, or to all events, not to one.",
    "description": "Calendar error when the user changes the repeat rule but chose to change only this occurrence of a series. src/main/calendar/index.js"
  },
  "errors.calendar.noGuests": {
    "message": "This calendar doesn't send invitations, so its events can't have guests.",
    "description": "Calendar error when guests are added to an event on a calendar that sends no invitations (the demo account, or a CalDAV server that doesn't schedule). src/main/calendar/index.js"
  },
  "errors.calendar.splitFailed": {
    "message": "Rukoo couldn't change this and the following events, so it left the series as it was. Try again.",
    "description": "Calendar error when splitting a series failed halfway and Rukoo deleted the new part again, so the series is unchanged. src/main/calendar/google.js (split)"
  },
  "errors.calendar.splitUnsure": {
    "message": "The calendar didn't answer, so Rukoo doesn't know whether this and the following events changed. The next sync shows how they are now.",
    "description": "Calendar error when a change or deletion of this and the following events of a series got no clear answer and Rukoo couldn't check afterwards; nothing was undone. src/main/calendar/google.js and caldav.js (split, cut)"
  },
  "errors.calendar.invalidFree": {
    "message": "Rukoo looks for free time of 5 minutes to 8 hours, over at most 31 days.",
    "description": "Free time error when the availability panel, the composer or an agent asks for a length or a period outside those limits. src/main/calendar/free.js"
  },
  "errors.caldav.signIn": {
    "message": "The calendar server turned down the username or password. Check them in Server settings.",
    "description": "Calendar error when the CalDAV server answers 401 to the account's username and password. Shown in the calendar notice and under the Server settings form. src/main/calendar/caldav.js"
  },
  "errors.caldav.setupSignIn": {
    "message": "The calendar server turned down the username or password. Check them, or leave the calendar server empty to add the account without its calendar.",
    "description": "Setup form error when the CalDAV server entered while adding an account answers 401 to its username and password; the account isn't saved. src/main/engine.js (setupCalDav)"
  },
  "errors.caldav.unreachable": {
    "message": "Can't reach the calendar server. Check its address and your internet connection.",
    "description": "Calendar error when a request to the CalDAV server fails or times out. src/main/calendar/caldav.js"
  },
  "errors.caldav.busy": {
    "message": "The calendar server is busy. Try again in a minute.",
    "description": "Calendar error when the CalDAV server answers 429 or 503. src/main/calendar/caldav.js"
  },
  "errors.caldav.request": {
    "message": "The calendar server refused the request ({reason}).",
    "description": "Calendar error for any other refusal by the CalDAV server; reason is the HTTP status code. src/main/calendar/caldav.js"
  },
  "errors.caldav.badAnswer": {
    "message": "The calendar server sent an answer Rukoo can't read.",
    "description": "Calendar error when the CalDAV server answers with something other than the expected XML or iCalendar data. src/main/calendar/caldav.js"
  },
  "errors.caldav.notFound": {
    "message": "No CalDAV server answers at this address. Enter the CalDAV address your provider gives.",
    "description": "Server settings error when neither the address the user entered nor its /.well-known/caldav leads to a CalDAV calendar home. src/main/calendar/caldav.js (discover)"
  },
  "errors.caldav.noCalendars": {
    "message": "The calendar server has no calendars with events for this account.",
    "description": "Server settings error when the CalDAV server answers but lists no calendar that holds events (only task lists, for example). src/main/calendar/caldav.js (discoverCalDav)"
  },
  "errors.caldav.insecure": {
    "message": "Use an https:// address. Rukoo only sends your password over an encrypted connection.",
    "description": "Server settings error when the CalDAV address uses http:// for a server that is not on this PC. src/main/calendar/caldav.js (serverUrl)"
  },
  "errors.caldav.invalidUrl": {
    "message": "That isn't a web address.",
    "description": "Server settings error when the CalDAV address can't be read as an http or https address. src/main/calendar/caldav.js (serverUrl)"
  },
  "errors.caldav.elsewhere": {
    "message": "The calendar server sent Rukoo on to {host}. Rukoo only gives your password to the server you entered; enter {host} in Server settings if you trust it.",
    "description": "Calendar and Server settings error when the CalDAV server redirects, or points its calendars, to a host other than the one the user entered; host is that host name. src/main/calendar/caldav.js (request, homeFrom)"
  },
  "errors.caldav.reconfigured": {
    "message": "The calendar server in Server settings changed while this was on its way. Try again.",
    "description": "Calendar error when a request to the old CalDAV server was still running after the user entered another server in Server settings; Rukoo doesn't send the new password to the old server. src/main/calendar/index.js (provider)"
  },
  "settings.server.invites": {
    "message": "Invitations to guests",
    "description": "Server settings form: label of the select, under the CalDAV address field, that says whether the calendar server emails invitations to the guests the user adds. Shown once a calendar server is set. src/renderer/settings.js (render)"
  },
  "settings.server.invitesAuto": {
    "message": "Automatic",
    "description": "Server settings form, invitations select: option that leaves it to what the calendar server says in its DAV header, before Rukoo has read the server's calendars. src/renderer/settings.js (render)"
  },
  "settings.server.invitesAutoProvider": {
    "message": "Automatic: the server sends them",
    "description": "Server settings form, invitations select: the automatic option once Rukoo knows the calendar server says it emails invitations itself. src/renderer/settings.js (render)"
  },
  "settings.server.invitesAutoNone": {
    "message": "Automatic: the server doesn't send them",
    "description": "Server settings form, invitations select: the automatic option once Rukoo knows the calendar server says it doesn't email invitations. src/renderer/settings.js (render)"
  },
  "settings.server.invitesProvider": {
    "message": "The server sends them",
    "description": "Server settings form, invitations select: option for a calendar server that emails invitations although it doesn't say so; guests can then be added. src/renderer/settings.js (render)"
  },
  "settings.server.invitesNone": {
    "message": "The server doesn't send them",
    "description": "Server settings form, invitations select: option for a calendar server that says it emails invitations but doesn't; events with guests then stay read-only. src/renderer/settings.js (render)"
  },
  "settings.server.invitesHelp": {
    "message": "You can only add guests when your calendar server emails their invitations. Servers say whether they do; choose here if yours gets it wrong.",
    "description": "Server settings form: help text under the invitations select. src/renderer/settings.js (render)"
  },
  "errors.google.aliases": {
    "message": "Gmail did not return aliases ({status}).",
    "description": "errors > google. src/main/engine.js"
  },
  "errors.google.aliasesAuth": {
    "message": "Only available for accounts using Google sign-in.",
    "description": "errors > google. src/main/engine.js"
  },
  "errors.google.cancelled": {
    "message": "Sign-in cancelled.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.connection": {
    "message": "Cannot reach Google. Check your internet connection.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.denied": {
    "message": "You did not grant access.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.expired": {
    "message": "Your Google access has expired or been revoked. Sign in again through Settings.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.invalidClient": {
    "message": "This file does not contain a Google OAuth client.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.noEmail": {
    "message": "Google did not return an email address.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.noRefreshToken": {
    "message": "Google did not return a refresh token. Try again.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.notConfigured": {
    "message": "Google sign-in is not configured on this PC.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.request": {
    "message": "Google rejected the request ({reason}).",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.scope": {
    "message": "Allow Rukoo Mail to access Gmail (select all permissions) and try again.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.timeout": {
    "message": "Sign-in took too long. Try again.",
    "description": "errors > google. src/main/google.js"
  },
  "errors.google.unavailable": {
    "message": "Google sign-in is unavailable.",
    "description": "errors > google. src/main/engine.js"
  },
  "errors.google.unreachable": {
    "message": "Cannot reach Gmail.",
    "description": "errors > google. src/main/engine.js"
  },
  "errors.google.wrongAccount": {
    "message": "You signed in as {signedInEmail}, but this account is {accountEmail}.",
    "description": "errors > google. src/main/engine.js"
  },
  "errors.video.connection": {
    "message": "Rukoo couldn't reach {service}. Check your internet connection and try again.",
    "description": "A video service didn't answer, while signing in or making a booking's meeting. service is Zoom, Microsoft Teams or Jitsi Meet. src/main/video/oauth.js, src/main/video/index.js"
  },
  "errors.video.cancelled": {
    "message": "Signing in to {service} was cancelled.",
    "description": "The user cancelled the browser sign-in to a video service in Settings > Video meetings. service is Zoom or Microsoft Teams. src/main/video/oauth.js"
  },
  "errors.video.denied": {
    "message": "{service} didn't give Rukoo access.",
    "description": "The user declined access on the video service's sign-in page. service is Zoom or Microsoft Teams. src/main/video/oauth.js"
  },
  "errors.video.timeout": {
    "message": "Signing in to {service} took too long. Try again.",
    "description": "The browser sign-in to a video service wasn't finished within five minutes. service is Zoom or Microsoft Teams. src/main/video/oauth.js"
  },
  "errors.video.notConfigured": {
    "message": "{service} needs an OAuth app before you can connect it. The booking page guide explains how to add one.",
    "description": "Connect was asked for a video service without an OAuth client in this copy of Rukoo. service is Zoom or Microsoft Teams. The guide is docs/booking.md. src/main/video/index.js"
  },
  "errors.video.invalidClient": {
    "message": "This file has no client_id for {service}.",
    "description": "The client file chosen in Settings > Video meetings doesn't hold an OAuth client ID. client_id is the JSON field name; keep it as is. service is Zoom or Microsoft Teams. src/main/video/index.js"
  },
  "errors.video.noRefreshToken": {
    "message": "{service} didn't give Rukoo lasting access. Try connecting again.",
    "description": "The video service's sign-in returned no refresh token, so Rukoo couldn't make meetings later. service is Zoom or Microsoft Teams. src/main/video/index.js"
  },
  "errors.video.expired": {
    "message": "The {service} connection needs renewing in Settings → Video meetings.",
    "description": "The stored sign-in to a video service was refused, expired or revoked. service is Zoom or Microsoft Teams. src/main/video/index.js"
  },
  "errors.video.notConnected": {
    "message": "{service} isn't connected on this computer.",
    "description": "A booking's meeting type uses a video service that isn't connected on the computer that handles bookings. service is Zoom, Microsoft Teams or Jitsi Meet. src/main/video/index.js"
  },
  "errors.video.gone": {
    "message": "{service} no longer has this meeting.",
    "description": "A booking's video meeting was deleted in the service itself before Rukoo could move it. service is Zoom or Microsoft Teams. src/main/video/index.js"
  },
  "errors.video.refused": {
    "message": "{service} refused the request: {reason}",
    "description": "A video service turned down making, moving or deleting a booking's meeting. service is Zoom or Microsoft Teams; reason is the service's own message, often in English. src/main/video/index.js"
  },
  "errors.video.request": {
    "message": "{service} answered with an error: {reason}",
    "description": "A video service failed while signing in or handling a booking's meeting. service is Zoom or Microsoft Teams; reason is the service's own message or an HTTP status. src/main/video/oauth.js, src/main/video/index.js"
  },
  "errors.video.noLink": {
    "message": "{service} made the meeting but sent no link for it.",
    "description": "A video service's answer to making a meeting had no join link. service is Zoom or Microsoft Teams. src/main/video/index.js"
  },
  "errors.video.jitsiServer": {
    "message": "Enter the address of a Jitsi server, starting with https://.",
    "description": "Settings > Video meetings: the Jitsi server address entered isn't an https address. src/main/video/jitsi.js"
  },
  "errors.video.unknown": {
    "message": "Rukoo doesn't know this video service.",
    "description": "A window or a booking named a video service this version of Rukoo doesn't have. src/main/video/index.js"
  },
  "errors.message.missing": {
    "message": "Message not found.",
    "description": "errors > message. src/main/engine.js"
  },
  "errors.message.savedMissing": {
    "message": "Saved email not found.",
    "description": "errors > message. src/main/engine.js"
  },
  "errors.message.serverMissing": {
    "message": "Message not found on the server.",
    "description": "errors > message. src/main/imap.js"
  },
  "errors.move.copied": {
    "message": "The mail server copied the email but didn't confirm removing the original. Check both folders before trying again.",
    "description": "errors > move. A server without the IMAP MOVE command copied the email but didn't confirm removing the original. Rukoo keeps the copy, so the email may be in both folders; both folders sync. Shown in a notice after Move, Archive, Delete or Undo. src/main/imap.js (moveTurn)"
  },
  "errors.move.noUidExpunge": {
    "message": "This mail server can't move a single email on its own.",
    "description": "errors > move. The IMAP server has neither MOVE nor UIDPLUS, so moving one email would mean a copy and an expunge that removes every email in the folder marked for deletion, also ones another mail app marked. Rukoo then sends nothing, the email stays where it was and its row comes back. Shown in a notice after Move, Archive, Delete to Trash, Mark as spam or Empty Spam, and after mailbox.outcome.stayed when several emails were moved. src/main/imap.js (moveTurn)"
  },
  "errors.move.refused": {
    "message": "The mail server didn't move the email.",
    "description": "errors > move. The IMAP server turned down moving an email to another folder: Move, Archive, Delete to Trash, Mark as spam, or Undo of one of those. Rukoo says this only after reading back that the email is still in its folder by its UID and the destination took nothing in, both in the folder generation (UIDVALIDITY) the move used. The email stays where it was and its row comes back; after a refused Undo the notice offers Undo again. Shown in a notice, and after mailbox.outcome.stayed when several emails were moved. src/main/imap.js (moveTurn); src/main/demo.js (refuse)"
  },
  "errors.move.unknown": {
    "message": "Rukoo couldn't confirm whether the mail server moved the email. Check both folders before trying again.",
    "description": "errors > move. The IMAP server didn't confirm moving an email, and Rukoo can't tell whether it did: the connection closed before the answer, or the server answered NO after it may have copied the email. The email's row comes back while both folders sync, which shows where it is, and Undo isn't offered. Shown in a notice after Move, Archive, Delete or Undo. src/main/imap.js (moveTurn)"
  },
  "errors.network.privateHost": {
    "message": "{hostname} is not a public address",
    "description": "errors > network. src/main/net.js (publicLookup)"
  },
  "errors.search.refused": {
    "message": "The mail server didn't run the search.",
    "description": "errors > search. The IMAP server turned down the search of older mail than Rukoo keeps. Shown after the account's address under the search results. src/main/imap.js (searchUids)"
  },
  "errors.send.identity": {
    "message": "You cannot send as {address} from this account.",
    "description": "errors > send. src/main/engine.js"
  },
  "errors.send.noRecipients": {
    "message": "Add at least one recipient.",
    "description": "errors > send. src/main/engine.js"
  },
  "errors.undo.expired": {
    "message": "This action can no longer be undone.",
    "description": "errors > undo. src/main/engine.js"
  },
  "errors.undo.rebuilt": {
    "message": "This action can no longer be undone: the folder was rebuilt on the server.",
    "description": "errors > undo. Undo after a move, archive or delete, when the folder the email went to was rebuilt on the server since (its UIDVALIDITY changed), so Rukoo can no longer say which email it is. Nothing is sent and the folder syncs. Shown in a notice; when several emails were undone, after mailbox.outcome.unsure, which counts this one. src/main/engine.js (undoAll); src/renderer/app.js (outcomes)"
  },
  "errors.unsubscribe.missing": {
    "message": "This email has no unsubscribe link.",
    "description": "errors > unsubscribe. src/main/main.js"
  },
  "mailbox.actions.addStar": {
    "message": "Add star",
    "description": "mailbox > actions. src/renderer/app.js (itemHtml); src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu); src/renderer/app.js (renderReader)"
  },
  "mailbox.actions.alreadyRead": {
    "message": "All emails are already read",
    "description": "mailbox > actions. src/renderer/app.js (markAllRead)"
  },
  "mailbox.actions.compact": {
    "message": "Compact view",
    "description": "mailbox > actions. src/renderer/app.js (listAction)"
  },
  "mailbox.actions.deleteShortcut": {
    "message": "Delete (Delete)",
    "description": "mailbox > actions. src/renderer/app.js (renderListTools); src/renderer/app.js (readerBar)"
  },
  "mailbox.actions.markedUnread": {
    "message": "Marked as unread",
    "description": "mailbox > actions. src/renderer/app.js (bindReader)"
  },
  "mailbox.actions.moveMenu": {
    "message": "Move...",
    "description": "mailbox > actions. src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu)"
  },
  "mailbox.actions.moveShortcut": {
    "message": "Move (Ctrl+Shift+V)",
    "description": "mailbox > actions. src/renderer/app.js (renderListTools); src/renderer/app.js (readerBar)"
  },
  "mailbox.actions.print": {
    "message": "Print",
    "description": "mailbox > actions. src/renderer/app.js (messageMenu)"
  },
  "mailbox.actions.read": {
    "message": "Mark as read",
    "description": "mailbox > actions. src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu)"
  },
  "mailbox.actions.readAll": {
    "message": "Mark all as read",
    "description": "Message list: item in the list's More menu that marks every unread email the list shows read, with the folder or category, quick filter and search as they are. Shows its shortcut (Shift+Esc by default). src/renderer/app.js (listAction, markAllRead)"
  },
  "mailbox.actions.readCount": {
    "message": {
      "one": "Marked {count} email as read",
      "other": "Marked {count} emails as read"
    },
    "description": "mailbox > actions. src/renderer/app.js (markAllRead)"
  },
  "mailbox.actions.readShortcut": {
    "message": "Mark as read (Ctrl+Q)",
    "description": "mailbox > actions. src/renderer/app.js (renderListTools)"
  },
  "mailbox.actions.readSome": {
    "message": "Marked {count} of {total} emails as read. {error}",
    "description": "Message list: notice after Mark all as read when the mail server refused some of the emails, which stay unread. Its Undo button (and Ctrl+Z) marks the {count} emails that were marked unread again. {count}: emails marked read, {total}: unread emails the list showed, {error}: the server's first refusal, a full sentence. src/renderer/app.js (markAllRead)"
  },
  "mailbox.actions.star": {
    "message": "Star",
    "description": "mailbox > actions. src/renderer/app.js (renderListTools)"
  },
  "mailbox.actions.sync": {
    "message": "Sync",
    "description": "mailbox > actions. src/renderer/app.js (listAction)"
  },
  "mailbox.actions.unread": {
    "message": "Mark as unread",
    "description": "mailbox > actions. src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu)"
  },
  "mailbox.actions.unreadShortcut": {
    "message": "Mark as unread (Ctrl+U)",
    "description": "mailbox > actions. src/renderer/app.js (renderListTools); src/renderer/app.js (readerBar)"
  },
  "mailbox.actions.unstar": {
    "message": "Remove star",
    "description": "mailbox > actions. src/renderer/app.js (itemHtml); src/renderer/app.js (bulkMenu); src/renderer/app.js (messageMenu); src/renderer/app.js (renderReader)"
  },
  "mailbox.delete.countAction": {
    "message": {
      "one": "Delete {count} email",
      "other": "Delete {count} emails"
    },
    "description": "mailbox > delete. src/renderer/app.js (bulkMenu)"
  },
  "mailbox.delete.deletedCount": {
    "message": {
      "one": "{count} email deleted",
      "other": "{count} emails deleted"
    },
    "description": "mailbox > delete. src/renderer/app.js (emptyCurrent); src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.deletedOne": {
    "message": "Deleted",
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.movedCount": {
    "message": {
      "one": "{count} email moved to Trash",
      "other": "{count} emails moved to Trash"
    },
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.movedOne": {
    "message": "Moved to Trash",
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.noTrash": {
    "message": "This account has no Trash folder. The email will be permanently deleted from the server.",
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.noTrashCount": {
    "message": {
      "one": "This account has no Trash folder. {count} email will be permanently deleted from the server.",
      "other": "This account has no Trash folder. {count} emails will be permanently deleted from the server."
    },
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.one": {
    "message": "This email will be permanently deleted.",
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.permanentCount": {
    "message": {
      "one": "{count} email will be permanently deleted.",
      "other": "{count} emails will be permanently deleted."
    },
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.delete.title": {
    "message": "Permanently delete?",
    "description": "mailbox > delete. src/renderer/app.js (removeMessages)"
  },
  "mailbox.drag.messages": {
    "message": {
      "one": "{count} message",
      "other": "{count} messages"
    },
    "description": "mailbox > drag. src/renderer/app.js (bindList)"
  },
  "mailbox.drag.one": {
    "message": "1 message",
    "description": "mailbox > drag. Drag preview fallback for a single message without a subject."
  },
  "mailbox.empty.filter": {
    "message": "No emails match this filter",
    "description": "mailbox > empty. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.folder": {
    "message": "No emails",
    "description": "mailbox > empty. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.saved": {
    "message": "Nothing saved yet",
    "description": "Title of the empty Saved emails view in the message list. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.savedHint": {
    "message": "Save an email from its More menu to keep a copy here.",
    "description": "Line under mailbox.empty.saved in the empty Saved emails view, saying how emails get there: the email's More menu (reader.actions.more) has Save to Saved emails (mailbox.saved.save). src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.searchAllAction": {
    "message": "Search all folders",
    "description": "Button under a search of one folder that found nothing: searches all folders for the same text. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.searchAnywhere": {
    "message": "Nothing matches \"{query}\". Try another search term.",
    "description": "Line under mailbox.empty.searchIn when a search of all folders, all accounts or one account found nothing. {query}: the text the user searched for. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.searchIn": {
    "message": "No results in {folder}",
    "description": "Title of the message list when a search found nothing. {folder}: the folder searched, such as Inbox, or the search scope in lower case: mailbox.search.allFolders, mailbox.search.allAccounts or mailbox.search.account. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.searchQuery": {
    "message": "Nothing in {folder} matches \"{query}\".",
    "description": "Line under mailbox.empty.searchIn when a search of one folder found nothing, above the Search all folders button. {folder}: the folder searched, such as Inbox; {query}: the text the user searched for. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.showAll": {
    "message": "Show all",
    "description": "mailbox > empty. src/renderer/app.js (listHtml)"
  },
  "mailbox.empty.syncing": {
    "message": "Syncing...",
    "description": "mailbox > empty. src/renderer/app.js (listHtml)"
  },
  "mailbox.emptyFolder.action": {
    "message": "Empty {folder}",
    "description": "mailbox > emptyFolder. src/renderer/app.js (listAction)"
  },
  "mailbox.emptyFolder.confirm": {
    "message": "Empty",
    "description": "mailbox > emptyFolder. src/renderer/app.js (emptyCurrent)"
  },
  "mailbox.emptyFolder.permanent": {
    "message": "All emails in this folder will be permanently deleted.",
    "description": "mailbox > emptyFolder. src/renderer/app.js (emptyCurrent)"
  },
  "mailbox.emptyFolder.title": {
    "message": "Empty {folder}?",
    "description": "mailbox > emptyFolder. src/renderer/app.js (emptyCurrent)"
  },
  "mailbox.emptyFolder.trash": {
    "message": "All emails in this folder will be moved to Trash.",
    "description": "mailbox > emptyFolder. src/renderer/app.js (emptyCurrent)"
  },
  "mailbox.export.action": {
    "message": "Export as .eml",
    "description": "mailbox > export. src/renderer/app.js (messageMenu)"
  },
  "mailbox.export.done": {
    "message": "Exported",
    "description": "mailbox > export. src/renderer/app.js (messageMenu)"
  },
  "mailbox.filters.all": {
    "message": "All",
    "description": "mailbox > filters. src/renderer/app.js"
  },
  "mailbox.filters.attachments": {
    "message": "Attachments",
    "description": "mailbox > filters. src/renderer/app.js; src/renderer/app.js (attachmentsHtml); src/renderer/composer.js (template)"
  },
  "mailbox.filters.label": {
    "message": "Filter",
    "description": "mailbox > filters. src/renderer/app.js (renderListTools)"
  },
  "mailbox.filters.starred": {
    "message": "Starred",
    "description": "mailbox > filters. src/renderer/app.js"
  },
  "mailbox.filters.unread": {
    "message": "Unread",
    "description": "mailbox > filters. src/renderer/app.js; src/renderer/app.js (itemHtml); src/renderer/app.js (renderReader)"
  },
  "mailbox.folders.archive": {
    "message": "Archive",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/app.js (archiveMessages); src/renderer/settings.js"
  },
  "mailbox.folders.created": {
    "message": "Folder {name} created",
    "description": "mailbox > folders. src/renderer/app.js (newFolder)"
  },
  "mailbox.folders.drafts": {
    "message": "Drafts",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.inbox": {
    "message": "Inbox",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/app.js (viewLabel)"
  },
  "mailbox.folders.junk": {
    "message": "Spam",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.name": {
    "message": "Folder name",
    "description": "mailbox > folders. src/renderer/app.js (newFolder)"
  },
  "mailbox.folders.new": {
    "message": "New folder",
    "description": "mailbox > folders. src/renderer/app.js (renderSidebar); src/renderer/app.js (newFolder)"
  },
  "mailbox.folders.saved": {
    "message": "Saved emails",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.sent": {
    "message": "Sent",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.starred": {
    "message": "Starred",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.trash": {
    "message": "Trash",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js"
  },
  "mailbox.folders.vip": {
    "message": "VIPs",
    "description": "mailbox > folders. src/renderer/app.js; src/renderer/settings.js; src/renderer/settings.js (render)"
  },
  "mailbox.layout.folders": {
    "message": "Folders",
    "description": "mailbox > layout. src/renderer/app.js (renderShell); src/renderer/app.js (renderSidebar)"
  },
  "mailbox.layout.listWidth": {
    "message": "Message list width",
    "description": "mailbox > layout. src/renderer/app.js (renderShell)"
  },
  "mailbox.layout.message": {
    "message": "Message",
    "description": "mailbox > layout. src/renderer/app.js (renderShell)"
  },
  "mailbox.layout.messages": {
    "message": "Messages",
    "description": "mailbox > layout. src/renderer/app.js (renderShell)"
  },
  "mailbox.list.olderUnreadHint": {
    "message": {
      "one": "Rukoo keeps the newest {kept} messages of each inbox. {count} unread message is older than those. It stays on the server, counts toward the Inbox total and isn't in this list, so Mark all as read doesn't reach it.",
      "other": "Rukoo keeps the newest {kept} messages of each inbox. {count} unread messages are older than those. They stay on the server, count toward the Inbox total and aren't in this list, so Mark all as read doesn't reach them."
    },
    "description": "Message list header: tooltip on the inbox subtitle when unread mail is older than the messages the list holds. {kept} is how many inbox messages Rukoo keeps per account (300); {count} the older unread messages the server counted. src/renderer/app.js (listTitle)"
  },
  "mailbox.list.olderUnreadSummary": {
    "message": "{older} unread in older mail · {scope}",
    "description": "Message list header: inbox subtitle when every message in the list is read but the server counted unread mail older than it. {older} is that count, {scope} the account address or All accounts. src/renderer/app.js (listTitle)"
  },
  "mailbox.list.sentTo": {
    "message": "To: {recipients}",
    "description": "mailbox > list. src/renderer/app.js (senderLine)"
  },
  "mailbox.list.unreadSummary": {
    "message": "{count} unread · {scope}",
    "description": "mailbox > list. src/renderer/app.js (listTitle)"
  },
  "mailbox.list.unreadSummaryOlder": {
    "message": "{count} unread, {older} more in older mail · {scope}",
    "description": "Message list header: inbox subtitle when the server counted unread mail older than the messages the list holds. {count} is the unread mail in the list (what the Unread filter shows), {older} the older unread mail; together they make the sidebar's Inbox count. {scope} is the account address or All accounts. src/renderer/app.js (listTitle)"
  },
  "mailbox.message.attachment": {
    "message": "Attachment",
    "description": "mailbox > message. src/renderer/app.js (itemHtml)"
  },
  "mailbox.message.collapse": {
    "message": "Collapse",
    "description": "Message list: tooltip and accessible name of the button that folds an open stack of emails from one sender again. The tooltip adds the key that does it, (←). src/renderer/app.js (itemHtml)"
  },
  "mailbox.message.noRecipient": {
    "message": "(No recipient)",
    "description": "Message list: sent email with no recipient."
  },
  "mailbox.message.noSubject": {
    "message": "(no subject)",
    "description": "mailbox > message. Message list and reader: fallback when the email has no subject."
  },
  "mailbox.message.unknownSender": {
    "message": "(Unknown sender)",
    "description": "Fallback when an email has neither a sender name nor address. Shared by the message list and reader header in src/renderer/app.js (senderLine, renderReader)."
  },
  "mailbox.message.read": {
    "message": "Read",
    "description": "mailbox > message. src/renderer/app.js (itemHtml); src/renderer/app.js (renderReader)"
  },
  "mailbox.message.replied": {
    "message": "Replied",
    "description": "mailbox > message. src/renderer/app.js (itemHtml)"
  },
  "mailbox.message.select": {
    "message": "Select",
    "description": "mailbox > message. src/renderer/app.js (itemHtml)"
  },
  "mailbox.message.stack": {
    "message": {
      "one": "{count} more email from {sender}",
      "other": "{count} more emails from {sender}"
    },
    "description": "Message list: tooltip and accessible name of the button on a folded stack of read emails from one sender, which shows a pile icon and +{count}. {count}: the emails folded under the first one; {sender}: the sender's name. The tooltip adds the key that opens the stack, (→). src/renderer/app.js (itemHtml)"
  },
  "mailbox.message.vip": {
    "message": "VIP",
    "description": "mailbox > message. src/renderer/app.js (itemHtml); src/renderer/app.js (renderReader)"
  },
  "mailbox.message.account": {
    "message": "Account: {account}",
    "description": "mailbox > message. Screen reader label of the dot in an account's color on the sender's picture, in a list of several accounts. {account}: the account's display name or address. src/renderer/app.js (itemHtml)"
  },
  "mailbox.newMail.count": {
    "message": {
      "one": "{count} new email",
      "other": "{count} new emails"
    },
    "description": "mailbox > new mail. New mail that came in while Rukoo's window is open: the pill at the top of the message list while the list is scrolled away from the new emails, and the toast for new mail the list on screen doesn't show. {count}: how many. src/renderer/app.js (updateNewPill, newMailToast)"
  },
  "mailbox.newMail.countIn": {
    "message": {
      "one": "{count} new email in {category}",
      "other": "{count} new emails in {category}"
    },
    "description": "mailbox > new mail. Toast while Rukoo's window is in front, for several new emails that are all in one inbox category Inbox itself doesn't show (its Show in Inbox switch is off); its Show button opens that category. Emails spread over several categories get mailbox.newMail.count instead. {count}: how many, at least 2. {category}: the category's name, such as Updates. src/renderer/app.js (newMailToast)"
  },
  "mailbox.newMail.from": {
    "message": "New email from {sender}",
    "description": "mailbox > new mail. Toast while Rukoo's window is in front, for one new email without a subject that the list on screen doesn't show; it stands in for the desktop notification. {sender}: the sender's name or address. src/renderer/app.js (newMailToast)"
  },
  "mailbox.newMail.fromSubject": {
    "message": "New email from {sender}: {subject}",
    "description": "mailbox > new mail. Toast while Rukoo's window is in front, for one new email that the list on screen doesn't show; it stands in for the desktop notification. {sender}: the sender's name or address. {subject}: the email's subject. src/renderer/app.js (newMailToast)"
  },
  "mailbox.newMail.open": {
    "message": "Open",
    "description": "mailbox > new mail. Action on the toast for one new email: opens it in Inbox. src/renderer/app.js (newMailToast)"
  },
  "mailbox.newMail.show": {
    "message": "Show",
    "description": "mailbox > new mail. Action on the toast for several new emails: goes to Inbox, or to the inbox category that holds them when Inbox itself doesn't show it. src/renderer/app.js (newMailToast)"
  },
  "mailbox.move.alreadyThere": {
    "message": "These emails are already there",
    "description": "mailbox > move. src/renderer/app.js (moveMessages)"
  },
  "mailbox.move.count": {
    "message": {
      "one": "{count} email moved to {folder}",
      "other": "{count} emails moved to {folder}"
    },
    "description": "mailbox > move. src/renderer/app.js (moveMessages)"
  },
  "mailbox.move.countTitle": {
    "message": {
      "one": "Move {count} email to",
      "other": "Move {count} emails to"
    },
    "description": "mailbox > move. src/renderer/app.js (pickFolder)"
  },
  "mailbox.move.noArchive": {
    "message": "No archive folder is available",
    "description": "mailbox > move. src/renderer/app.js (moveMessages)"
  },
  "mailbox.move.one": {
    "message": "Moved to {folder}",
    "description": "mailbox > move. src/renderer/app.js (moveMessages)"
  },
  "mailbox.move.title": {
    "message": "Move to",
    "description": "mailbox > move. src/renderer/app.js (pickFolder)"
  },
  "mailbox.older.available": {
    "message": "{count} more on the server",
    "description": "Message list, the row at the end of a folder: how many older emails are on the server and not in the list yet, beside the Load older emails button. {count} is that number. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.failed": {
    "message": "Couldn't search older mail on the server. {error}",
    "description": "Message list, under search results: the search of older mail on the server failed. {error} names the account and the reason. A Retry button follows. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.found": {
    "message": {
      "one": "Found {count} older email on the server",
      "other": "Found {count} older emails on the server"
    },
    "description": "Message list, under search results: how many of the results are older mail that the server search found, beyond the emails Rukoo keeps. {count} is that number. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.load": {
    "message": "Load older emails",
    "description": "Message list, the row at the end of a folder: button that fetches the next batch of older emails from the server into the list. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.loadFailed": {
    "message": "Couldn't load older emails. {error}",
    "description": "Toast after Load older emails failed. {error} names the account and the reason. src/renderer/app.js (loadOlder)"
  },
  "mailbox.older.loading": {
    "message": "Loading older emails…",
    "description": "Message list, the row at the end of a folder: the accessible name of the Load older emails button while the server sends them; the button shows a spinner. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.more": {
    "message": {
      "one": "{count} more older email matches. Add a word to narrow the search.",
      "other": "{count} more older emails match. Add a word to narrow the search."
    },
    "description": "Message list, under search results: the server found more older matches than it sent (the newest 50 per folder). {count} is how many more. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.none": {
    "message": "No older mail on the server matches",
    "description": "Message list, under search results: the search of older mail on the server found nothing beyond the emails Rukoo keeps. src/renderer/app.js (olderHtml)"
  },
  "mailbox.older.searching": {
    "message": "Searching older mail on the server…",
    "description": "Message list, under search results or in place of an empty result: Rukoo is searching the server for older mail than it keeps. src/renderer/app.js (olderHtml, listHtml)"
  },
  "mailbox.outcome.deleted": {
    "message": {
      "one": "{count} email deleted for good.",
      "other": "{count} emails deleted for good."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. {count}: emails deleted for good, from Trash, from an account without Trash, or by Empty Trash. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.outcome.moved": {
    "message": {
      "one": "{count} email moved to {folder}.",
      "other": "{count} emails moved to {folder}."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. {count}: emails moved or archived, {folder}: the folder's name. Its Undo button (and Ctrl+Z) moves them back. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.outcome.restored": {
    "message": {
      "one": "{count} email restored.",
      "other": "{count} emails restored."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. After Undo. {count}: emails moved back to where they were. The notice's Undo button (and Ctrl+Z) tries the others again. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.outcome.stayed": {
    "message": {
      "one": "{count} email stayed where it was.",
      "other": "{count} emails stayed where they were."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. {count}: emails the mail server turned down, which are back in the list. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.outcome.trashed": {
    "message": {
      "one": "{count} email moved to Trash.",
      "other": "{count} emails moved to Trash."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. {count}: emails moved to Trash by Delete or Empty Spam. After Delete, its Undo button (and Ctrl+Z) moves them back. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.outcome.unsure": {
    "message": {
      "one": "Rukoo couldn't confirm what happened to {count} email. Check where it is before trying again.",
      "other": "Rukoo couldn't confirm what happened to {count} emails. Check where they are before trying again."
    },
    "description": "One sentence of the notice after an action on several emails of which some went one way and some another, or some didn't go: the notice names each outcome that happened with its own count, then gives the mail server's reason for the ones that didn't go. {count}: emails whose result the mail server didn't confirm, for example because the connection closed, and emails whose Undo can't be done because the folder was rebuilt on the server. Rukoo syncs the folders involved, which shows where they are, and offers no Undo for them. The notice gives no reason for these, except errors.undo.rebuilt after this sentence for a rebuilt folder. src/renderer/app.js (outcomes, removeMessages, moveMessages, undoMoves, emptyCurrent)"
  },
  "mailbox.reader.backToResults": {
    "message": "Back to results",
    "description": "Button in the banner over an email that the message list on screen leaves out (mailbox.reader.outsideView): closes the email and returns to the list's search or filter results. src/renderer/app.js (renderReader)"
  },
  "mailbox.reader.cleared": {
    "message": "No email open",
    "description": "Title of the empty reading pane after a search, a quick filter or a change in the folder left the open email out of the message list, so the pane closed it. src/renderer/app.js (renderReader)"
  },
  "mailbox.reader.clearedText": {
    "message": "The email you had open, \"{subject}\", isn't in these results.",
    "description": "Line under mailbox.reader.cleared, above mailbox.reader.showAnyway. {subject}: the subject of the email the reading pane closed. src/renderer/app.js (renderReader)"
  },
  "mailbox.reader.outsideView": {
    "message": "Not in these results.",
    "description": "Bold start of the banner over an email that the message list on screen leaves out, such as one opened with mailbox.reader.showAnyway, a related email in another folder or category, an email the chat panel opened, or the open email after the user unstarred it in Starred or took its sender off the VIPs in the VIP view. Followed by mailbox.reader.outsideViewText. src/renderer/app.js (renderReader)"
  },
  "mailbox.reader.outsideViewText": {
    "message": "Actions here apply to this email only.",
    "description": "Second sentence of the banner after mailbox.reader.outsideView: the toolbar's Reply, Archive, Delete and the rest act on the email in the reading pane, not on the list. src/renderer/app.js (renderReader)"
  },
  "mailbox.reader.showAnyway": {
    "message": "Show it anyway",
    "description": "Link under mailbox.reader.clearedText: opens the email the reading pane closed, under the mailbox.reader.outsideView banner. src/renderer/app.js (renderReader)"
  },
  "mailbox.saved.save": {
    "message": "Save to Saved emails",
    "description": "mailbox > saved. src/renderer/app.js (messageMenu)"
  },
  "mailbox.saved.saved": {
    "message": "Saved to Saved emails",
    "description": "mailbox > saved. src/renderer/app.js (messageMenu)"
  },
  "mailbox.search.account": {
    "message": "This account",
    "description": "mailbox > search. src/renderer/app.js (searchScopeLabel)"
  },
  "mailbox.search.allAccounts": {
    "message": "All accounts",
    "description": "mailbox > search. src/renderer/app.js (searchScopeLabel); src/renderer/app.js (renderSidebar); src/renderer/app.js (accountMenu); src/renderer/app.js (listTitle)"
  },
  "mailbox.search.allFolders": {
    "message": "All folders",
    "description": "mailbox > search. src/renderer/app.js (searchScopeLabel)"
  },
  "mailbox.search.clearShortcut": {
    "message": "Clear search (Esc)",
    "description": "mailbox > search. src/renderer/app.js (renderListHead)"
  },
  "mailbox.search.folder": {
    "message": "This folder",
    "description": "mailbox > search. src/renderer/app.js (searchScopeLabel)"
  },
  "mailbox.search.folderNamed": {
    "message": "This folder ({folder})",
    "description": "mailbox > search. src/renderer/app.js (renderSearch)"
  },
  "mailbox.search.in": {
    "message": "Search in",
    "description": "mailbox > search. src/renderer/app.js (renderSearch)"
  },
  "mailbox.search.label": {
    "message": "Search",
    "description": "mailbox > search. src/renderer/app.js (renderSearch)"
  },
  "mailbox.search.placeholder": {
    "message": "Search in {scope}",
    "description": "mailbox > search. src/renderer/app.js (renderSearch)"
  },
  "mailbox.search.results": {
    "message": "Search results",
    "description": "mailbox > search. src/renderer/app.js (listTitle)"
  },
  "mailbox.search.scope": {
    "message": "Search scope",
    "description": "mailbox > search. src/renderer/app.js (renderSearch)"
  },
  "mailbox.search.summary": {
    "message": {
      "one": "{count} result for \"{query}\" in {scope}",
      "other": "{count} results for \"{query}\" in {scope}"
    },
    "description": "mailbox > search. src/renderer/app.js (listTitle)"
  },
  "mailbox.search.summaryWaiting": {
    "message": "\"{query}\" in {scope}",
    "description": "mailbox > search. Message list header subtitle while the cache has no matches and the server is still searched for older mail, so no result count yet. {query}: the search text; {scope}: the folder or the search scope. src/renderer/app.js (listTitle)"
  },
  "mailbox.selection.allShortcut": {
    "message": "Select all (Ctrl+A)",
    "description": "mailbox > selection. src/renderer/app.js (renderListTools)"
  },
  "mailbox.selection.clear": {
    "message": "Clear selection",
    "description": "mailbox > selection. src/renderer/app.js (renderReader)"
  },
  "mailbox.selection.clearShortcut": {
    "message": "Clear selection (Esc)",
    "description": "mailbox > selection. src/renderer/app.js (renderListTools)"
  },
  "mailbox.selection.count": {
    "message": "{count} selected",
    "description": "mailbox > selection. Message list selection toolbar: number of selected messages."
  },
  "mailbox.selection.none": {
    "message": "Deselect all",
    "description": "mailbox > selection. src/renderer/app.js (renderListTools)"
  },
  "mailbox.selection.summary": {
    "message": {
      "one": "{count} email selected",
      "other": "{count} emails selected"
    },
    "description": "mailbox > selection. Reading pane: heading shown when selecting multiple emails."
  },
  "mailbox.sidebar.collapse": {
    "message": "Collapse sidebar",
    "description": "mailbox > sidebar. src/renderer/app.js (renderSidebar)"
  },
  "mailbox.sidebar.expand": {
    "message": "Expand sidebar",
    "description": "mailbox > sidebar. src/renderer/app.js (renderSidebar)"
  },
  "mailbox.sort.menu": {
    "message": "Sort by...",
    "description": "mailbox > sort. src/renderer/app.js (listAction)"
  },
  "mailbox.sort.newest": {
    "message": "Date (newest first)",
    "description": "mailbox > sort. src/renderer/app.js (chooseSort)"
  },
  "mailbox.sort.oldest": {
    "message": "Date (oldest first)",
    "description": "mailbox > sort. src/renderer/app.js (chooseSort)"
  },
  "mailbox.sort.sender": {
    "message": "Sender",
    "description": "mailbox > sort. src/renderer/app.js (chooseSort)"
  },
  "mailbox.sort.title": {
    "message": "Sort by",
    "description": "mailbox > sort. src/renderer/app.js (chooseSort)"
  },
  "mailbox.sort.unread": {
    "message": "Unread first",
    "description": "mailbox > sort. src/renderer/app.js (chooseSort)"
  },
  "mailbox.spam.add": {
    "message": "Add to spam senders",
    "description": "mailbox > spam. src/renderer/app.js (messageMenu)"
  },
  "mailbox.spam.added": {
    "message": "Added to spam senders",
    "description": "mailbox > spam. src/renderer/app.js (messageMenu)"
  },
  "mailbox.spam.confirm": {
    "message": "Add to spam senders?",
    "description": "mailbox > spam. src/renderer/app.js (messageMenu)"
  },
  "mailbox.spam.confirmHelp": {
    "message": "Emails from {address} will no longer appear in your Inbox.",
    "description": "mailbox > spam. src/renderer/app.js (messageMenu)"
  },
  "mailbox.sync.date": {
    "message": "Updated on {date}",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.sync.done": {
    "message": "Synced",
    "description": "mailbox > sync. src/renderer/app.js (syncNow); src/renderer/settings.js (openSettings)"
  },
  "mailbox.sync.failed": {
    "message": "Sync failed",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.sync.justNow": {
    "message": "Updated just now",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.sync.minutesAgo": {
    "message": {
      "one": "Updated {count} minute ago",
      "other": "Updated {count} minutes ago"
    },
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.sync.never": {
    "message": "Not synced yet",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus); src/renderer/settings.js (render)"
  },
  "mailbox.sync.shortcut": {
    "message": "Sync (F5)",
    "description": "mailbox > sync. src/renderer/app.js (renderListHead)"
  },
  "mailbox.sync.syncing": {
    "message": "Syncing...",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus); src/renderer/app.js (syncNow); src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "mailbox.sync.time": {
    "message": "Updated at {time}",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.sync.tooltip": {
    "message": "Updated on {date} at {time}. Click to sync (F5).",
    "description": "mailbox > sync. src/renderer/app.js (syncStatus)"
  },
  "mailbox.undo.restored": {
    "message": "Restored",
    "description": "mailbox > undo. src/renderer/app.js (undoMoves)"
  },
  "mailbox.undo.restoredCount": {
    "message": {
      "one": "{count} email restored",
      "other": "{count} emails restored"
    },
    "description": "mailbox > undo. src/renderer/app.js (undoMoves)"
  },
  "mailbox.vip.add": {
    "message": "Add to VIPs",
    "description": "mailbox > vip. src/renderer/app.js (messageMenu); src/renderer/app.js (personMenu)"
  },
  "mailbox.vip.added": {
    "message": "Added to VIPs",
    "description": "mailbox > vip. src/renderer/app.js (personMenu)"
  },
  "mailbox.vip.addedSender": {
    "message": "{sender} added to VIPs",
    "description": "mailbox > vip. src/renderer/app.js (messageMenu)"
  },
  "mailbox.vip.remove": {
    "message": "Remove from VIPs",
    "description": "mailbox > vip. src/renderer/app.js (messageMenu); src/renderer/app.js (personMenu)"
  },
  "mailbox.vip.removed": {
    "message": "Removed from VIPs",
    "description": "mailbox > vip. src/renderer/app.js (personMenu)"
  },
  "mailbox.vip.removedSender": {
    "message": "{sender} removed from VIPs",
    "description": "mailbox > vip. src/renderer/app.js (messageMenu)"
  },
  "native.attachments.defaultName": {
    "message": "attachment",
    "description": "Default filename for an attachment without a filename."
  },
  "native.image.defaultName": {
    "message": "image",
    "description": "File name, without extension, for an image from an email whose address has no name, when it is saved or opened. Lower case, like a file name. src/main/mailimage.js"
  },
  "native.attachments.defaultNumbered": {
    "message": "attachment-{number}",
    "description": "Default attachment filename with its one-based index."
  },
  "native.attachments.directory": {
    "message": "Save attachments to",
    "description": "native > attachments. src/main/main.js (saveAllAttachments)"
  },
  "native.attachments.images": {
    "message": "Images",
    "description": "native > attachments. src/main/main.js"
  },
  "native.attachments.open": {
    "message": "Open attachment",
    "description": "native > attachments. src/main/main.js"
  },
  "native.attachments.riskyHelp": {
    "message": "This file type cannot be opened from email. Save it and only open it if you trust the sender.",
    "description": "native > attachments. src/main/main.js"
  },
  "native.attachments.riskyTitle": {
    "message": "{filename} can launch a program.",
    "description": "native > attachments. src/main/main.js"
  },
  "native.attachments.save": {
    "message": "Save...",
    "description": "Save action in native attachment file dialogs in src/main/main.js. This action is separate from the composer draft-saving progress status."
  },
  "native.agentRuns.thisAgent": {
    "message": "this agent",
    "description": "Native question about running a team chat agent on this computer: the agent's name when Rukoo doesn't know it yet. src/main/agent-runs.js"
  },
  "native.agentRuns.runTitle": {
    "message": "Run {name} on this computer with {use}?",
    "description": "Native question before Rukoo runs a team chat agent on this computer, or runs it again after its agent in Settings > Agents changed: the question. {name}: the team chat agent; {use}: the agent of Settings > Agents that answers for it (Claude Code, Codex, Hermes, OpenClaw or a custom agent). src/main/agent-runs.js (approvalQuestion)"
  },
  "native.agentRuns.runProgram": {
    "message": "Rukoo starts this program for every mention {name} answers, and gives it what was written:\n{program}\n\nIt runs under your own {use} login on this computer, with its settings in {folder}.",
    "description": "Native question before running a team chat agent with Claude Code or Codex: the detail. {name}: the team chat agent; {use}: Claude Code or Codex; {program}: the full path of the program; {folder}: the folder of its login and settings. src/main/agent-runs.js (approvalQuestion)"
  },
  "native.agentRuns.runServer": {
    "message": "Rukoo sends every mention {name} answers, with what came before it in the channel, to this address:\n{address}\n\nThe key or token of {use} in Settings > Agents goes along. {use} keeps its own tools and can use them for anyone {name} answers.",
    "description": "Native question before running a team chat agent with Hermes, OpenClaw or a custom agent on a server: the detail. {name}: the team chat agent; {use}: the agent of Settings > Agents; {address}: the address Rukoo sends to. src/main/agent-runs.js (approvalQuestion)"
  },
  "native.agentRuns.gatewayAgent": {
    "message": "At that address, the gateway's agent {agent} answers.",
    "description": "Native question before running a team chat agent with an OpenClaw gateway, which hosts several agents: the line under the address naming the one that answers. {agent}: its id at the gateway, such as openclaw/default. src/main/agent-runs.js (approvalQuestion)"
  },
  "native.agentRuns.run": {
    "message": "Run on this computer",
    "description": "Native question before running a team chat agent on this computer: the button that runs it. src/main/agent-runs.js (approvalQuestion)"
  },
  "native.agentRuns.exportTitle": {
    "message": "Save the config with {name}'s key?",
    "description": "Native question before Rukoo saves a team chat agent's runner config, with its key, to a file, to run it on another computer: the question. {name}: the agent. src/main/agent-runs.js (exportConfig)"
  },
  "native.agentRuns.exportBody": {
    "message": "The config holds {name}'s key, which reads and posts in every channel {name} is in. Put it only on a computer you trust, and keep the file to yourself.",
    "description": "Native question before exporting a team chat agent's runner config: the detail. {name}: the agent. src/main/agent-runs.js (exportConfig)"
  },
  "native.agentRuns.save": {
    "message": "Save to a file…",
    "description": "Native question before exporting a team chat agent's runner config: the button that opens a save dialog for it. src/main/agent-runs.js (exportConfig)"
  },
  "native.export.defaultName": {
    "message": "message",
    "description": "Default filename stem for exporting an email without a subject."
  },
  "native.notifications.newCount": {
    "message": {
      "one": "{count} new email",
      "other": "{count} new emails"
    },
    "description": "native > notifications. src/main/main.js (notify); src/main/main.js"
  },
  "native.notifications.newOne": {
    "message": "1 new email",
    "description": "native > notifications. Windows taskbar badge: singular unread/new email description."
  },
  "native.notifications.testBody": {
    "message": "This is how new mail shows up.",
    "description": "native > notifications. Body of the test notification from Settings > General > Send a test notification. src/main/main.js (testNotification)"
  },
  "native.notifications.testTitle": {
    "message": "Test notification from Rukoo Mail",
    "description": "native > notifications. Title of the test notification from Settings > General > Send a test notification. src/main/main.js (testNotification)"
  },
  "native.tray.compose": {
    "message": "New message",
    "description": "native > tray. Menu of the Rukoo icon in the Windows notification area: opens a compose window for a new email. src/main/tray.js (TrayIcon.relabel)"
  },
  "native.tray.open": {
    "message": "Open Rukoo",
    "description": "native > tray. Menu of the Rukoo icon in the Windows notification area: shows the main window again. src/main/tray.js (TrayIcon.relabel)"
  },
  "native.tray.quit": {
    "message": "Quit",
    "description": "native > tray. Menu of the Rukoo icon in the Windows notification area: quits Rukoo, which stops sync and new-mail notifications. src/main/tray.js (TrayIcon.relabel)"
  },
  "native.tray.sync": {
    "message": "Sync now",
    "description": "native > tray. Menu of the Rukoo icon in the Windows notification area: syncs every account now. src/main/tray.js (TrayIcon.relabel)"
  },
  "native.tray.tooltip": {
    "message": {
      "one": "Rukoo Mail: {count} unread email",
      "other": "Rukoo Mail: {count} unread emails"
    },
    "description": "native > tray. Tooltip of the Rukoo icon in the Windows notification area while there is unread mail; count is the unread mail in the inboxes of all accounts. Without unread mail the tooltip is just the product name. src/main/tray.js (tooltip)"
  },
  "reader.actions.edit": {
    "message": "Edit",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.actions.editDraftShortcut": {
    "message": "Edit draft (Enter)",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.actions.forwardShortcut": {
    "message": "Forward (Ctrl+F)",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.actions.label": {
    "message": "Actions",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.actions.more": {
    "message": "More actions",
    "description": "reader > actions. src/renderer/app.js (readerBar), and the button that opens the menu for checked emails in the list toolbar (renderListTools)"
  },
  "reader.actions.replyAllShortcut": {
    "message": "Reply all (Ctrl+Shift+R)",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.actions.replyShortcut": {
    "message": "Reply (Ctrl+R)",
    "description": "reader > actions. src/renderer/app.js (readerBar)"
  },
  "reader.address.copied": {
    "message": "Copied",
    "description": "reader > address. src/renderer/app.js (personMenu)"
  },
  "reader.address.copy": {
    "message": "Copy email address",
    "description": "reader > address. src/renderer/app.js (personMenu)"
  },
  "reader.attachments.count": {
    "message": {
      "one": "{count} attachment",
      "other": "{count} attachments"
    },
    "description": "Reading pane attachment section toggle in src/renderer/app.js (attachmentsHtml). count is the number of attached files; includes plural forms."
  },
  "reader.attachments.downloadFailed": {
    "message": "The rest of this email didn't download.",
    "description": "Quiet note under a large email's attachment cards when its text showed first and the whole email then failed to download, for example offline: attachment thumbnails and large pictures are missing. Retry (common.actions.retry) beside it downloads it again. src/renderer/app.js (downloadNoteHtml)"
  },
  "reader.attachments.open": {
    "message": "Open: {filename}",
    "description": "Tooltip on image and file attachment open buttons in src/renderer/app.js (attachmentsHtml). filename is the attachment's original filename."
  },
  "reader.attachments.saveAll": {
    "message": "Save all",
    "description": "reader > attachments. src/renderer/app.js (attachmentsHtml)"
  },
  "reader.attachments.savedCount": {
    "message": {
      "one": "{count} attachment saved",
      "other": "{count} attachments saved"
    },
    "description": "reader > attachments. src/renderer/app.js (bindReader)"
  },
  "reader.attachments.savedOne": {
    "message": "Attachment saved",
    "description": "reader > attachments. src/renderer/app.js (bindReader)"
  },
  "reader.content.label": {
    "message": "Email content",
    "description": "reader > content. src/renderer/app.js (renderReader)"
  },
  "reader.content.openLink": {
    "message": "Open link",
    "description": "Menu item: opens the link in the default browser. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.copyLink": {
    "message": "Copy link address",
    "description": "Menu item: copies the link's web address. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.linkCopied": {
    "message": "Link copied",
    "description": "Toast after Copy link address. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.openImage": {
    "message": "Open image",
    "description": "Menu item: opens the image in the computer's default image viewer. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.copyImage": {
    "message": "Copy image",
    "description": "Menu item: copies the image itself to the clipboard. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.imageCopied": {
    "message": "Image copied",
    "description": "Toast after Copy image. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.saveImage": {
    "message": "Save image as…",
    "description": "Menu item: asks where to save the image, then saves it. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.imageSaved": {
    "message": "Image saved",
    "description": "Toast after the image was saved. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.copy": {
    "message": "Copy",
    "description": "Menu item: copies the selected text. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.content.selectAll": {
    "message": "Select all",
    "description": "Menu item: selects all of the email's text. Context menu on an email's content (right-click in the reader or the quoted email in the composer). src/renderer/mailframe.js (frameMenu)"
  },
  "reader.details.hide": {
    "message": "Hide all details",
    "description": "Reading pane recipient summary tooltip when full headers are open."
  },
  "reader.details.show": {
    "message": "Show all details",
    "description": "Reading pane recipient summary tooltip when full headers are closed."
  },
  "reader.empty.browse": {
    "message": "Browse",
    "description": "reader > empty. Shared interface label."
  },
  "reader.empty.title": {
    "message": "No email selected",
    "description": "reader > empty. src/renderer/app.js (renderReader)"
  },
  "reader.headers.bcc": {
    "message": "Bcc",
    "description": "reader > headers. src/renderer/app.js (detailsHtml); src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "reader.headers.cc": {
    "message": "Cc",
    "description": "reader > headers. src/renderer/app.js (detailsHtml); src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "reader.headers.date": {
    "message": "Date",
    "description": "reader > headers. src/renderer/app.js (detailsHtml)"
  },
  "reader.headers.from": {
    "message": "From",
    "description": "reader > headers. src/renderer/app.js (detailsHtml); src/renderer/composer.js (template)"
  },
  "reader.headers.replyTo": {
    "message": "Reply to",
    "description": "reader > headers. src/renderer/app.js (detailsHtml)"
  },
  "reader.headers.subject": {
    "message": "Subject",
    "description": "reader > headers. src/renderer/composer.js (template)"
  },
  "reader.headers.to": {
    "message": "To",
    "description": "reader > headers. src/renderer/app.js (detailsHtml); src/renderer/composer.js (template); src/renderer/composer.js (mountComposer)"
  },
  "reader.navigation.back": {
    "message": "Back to message list",
    "description": "reader > navigation. src/renderer/app.js (readerBar)"
  },
  "reader.navigation.expand": {
    "message": "Expand reading pane",
    "description": "reader > navigation. src/renderer/app.js (readerBar)"
  },
  "reader.navigation.next": {
    "message": "Next (Down arrow)",
    "description": "reader > navigation. src/renderer/app.js (readerBar)"
  },
  "reader.navigation.previous": {
    "message": "Previous (Up arrow)",
    "description": "reader > navigation. src/renderer/app.js (readerBar)"
  },
  "reader.navigation.showList": {
    "message": "Show message list (Esc)",
    "description": "reader > navigation. src/renderer/app.js (readerBar)"
  },
  "reader.recipients.me": {
    "message": "me",
    "description": "reader > recipients. Reading pane: replaces a recipient address belonging to the current account."
  },
  "reader.recipients.others": {
    "message": {
      "one": " and {count} other",
      "other": " and {count} others"
    },
    "description": "reader > recipients. src/renderer/app.js (recipientsHtml)"
  },
  "reader.recipients.summary": {
    "message": "to {recipients}",
    "description": "reader > recipients. src/renderer/app.js (recipientsHtml)"
  },
  "reader.recipients.unknown": {
    "message": "to unknown recipients",
    "description": "Reading pane recipient summary when the email has no recipients."
  },
  "reader.related.count": {
    "message": {
      "one": "{count} related email",
      "other": "{count} related emails"
    },
    "description": "Reading pane: the toggle above the list of related emails under the open email's header: the rest of its conversation in the synced folders, and mail with the same subject and the same people. {count}: how many. src/renderer/app.js (relatedHtml)"
  },
  "reader.related.label": {
    "message": "Related emails",
    "description": "Reading pane: screen reader name of the section that lists related emails under the open email's header. src/renderer/app.js (relatedHtml)"
  },
  "reader.related.you": {
    "message": "You",
    "description": "Reading pane: the sender of a related email the user sent, in the list of related emails. src/renderer/app.js (relatedHtml)"
  },
  "reader.related.showAll": {
    "message": "Show all {count}",
    "description": "Reading pane: link under the first few related emails that shows the rest. {count}: how many related emails there are in all, always more than five. src/renderer/app.js (relatedHtml)"
  },
  "reader.unsubscribe.action": {
    "message": "Unsubscribe",
    "description": "reader > unsubscribe. src/renderer/app.js (renderReader); src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.done": {
    "message": "Unsubscribed from {sender}",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.linkHelp": {
    "message": "Rukoo Mail will use the sender's unsubscribe link.",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.mailHelp": {
    "message": "Rukoo Mail will prepare an unsubscribe email for you.",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.opened": {
    "message": "The unsubscribe page has opened in your browser",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.subject": {
    "message": "Unsubscribe",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.title": {
    "message": "Unsubscribe from {sender}?",
    "description": "reader > unsubscribe. src/renderer/app.js (unsubscribe)"
  },
  "reader.unsubscribe.tooltip": {
    "message": "Unsubscribe from these emails",
    "description": "reader > unsubscribe. src/renderer/app.js (renderReader)"
  },
  "settings.about.description": {
    "message": "Mail, calendar, meetings, team chat and agents in one desktop app for Windows, macOS and Linux. Your data is stored in:",
    "description": "settings > about. src/renderer/settings.js (openSettings)"
  },
  "settings.about.help": {
    "message": "Version and storage location",
    "description": "settings > about. src/renderer/settings.js (render)"
  },
  "settings.about.title": {
    "message": "About Rukoo",
    "description": "settings > about. src/renderer/settings.js (render)"
  },
  "settings.about.releaseNotes": {
    "message": "What's new",
    "description": "Settings > Updates & about: row that opens the release notes on rukoo.io in the browser. src/renderer/settings.js"
  },
  "settings.about.releaseNotesHelp": {
    "message": "Release notes for Rukoo {version} on rukoo.io",
    "description": "Settings > Updates & about: help under What's new; {version} is this copy's version. src/renderer/settings.js"
  },
  "settings.about.version": {
    "message": "Version {version}",
    "description": "settings > about. About dialog: application version."
  },
  "settings.account.color": {
    "message": "Account color",
    "description": "settings > account. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.account.defaultBadge": {
    "message": "Default",
    "description": "settings > accounts. Small badge after the default account's address in the accounts overview, and after the default address on the Sender addresses page. src/renderer/settings.js (defaultBadge)"
  },
  "settings.account.from": {
    "message": "Send as",
    "description": "settings > account. Row and dialog title for the address this account sends from when it has aliases; not the default account. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.account.googleReauth": {
    "message": "Sign in to Google again",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.googleReauthHelp": {
    "message": "Use this if Google has revoked access.",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.googleSwitch": {
    "message": "Switch to Google sign-in",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.googleSwitchHelp": {
    "message": "Sign in through your browser instead of using an app password.",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.identities": {
    "message": "Sender addresses",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.isDefault": {
    "message": "Default account",
    "description": "settings > account. First row on the default account's page, above settings.account.makeDefaultHelp; it states a fact and has no action. src/renderer/settings.js (render)"
  },
  "settings.account.lastSync": {
    "message": "Last synced on {date} at {time}",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.makeDefault": {
    "message": "Set as default account",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.makeDefaultHelp": {
    "message": "New emails will be sent from this account.",
    "description": "settings > account. Under settings.account.makeDefault on other accounts' pages, and under settings.account.isDefault on the default account's page. src/renderer/settings.js (render)"
  },
  "settings.account.name": {
    "message": "Display name",
    "description": "settings > account. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.account.noAliases": {
    "message": "Account address only",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.remove": {
    "message": "Remove account",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.removed": {
    "message": "Account removed",
    "description": "settings > account. src/renderer/settings.js (openSettings)"
  },
  "settings.account.removeHelp": {
    "message": "{email} and all locally stored emails for this account will be removed from this PC. Everything on the server will be kept.",
    "description": "settings > account. src/renderer/settings.js (openSettings)"
  },
  "settings.account.removeTitle": {
    "message": "Remove account?",
    "description": "settings > account. src/renderer/settings.js (openSettings)"
  },
  "settings.account.server": {
    "message": "Server settings",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.account.sync": {
    "message": "Sync now",
    "description": "settings > account. src/renderer/settings.js (render)"
  },
  "settings.accounts.add": {
    "message": "Add email account",
    "description": "Settings > Accounts: row under the email accounts that opens the mail setup; also in the account menu. src/renderer/settings.js; src/renderer/app.js"
  },
  "settings.accounts.makeDefault": {
    "message": "Set as default",
    "description": "settings > accounts. Small button beside each account that is not the default in the accounts overview; new emails then start from that account. src/renderer/settings.js (render)"
  },
  "settings.accounts.overview": {
    "message": "Accounts and settings",
    "description": "settings > accounts. src/renderer/app.js (accountMenu)"
  },
  "settings.addresses.removeHint": {
    "message": "Click to remove",
    "description": "settings > addresses. src/renderer/settings.js (render)"
  },
  "settings.agents.access": {
    "message": "Access",
    "description": "Settings, Agents page: row that sets what the agent may do without asking."
  },
  "settings.agents.accessAsk": {
    "message": "Ask before actions",
    "description": "Settings, Agents page: access choice where commands wait for approval."
  },
  "settings.agents.accessAskHint": {
    "message": "Commands and file changes wait for your approval in the chat",
    "description": "Settings, Agents page: explanation of the ask-first access choice."
  },
  "settings.agents.accessFull": {
    "message": "Full access",
    "description": "Settings, Agents page: access choice where the agent runs commands without asking."
  },
  "settings.agents.accessFullHint": {
    "message": "Runs commands without asking. Only for agents you trust completely.",
    "description": "Settings, Agents page: warning under the full access choice."
  },
  "settings.agents.permission": {
    "message": "Permission level",
    "description": "Settings, Agents page: row that sets which actions of agents wait for your approval, as the default for chats. Opens a choice of Ask, Auto and Full permission."
  },
  "settings.agents.permissionHelp": {
    "message": "What agents may do without asking you first. A chat can pick its own level with the shield beside Send. Commands and file changes of Claude Code and Codex follow their own Access, under Connected agents.",
    "description": "Settings, Agents page: explanation under the Permission level row. Access is the existing per-agent setting of Claude Code and Codex further down the page (settings.agents.access)."
  },
  "settings.agents.permissionAskHint": {
    "message": "Mail actions, calendar events and actions in other systems wait for your approval. Drafts go into the composer, where you check and send them yourself.",
    "description": "Settings, Agents page: explanation of the Ask choice in the Permission level dialog."
  },
  "settings.agents.permissionAutoHint": {
    "message": "Archiving, moving, marking and starring mail, and adding events without guests to your own calendars, happen without asking. Deleting, moving mail to Spam, unsubscribing, invitations and actions in other systems still wait for you.",
    "description": "Settings, Agents page: explanation of the Auto choice in the Permission level dialog."
  },
  "settings.agents.permissionFullHint": {
    "message": "Nothing waits for your approval. Agents can send messages and calendar invitations, delete mail and change other systems without asking. Only for agents you trust completely.",
    "description": "Settings, Agents page: warning under the Full permission choice in the Permission level dialog. It must say plainly that sending mail and invitations happens without asking."
  },
  "settings.agents.configDir": {
    "message": "Claude config folder (optional)",
    "description": "Settings, Agents page: field for the Claude Code configuration folder."
  },
  "settings.agents.configDirHint": {
    "message": "The default folder",
    "description": "Settings, Agents page: placeholder of the Claude config folder field."
  },
  "settings.agents.copied": {
    "message": "Copied. Paste it into ~/.hermes/config.yaml on {name}'s machine.",
    "description": "Settings, Agents page: toast after copying the Hermes setup."
  },
  "settings.agents.copySetup": {
    "message": "Copy Hermes setup",
    "description": "Settings, Agents page: row that copies the config block for Hermes."
  },
  "settings.agents.copySetupHelp": {
    "message": "The block for {name}'s config.yaml. It's the same for all your devices.",
    "description": "Settings, Agents page: description of the copy setup row."
  },
  "settings.agents.copyOpenClaw": {
    "message": "Copy OpenClaw setup",
    "description": "Settings, Agents page, OpenClaw card: row that copies the two steps that add Rukoo's MCP server to OpenClaw: a token line for the gateway's .env file and the openclaw mcp set command."
  },
  "settings.agents.copyOpenClawHelp": {
    "message": "Two steps for a gateway on this computer: a line with the token for OpenClaw's .env file, and the command that lets OpenClaw use Rukoo's tools. Don't share the token.",
    "description": "Settings, Agents page, OpenClaw card: description of the copy setup row for a gateway on this computer. Step 1 is a line (RUKOO_MCP_TOKEN=...) that goes in OpenClaw's .env file and holds Rukoo's MCP token for OpenClaw; step 2 is the openclaw mcp set command, which names that variable."
  },
  "settings.agents.copiedOpenClaw": {
    "message": "Copied two steps: a line for OpenClaw's .env file and a command to run on this computer. Restart the gateway afterwards.",
    "description": "Settings, Agents page: toast after copying the OpenClaw setup for a gateway on this computer. The clipboard holds a token line for OpenClaw's .env file and the openclaw mcp set command."
  },
  "settings.agents.gatewayUrl": {
    "message": "Gateway URL",
    "description": "Settings, Agents page, OpenClaw card: field for the address of the OpenClaw gateway."
  },
  "settings.agents.openclawAgent": {
    "message": "Agent ID (optional)",
    "description": "Settings, Agents page, OpenClaw card: field for the id of the OpenClaw agent a new chat goes to."
  },
  "settings.agents.openclawAgentHint": {
    "message": "Empty for the gateway's default agent",
    "description": "Settings, Agents page, OpenClaw card: placeholder of the agent id field."
  },
  "settings.agents.token": {
    "message": "Gateway token",
    "description": "Settings, Agents page, OpenClaw card: label of the gateway token (or password) field."
  },
  "settings.agents.tokenFirst": {
    "message": "Save the gateway token first.",
    "description": "Settings, Agents page: toast when the OpenClaw setup is copied before a gateway token is saved."
  },
  "settings.agents.tokenHide": {
    "message": "Hide token",
    "description": "Settings, Agents page: tooltip of the eye button while the OpenClaw gateway token is visible."
  },
  "settings.agents.tokenPlaceholder": {
    "message": "Paste the gateway token or password",
    "description": "Settings, Agents page: placeholder of the OpenClaw gateway token field."
  },
  "settings.agents.tokenSave": {
    "message": "Save token",
    "description": "Settings, Agents page: button that stores the OpenClaw gateway token."
  },
  "settings.agents.tokenSaved": {
    "message": "Token saved",
    "description": "Settings, Agents page: shown instead of the OpenClaw gateway token once it is stored."
  },
  "settings.agents.tokenShow": {
    "message": "Show token",
    "description": "Settings, Agents page: tooltip of the eye button on the OpenClaw gateway token field."
  },
  "settings.agents.tokenStored": {
    "message": "Token saved. Rukoo keeps it encrypted on this computer.",
    "description": "Settings, Agents page: toast after the OpenClaw gateway token was stored."
  },
  "settings.agents.copyOpenClawRemoteHelp": {
    "message": "Two steps for the gateway's computer: a line with the token for OpenClaw's .env file, and a command with Rukoo's Tailscale address. Don't share the token.",
    "description": "Settings, Agents page, OpenClaw card: description of the copy setup row while a gateway on another computer may use Rukoo. Step 1 is a line (RUKOO_MCP_TOKEN=...) for OpenClaw's .env file with Rukoo's MCP token for OpenClaw; step 2 is the openclaw mcp set command with Rukoo's Tailscale address."
  },
  "settings.agents.copiedOpenClawRemote": {
    "message": "Copied two steps with {url}: a line for OpenClaw's .env file and a command, both for the gateway's computer. Restart the gateway afterwards.",
    "description": "Settings, Agents page: toast after copying the OpenClaw setup for a gateway on another computer. The clipboard holds a token line for OpenClaw's .env file and the openclaw mcp set command. url is Rukoo's MCP address on Tailscale, such as http://100.64.0.5:47800/mcp."
  },
  "settings.agents.openclawNoListener": {
    "message": "Rukoo isn't listening on a Tailscale address. Check that Tailscale runs on this computer.",
    "description": "Settings, Agents page: toast when the OpenClaw setup for another computer is copied while Rukoo has no Tailscale listener."
  },
  "settings.agents.openclawRemote": {
    "message": "Let OpenClaw use Rukoo from another computer",
    "description": "Settings, Agents page, OpenClaw card: toggle that lets an OpenClaw gateway on another computer in the user's tailnet call Rukoo's tools over Tailscale."
  },
  "settings.agents.openclawRemoteHelp": {
    "message": "For a gateway elsewhere in your tailnet. Rukoo then also listens on its Tailscale address.",
    "description": "Settings, Agents page, OpenClaw card: description under the remote toggle while it is off."
  },
  "settings.agents.openclawRemoteNeedsToken": {
    "message": "OpenClaw signs in with a token Rukoo makes from the gateway token above. Enter it first.",
    "description": "Settings, Agents page, OpenClaw card: note under the remote toggle when it is on but no gateway token is saved."
  },
  "settings.phone.rowTitle": {
    "message": "Rukoo for Android",
    "description": "Settings > Agents & phone: row and page title for letting the Android app use this computer's agents; its value says off, on or how many phones are paired. src/renderer/settings.js"
  },
  "settings.phone.rowHelp": {
    "message": "Your phone runs Claude Code and Codex chats on this computer",
    "description": "Settings > Agents & phone: help under Rukoo for Android. src/renderer/settings.js"
  },
  "settings.phone.rowPaired": {
    "message": { "one": "{count} phone", "other": "{count} phones" },
    "description": "Settings > Agents & phone: value of Rukoo for Android while it is on; count is the number of paired phones. src/renderer/settings.js"
  },
  "settings.phone.intro": {
    "message": "Rukoo for Android reaches Hermes and OpenClaw by itself. For Claude Code and Codex it uses this computer, over Tailscale.",
    "description": "Settings > Agents & phone > Rukoo for Android: intro at the top of the page. src/renderer/settings.js"
  },
  "settings.phone.host": {
    "message": "Let my phone use this computer",
    "description": "Settings, Agents page, Phone group: toggle that lets paired phones run Claude Code and Codex chats on this computer over Tailscale."
  },
  "settings.phone.hostHelp": {
    "message": "Your phone runs Claude Code and Codex chats here over Tailscale. Rukoo then also listens on its Tailscale address.",
    "description": "Settings, Agents page, Phone group: description under the toggle while it is off."
  },
  "settings.phone.noListener": {
    "message": "Rukoo isn't listening on a Tailscale address. Check that Tailscale runs on this computer.",
    "description": "Settings, Agents page, Phone group: toast when the user starts pairing but Rukoo has no Tailscale listener to show."
  },
  "settings.phone.pair": {
    "message": "Pair a phone",
    "description": "Settings, Agents page, Phone group: row that starts pairing a phone; also the title of the dialog that asks what the phone may receive."
  },
  "settings.phone.pairHelp": {
    "message": "Shows a code to enter in Rukoo on your phone",
    "description": "Settings, Agents page, Phone group: description under the Pair a phone row."
  },
  "settings.phone.pairWithExport": {
    "message": "Pair and send my accounts and agent settings",
    "description": "Pairing dialog: choice that pairs the phone and lets it fetch the accounts and agent settings once."
  },
  "settings.phone.pairWithExportHint": {
    "message": "Includes passwords, Google sign-ins and agent keys",
    "description": "Pairing dialog and phone menu: note under the choice that sends the accounts, saying that secrets go along."
  },
  "settings.phone.pairOnly": {
    "message": "Pair only",
    "description": "Pairing dialog: choice that pairs the phone without sending accounts or settings."
  },
  "settings.phone.pairOnlyHint": {
    "message": "Accounts and keys stay on this computer",
    "description": "Pairing dialog: note under the Pair only choice."
  },
  "settings.phone.pairTitle": {
    "message": "Pair a phone",
    "description": "Title of the dialog that shows the pairing code and this computer's address."
  },
  "settings.phone.pairSteps": {
    "message": "Open Rukoo on your phone, choose to pair with a computer, and enter this address and code.",
    "description": "Pairing code dialog: what the user does on the phone."
  },
  "settings.phone.address": {
    "message": "Address",
    "description": "Pairing code dialog: label of this computer's address, such as http://100.64.0.5:47800."
  },
  "settings.phone.code": {
    "message": "Code",
    "description": "Pairing code dialog: label of the 8-character pairing code."
  },
  "settings.phone.pairExportNote": {
    "message": "Your phone can then fetch your accounts and agent settings once, in the next 10 minutes.",
    "description": "Pairing code dialog: note shown when the user chose to send the accounts and agent settings."
  },
  "settings.phone.pairExpires": {
    "message": { "one": "The code works for {count} more minute.", "other": "The code works for {count} more minutes." },
    "description": "Pairing code dialog: how long the code still works; count is whole minutes, rounded up."
  },
  "settings.phone.pairExpired": {
    "message": "The code has expired. Start again.",
    "description": "Pairing code dialog: shown in place of the code once it has expired."
  },
  "settings.phone.pairBurned": {
    "message": "The code was entered wrong too often. Start again.",
    "description": "Pairing code dialog: shown in place of the code after five wrong tries on the phone."
  },
  "settings.phone.paired": {
    "message": "Paired with {name}",
    "description": "Toast after a phone paired; name is the phone's name, such as Galaxy Z Fold7."
  },
  "settings.phone.lastSeen": {
    "message": "Last seen {date} {time}",
    "description": "Settings, Agents page, Phone group: when a paired phone last reached this computer; date and time are formatted."
  },
  "settings.phone.neverSeen": {
    "message": "Not connected yet",
    "description": "Settings, Agents page, Phone group: shown for a paired phone that has not reached this computer yet."
  },
  "settings.phone.exportPending": {
    "message": "Can fetch your accounts and settings now",
    "description": "Settings, Agents page, Phone group: shown under a paired phone while it may fetch the accounts and settings."
  },
  "settings.phone.exportAgain": {
    "message": "Send accounts and settings again",
    "description": "Phone menu: choice that lets the phone fetch the accounts and agent settings once more in the next 10 minutes."
  },
  "settings.phone.exportOpen": {
    "message": "Your phone can fetch them in the next 10 minutes",
    "description": "Toast after Send accounts and settings again."
  },
  "settings.phone.exported": {
    "message": "Sent your accounts and settings to {name}",
    "description": "Toast when a paired phone fetched the accounts and settings; name is the phone's name."
  },
  "settings.phone.remove": {
    "message": "Remove this phone",
    "description": "Phone menu: choice that unpairs the phone; also the title of the confirmation."
  },
  "settings.phone.removeConfirm": {
    "message": "{name} can no longer use this computer. Accounts it already has stay on the phone.",
    "description": "Confirmation before unpairing a phone; name is the phone's name."
  },
  "settings.phone.removeOk": {
    "message": "Remove",
    "description": "Button in the confirmation that unpairs a phone."
  },
  "settings.phone.removed": {
    "message": "Removed {name}",
    "description": "Toast after a phone was unpaired; name is the phone's name."
  },
  "settings.agents.default": {
    "message": "Default agent",
    "description": "Settings, Agents page: which agent a new chat goes to. While it can't take a message, a new chat starts on the first agent that is ready."
  },
  "settings.agents.defaultHelp": {
    "message": "New chats start with this agent",
    "description": "Settings > Agents & phone: help under Default agent. src/renderer/settings.js"
  },
  "settings.agents.defaultValue": {
    "message": "{name} · {status}",
    "description": "Settings, Agents page: value of the Default agent row, the agent and its status, e.g. \"Hermes · Not set up\", so you see why a new chat starts on another agent. status is one of the agent.status texts (defaultAgentText in settings.js)."
  },
  "settings.agents.enabled": {
    "message": "Use {name}",
    "description": "Settings, Agents page: toggle that turns an agent on or off; name is the agent."
  },
  "settings.agents.exe": {
    "message": "Program path",
    "description": "Settings, Agents page: field for the Claude Code or Codex program."
  },
  "settings.agents.exeHint": {
    "message": "Found automatically ({exe})",
    "description": "Settings, Agents page: placeholder of the program path field."
  },
  "settings.agents.help": {
    "message": "Agents keep their own tools and memory. Rukoo adds this chat and gives them tools for your mail, calendar and meetings. The model you set for an agent is where a new chat starts; under the chat input each chat can pick its own model and effort.",
    "description": "Settings > Agents & phone > Connected agents: intro at the top of the page. src/renderer/settings.js"
  },
  "settings.agents.key": {
    "message": "API key",
    "description": "Settings, Agents page: label of the Hermes API key field."
  },
  "settings.agents.keyHide": {
    "message": "Hide key",
    "description": "Settings, Agents page: tooltip of the eye button while the key is visible."
  },
  "settings.agents.keyPlaceholder": {
    "message": "Paste the API server key",
    "description": "Settings, Agents page: placeholder of the API key field."
  },
  "settings.agents.keyReplace": {
    "message": "Replace",
    "description": "Settings, Agents page: link to enter a new API key."
  },
  "settings.agents.keySave": {
    "message": "Save key",
    "description": "Settings, Agents page: button that stores the API key."
  },
  "settings.agents.keySaved": {
    "message": "Key saved",
    "description": "Settings, Agents page: shown instead of the key once it is stored."
  },
  "settings.agents.keyShow": {
    "message": "Show key",
    "description": "Settings, Agents page: tooltip of the eye button on the key field."
  },
  "settings.agents.keyStored": {
    "message": "Key saved. Rukoo keeps it encrypted on this computer.",
    "description": "Settings, Agents page: toast after the API key was stored."
  },
  "settings.agents.model": {
    "message": "Default model (optional)",
    "description": "Settings, Agents page: field on each agent card for the model a chat uses until it picks its own in the chat panel (agentsHtml in settings.js)."
  },
  "settings.agents.modelHint": {
    "message": "Empty for the default, for example {example}",
    "description": "Settings, Agents page: placeholder of the Claude and OpenClaw model fields; example is a model name."
  },
  "settings.agents.name": {
    "message": "Name",
    "description": "Settings, Agents page: field for the name of the Hermes agent."
  },
  "settings.agents.noAddress": {
    "message": "No Tailscale address found on this computer",
    "description": "Settings, Agents page: shown under the remote toggle when Tailscale is not running."
  },
  "settings.agents.notListening": {
    "message": "Rukoo isn't listening on {address}",
    "description": "Settings, Agents page: shown under the remote toggles of OpenClaw, custom agents and the Phone group when this computer has a Tailscale address but Rukoo's listener there is not open; a note under it says why. address is the Tailscale address or host name. src/renderer/settings.js (listenerLine)"
  },
  "settings.agents.note.mcpFailed": {
    "message": "Rukoo's MCP server didn't start: {error}",
    "description": "Settings, Agents page: note under the remote rows (Hermes, OpenClaw, custom agents, Phone) when Rukoo's MCP server could not start. error is the system's message, in English. src/main/agents/hub.js (noteText); src/renderer/settings.js (remoteNote)"
  },
  "settings.agents.note.localPortInUse": {
    "message": "Port {want} is in use; Rukoo uses {used} for local agents.",
    "description": "Settings, Agents page: note under the remote rows when the MCP port the user chose was taken on this computer. want is the chosen port number, used the port Rukoo got instead. src/main/agents/hub.js (startMcp)"
  },
  "settings.agents.note.listenFailed": {
    "message": "Could not listen on {host}:{port}: {error}",
    "description": "Settings, Agents page: note under the remote rows when Rukoo could not open its Tailscale listener. host is the address, port the port number, error the system's error code, such as EADDRNOTAVAIL. src/main/agents/hub.js (openRemote)"
  },
  "settings.agents.note.listenFailedHost": {
    "message": "Could not listen on {host}: {error}",
    "description": "Settings, Agents page: note under the remote rows when the chosen port was taken on the Tailscale address and no other port worked either. host is the address, error the system's error code. src/main/agents/hub.js (openRemote)"
  },
  "settings.agents.note.remotePortInUse": {
    "message": "Port {want} is in use on {host}; Rukoo uses {used}.",
    "description": "Settings, Agents page: note under the remote rows when the chosen port was taken on the Tailscale address. want is the chosen port number, host the address, used the port Rukoo listens on instead. src/main/agents/hub.js (openRemote)"
  },
  "settings.agents.optional": {
    "message": "Empty for the default",
    "description": "Settings, Agents page: placeholder of an optional field, such as the Hermes and Codex default model."
  },
  "settings.agents.remote": {
    "message": "Let {name} use Rukoo",
    "description": "Settings, Agents page: toggle that lets the remote Hermes agent call Rukoo over Tailscale."
  },
  "settings.agents.remoteNeedsKey": {
    "message": "{name} signs in with the API key above. Enter it first.",
    "description": "Settings, Agents page: note under the remote access toggle when it is on but no Hermes API key is saved; name is the agent."
  },
  "settings.agents.saved": {
    "message": "Saved",
    "description": "Settings, Agents page: short toast after a field was saved."
  },
  "settings.agents.test": {
    "message": "Test",
    "description": "Settings, Agents page: button that checks whether Claude Code or Codex can be started."
  },
  "settings.agents.testConnection": {
    "message": "Test connection",
    "description": "Settings, Agents page: button that checks the connection to Hermes or the OpenClaw gateway."
  },
  "settings.agents.testing": {
    "message": "Testing...",
    "description": "Settings, Agents page: status line while a test runs."
  },
  "settings.agents.connected": {
    "message": "Connected agents",
    "description": "Settings > Agents & phone: row and page title for every agent's own settings (Hermes, Claude Code, Codex, OpenClaw and custom agents). src/renderer/settings.js"
  },
  "settings.agents.connectedOff": {
    "message": "All agents are turned off",
    "description": "Settings > Agents & phone: under Connected agents when every agent is turned off; otherwise the row lists the agents that are on. src/renderer/settings.js"
  },
  "settings.agents.connectedReady": {
    "message": { "one": "{count} ready", "other": "{count} ready" },
    "description": "Settings > Agents & phone: value of the Connected agents row; count is the number of agents that can take a message now. src/renderer/settings.js"
  },
  "settings.agents.unavailable": {
    "message": "Agents aren't available in this version.",
    "description": "Settings: shown when this build has no agent support."
  },
  "settings.agents.url": {
    "message": "Server URL",
    "description": "Settings, Agents page: field for the Hermes API server address."
  },
  "settings.agents.shortcuts": {
    "message": "Quick actions",
    "description": "Settings > Agents & phone: row that opens the quick actions a new chat offers. src/renderer/settings.js"
  },
  "settings.agents.shortcutsHelp": {
    "message": "What a new chat offers, with every agent",
    "description": "Settings > Agents: description under the Shortcuts row."
  },
  "settings.shortcuts.title": {
    "message": "Quick actions",
    "description": "Settings > Agents > Shortcuts: page title."
  },
  "settings.shortcuts.help": {
    "message": "A new chat shows these quick actions under the agent's card, with every agent. Each one is a / command in the chat input too. A quick action you turn off leaves new chats, but its command keeps working.",
    "description": "Settings > Agents > Shortcuts: intro text above the list."
  },
  "settings.shortcuts.add": {
    "message": "Add a quick action",
    "description": "Settings > Agents > Shortcuts: row under the list that opens the editor for a new shortcut of your own."
  },
  "settings.shortcuts.added": {
    "message": "Added {name}",
    "description": "Settings > Agents > Shortcuts: toast after you added a shortcut. name: its label."
  },
  "settings.shortcuts.reset": {
    "message": "Restore Rukoo's quick actions",
    "description": "Settings > Agents > Shortcuts: row that puts back Rukoo's own shortcuts, as they came."
  },
  "settings.shortcuts.resetHelp": {
    "message": "Removes your own quick actions and your changes to Rukoo's",
    "description": "Settings > Agents > Shortcuts: description under the restore row."
  },
  "settings.shortcuts.resetTitle": {
    "message": "Restore Rukoo's quick actions?",
    "description": "Settings > Agents > Shortcuts: title of the dialog that confirms the restore."
  },
  "settings.shortcuts.resetConfirm": {
    "message": "Your own quick actions go, and Rukoo's get their own names, instructions and order back.",
    "description": "Settings > Agents > Shortcuts: text of the dialog that confirms the restore."
  },
  "settings.shortcuts.resetOk": {
    "message": "Restore",
    "description": "Settings > Agents > Shortcuts: confirm button of the restore dialog."
  },
  "settings.shortcuts.resetDone": {
    "message": "Rukoo's quick actions are back",
    "description": "Settings > Agents > Shortcuts: toast after the restore."
  },
  "settings.shortcuts.moveUp": {
    "message": "Move {name} up",
    "description": "Settings > Agents > Shortcuts: tooltip and accessible name of the up arrow in a shortcut's row. name: the shortcut's label."
  },
  "settings.shortcuts.moveDown": {
    "message": "Move {name} down",
    "description": "Settings > Agents > Shortcuts: tooltip and accessible name of the down arrow in a shortcut's row. name: the shortcut's label."
  },
  "settings.shortcuts.show": {
    "message": "Show {name} in new chats",
    "description": "Settings > Agents > Shortcuts: tooltip and accessible name of the switch in a shortcut's row. name: the shortcut's label."
  },
  "settings.shortcuts.whenEmail": {
    "message": "With an open email",
    "description": "Settings > Agents > Shortcuts: in a shortcut's row, after its /command: it shows in a new chat about an email."
  },
  "settings.shortcuts.whenNoEmail": {
    "message": "Without an open email",
    "description": "Settings > Agents > Shortcuts: in a shortcut's row, after its /command: it shows in a new chat when no email is open (the inbox overview)."
  },
  "settings.shortcuts.whenNewsletter": {
    "message": "With a newsletter open",
    "description": "Settings > Agents > Shortcuts: in a shortcut's row, after its /command: it shows for email you can unsubscribe from."
  },
  "settings.shortcuts.whenAlways": {
    "message": "Always",
    "description": "Settings > Agents > Shortcuts: in a shortcut's row, after its /command: it shows in every new chat, with or without an email."
  },
  "settings.shortcuts.edited": {
    "message": "Edited",
    "description": "Settings > Agents > Shortcuts: in a row of one of Rukoo's shortcuts whose label or instructions you changed."
  },
  "settings.shortcuts.editTitle": {
    "message": "Edit quick action",
    "description": "Settings > Agents > Shortcuts: title of the editor dialog, and tooltip of a shortcut's row."
  },
  "settings.shortcuts.newTitle": {
    "message": "New quick action",
    "description": "Settings > Agents > Shortcuts: title of the editor dialog for a shortcut of your own."
  },
  "settings.shortcuts.label": {
    "message": "Name",
    "description": "Settings > Agents > Shortcuts editor: label of the field for the text on the chip, such as Draft a reply."
  },
  "settings.shortcuts.command": {
    "message": "Command",
    "description": "Settings > Agents > Shortcuts editor: label of the field for the / command, such as /reply."
  },
  "settings.shortcuts.commandPlaceholder": {
    "message": "follow-up",
    "description": "Settings > Agents > Shortcuts editor: example in the empty command field, after the /. Lowercase letters, digits and hyphens only."
  },
  "settings.shortcuts.commandHelp": {
    "message": "Lowercase letters, digits and hyphens. Type it after a / in the chat input.",
    "description": "Settings > Agents > Shortcuts editor: help under the command field of your own shortcut."
  },
  "settings.shortcuts.commandFixed": {
    "message": "Rukoo's quick actions keep their command.",
    "description": "Settings > Agents > Shortcuts editor: help under the disabled command field of one of Rukoo's shortcuts."
  },
  "settings.shortcuts.when": {
    "message": "Show it",
    "description": "Settings > Agents > Shortcuts editor: label above the two choices of when your shortcut shows in a new chat."
  },
  "settings.shortcuts.whenEmailOption": {
    "message": "When an email is open",
    "description": "Settings > Agents > Shortcuts editor: choice under Show it."
  },
  "settings.shortcuts.whenAlwaysOption": {
    "message": "Always, also without an email",
    "description": "Settings > Agents > Shortcuts editor: choice under Show it."
  },
  "settings.shortcuts.icon": {
    "message": "Icon",
    "description": "Settings > Agents > Shortcuts editor: label above the icons you can pick for your shortcut's chip."
  },
  "settings.shortcuts.prompt": {
    "message": "Instructions for the agent",
    "description": "Settings > Agents > Shortcuts editor: label of the text the agent gets when you pick the shortcut."
  },
  "settings.shortcuts.promptHelp": {
    "message": "The agent gets this when you pick the quick action, with the open email if there is one.",
    "description": "Settings > Agents > Shortcuts editor: help under the instructions of your own shortcut."
  },
  "settings.shortcuts.promptHelpBuiltin": {
    "message": "The agent gets this when you pick the quick action. Rukoo writes its own instructions in English, for the model.",
    "description": "Settings > Agents > Shortcuts editor: help under the instructions of one of Rukoo's shortcuts."
  },
  "settings.shortcuts.restore": {
    "message": "Restore default",
    "description": "Settings > Agents > Shortcuts editor: button that gives one of Rukoo's shortcuts its own name and instructions back."
  },
  "settings.shortcuts.needLabel": {
    "message": "Give the quick action a name.",
    "description": "Settings > Agents > Shortcuts editor: error when the name field is empty."
  },
  "settings.shortcuts.needPrompt": {
    "message": "Write what the agent should do.",
    "description": "Settings > Agents > Shortcuts editor: error when the instructions are empty."
  },
  "settings.shortcuts.badCommand": {
    "message": "Use lowercase letters, digits and single hyphens, up to 40.",
    "description": "Settings > Agents > Shortcuts editor: error for a command with other characters."
  },
  "settings.shortcuts.takenCommand": {
    "message": "/{name} is already a command.",
    "description": "Settings > Agents > Shortcuts editor: error when another shortcut, or Rukoo itself, has this command. name: the command without its slash."
  },
  "settings.shortcuts.tooMany": {
    "message": "Rukoo keeps up to {count} quick actions.",
    "description": "Settings > Agents > Shortcuts: toast when you try to add one more than the limit. count: the limit."
  },
  "settings.aliases.add": {
    "message": "Add alias",
    "description": "settings > aliases. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.aliases.count": {
    "message": {
      "one": "{count} alias",
      "other": "{count} aliases"
    },
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.fetch": {
    "message": "Fetch from Gmail",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.fetched": {
    "message": {
      "one": "{count} alias fetched from Gmail",
      "other": "{count} aliases fetched from Gmail"
    },
    "description": "settings > aliases. src/renderer/settings.js (openSettings)"
  },
  "settings.aliases.fetchHelp": {
    "message": "Import verified addresses from Gmail's \"Send mail as\" settings.",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.help": {
    "message": "Your server must allow sending from this address. In Gmail, see Settings > Accounts > Send mail as.",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.makeDefault": {
    "message": "Set as default",
    "description": "settings > aliases. src/renderer/settings.js (openSettings)"
  },
  "settings.aliases.manageHint": {
    "message": "Click to set as default or remove",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.primary": {
    "message": "Account address",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.sendAs": {
    "message": "Send as",
    "description": "settings > aliases. src/renderer/settings.js (render)"
  },
  "settings.aliases.signatureOne": {
    "message": "Under mail from the account address",
    "description": "Settings > account > Sender addresses: title of the row under the Signature heading, below the address list, for an account without aliases; the row shows the signature its mail gets. src/renderer/settings.js (render)"
  },
  "settings.aliases.signatureAll": {
    "message": "Under mail from all {count} addresses",
    "description": "Settings > account > Sender addresses: title of the row under the Signature heading, below the address list; the row shows the signature. Every address of an account sends the account's signature; count is the number of addresses listed above it, the account address included, and is at least 2. src/renderer/settings.js (render)"
  },
  "settings.badge.new": {
    "message": "New emails",
    "description": "settings > badge. src/renderer/settings.js"
  },
  "settings.badge.unread": {
    "message": "Unread emails",
    "description": "settings > badge. src/renderer/settings.js"
  },
  "settings.colors.blue": {
    "message": "Blue",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.lightBlue": {
    "message": "Light blue",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.orange": {
    "message": "Orange",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.purple": {
    "message": "Purple",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.red": {
    "message": "Red",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.turquoise": {
    "message": "Turquoise",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.colors.yellow": {
    "message": "Yellow",
    "description": "settings > colors. src/renderer/settings.js"
  },
  "settings.density.compact": {
    "message": "Compact",
    "description": "settings > density. src/renderer/settings.js"
  },
  "settings.density.compactHint": {
    "message": "One line per email",
    "description": "settings > density. src/renderer/settings.js"
  },
  "settings.density.standard": {
    "message": "Standard",
    "description": "settings > density. src/renderer/settings.js"
  },
  "settings.density.standardHint": {
    "message": "Sender, subject, and preview",
    "description": "settings > density. src/renderer/settings.js"
  },
  "settings.folders.show": {
    "message": "Show in sidebar",
    "description": "settings > folders. src/renderer/settings.js (render)"
  },
  "settings.general.badge": {
    "message": "App badge count",
    "description": "settings > general. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.general.closeToTray": {
    "message": "Close to the tray",
    "description": "settings > general. Settings > General: title of the switch that keeps Rukoo running in the Windows notification area when the main window closes. On by default. src/renderer/settings.js (render)"
  },
  "settings.general.closeToTrayHelp": {
    "message": "Rukoo keeps running in the tray when you close the window, so new mail still comes in and notifies you. To quit, right-click the tray icon and choose Quit.",
    "description": "settings > general. Settings > General: explanation below Close to the tray; Quit is the label of native.tray.quit. src/renderer/settings.js (render)"
  },
  "settings.general.darkEmails": {
    "message": "Dark mode for emails",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.darkEmailsHelp": {
    "message": "Adjust HTML email colors in dark mode.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.density": {
    "message": "List density",
    "description": "Settings > Mail: row and choice title for how much of each email the list shows (Standard or Compact). src/renderer/settings.js"
  },
  "settings.general.stackSenders": {
    "message": "Group read mail by sender",
    "description": "Settings > General: switch that folds a run of emails from one sender into one row of the message list, with a +N count. Off by default. src/renderer/settings.js (render)"
  },
  "settings.general.stackSendersHelp": {
    "message": "Three or more read emails in a row from one sender, on the same day, share one line in the list.",
    "description": "Settings > General: explanation under the switch that groups mail from one sender. src/renderer/settings.js (render)"
  },
  "settings.general.undoSend": {
    "message": "Undo send",
    "description": "Settings > General: row title for how long an email waits after Send, so the notice that follows can take it back. Opens a choice of Off or 5 to 30 seconds (settings.undoSend.*). src/renderer/settings.js (render)"
  },
  "settings.general.undoSendHelp": {
    "message": "After you press Send, the email waits this long, so you can still take it back.",
    "description": "Settings > General: explanation under the Undo send row. src/renderer/settings.js (render)"
  },
  "settings.general.fit": {
    "message": "Fit wide emails to the window",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.fitHelp": {
    "message": "Shrink wide emails down to 80% before they scroll sideways.",
    "description": "settings > general, help under the \"Fit content to window\" toggle. 80% is MIN_ZOOM in src/renderer/mailframe.js (fillFrame). src/renderer/settings.js (render)"
  },
  "settings.general.folders": {
    "message": "Folders",
    "description": "Settings > Mail: row and page title for showing or hiding folders in the sidebar. src/renderer/settings.js"
  },
  "settings.general.foldersHelp": {
    "message": "Show or hide folders in the sidebar.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.tabs": {
    "message": "What Rukoo shows",
    "description": "Settings > General: row and page title for turning the Mail, Calendar, Meet and Chat tabs on or off; the row's value lists the tabs that show. src/renderer/settings.js"
  },
  "settings.general.tabsHelp": {
    "message": "Choose which tabs show in the title bar",
    "description": "Settings > General > What Rukoo shows: help under the row. src/renderer/settings.js"
  },
  "settings.modes.show": {
    "message": "Show in Rukoo",
    "description": "Settings > General > Tabs: heading above the switches for Mail, Calendar, Meet and Chat. src/renderer/settings.js (render)"
  },
  "settings.modes.help": {
    "message": "A tab you turn off leaves the title bar, and its shortcut, notifications, sounds and badges go with it. Your accounts, data and sync stay as they are, and agents keep their tools, so turning it back on picks up where you left off. At least one tab stays on.",
    "description": "Settings > General > Tabs: text under the switches. Says what turning a mode off does and what it leaves alone (hiding is not disconnecting). src/renderer/settings.js (render)"
  },
  "settings.modes.lastOn": {
    "message": "The only tab that shows, so it stays on.",
    "description": "Settings > General > Tabs: help under the one switch that can't be turned off, because every other tab is off or unavailable. src/renderer/settings.js (render)"
  },
  "settings.modes.chatAway": {
    "message": "Shows when team chat is available.",
    "description": "Settings > General > Tabs: help under the Chat switch while the server of the user's Rukoo account has no team chat, or the user is signed out; the switch then only says whether Chat shows once it is there. src/renderer/settings.js (render)"
  },
  "settings.modes.turnOn": {
    "message": "Turn on",
    "description": "Button in the notice that a mode is turned off (settings.modes.off*): turns that mode back on in Settings > General > Tabs. Short. src/renderer/app.js (modeOffNotice)"
  },
  "settings.modes.offMail": {
    "message": "Mail is turned off, so Rukoo didn't start a new email.",
    "description": "Notice in the main window when an email link (mailto:) was opened with Rukoo while Mail is turned off in Settings > General > Tabs. Followed by a Turn on button, which turns Mail on and then starts the email. src/renderer/app.js (modeOffNotice), src/main/main.js (openMailto)"
  },
  "settings.modes.offMailOpen": {
    "message": "Mail is turned off, so Rukoo can't open this email.",
    "description": "Notice in the main window when the user opens an email or a draft from the chat panel or from the inbox sorting panel while Mail is turned off in Settings > General > Tabs. Followed by a Turn on button, which turns Mail on and then opens it. src/renderer/app.js (modeOffNotice)"
  },
  "settings.modes.goneMail": {
    "message": "That email is no longer in Rukoo, so there is nothing to open.",
    "description": "Notice in the main window after Turn on (settings.modes.turnOn) in the notice settings.modes.offMailOpen: Mail is on again, but the email or draft the user asked for while Mail was off was deleted or moved meanwhile, so nothing opens. src/renderer/app.js (offerMail), src/renderer/agent/panel.js (showDraftLater)"
  },
  "settings.modes.chatNeeded": {
    "message": "Without a mail account, Chat is the tab you can use, so it stays on.",
    "description": "Settings > General > Tabs: help under the Chat switch, which can't be turned off, for someone who uses Rukoo with a Rukoo account and no mail account. Mail, Calendar and Meet need a mail account. src/renderer/settings.js (render)"
  },
  "settings.modes.offCalendar": {
    "message": "Calendar is turned off, so Rukoo can't show this.",
    "description": "Notice in the main window when the user opens a calendar file or an event while Calendar is turned off in Settings > General > Tabs. Followed by a Turn on button, which turns Calendar on and then opens the file or the event. src/renderer/app.js (modeOffNotice)"
  },
  "settings.modes.offMeeting": {
    "message": "Meet is turned off, so Rukoo can't show this meeting.",
    "description": "Notice in the main window when the user opens a meeting, such as from a chat about it, while Meet is turned off in Settings > General > Tabs. Followed by a Turn on button, which turns Meet on and then opens that meeting. src/renderer/app.js (modeOffNotice)"
  },
  "settings.modes.offChat": {
    "message": "Chat is turned off, so Rukoo can't open your invitation.",
    "description": "Notice in the main window when a team chat invitation waits to be joined while Chat is turned off in Settings > General > Tabs. Followed by a Turn on button, after which the Join dialog opens. src/renderer/app.js (modeOffNotice)"
  },
  "setup.chatOnly.action": {
    "message": "Use Chat only, without email",
    "description": "Setup page, opened from the Mail, Calendar or Meet tab by someone who uses team chat without a mail account: link that turns Mail, Calendar and Meet off in Settings > General > Tabs and closes the page. src/renderer/setup.js (showGrid)"
  },
  "setup.chatOnly.done": {
    "message": "Mail, Calendar and Meet are off. Settings > General > What Rukoo shows turns them back on.",
    "description": "Notice after the user chose setup.chatOnly.action on the setup page. Names the place in Settings where the tabs come back. src/renderer/setup.js"
  },
  "settings.general.language": {
    "message": "Language",
    "description": "settings > general. Settings > General: opens the interface language picker."
  },
  "settings.general.languageHelp": {
    "message": "Choose the language used throughout the app.",
    "description": "settings > general. Settings > General: explanation below Language."
  },
  "settings.general.logos": {
    "message": "Sender logos",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.logosHelp": {
    "message": "Show logos of companies that email you. Rukoo fetches each logo once from their website.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.mailtoLinuxHelp": {
    "message": "Open email links from your browser and other apps in Rukoo. Uses your desktop’s default email app setting.",
    "description": "Linux email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "settings.general.mailtoLinuxUnavailable": {
    "message": "Install the .deb package to use Rukoo Mail for email links.",
    "description": "Linux email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "settings.general.mailtoLinuxFailed": {
    "message": "Could not set the default email app. Install xdg-utils or choose Rukoo Mail in your desktop’s default applications settings.",
    "description": "Linux email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "settings.general.mailto": {
    "message": "Default email app",
    "description": "Settings > Mail: row for making Rukoo the app that opens email (mailto:) links from browsers and other apps. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.mailtoAppDescription": {
    "message": "Email, calendar and agent chat for Windows",
    "description": "Description Windows may show for Rukoo Mail among the apps that open mailto: links. src/main/main.js (mailClient)"
  },
  "settings.general.mailtoHandler": {
    "message": "Opened by {app}",
    "description": "settings > general, under Email links: the app that opens mailto: links now. {app} is its name from Windows, such as Firefox or Outlook. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.mailtoHelp": {
    "message": "Open email links from your browser and other apps in Rukoo. Windows asks you to pick Rukoo Mail under Default apps.",
    "description": "settings > general, help under Email links. \"Default apps\" is the Windows Settings page. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.mailtoNone": {
    "message": "No app opens them yet",
    "description": "settings > general, under Email links: Windows has no app for mailto: links. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.mailtoRukoo": {
    "message": "Rukoo Mail opens them",
    "description": "settings > general, under Email links: Rukoo Mail is the app for mailto: links. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.mailtoUnavailable": {
    "message": "Only in the installed or portable app",
    "description": "settings > general, under Email links, in a run from source or a test profile, which Windows can't offer for links. Also the error if the button is used there. src/renderer/settings.js (mailtoRow), src/main/main.js (useForMailto)"
  },
  "settings.general.mailtoUse": {
    "message": "Use Rukoo Mail",
    "description": "settings > general, button under Email links: offers Rukoo Mail to Windows for mailto: links and opens the Windows page to pick it. src/renderer/settings.js (mailtoRow)"
  },
  "settings.general.minimizeToTray": {
    "message": "Minimize to the tray",
    "description": "settings > general. Settings > General: title of the switch that hides the minimized main window in the Windows notification area instead of the taskbar. Off by default. src/renderer/settings.js (render)"
  },
  "settings.general.minimizeToTrayHelp": {
    "message": "Minimizing puts the window in the tray instead of on the taskbar.",
    "description": "settings > general. Settings > General: explanation below Minimize to the tray. src/renderer/settings.js (render)"
  },
  "settings.general.openAtLogin": {
    "message": "Open when you sign in",
    "description": "settings > general. Settings > General on Windows and Linux: title of the switch that makes Rukoo start, hidden in the tray, when the person signs in to the computer. Off by default; it shows what the system has now. After Minimize to the tray. On Linux the row has no switch and says the desktop's own settings do this (openAtLoginLinux). src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginHelp": {
    "message": "Rukoo starts hidden in the tray when you sign in to the computer, so new mail and team chat notify you without opening Rukoo first.",
    "description": "settings > general. Settings > General on Windows: explanation below Open when you sign in, saying what it is for. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginUnavailable": {
    "message": "Only the installed app can open when you sign in.",
    "description": "settings > general. Settings > General on Windows, below Open when you sign in, in the portable Windows app, an unpacked build or a run from source, which can't register themselves; the switch isn't there then. Also the error if the switch is used there. src/renderer/settings.js (loginRow), src/main/main.js (setOpenAtLogin)"
  },
  "settings.general.openAtLoginLinux": {
    "message": "Your desktop's own startup settings can start Rukoo when you sign in.",
    "description": "settings > general. Settings > General on Linux, below Open when you sign in, in place of the switch: Rukoo doesn't add itself to the startup programs there, and the desktop's own settings, such as GNOME Tweaks or KDE's Autostart, can. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginMac": {
    "message": "Open at login",
    "description": "settings > general. Settings > General on macOS: title of the switch that makes Rukoo a login item, so it starts in the background when the person logs in. Off by default. Matches the wording of macOS's Login Items. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginMacHelp": {
    "message": "Rukoo starts in the background when you log in, so new mail and team chat notify you without opening Rukoo first.",
    "description": "settings > general. Settings > General on macOS: explanation below Open at login, saying what it is for. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginMacUnavailable": {
    "message": "Move Rukoo Mail to Applications and open it there first.",
    "description": "settings > general. Settings > General on macOS, below Open at login, for a copy that runs from the disk image, Downloads or source, which may not register itself. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginMacApproval": {
    "message": "Allow Rukoo Mail under System Settings › General › Login Items to finish, or turn this off to cancel.",
    "description": "settings > general. Settings > General on macOS, below Open at login in place of its explanation, while macOS waits for the person to allow the login item: a new one, or one they turned off under Login Items. The switch shows on then, and turning it off removes the login item. Name the System Settings panes as macOS does in this language. src/renderer/settings.js (loginRow)"
  },
  "settings.general.openAtLoginFailed": {
    "message": "Rukoo couldn't change this. Try again, or check the startup apps in your system's settings.",
    "description": "settings > general. Toast after the Open when you sign in switch was used and the system kept its login item as it was. src/renderer/settings.js, src/main/main.js (setOpenAtLogin)"
  },
  "settings.general.notifications": {
    "message": "Email notifications",
    "description": "Settings > Notifications: switch for notifications about new email, beside Team chat notifications. src/renderer/settings.js"
  },
  "settings.general.notificationsHelp": {
    "message": "Show a notification for new emails: on the desktop, or inside Rukoo while its window is in front.",
    "description": "settings > general. Settings > General: explanation below Notifications. While Rukoo's window is in front, a message at the bottom of the window takes the place of the desktop notification. src/renderer/settings.js (render)"
  },
  "settings.general.newMailSound": {
    "message": "Sound for new mail",
    "description": "settings > general. Settings > General: title of the switch that plays a short sound when new email arrives. Off by default. src/renderer/settings.js (render)"
  },
  "settings.general.newMailSoundHelp": {
    "message": "Play a short coo when new emails arrive. It stays quiet while Rukoo Voice records a meeting.",
    "description": "settings > general. Settings > General: explanation below Sound for new mail. The coo is the pigeon sound from the Rukoo website; Rukoo Voice is the meeting recorder. src/renderer/settings.js (render)"
  },
  "settings.general.chatNotifications": {
    "message": "Team chat notifications",
    "description": "settings > general. Settings > General: title of the switch for team chat notifications, after Sound for new mail. Shown while team chat is available; on by default. src/renderer/settings.js (render)"
  },
  "settings.general.chatNotificationsHelp": {
    "message": "Direct messages and mentions in your workspaces.",
    "description": "settings > general. Settings > General: explanation below Team chat notifications. src/renderer/settings.js (render)"
  },
  "settings.web.groupAccount": {
    "message": "Account",
    "description": "Settings in the browser: group title above the Rukoo account row. src/renderer/web-shell.js (settings)"
  },
  "settings.web.notificationsUnsupported": {
    "message": "This browser doesn't show notifications. The tab's title counts new messages instead.",
    "description": "Settings in the browser: description under Team chat notifications when the browser has no notifications. src/renderer/web-shell.js (settings)"
  },
  "settings.web.notificationsBlocked": {
    "message": "Your browser blocks notifications from this page, so the tab's title counts new messages instead. Allow notifications in the browser's site settings to get them.",
    "description": "Settings in the browser: description under Team chat notifications when the browser blocks notifications for the page. src/renderer/web-shell.js (settings)"
  },
  "settings.web.notificationsAllow": {
    "message": "Allow browser notifications",
    "description": "Settings in the browser: row under Team chat notifications, shown while notifications are on and the browser hasn't been asked yet; it asks the browser. src/renderer/web-shell.js (settings)"
  },
  "settings.web.notificationsAllowHelp": {
    "message": "So direct messages and mentions reach you while this tab is in the background.",
    "description": "Settings in the browser: description under settings.web.notificationsAllow. src/renderer/web-shell.js (settings)"
  },
  "settings.general.notificationsUnavailable": {
    "message": "This computer doesn't offer notifications to Rukoo.",
    "description": "settings > general. Settings > General: below Send a test notification when the system has no notifications for Rukoo, such as a Linux desktop without a notification service. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.testNotification": {
    "message": "Send a test notification",
    "description": "settings > general. Settings > General: title of the row that shows a desktop notification now, to check that notifications reach the user. src/renderer/settings.js (render)"
  },
  "settings.general.testNotificationCue": {
    "message": "Send test",
    "description": "Settings > Notifications: drawn like a button at the end of the Send a test notification row, which sends one when clicked. src/renderer/settings.js"
  },
  "settings.general.testNotificationFailed": {
    "message": "The system didn't show it. Check that your system allows notifications from Rukoo Mail.",
    "description": "settings > general. Settings > General: below Send a test notification when the system refused the notification without a reason. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.testNotificationFailedReason": {
    "message": "The system didn't show it ({reason}). Check that your system allows notifications from Rukoo Mail.",
    "description": "settings > general. Settings > General: below Send a test notification when the system refused the notification. {reason}: the system's own message, often in English. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.testNotificationHelp": {
    "message": "Shows one now, also while Rukoo is in front, so you can check that notifications reach you.",
    "description": "settings > general. Settings > General: explanation below Send a test notification before a test. Rukoo normally shows no desktop notification while its window is in front. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.testNotificationSending": {
    "message": "Sending…",
    "description": "settings > general. Settings > General: below Send a test notification while the test is on its way. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.testNotificationSent": {
    "message": "Sent. Didn't see it? Check that your system allows notifications from Rukoo Mail.",
    "description": "settings > general. Settings > General: below Send a test notification once the system took the notification. Rukoo cannot see whether it appeared, so the text says where to look if it did not. src/renderer/settings.js (noticesDesc)"
  },
  "settings.general.signature": {
    "message": "Signature",
    "description": "settings > general. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.general.spam": {
    "message": "Spam senders",
    "description": "Settings > Mail: row and page title for the addresses whose mail stays out of the Inbox. src/renderer/settings.js"
  },
  "settings.general.spamHelp": {
    "message": "Emails from these addresses no longer appear in your Inbox.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.swipe": {
    "message": "Touchscreen swipe actions",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.swipeHelp": {
    "message": "Swipe right to mark as read or unread, and left to delete.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.sync": {
    "message": "Check for new mail",
    "description": "Settings > Mail: row and choice title for how often Rukoo checks the mail servers (every minute to every hour, or by hand). src/renderer/settings.js"
  },
  "settings.general.theme": {
    "message": "Theme",
    "description": "settings > general. src/renderer/settings.js (render); src/renderer/settings.js (openSettings)"
  },
  "settings.general.vipHelp": {
    "message": "Emails from VIPs appear in the VIPs folder.",
    "description": "settings > general. src/renderer/settings.js (render)"
  },
  "settings.general.zoom": {
    "message": "Zoom",
    "description": "settings > general. Settings > General: title of the zoom row, which shows the zoom level of the main window and the compose windows. src/renderer/settings.js (zoomRow)"
  },
  "settings.general.zoomHelp": {
    "message": "Use Ctrl+Plus and Ctrl+Minus, or Ctrl with the mouse wheel. Ctrl+0 goes back to 100%.",
    "description": "settings > general. Settings > General: explanation below Zoom, naming the keyboard shortcuts and the mouse wheel. src/renderer/settings.js (zoomRow)"
  },
  "settings.general.zoomReset": {
    "message": "Reset to 100%",
    "description": "settings > general. Settings > General: button in the zoom row that sets the zoom back to 100%; disabled at 100%. src/renderer/settings.js (zoomRow)"
  },
  "settings.general.zoomValue": {
    "message": "{percent}%",
    "description": "settings > general. Settings > General: current zoom level in the zoom row; percent is a whole number such as 125. src/renderer/settings.js (zoomRow, showZoom)"
  },
  "settings.groups.about": {
    "message": "About",
    "description": "settings > groups. src/renderer/settings.js (render)"
  },
  "settings.groups.account": {
    "message": "Account",
    "description": "settings > groups. src/renderer/settings.js (render)"
  },
  "settings.groups.accounts": {
    "message": "Accounts",
    "description": "settings > groups. src/renderer/settings.js (render)"
  },
  "settings.groups.general": {
    "message": "General",
    "description": "settings > groups. src/renderer/settings.js (render)"
  },
  "settings.groups.workspace": {
    "message": "Tabs and setup",
    "description": "Settings > General: heading above What Rukoo shows and the setup wizard. src/renderer/settings.js"
  },
  "settings.groups.appearance": {
    "message": "Appearance",
    "description": "Settings > General: heading above language, theme and zoom. src/renderer/settings.js"
  },
  "settings.groups.desktop": {
    "message": "Desktop & shortcuts",
    "description": "Settings > General: heading above the tray or menu bar switches, opening at sign-in and keyboard shortcuts. src/renderer/settings.js"
  },
  "settings.groups.emailAccounts": {
    "message": "Email accounts",
    "description": "Settings > Accounts: heading above the email accounts and Add email account, under the Rukoo account. src/renderer/settings.js"
  },
  "settings.groups.reading": {
    "message": "Inbox & reading",
    "description": "Settings > Mail: heading above inbox categories, folders, list density and how emails show. src/renderer/settings.js"
  },
  "settings.groups.writing": {
    "message": "Writing & sending",
    "description": "Settings > Mail: heading above signatures, undo send and the default email app. src/renderer/settings.js"
  },
  "settings.groups.actions": {
    "message": "Actions, filters & sync",
    "description": "Settings > Mail: heading above swipe and quick actions, VIPs, spam senders and how often Rukoo checks for new mail. src/renderer/settings.js"
  },
  "settings.groups.updates": {
    "message": "Updates",
    "description": "Settings > Updates & about: heading above the update check and its channel. src/renderer/settings.js"
  },
  "settings.groups.chats": {
    "message": "Chats",
    "description": "Settings > Agents & phone: heading above the default agent, the permission level and quick actions, which every chat with an agent starts with. src/renderer/settings.js"
  },
  "settings.groups.connections": {
    "message": "Connections",
    "description": "Settings > Agents & phone: heading above Connected agents and Rukoo for Android. src/renderer/settings.js"
  },
  "settings.server.checking": {
    "message": "Checking...",
    "description": "settings > server. Server settings form: progress label while checking credentials."
  },
  "settings.server.passwordHint": {
    "message": "Leave blank to keep the current password",
    "description": "settings > server. src/renderer/settings.js (render)"
  },
  "settings.server.saved": {
    "message": "Server settings saved",
    "description": "settings > server. src/renderer/settings.js (openSettings)"
  },
  "settings.server.caldav": {
    "message": "Calendar server (CalDAV)",
    "description": "Server settings form and the manual servers of the setup form: label of the optional field for the address of the account's CalDAV calendar server. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "settings.server.caldavPlaceholder": {
    "message": "Optional, for example caldav.example.com",
    "description": "Server settings form and the manual servers of the setup form: placeholder in the empty CalDAV address field. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "settings.server.caldavHelp": {
    "message": "Rukoo signs in with the username and password above. Leave this empty to show no calendar for this account.",
    "description": "Server settings form and the manual servers of the setup form: help text under the CalDAV address field. In both forms the username and password fields are above it. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "settings.signature.accountTitle": {
    "message": "Signature for {email}",
    "description": "Title of the signature editor opened for one account, from its page, its Sender addresses page or the Signatures page; email is the account's address. src/renderer/settings.js (openSettings)"
  },
  "settings.signature.generalValue": {
    "message": "General: {signature}",
    "description": "settings > signature. src/renderer/settings.js (render)"
  },
  "settings.signature.help": {
    "message": "Paste a signature from another mail app or a web page, or write and format it here.",
    "description": "settings > signature. Help text above the signature editor in the Signature dialog. src/renderer/signature.js (editSignature)"
  },
  "settings.signature.placeholder": {
    "message": "Your name, role and contact details",
    "description": "settings > signature. Placeholder in the empty signature editor. src/renderer/signature.js (editSignature)"
  },
  "settings.signature.source": {
    "message": "Edit HTML",
    "description": "settings > signature. Tooltip and accessible name of the toolbar button that switches the signature editor to its HTML source, and of the source field. src/renderer/signature.js (editSignature)"
  },
  "settings.signature.tooLarge": {
    "message": "This signature is too large. Use smaller images, or images from the web.",
    "description": "settings > signature. Error when a pasted or saved signature exceeds the size limit, mostly because of embedded images. src/main/signature.js (cleanSignatureHtml)"
  },
  "settings.signature.usesGeneral": {
    "message": "Uses the general signature",
    "description": "settings > signature. An account's Signature row (on its page and its Sender addresses page) and its row on the Signatures page: the account has no signature of its own and uses the general one, which is previewed below. src/renderer/settings.js (render)"
  },
  "settings.signature.useGeneral": {
    "message": "Use general signature",
    "description": "settings > signature. src/renderer/settings.js (openSettings)"
  },
  "settings.signatures.title": {
    "message": "Signatures",
    "description": "Settings: the row in the Accounts card that opens the Signatures page, and that page's title. The page lists the general signature and each account's signature. src/renderer/settings.js (render)"
  },
  "settings.signatures.rowHelp": {
    "message": "General and per email account",
    "description": "Settings: help under the Signatures row in the Accounts card. src/renderer/settings.js (render)"
  },
  "settings.signatures.general": {
    "message": "General signature",
    "description": "Settings > Signatures: the row with the general signature, and the title of the signature editor it opens. src/renderer/settings.js (render, openSettings)"
  },
  "settings.signatures.generalHelp": {
    "message": "For accounts without a signature of their own",
    "description": "Settings > Signatures: help under General signature, saying which accounts send it. src/renderer/settings.js (render)"
  },
  "settings.signatures.own": {
    "message": "Its own signature",
    "description": "Settings > Signatures: value of an account's row when the account has a signature of its own, which is previewed below; the other values are Uses the general signature and None. src/renderer/settings.js (render)"
  },
  "settings.signatures.aliases": {
    "message": "Also under mail from {addresses}",
    "description": "Settings > Signatures: help under an account that has aliases; its signature also goes under mail sent from them. addresses is a list of email addresses, joined in the interface language (\"a@example.com and b@example.com\"). src/renderer/settings.js (render)"
  },
  "calendar.free.title": {
    "message": "Availability",
    "description": "Title of the calendar's availability side panel, which lists open time across the calendars that count toward availability; also the name of its toolbar button. src/renderer/calendar-free.js"
  },
  "calendar.free.length": {
    "message": "Length",
    "description": "Availability panel and the composer's free-times dialog: label of the meeting length choice (15 to 90 minutes, or the meeting type's length). src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.range": {
    "message": "Period",
    "description": "Availability panel and the composer's free-times dialog: label of the choice of period to look in. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.range7": {
    "message": "Next 7 days",
    "description": "Period option: from now to the end of the sixth day after today, so today and the six days after it. The default in the composer's free-times dialog. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.rangeThisWeek": {
    "message": "This week",
    "description": "Period option: from now to the end of this week. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.rangeNextWeek": {
    "message": "Next week",
    "description": "Period option: the whole of next week. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.range14": {
    "message": "Next 14 days",
    "description": "Period option: from now to 14 days ahead. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.hours": {
    "message": "Hours",
    "description": "Label of the choice of which hours count as open: booking page hours, working hours or any time. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.hoursBooking": {
    "message": "Booking hours",
    "description": "Hours option: the hours set for the booking page; only offered while the booking page is on. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.hoursWorking": {
    "message": "Working hours",
    "description": "Hours option: the working hours from Settings > Calendar. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.hoursAny": {
    "message": "Any time",
    "description": "Hours option: the whole day and night count as open. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.zone": {
    "message": "Time zone",
    "description": "Label of the time zone the open times are shown in. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.zoneHere": {
    "message": "{zone} (this computer)",
    "description": "Time zone list: the zone this computer is set to, listed first; zone is an IANA name such as Europe/Amsterdam. src/renderer/calendar-shared.js (zoneOptions)"
  },
  "calendar.free.zoneHelpHere": {
    "message": "This computer's time zone",
    "description": "Availability panel: line under the time zone field when it shows the zone this computer is set to; the field shows only the zone's name. src/renderer/calendar-free.js"
  },
  "calendar.free.zoneHelpOther": {
    "message": "This computer is on {zone}",
    "description": "Availability panel: line under the time zone field when another zone is chosen; zone is the IANA name of this computer's zone, such as Europe/Amsterdam. src/renderer/calendar-free.js"
  },
  "calendar.free.checked": {
    "message": { "one": "Checked: {count} calendar", "other": "Checked: {count} calendars" },
    "description": "Availability panel: link that shows which calendars were read for busy time; count is how many. src/renderer/calendar-free.js"
  },
  "calendar.free.checkedNone": {
    "message": "No calendar counts toward availability, so every time looks open.",
    "description": "Availability panel: warning when no calendar counts toward availability. src/renderer/calendar-free.js"
  },
  "calendar.free.checkedChange": {
    "message": "Change in Settings",
    "description": "Availability panel: link to Settings > Calendar, where calendars are set to count toward availability. src/renderer/calendar-free.js"
  },
  "calendar.free.failed": {
    "message": "Couldn't check {email}. These times may be wrong.",
    "description": "Warning in the availability panel and the free-times preview for an account whose calendars couldn't be read; email is that account's address. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.empty": {
    "message": "No open time of {length} in this period.",
    "description": "Availability panel: nothing found; length is the chosen length, such as \"30 min\". src/renderer/calendar-free.js"
  },
  "calendar.free.loading": {
    "message": "Looking for open time…",
    "description": "Shown while the open times are worked out, in the availability panel and the free-times dialog. src/renderer/calendar-free.js, src/renderer/composer.js"
  },
  "calendar.free.allDay": {
    "message": "All day: {title}",
    "description": "Availability panel: an all-day event on that day, shown under the day even when it doesn't make you busy; title is the event's title. src/renderer/calendar-free.js"
  },
  "calendar.free.copyText": {
    "message": "Copy as text",
    "description": "Availability panel button: copies the open times as lines of text. src/renderer/calendar-free.js"
  },
  "calendar.free.copied": {
    "message": "Open times copied",
    "description": "Toast after Copy as text. src/renderer/calendar-free.js"
  },
  "calendar.free.copyLink": {
    "message": "Copy booking link",
    "description": "Availability panel button: copies the booking page's address; only while the page is on. src/renderer/calendar-free.js"
  },
  "calendar.free.linkCopied": {
    "message": "Booking link copied",
    "description": "Toast after Copy booking link. src/renderer/calendar-free.js"
  },
  "calendar.free.block": {
    "message": "Block this day",
    "description": "Availability panel: link beside a day that stops the booking page from offering times on it; only while the page is on. src/renderer/calendar-free.js"
  },
  "calendar.free.blockLabel": {
    "message": "Block {date} on your booking page",
    "description": "Accessible name of Block this day; date is the day, such as \"Tuesday 3 November\". src/renderer/calendar-free.js"
  },
  "calendar.free.blocked": {
    "message": "{date} is blocked on your booking page",
    "description": "Toast after Block this day, with Undo; date is the day. src/renderer/calendar-free.js"
  },
  "calendar.free.blockZone": {
    "message": "Days on your booking page are blocked in its time zone.",
    "description": "Availability panel: note under the days when they are shown in another time zone than the booking page's, so Block this day isn't offered; followed by calendar.free.blockZoneAction. src/renderer/calendar-free.js"
  },
  "calendar.free.blockZoneAction": {
    "message": "Show times in {zone}",
    "description": "Availability panel: link after calendar.free.blockZone that shows the days in the booking page's time zone; zone is an IANA name such as America/Los Angeles. src/renderer/calendar-free.js"
  },
  "calendar.free.show": {
    "message": "Show this day in the calendar",
    "description": "Tooltip of an open time in the availability panel; a click moves the calendar to that day. src/renderer/calendar-free.js"
  },
  "calendar.free.zoneLine": {
    "message": "Times in {zone}",
    "description": "Last line of the text Copy as text puts on the clipboard; zone is an IANA name such as Europe/Amsterdam. src/renderer/calendar-free.js"
  },
  "composer.booking.button": {
    "message": "Insert from calendar",
    "description": "Tooltip of the calendar button in the composer's bottom bar, which opens a menu to insert the booking link or free times. src/renderer/composer.js"
  },
  "composer.booking.insertLink": {
    "message": "Insert booking link",
    "description": "Composer calendar menu: inserts the booking page's address; only while the page is on. src/renderer/composer.js"
  },
  "composer.booking.insertTimes": {
    "message": "Insert my free times…",
    "description": "Composer calendar menu: opens the dialog that inserts a list of free times. src/renderer/composer.js"
  },
  "composer.booking.timesTitle": {
    "message": "Insert free times",
    "description": "Title of the composer's free-times dialog. src/renderer/composer.js"
  },
  "composer.booking.type": {
    "message": "Meeting type",
    "description": "Free-times dialog: choice of the booking page's meeting type, whose length the times then use; shown instead of Length when the booking link goes in too. src/renderer/composer.js"
  },
  "composer.booking.withLink": {
    "message": "Add my booking link",
    "description": "Free-times dialog checkbox: also inserts the booking page's link under the times. src/renderer/composer.js"
  },
  "composer.booking.linkInFooter": {
    "message": "The link is under your signature already, so it isn't added twice.",
    "description": "Free-times dialog: added to the help under Add my booking link when the message's signature footer has the booking link. src/renderer/composer.js (freeTimes)"
  },
  "composer.booking.withLinkHelp": {
    "message": "The times then follow your booking page's hours, and the meeting type's length and minimum notice. The page may offer fewer, because free time around meetings and the limit per day only count there.",
    "description": "Free-times dialog: help under Add my booking link. src/renderer/composer.js"
  },
  "composer.booking.preview": {
    "message": "Preview",
    "description": "Free-times dialog: heading of the preview of what will be inserted. src/renderer/composer.js"
  },
  "composer.booking.insert": {
    "message": "Insert",
    "description": "Free-times dialog: the button that puts the times into the message. src/renderer/composer.js"
  },
  "composer.booking.none": {
    "message": "No open time in this period. Try another period, length or hours.",
    "description": "Free-times dialog preview when nothing is open. src/renderer/composer.js"
  },
  "composer.booking.intro": {
    "message": "I'm free at these times:",
    "description": "First line of the free times inserted into a message, read by its recipient. src/renderer/composer.js"
  },
  "composer.booking.zoneLine": {
    "message": "Times are in {zone}.",
    "description": "Line under the free times inserted into a message; zone is an IANA name such as Europe/Amsterdam. src/renderer/composer.js"
  },
  "composer.booking.linkLine": {
    "message": "Or pick a time that suits you: {url}",
    "description": "Line under the free times inserted into a message when the booking link goes in too; url becomes the link, with the address as its text. src/renderer/composer.js"
  },
  "composer.booking.footerDefault": {
    "message": "Want to meet with me? Pick a time, or share this link with your agent: {url}",
    "description": "Default text of the booking link under the signature, in the booking page's language, read by the mail's recipient; url becomes the link, with the address as its text. \"Agent\" means an AI assistant. src/renderer/composer.js (bookingFooterHtml)"
  },
  "settings.calendar.title": {
    "message": "Calendar",
    "description": "Title of Settings > Calendar and of its row on the Settings overview. src/renderer/calendar-settings.js"
  },
  "settings.calendar.rowDesc": {
    "message": "Week, working hours, reminders and which calendars count",
    "description": "Settings overview: second line of the Calendar row. src/renderer/calendar-settings.js"
  },
  "settings.video.title": {
    "message": "Video meetings",
    "description": "Title of Settings > Video meetings, where Zoom, Microsoft Teams and Jitsi Meet are connected for bookings, and of its row on the Settings overview. src/renderer/video-settings.js"
  },
  "settings.video.rowNone": {
    "message": "Give each booking its own Zoom, Teams or Jitsi link",
    "description": "Settings overview: second line of the Video meetings row while no service is connected. src/renderer/video-settings.js"
  },
  "settings.video.rowConnected": {
    "message": "Connected: {services}",
    "description": "Settings overview: second line of the Video meetings row. services lists the connected ones, such as 'Zoom and Jitsi Meet'. src/renderer/video-settings.js"
  },
  "settings.video.intro": {
    "message": "Connect a service, then choose it as a meeting type's location on your booking page. Each booking then gets its own meeting link in the guest's invitation.",
    "description": "Settings > Video meetings: text at the top. src/renderer/video-settings.js"
  },
  "settings.video.thisComputer": {
    "message": "Sign-ins stay on this computer. When another computer handles your bookings, connect the services there too.",
    "description": "Settings > Video meetings: note under the services. src/renderer/video-settings.js"
  },
  "settings.video.services": {
    "message": "Services",
    "description": "Settings > Video meetings: group heading above the list of services. src/renderer/video-settings.js"
  },
  "settings.video.jitsiHelp": {
    "message": "No account needed. Each booking gets its own room, with a name nobody can guess.",
    "description": "Settings > Video meetings: line under Jitsi Meet, which has a switch. src/renderer/video-settings.js"
  },
  "settings.video.jitsiServer": {
    "message": "Jitsi server",
    "description": "Settings > Video meetings: the row and dialog title for the Jitsi server the rooms are on. src/renderer/video-settings.js"
  },
  "settings.video.jitsiServerHelp": {
    "message": "Leave empty to use meet.jit.si.",
    "description": "Settings > Video meetings: help in the Jitsi server dialog. src/renderer/video-settings.js"
  },
  "settings.video.zoomHelp": {
    "message": "Makes a meeting in your Zoom account for each booking.",
    "description": "Settings > Video meetings: line under Zoom while it isn't connected. src/renderer/video-settings.js"
  },
  "settings.video.teamsHelp": {
    "message": "Makes a Teams meeting for each booking. Needs a work or school account with Microsoft Teams.",
    "description": "Settings > Video meetings: line under Microsoft Teams while it isn't connected. src/renderer/video-settings.js"
  },
  "settings.video.connectedAs": {
    "message": "Connected as {account}",
    "description": "Settings > Video meetings: line under a connected Zoom or Teams. account is the address or name of the signed-in account. src/renderer/video-settings.js"
  },
  "settings.video.connectedPlain": {
    "message": "Connected",
    "description": "Settings > Video meetings: line under a connected Zoom or Teams when the service didn't say which account. src/renderer/video-settings.js"
  },
  "settings.video.renewHelp": {
    "message": "The connection stopped working. Renew it to keep adding links to bookings.",
    "description": "Settings > Video meetings: line under Zoom or Teams when its stored sign-in was refused or expired. src/renderer/video-settings.js"
  },
  "settings.video.unavailable": {
    "message": "{service} isn't available in this copy of Rukoo.",
    "description": "Settings > Video meetings: line under Zoom or Teams when this copy of Rukoo has no sign-in setup (OAuth client) for it. Advanced beside it offers your own. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.pending": {
    "message": "Finish signing in to {service} in your browser.",
    "description": "Settings > Video meetings: line under Zoom or Teams while its browser sign-in is open. src/renderer/video-settings.js"
  },
  "settings.video.connect": {
    "message": "Connect",
    "description": "Settings > Video meetings: button that signs in to Zoom or Microsoft Teams in the browser. src/renderer/video-settings.js"
  },
  "settings.video.renew": {
    "message": "Renew",
    "description": "Settings > Video meetings: button that signs in to Zoom or Teams again after the connection stopped working. src/renderer/video-settings.js"
  },
  "settings.video.disconnect": {
    "message": "Disconnect",
    "description": "Settings > Video meetings: button that forgets the sign-in to Zoom or Teams on this computer. src/renderer/video-settings.js"
  },
  "settings.video.addClient": {
    "message": "Import sign-in file…",
    "description": "Settings > Video meetings, under Advanced: button that opens a file picker for your own Zoom or Microsoft sign-in setup (an OAuth client JSON file). src/renderer/video-settings.js"
  },
  "settings.video.importTitle": {
    "message": "Choose the {service} sign-in file",
    "description": "Title of the file picker for a video service's sign-in file (an OAuth client JSON file), opened by Import sign-in file… in Settings > Video meetings. service is Zoom or Microsoft Teams. src/main/main.js (videoImportClient)"
  },
  "settings.video.connected": {
    "message": "{service} connected",
    "description": "Toast after signing in to a video service. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.disconnected": {
    "message": "{service} disconnected",
    "description": "Toast after disconnecting a video service. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.clientAdded": {
    "message": "Sign-in file added",
    "description": "Settings > Video meetings: notice after a sign-in file (OAuth client) for Zoom or Teams was imported. src/renderer/video-settings.js"
  },
  "settings.video.disconnectTitle": {
    "message": "Disconnect {service}?",
    "description": "Title of the confirmation before disconnecting a video service. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.disconnectConfirm": {
    "message": "Rukoo forgets the sign-in on this computer. New bookings that use {service} go in your calendar without a link until you connect it again. Meetings already made stay.",
    "description": "Text of the confirmation before disconnecting a video service. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.serverSaved": {
    "message": "Jitsi server saved",
    "description": "Toast after changing the Jitsi server in Settings > Video meetings. src/renderer/video-settings.js"
  },
  "settings.calendar.week": {
    "message": "Week and working hours",
    "description": "Settings > Calendar: group heading. src/renderer/calendar-settings.js"
  },
  "settings.calendar.weekStart": {
    "message": "Week starts on",
    "description": "Settings > Calendar: row and dialog title for the first day of the week. src/renderer/calendar-settings.js"
  },
  "settings.calendar.weekStartAuto": {
    "message": "Automatic ({day})",
    "description": "Week starts on: the language's own first day; day is that weekday's name. src/renderer/calendar-settings.js"
  },
  "settings.calendar.weekends": {
    "message": "Show weekends",
    "description": "Settings > Calendar switch. src/renderer/calendar-settings.js"
  },
  "settings.calendar.weekendsHelp": {
    "message": "Off: a week shows only Monday to Friday.",
    "description": "Settings > Calendar: help under Show weekends. src/renderer/calendar-settings.js"
  },
  "settings.calendar.workDays": {
    "message": "Working days",
    "description": "Settings > Calendar: row with a toggle button per weekday. src/renderer/calendar-settings.js"
  },
  "settings.calendar.workHours": {
    "message": "Working hours",
    "description": "Settings > Calendar: row with the start and end time of the working day. src/renderer/calendar-settings.js"
  },
  "settings.calendar.workHoursHelp": {
    "message": "The calendar dims the time outside them. Free time and your booking page use them too.",
    "description": "Settings > Calendar: help under Working hours. src/renderer/calendar-settings.js"
  },
  "settings.calendar.workFrom": {
    "message": "From",
    "description": "Accessible name of a start time field (working hours, a booking date's hours). src/renderer/calendar-settings.js, src/renderer/booking-settings.js"
  },
  "settings.calendar.workTo": {
    "message": "To",
    "description": "Accessible name of an end time field (working hours, a booking date's hours). src/renderer/calendar-settings.js, src/renderer/booking-settings.js"
  },
  "settings.calendar.workInvalid": {
    "message": "The end of the day has to come after its start.",
    "description": "Settings > Calendar: error under working hours that end before they start. src/renderer/calendar-settings.js"
  },
  "settings.calendar.noWorkDays": {
    "message": "No working days",
    "description": "Working hours as text when no weekday is a working day. src/renderer/calendar-settings.js"
  },
  "settings.calendar.events": {
    "message": "New events and reminders",
    "description": "Settings > Calendar: group heading. src/renderer/calendar-settings.js"
  },
  "settings.calendar.duration": {
    "message": "Default event length",
    "description": "Settings > Calendar: row and dialog title; the length a new event gets with one click. src/renderer/calendar-settings.js"
  },
  "settings.calendar.notify": {
    "message": "Event reminders",
    "description": "Settings > Calendar switch: desktop notifications before events. src/renderer/calendar-settings.js"
  },
  "settings.calendar.notifyHelp": {
    "message": "A notification on your desktop before an event starts.",
    "description": "Settings > Calendar: help under Event reminders. src/renderer/calendar-settings.js"
  },
  "settings.calendar.reminder": {
    "message": "Default reminder",
    "description": "Settings > Calendar: row and dialog title for the reminder of timed events whose calendar has none. src/renderer/calendar-settings.js"
  },
  "settings.calendar.reminderHelp": {
    "message": "For timed events whose calendar doesn't set reminders, such as CalDAV. Google events keep their own.",
    "description": "Settings > Calendar: help under Default reminder. src/renderer/calendar-settings.js"
  },
  "settings.calendar.reminderAtStart": {
    "message": "At the start",
    "description": "Default reminder option: when the event starts. src/renderer/calendar-settings.js"
  },
  "settings.calendar.reminderBefore": {
    "message": "{length} before",
    "description": "Default reminder option; length is a duration such as \"10 min\". src/renderer/calendar-settings.js"
  },
  "settings.calendar.calendars": {
    "message": "Calendars",
    "description": "Settings > Calendar: group heading of the list of calendars. src/renderer/calendar-settings.js"
  },
  "settings.calendar.calendarsHelp": {
    "message": "When a calendar counts toward availability, its busy time is left out of your free time, the free times you insert in mail and your booking page. Hiding a calendar doesn't change this.",
    "description": "Settings > Calendar: text above the calendars. src/renderer/calendar-settings.js"
  },
  "settings.calendar.counts": {
    "message": "Counts toward availability",
    "description": "Settings > Calendar: label beside each calendar's switch. src/renderer/calendar-settings.js"
  },
  "settings.calendar.countsLabel": {
    "message": "{name} counts toward availability",
    "description": "Accessible name of a calendar's switch; name is the calendar's name. src/renderer/calendar-settings.js"
  },
  "settings.calendar.color": {
    "message": "Color of {name}",
    "description": "Tooltip of a calendar's color swatch, which opens the color choice; name is the calendar's name. src/renderer/calendar-settings.js"
  },
  "settings.calendar.colorTitle": {
    "message": "Color of {name}",
    "description": "Title of the dialog with the color swatches; name is the calendar's name. src/renderer/calendar-settings.js"
  },
  "settings.calendar.readOnly": {
    "message": "Read-only",
    "description": "Settings > Calendar: note under a calendar you can't change. src/renderer/calendar-settings.js"
  },
  "settings.calendar.noCalendars": {
    "message": "No calendars yet. Add a Google or CalDAV account, or open the calendar once.",
    "description": "Shown instead of the calendars when there are none. src/renderer/calendar-settings.js, src/renderer/booking-settings.js"
  },
  "settings.calendar.listFailed": {
    "message": "Couldn't read your calendars.",
    "description": "Settings > Calendar: the calendar list couldn't be loaded. src/renderer/calendar-settings.js"
  },
  "settings.calendar.reconnect": {
    "message": "Sign in again in the calendar to see these calendars.",
    "description": "Settings > Calendar: an account that needs to sign in again before its calendars can be read. src/renderer/calendar-settings.js"
  },
  "settings.footer.title": {
    "message": "Booking link under signature",
    "description": "Settings row beside the signature (general and per account): adds a line with the booking page's link under the signature. src/renderer/booking-settings.js"
  },
  "settings.footer.help": {
    "message": "Every new message ends with a line and your booking link.",
    "description": "Settings: help under Booking link under signature. src/renderer/booking-settings.js"
  },
  "settings.footer.needsPage": {
    "message": "Shows once your booking page is on.",
    "description": "Settings: help under Booking link under signature while the booking page is off. src/renderer/booking-settings.js"
  },
  "settings.footer.text": {
    "message": "Text of the booking link",
    "description": "Settings row and dialog for the text of the line with the booking link. src/renderer/booking-settings.js"
  },
  "settings.footer.textDefault": {
    "message": "Default text, in your booking page's language",
    "description": "Value of Text of the booking link while the default text is used. src/renderer/booking-settings.js"
  },
  "settings.footer.textHelp": {
    "message": "{url} is where your link goes. The link shows as its address, so it also works in plain text.",
    "description": "Help under the footer text field; url is the literal text {url}. src/renderer/booking-settings.js"
  },
  "settings.footer.needUrl": {
    "message": "Keep {url} in the text: that's where the link goes.",
    "description": "Error in the footer text dialog; url is the literal text {url}. src/renderer/booking-settings.js"
  },
  "settings.footer.tooLong": {
    "message": "At most {count} characters.",
    "description": "Error in the footer text dialog; count is the limit. src/renderer/booking-settings.js"
  },
  "settings.footer.useDefault": {
    "message": "Use default text",
    "description": "Footer text dialog button that goes back to the default text. src/renderer/booking-settings.js"
  },
  "settings.footer.on": {
    "message": "On",
    "description": "Booking link under signature: on. src/renderer/booking-settings.js"
  },
  "settings.footer.off": {
    "message": "Off",
    "description": "Booking link under signature: off. src/renderer/booking-settings.js"
  },
  "settings.footer.onOwnText": {
    "message": "On, with its own text",
    "description": "Account settings: the account's booking link has a text of its own. src/renderer/booking-settings.js"
  },
  "settings.footer.accountGeneral": {
    "message": "Follows the general setting ({state})",
    "description": "Account settings: the account follows the general booking link setting; state is On or Off. src/renderer/booking-settings.js"
  },
  "settings.footer.choiceGeneral": {
    "message": "Follow the general setting",
    "description": "Account choice for the booking link under the signature. src/renderer/booking-settings.js"
  },
  "settings.footer.choiceOn": {
    "message": "On for this account",
    "description": "Account choice for the booking link under the signature. src/renderer/booking-settings.js"
  },
  "settings.footer.choiceOff": {
    "message": "Off for this account",
    "description": "Account choice for the booking link under the signature. src/renderer/booking-settings.js"
  },
  "settings.footer.choiceText": {
    "message": "On, with its own text…",
    "description": "Account choice that opens the text dialog for this account's booking link. src/renderer/booking-settings.js"
  },
  "settings.booking.title": {
    "message": "Booking page",
    "description": "Title of Settings > Booking page and its row: the page where people book time with you. src/renderer/booking-settings.js"
  },
  "settings.booking.rowOff": {
    "message": "Let people and their AI assistants book time with you",
    "description": "Settings overview: second line of the Booking page row while it is off. src/renderer/booking-settings.js"
  },
  "settings.booking.rowOn": {
    "message": "On · {url}",
    "description": "Settings overview: the booking page is on; url is its address without https://. src/renderer/booking-settings.js"
  },
  "settings.booking.rowSignedOut": {
    "message": "Needs a Rukoo account",
    "description": "Settings overview: the booking page needs a Rukoo account first. src/renderer/booking-settings.js"
  },
  "settings.booking.signedOutIntro": {
    "message": "Your booking page is a link where people, and their AI assistants, pick a time with you. It runs on your Rukoo account, so create one or sign in first. You come back here afterwards.",
    "description": "Booking page while signed out of the Rukoo account. src/renderer/booking-settings.js"
  },
  "settings.booking.inviteNote": {
    "message": "{server} takes new accounts by invite code only.",
    "description": "Booking page while signed out, for a server with invite-only sign-ups; server is its operator or host name. src/renderer/booking-settings.js"
  },
  "settings.booking.createAccount": {
    "message": "Create account",
    "description": "Booking page while signed out: opens the Rukoo account sign-up. src/renderer/booking-settings.js"
  },
  "settings.booking.signIn": {
    "message": "Sign in",
    "description": "Booking page while signed out: opens the Rukoo account sign-in. src/renderer/booking-settings.js"
  },
  "settings.booking.privacyNote": {
    "message": "Turning the page on changes what the account server sees: your open and busy times, your meeting types and each booking as it comes in. It stores guests' details sealed, so only your devices can read them afterwards.",
    "description": "Booking page: what turning it on shares with the account server. src/renderer/booking-settings.js"
  },
  "settings.booking.unsupported": {
    "message": "{server} doesn't support booking pages. Ask whoever runs it, or use a server that does.",
    "description": "Booking page on an account server without booking pages; server is its operator or host name. src/renderer/booking-settings.js"
  },
  "settings.booking.loadFailed": {
    "message": "Couldn't load your booking page: {message}",
    "description": "Booking page: its state couldn't be read; message is the reason. src/renderer/booking-settings.js"
  },
  "settings.booking.setupTitle": {
    "message": "Set up booking page",
    "description": "Title of the booking page setup screen. src/renderer/booking-settings.js"
  },
  "settings.booking.setupIntro": {
    "message": "Set up your page on this screen. You can change all of it later.",
    "description": "Booking page setup: text above the form. src/renderer/booking-settings.js"
  },
  "settings.booking.offIntro": {
    "message": "Your booking page is off. Turn it on again with these settings, or change them first.",
    "description": "Booking page setup when the page was on before. src/renderer/booking-settings.js"
  },
  "settings.booking.handle": {
    "message": "Link",
    "description": "Booking page: the field and row for the last part of the page's address (the handle). src/renderer/booking-settings.js"
  },
  "settings.booking.handleHelp": {
    "message": "3 to 32 lowercase letters, digits or hyphens.",
    "description": "Booking page: what a handle may contain; also its error. src/renderer/booking-settings.js"
  },
  "settings.booking.handleChecking": {
    "message": "Checking…",
    "description": "Booking page setup: the handle is being checked with the server. src/renderer/booking-settings.js"
  },
  "settings.booking.handleAvailable": {
    "message": "Available",
    "description": "Booking page setup: nobody has this handle. src/renderer/booking-settings.js"
  },
  "settings.booking.handleYours": {
    "message": "This one is yours",
    "description": "Booking page setup: the account already holds this handle. src/renderer/booking-settings.js"
  },
  "settings.booking.handleTaken": {
    "message": "Someone else has this one",
    "description": "Booking page setup: another account holds this handle. src/renderer/booking-settings.js"
  },
  "settings.booking.handleReserved": {
    "message": "This name is reserved",
    "description": "Booking page setup: the handle is reserved. src/renderer/booking-settings.js"
  },
  "settings.booking.name": {
    "message": "Your name on the page",
    "description": "Booking page: field and row for the name guests see. src/renderer/booking-settings.js"
  },
  "settings.booking.nameNeeded": {
    "message": "Fill in the name people see.",
    "description": "Booking page: error when the name is empty. src/renderer/booking-settings.js"
  },
  "settings.booking.zone": {
    "message": "Time zone",
    "description": "Booking page: field, row and dialog for the page's time zone. src/renderer/booking-settings.js"
  },
  "settings.booking.hours": {
    "message": "Available hours",
    "description": "Booking page: the hours the page offers times in; also the hours page's title. src/renderer/booking-settings.js"
  },
  "settings.booking.hoursWorking": {
    "message": "Your working hours: {hours}",
    "description": "Booking page: the page follows the working hours; hours is such as \"Mon–Fri, 09:00–17:00\". src/renderer/booking-settings.js"
  },
  "settings.booking.hoursCustom": {
    "message": "Own schedule",
    "description": "Booking page: the page has hours of its own. src/renderer/booking-settings.js"
  },
  "settings.booking.hoursSetupHelp": {
    "message": "You can set other hours after turning the page on.",
    "description": "Booking page setup: help under the hours. src/renderer/booking-settings.js"
  },
  "settings.booking.calendars": {
    "message": "Check these calendars for conflicts",
    "description": "Booking page setup: heading of the calendars whose busy time is never offered. src/renderer/booking-settings.js"
  },
  "settings.booking.calendarsHelp": {
    "message": "Times when you're busy in these calendars are never offered.",
    "description": "Booking page setup: help under the calendar choice. src/renderer/booking-settings.js"
  },
  "settings.booking.destination": {
    "message": "Add bookings to",
    "description": "Booking page: the calendar that bookings are added to. src/renderer/booking-settings.js"
  },
  "settings.booking.invitesFrom": {
    "message": "Guests see invitations from {address}.",
    "description": "Booking page: under Add bookings to; address is that calendar's mail account. src/renderer/booking-settings.js"
  },
  "settings.booking.noInvites": {
    "message": "This calendar sends no invitations. Guests only get the booking page's confirmation.",
    "description": "Booking page: under Add bookings to, for a calendar that can't invite (the demo account). src/renderer/booking-settings.js"
  },
  "settings.booking.noDestination": {
    "message": "No calendar can take bookings yet. Connect a Google calendar, or a CalDAV calendar whose server sends invitations.",
    "description": "Booking page setup: no calendar can be the destination. src/renderer/booking-settings.js"
  },
  "settings.booking.destinationGone": {
    "message": "Not found on this computer",
    "description": "Booking page: the destination calendar isn't on this computer. src/renderer/booking-settings.js"
  },
  "settings.booking.turnOn": {
    "message": "Turn on",
    "description": "Booking page setup: the button that turns the page on. src/renderer/booking-settings.js"
  },
  "settings.booking.turningOn": {
    "message": "Turning on…",
    "description": "Booking page setup: the page is being turned on. src/renderer/booking-settings.js"
  },
  "settings.booking.doneTitle": {
    "message": "Your booking page is on",
    "description": "Booking page: title of the card right after turning it on, above the Your link card; the card offers Add to signature. src/renderer/booking-settings.js"
  },
  "settings.booking.doneText": {
    "message": "Share the link below, or put it in your signature.",
    "description": "Booking page: line under Your booking page is on, pointing to the Your link card below it, next to the Add to signature button. src/renderer/booking-settings.js"
  },
  "settings.booking.doneTextSigned": {
    "message": "Share the link below.",
    "description": "Booking page: line under Your booking page is on once the booking link is in the signature, which the In your signature mark beside it already says; points to the Your link card below it. src/renderer/booking-settings.js"
  },
  "settings.booking.copyLink": {
    "message": "Copy link",
    "description": "Booking page button: copies the page's address. src/renderer/booking-settings.js"
  },
  "settings.booking.preview": {
    "message": "Preview page",
    "description": "Booking page button: opens the page in the browser. src/renderer/booking-settings.js"
  },
  "settings.booking.addToSignature": {
    "message": "Add to signature",
    "description": "Booking page button after turning it on: turns on the booking link under the signature. src/renderer/booking-settings.js"
  },
  "settings.booking.inSignature": {
    "message": "In your signature",
    "description": "Booking page: the booking link is already under the signature. src/renderer/booking-settings.js"
  },
  "settings.booking.addedToSignature": {
    "message": "New messages now end with your booking link",
    "description": "Toast after Add to signature. src/renderer/booking-settings.js"
  },
  "settings.booking.copied": {
    "message": "Link copied",
    "description": "Toast after Copy link. src/renderer/booking-settings.js"
  },
  "settings.booking.yourLink": {
    "message": "Your link",
    "description": "Booking page: group heading of the page's address and its state. src/renderer/booking-settings.js"
  },
  "settings.booking.taking": {
    "message": "Take bookings",
    "description": "Booking page switch that turns the page off. src/renderer/booking-settings.js"
  },
  "settings.booking.takingHelp": {
    "message": "Turning this off deletes your page and its bookings from the server. Events already booked stay in your calendar.",
    "description": "Booking page: help under Take bookings. src/renderer/booking-settings.js"
  },
  "settings.booking.offTitle": {
    "message": "Turn off your booking page?",
    "description": "Booking page: title of the question before turning it off. src/renderer/booking-settings.js"
  },
  "settings.booking.offConfirm": {
    "message": "Your page and its bookings are deleted from the server, and your link stops taking bookings. Events already booked stay in your calendar. Your settings stay, so you can turn the page on again.",
    "description": "Booking page: the question before turning it off. src/renderer/booking-settings.js"
  },
  "settings.booking.offAction": {
    "message": "Turn off",
    "description": "Booking page: the button that confirms turning it off. src/renderer/booking-settings.js"
  },
  "settings.booking.turnedOff": {
    "message": "Your booking page is off",
    "description": "Toast after turning the booking page off. src/renderer/booking-settings.js"
  },
  "settings.booking.syncNow": {
    "message": "Check for bookings now",
    "description": "Booking page row: publishes the open times and fetches new bookings. src/renderer/booking-settings.js"
  },
  "settings.booking.syncing": {
    "message": "Checking…",
    "description": "Booking page: a check is running. src/renderer/booking-settings.js"
  },
  "settings.booking.synced": {
    "message": "Booking page up to date",
    "description": "Toast after Check for bookings now. src/renderer/booking-settings.js"
  },
  "settings.booking.justNow": {
    "message": "just now",
    "description": "Booking page: the ago value of settings.booking.lastUpdated for a publish less than a minute ago, mid-sentence and lowercase. src/renderer/booking-settings.js (ago)"
  },
  "settings.booking.lastUpdated": {
    "message": "Last updated from this computer: {ago}",
    "description": "Booking page: when this computer last published the open times; ago is such as \"3 minutes ago\". src/renderer/booking-settings.js"
  },
  "settings.booking.neverUpdated": {
    "message": "Not published from this computer yet",
    "description": "Booking page: this computer hasn't published yet. src/renderer/booking-settings.js"
  },
  "settings.booking.staleHelp": {
    "message": "Until Rukoo publishes again, new bookings wait for your approval.",
    "description": "Booking page: after Last updated, when that was over a day ago. src/renderer/booking-settings.js"
  },
  "settings.booking.unchecked": {
    "message": "Couldn't check {email} since {time}.",
    "description": "Booking page: an account whose busy time couldn't be read; email is its address, time such as \"Tuesday 3 November, 14:00\". src/renderer/booking-settings.js"
  },
  "settings.booking.otherDevice": {
    "message": "Bookings are handled by {device}",
    "description": "Booking page on a computer that isn't the booking device; device is the other computer's name. src/renderer/booking-settings.js"
  },
  "settings.booking.otherDeviceGone": {
    "message": "Bookings are handled by a computer that has signed out",
    "description": "Booking page: the booking device's session has ended. src/renderer/booking-settings.js"
  },
  "settings.booking.otherDeviceHelp": {
    "message": "That computer publishes your open times and adds bookings to your calendar. Use this one instead if that computer stays off.",
    "description": "Booking page: help under the other computer's name. src/renderer/booking-settings.js"
  },
  "settings.booking.otherDeviceVideo": {
    "message": "Before you use this computer, connect {services} here in Video meetings, or new bookings get no meeting link.",
    "description": "Booking page: warning under the other computer's name when meeting types use video services that aren't connected on this computer. services lists them, such as 'Zoom and Microsoft Teams'. src/renderer/booking-settings.js"
  },
  "settings.booking.takeover": {
    "message": "Use this computer",
    "description": "Booking page button: this computer becomes the one that handles bookings. src/renderer/booking-settings.js"
  },
  "settings.booking.takenOver": {
    "message": "This computer now handles your bookings",
    "description": "Toast after Use this computer. src/renderer/booking-settings.js"
  },
  "settings.booking.requests": {
    "message": "Requests",
    "description": "Booking page: group heading of bookings that wait for approval. src/renderer/booking-settings.js"
  },
  "settings.booking.bookings": {
    "message": "Upcoming bookings",
    "description": "Booking page: group heading of confirmed bookings still to come. src/renderer/booking-settings.js"
  },
  "settings.booking.noBookings": {
    "message": "No bookings yet.",
    "description": "Booking page: no upcoming bookings. src/renderer/booking-settings.js"
  },
  "settings.booking.settingsMissing": {
    "message": "This page's settings haven't reached this computer yet. They show up here after the next sync.",
    "description": "Booking page: the page is on but its settings record isn't on this computer yet (it was set up on another computer), so meeting types, hours and page details can't be changed here yet. Also a toast when one of those rows is clicked then. src/renderer/booking-settings.js"
  },
  "settings.booking.guestUnknown": {
    "message": "Guest details can't be read on this computer",
    "description": "Booking page: a booking whose guest details this computer can't open. src/renderer/booking-settings.js"
  },
  "settings.booking.via": {
    "message": "via {via}",
    "description": "Booking page: the assistant or app the guest booked through, as the guest wrote it. src/renderer/booking-settings.js"
  },
  "settings.booking.customLength": {
    "message": "custom length",
    "description": "Booking page: the host changed the event's length in the calendar. src/renderer/booking-settings.js"
  },
  "settings.booking.expires": {
    "message": "waits for you until {time}",
    "description": "Booking page: a request lapses at time, such as \"Tuesday 3 November, 14:00\". src/renderer/booking-settings.js"
  },
  "settings.booking.accept": {
    "message": "Accept",
    "description": "Booking page button: accepts a request. src/renderer/booking-settings.js"
  },
  "settings.booking.decline": {
    "message": "Decline",
    "description": "Booking page button: declines a request; also confirms it in the dialog. src/renderer/booking-settings.js"
  },
  "settings.booking.cancel": {
    "message": "Cancel booking",
    "description": "Booking page button: cancels a confirmed booking; also confirms it in the dialog. src/renderer/booking-settings.js"
  },
  "settings.booking.keep": {
    "message": "Go back",
    "description": "Decline and cancel dialogs: closes without doing anything. src/renderer/booking-settings.js"
  },
  "settings.booking.declineTitle": {
    "message": "Decline this request?",
    "description": "Title of the decline dialog. src/renderer/booking-settings.js"
  },
  "settings.booking.declineEmail": {
    "message": "Also email this message from {address}",
    "description": "Decline dialog checkbox; address is the destination calendar's mail account. src/renderer/booking-settings.js"
  },
  "settings.booking.message": {
    "message": "Message to the guest (optional)",
    "description": "Decline and cancel dialogs: the host's message, shown on the guest's confirmation page (the page they manage the booking on). src/renderer/booking-settings.js"
  },
  "settings.booking.cancelTitle": {
    "message": "Cancel this booking?",
    "description": "Title of the cancel dialog. src/renderer/booking-settings.js"
  },
  "settings.booking.cancelHelp": {
    "message": "The event leaves your calendar and the guest's booking is cancelled. Your message shows on the guest's confirmation page.",
    "description": "Cancel dialog text. src/renderer/booking-settings.js"
  },
  "settings.booking.cancelNotify": {
    "message": "Send the guest a cancellation from your calendar",
    "description": "Cancel dialog checkbox, on by default. src/renderer/booking-settings.js"
  },
  "settings.booking.accepted": {
    "message": "Request accepted",
    "description": "Toast after Accept. src/renderer/booking-settings.js"
  },
  "settings.booking.declined": {
    "message": "Request declined",
    "description": "Toast after Decline. src/renderer/booking-settings.js"
  },
  "settings.booking.cancelled": {
    "message": "Booking cancelled",
    "description": "Toast after Cancel booking. src/renderer/booking-settings.js"
  },
  "settings.booking.types": {
    "message": "Meeting types",
    "description": "Booking page: group heading of the kinds of meeting people can book. src/renderer/booking-settings.js"
  },
  "settings.booking.typeConfirm": {
    "message": "Needs your approval",
    "description": "Meeting type: bookings wait as requests; in the type's description and as its checkbox. src/renderer/booking-settings.js"
  },
  "settings.booking.typeHidden": {
    "message": "Hidden",
    "description": "Meeting type description: the type isn't listed on the page. src/renderer/booking-settings.js"
  },
  "settings.booking.rowBufferBefore": {
    "message": "{time} free time before",
    "description": "Meeting type's row on the booking page, shown when the type keeps time free before a booking; time is a length such as \"15 mins\". src/renderer/booking-settings.js"
  },
  "settings.booking.rowBufferAfter": {
    "message": "{time} free time after",
    "description": "Meeting type's row on the booking page, shown when the type keeps time free after a booking; time is a length such as \"15 mins\". src/renderer/booking-settings.js"
  },
  "settings.booking.rowBufferBoth": {
    "message": "{time} free time before and after",
    "description": "Meeting type's row on the booking page, when the free time before and after a booking are the same; time is a length such as \"15 mins\". src/renderer/booking-settings.js"
  },
  "settings.booking.rowNotice": {
    "message": "{time} notice",
    "description": "Meeting type's row on the booking page, when its minimum notice isn't the default 4 hours; time is a length such as \"1 day\" or \"30 mins\". src/renderer/booking-settings.js"
  },
  "settings.booking.rowNoNotice": {
    "message": "No minimum notice",
    "description": "Meeting type's row on the booking page, when guests can book it right up to its start. src/renderer/booking-settings.js"
  },
  "settings.booking.rowHorizon": {
    "message": { "one": "Up to {count} day ahead", "other": "Up to {count} days ahead" },
    "description": "Meeting type's row on the booking page, when it can be booked more or fewer days ahead than the default 30; count is the number of days. src/renderer/booking-settings.js"
  },
  "settings.booking.rowInterval": {
    "message": "Start times every {time}",
    "description": "Meeting type's row on the booking page, when the offered start times have their own step; time is a length such as \"15 mins\". src/renderer/booking-settings.js"
  },
  "settings.booking.rowLimit": {
    "message": { "one": "At most {count} a day", "other": "At most {count} a day" },
    "description": "Meeting type's row on the booking page, when the type has a limit of bookings per day; count is the limit. src/renderer/booking-settings.js"
  },
  "settings.booking.addType": {
    "message": "Add meeting type",
    "description": "Booking page row that adds a meeting type (up to 10). src/renderer/booking-settings.js"
  },
  "settings.booking.availability": {
    "message": "Availability",
    "description": "Booking page: group heading of hours, calendars, destination and the daily cap. src/renderer/booking-settings.js"
  },
  "settings.booking.checked": {
    "message": "Calendars checked for conflicts",
    "description": "Booking page row that leads to Settings > Calendar. src/renderer/booking-settings.js"
  },
  "settings.booking.checkedCount": {
    "message": { "one": "{count} calendar", "other": "{count} calendars" },
    "description": "Booking page: how many calendars are checked for conflicts. src/renderer/booking-settings.js"
  },
  "settings.booking.overridesCount": {
    "message": { "one": "{count} date with other hours", "other": "{count} dates with other hours" },
    "description": "Booking page: after the hours, how many dates have hours of their own. src/renderer/booking-settings.js"
  },
  "settings.booking.dailyCap": {
    "message": "Bookings per day",
    "description": "Booking page row and prompt: the most new bookings a day. src/renderer/booking-settings.js"
  },
  "settings.booking.dailyCapHelp": {
    "message": "At most this many new bookings a day, from 1 to 50.",
    "description": "Booking page: help under Bookings per day; also its error. src/renderer/booking-settings.js"
  },
  "settings.booking.page": {
    "message": "Page",
    "description": "Booking page: group heading of the page's name, texts, zone, language and link. src/renderer/booking-settings.js"
  },
  "settings.booking.intro": {
    "message": "Introduction",
    "description": "Booking page row and prompt: a short text at the top of the page. src/renderer/booking-settings.js"
  },
  "settings.booking.contact": {
    "message": "Contact line",
    "description": "Booking page row and prompt: a line shown when no times are open. src/renderer/booking-settings.js"
  },
  "settings.booking.contactHelp": {
    "message": "Shows when no times are open.",
    "description": "Booking page: help under Contact line. src/renderer/booking-settings.js"
  },
  "settings.booking.contactPlaceholder": {
    "message": "No time that works? Reply to my last email.",
    "description": "Placeholder of the contact line prompt. src/renderer/booking-settings.js"
  },
  "settings.booking.pageLanguage": {
    "message": "Page language",
    "description": "Booking page row and dialog: the page's default language. src/renderer/booking-settings.js"
  },
  "settings.booking.pageLanguageHelp": {
    "message": "Also the language of the booking link's text and of booked events' titles.",
    "description": "Booking page: help under Page language. src/renderer/booking-settings.js"
  },
  "settings.booking.saved": {
    "message": "Saved",
    "description": "Toast after a booking page change was saved. src/renderer/booking-settings.js"
  },
  "settings.booking.typeNew": {
    "message": "New meeting type",
    "description": "Title of the meeting type editor for a new type. src/renderer/booking-settings.js"
  },
  "settings.booking.typeTitle": {
    "message": "Title",
    "description": "Meeting type editor: the type's title. src/renderer/booking-settings.js"
  },
  "settings.booking.titleNeeded": {
    "message": "Give the meeting type a title.",
    "description": "Meeting type editor: error when the title is empty. src/renderer/booking-settings.js"
  },
  "settings.booking.typeSlug": {
    "message": "Name in the link",
    "description": "Meeting type editor: the last part of the type's own address. src/renderer/booking-settings.js"
  },
  "settings.booking.slugHelp": {
    "message": "Up to 40 lowercase letters, digits or hyphens, and not a reserved word.",
    "description": "Meeting type editor: error for a name in the link that isn't allowed. src/renderer/booking-settings.js"
  },
  "settings.booking.slugTaken": {
    "message": "Another meeting type already uses this name.",
    "description": "Meeting type editor: error for a name in the link another type has. src/renderer/booking-settings.js"
  },
  "settings.booking.typeLengths": {
    "message": "Available durations",
    "description": "Meeting type editor: heading over the lengths a guest can pick from on the booking page, each a toggle such as 15 min or 1 hr. src/renderer/booking-settings.js"
  },
  "settings.booking.typeLengthsHelp": {
    "message": "Guests pick one on the booking page. With one, the page shows no choice.",
    "description": "Meeting type editor: help under Available durations. src/renderer/booking-settings.js"
  },
  "settings.booking.lengthsNeeded": {
    "message": "Pick at least one duration.",
    "description": "Meeting type editor: error when no duration is selected under Available durations. src/renderer/booking-settings.js"
  },
  "settings.booking.typeDefaultLength": {
    "message": "Default duration",
    "description": "Meeting type editor: which of the available durations is selected when a guest opens the booking page. Shown when more than one is selected. src/renderer/booking-settings.js"
  },
  "settings.booking.typeDefaultLengthHelp": {
    "message": "Selected when a guest opens the page, and the length Insert my free times uses.",
    "description": "Meeting type editor: help under Default duration. Insert my free times is the composer's calendar menu item. src/renderer/booking-settings.js"
  },
  "settings.booking.typeDescription": {
    "message": "Description",
    "description": "Meeting type editor: the type's description on the page. src/renderer/booking-settings.js"
  },
  "settings.booking.location": {
    "message": "Location",
    "description": "Meeting type editor: the kind of location. src/renderer/booking-settings.js"
  },
  "settings.booking.kindMeet": {
    "message": "Google Meet",
    "description": "Location kind: a Google Meet video call. src/renderer/booking-settings.js"
  },
  "settings.booking.kindPhone": {
    "message": "Phone call",
    "description": "Location kind: a phone call. src/renderer/booking-settings.js"
  },
  "settings.booking.kindInPerson": {
    "message": "In person",
    "description": "Location kind: meeting in person. src/renderer/booking-settings.js"
  },
  "settings.booking.kindLink": {
    "message": "Meeting link",
    "description": "Location kind: a link to another video service. src/renderer/booking-settings.js"
  },
  "settings.booking.kindNone": {
    "message": "No location",
    "description": "Location kind: none. src/renderer/booking-settings.js"
  },
  "settings.booking.locationValue": {
    "message": "Details",
    "description": "Meeting type editor: the phone number, address or link of the location. src/renderer/booking-settings.js"
  },
  "settings.booking.valuePhone": {
    "message": "Phone number",
    "description": "Placeholder of the location details for a phone call. src/renderer/booking-settings.js"
  },
  "settings.booking.valueAddress": {
    "message": "Address",
    "description": "Placeholder of the location details for in person. src/renderer/booking-settings.js"
  },
  "settings.booking.valueLink": {
    "message": "Link to the meeting",
    "description": "Placeholder of the location details for a meeting link. src/renderer/booking-settings.js"
  },
  "settings.booking.locationPublic": {
    "message": "Show these details on the booking page",
    "description": "Meeting type editor checkbox: publishes the location details. src/renderer/booking-settings.js"
  },
  "settings.booking.locationPrivateHelp": {
    "message": "Otherwise only the guest's invitation has them.",
    "description": "Meeting type editor: help under the checkbox. src/renderer/booking-settings.js"
  },
  "settings.booking.locationLabel": {
    "message": "Label on the page",
    "description": "Meeting type editor: what the page says about the location. src/renderer/booking-settings.js"
  },
  "settings.booking.locationLabelPlaceholder": {
    "message": "Such as Phone call, or In person, Amsterdam",
    "description": "Placeholder of the location label. src/renderer/booking-settings.js"
  },
  "settings.booking.meetUnavailable": {
    "message": "Google Meet needs a Google calendar that allows Meet under Add bookings to.",
    "description": "Meeting type editor: why Google Meet can't be chosen. src/renderer/booking-settings.js"
  },
  "settings.booking.videoRenewOption": {
    "message": "{service} (needs renewing)",
    "description": "Meeting type editor: a Location option for a video service whose connection stopped working on this computer. service is Zoom or Microsoft Teams. src/renderer/booking-settings.js"
  },
  "settings.booking.videoOffOption": {
    "message": "{service} (not connected here)",
    "description": "Meeting type editor: the Location option of a type whose video service isn't connected on this computer. service is Zoom, Microsoft Teams or Jitsi Meet. src/renderer/booking-settings.js"
  },
  "settings.booking.videoHelp": {
    "message": "Each booking gets its own {service} link in the guest's invitation. The page shows only the label.",
    "description": "Meeting type editor: help under Location when a video service is chosen. service is Zoom, Microsoft Teams or Jitsi Meet. src/renderer/booking-settings.js"
  },
  "settings.booking.videoOtherDevice": {
    "message": "Video services are chosen on the computer that handles your bookings, where they are connected.",
    "description": "Meeting type editor: help under Location on a computer that doesn't handle bookings, so it offers no video services. src/renderer/booking-settings.js"
  },
  "settings.booking.videoNone": {
    "message": "To give each booking its own meeting link, connect Zoom, Microsoft Teams or Jitsi Meet in Settings → Video meetings.",
    "description": "Meeting type editor: help under Location while no video service is connected on this computer. src/renderer/booking-settings.js"
  },
  "settings.booking.linkHttps": {
    "message": "A meeting link starts with https://.",
    "description": "Meeting type editor: error for a link that isn't https. src/renderer/booking-settings.js"
  },
  "settings.booking.when": {
    "message": "When guests can book",
    "description": "Meeting type editor: heading of the section, open when the editor opens, with free time before and after, minimum notice, how far ahead, start times and the limit per day. src/renderer/booking-settings.js"
  },
  "settings.booking.more": {
    "message": "More options",
    "description": "Meeting type editor: folded section with Needs your approval and Hide from the page. src/renderer/booking-settings.js"
  },
  "settings.booking.bufferBefore": {
    "message": "Free time before",
    "description": "Meeting type editor: buffer before a booking. src/renderer/booking-settings.js"
  },
  "settings.booking.bufferAfter": {
    "message": "Free time after",
    "description": "Meeting type editor: buffer after a booking. src/renderer/booking-settings.js"
  },
  "settings.booking.bufferHelp": {
    "message": "Keeps time free around each booking, so guests can't book right next to your other meetings.",
    "description": "Meeting type editor: help under Free time before and Free time after, for hosts who look for buffers. src/renderer/booking-settings.js"
  },
  "settings.booking.minNotice": {
    "message": "Minimum notice",
    "description": "Meeting type editor: how long before the start a booking can be made. src/renderer/booking-settings.js"
  },
  "settings.booking.noNotice": {
    "message": "No minimum",
    "description": "Minimum notice option: none. src/renderer/booking-settings.js"
  },
  "settings.booking.horizon": {
    "message": "How far ahead",
    "description": "Meeting type editor: how many days ahead can be booked. src/renderer/booking-settings.js"
  },
  "settings.booking.slotInterval": {
    "message": "Start times every",
    "description": "Meeting type editor: the step between offered start times. src/renderer/booking-settings.js"
  },
  "settings.booking.slotSame": {
    "message": "Same as the length",
    "description": "Start times every option: the meeting's length. src/renderer/booking-settings.js"
  },
  "settings.booking.dailyLimit": {
    "message": "At most per day",
    "description": "Meeting type editor: the most bookings of this type a day. src/renderer/booking-settings.js"
  },
  "settings.booking.noLimit": {
    "message": "No limit",
    "description": "At most per day option: none. src/renderer/booking-settings.js"
  },
  "settings.booking.days": {
    "message": { "one": "{count} day", "other": "{count} days" },
    "description": "A number of days, in the meeting type editor. src/renderer/booking-settings.js"
  },
  "settings.booking.perDay": {
    "message": { "one": "{count} a day", "other": "{count} a day" },
    "description": "At most per day option; count is the number. src/renderer/booking-settings.js"
  },
  "settings.booking.confirmHelp": {
    "message": "Bookings of this type wait as requests until you accept them.",
    "description": "Meeting type editor: help under Needs your approval. src/renderer/booking-settings.js"
  },
  "settings.booking.hide": {
    "message": "Hide from the page",
    "description": "Meeting type editor checkbox. src/renderer/booking-settings.js"
  },
  "settings.booking.hideHelp": {
    "message": "Only people with its own link can book it.",
    "description": "Meeting type editor: help under Hide from the page. src/renderer/booking-settings.js"
  },
  "settings.booking.deleteType": {
    "message": "Delete meeting type",
    "description": "Meeting type editor button and question title. src/renderer/booking-settings.js"
  },
  "settings.booking.deleteTypeConfirm": {
    "message": "Delete {title}? Its link stops working.",
    "description": "Meeting type editor question; title is the type's title. src/renderer/booking-settings.js"
  },
  "settings.booking.hoursCustomToggle": {
    "message": "Use different hours for my booking page",
    "description": "Hours page switch. src/renderer/booking-settings.js"
  },
  "settings.booking.hoursCustomHelp": {
    "message": "The page offers times only in the hours below.",
    "description": "Hours page: help while the page has its own hours. src/renderer/booking-settings.js"
  },
  "settings.booking.hoursWorkingHelp": {
    "message": "Off: the page follows your working hours from Settings > Calendar: {hours}.",
    "description": "Hours page: help while the page follows the working hours; hours is such as \"Mon–Fri, 09:00–17:00\". src/renderer/booking-settings.js"
  },
  "settings.booking.weekly": {
    "message": "Weekly hours",
    "description": "Hours page: group heading of the hours per weekday. src/renderer/booking-settings.js"
  },
  "settings.booking.unavailableDay": {
    "message": "Unavailable",
    "description": "Hours page: a weekday without hours. src/renderer/booking-settings.js"
  },
  "settings.booking.addRange": {
    "message": "Add hours on {day}",
    "description": "Hours page button; day is a weekday's name. src/renderer/booking-settings.js"
  },
  "settings.booking.removeRange": {
    "message": "Remove these hours",
    "description": "Hours page button beside a range. src/renderer/booking-settings.js"
  },
  "settings.booking.rangeFrom": {
    "message": "{day}: from",
    "description": "Accessible name of a range's start field; day is a weekday or date. src/renderer/booking-settings.js"
  },
  "settings.booking.rangeTo": {
    "message": "{day}: to",
    "description": "Accessible name of a range's end field; day is a weekday or date. src/renderer/booking-settings.js"
  },
  "settings.booking.rangeInvalid": {
    "message": "Each range has to end after it starts, and ranges on one day can't overlap. At most six a day.",
    "description": "Hours page error. src/renderer/booking-settings.js"
  },
  "settings.booking.overrides": {
    "message": "Dates with other hours",
    "description": "Hours page: group heading of the date overrides. src/renderer/booking-settings.js"
  },
  "settings.booking.overridesHelp": {
    "message": "Block a day, or set other hours for one date.",
    "description": "Hours page: text above the date overrides. src/renderer/booking-settings.js"
  },
  "settings.booking.addOverride": {
    "message": "Add date",
    "description": "Hours page row and dialog title. src/renderer/booking-settings.js"
  },
  "settings.booking.overrideDate": {
    "message": "Date",
    "description": "Add date dialog: the date. src/renderer/booking-settings.js"
  },
  "settings.booking.overrideDateNeeded": {
    "message": "Pick a date from today on.",
    "description": "Add date dialog error. src/renderer/booking-settings.js"
  },
  "settings.booking.overrideBlock": {
    "message": "Block the whole day",
    "description": "Add date dialog option. src/renderer/booking-settings.js"
  },
  "settings.booking.overrideHours": {
    "message": "Other hours",
    "description": "Add date dialog option. src/renderer/booking-settings.js"
  },
  "settings.booking.blockedDay": {
    "message": "Blocked",
    "description": "Hours page: a date without any hours. src/renderer/booking-settings.js"
  },
  "settings.booking.removeOverride": {
    "message": "Remove {date}",
    "description": "Hours page button; date is such as \"Tuesday 3 November\". src/renderer/booking-settings.js"
  },
  "settings.booking.privacyTitle": {
    "message": "With your booking page on",
    "description": "Settings > Rukoo account > What's stored and shared: heading of what the server sees for a booking page. src/renderer/rukoo-account.js (privacyPage)"
  },
  "settings.booking.privacySee": {
    "message": "Your open and busy times, your meeting types and each booking as it comes in. Guests' details are stored sealed, so only your devices can read them afterwards.",
    "description": "Settings > Rukoo account > What's stored and shared: what the server sees while the booking page is on. src/renderer/rukoo-account.js (privacyPage)"
  },
  "settings.spam.add": {
    "message": "Add spam address",
    "description": "settings > spam. src/renderer/settings.js (openSettings)"
  },
  "settings.spam.empty": {
    "message": "No spam senders yet. Add one here, or choose Add to spam senders from the More actions menu in an email.",
    "description": "Settings > Mail > Spam senders: shown under the Add row while the list is empty. src/renderer/settings.js"
  },
  "settings.spam.count": {
    "message": { "one": "{count} address", "other": "{count} addresses" },
    "description": "Settings > Mail: value of the Spam senders row; count is the number of addresses on the list. src/renderer/settings.js"
  },
  "settings.sync.fifteenMinutes": {
    "message": "Every 15 minutes",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.sync.fiveMinutes": {
    "message": "Every 5 minutes",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.sync.hour": {
    "message": "Every hour",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.sync.manual": {
    "message": "Manual",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.sync.minute": {
    "message": "Every minute",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.sync.thirtyMinutes": {
    "message": "Every 30 minutes",
    "description": "settings > sync. src/renderer/settings.js"
  },
  "settings.undoSend.off": {
    "message": "Off",
    "description": "Settings > General > Undo send: choice that sends email right away, without an Undo notice. src/renderer/settings.js (UNDO_SEND)"
  },
  "settings.undoSend.seconds": {
    "message": { "one": "{count} second", "other": "{count} seconds" },
    "description": "Settings > General > Undo send: choice for how long an email waits after Send; count is 5, 10, 20 or 30. src/renderer/settings.js (UNDO_SEND)"
  },
  "settings.theme.dark": {
    "message": "Dark",
    "description": "settings > theme. src/renderer/settings.js"
  },
  "settings.theme.light": {
    "message": "Light",
    "description": "settings > theme. src/renderer/settings.js"
  },
  "settings.theme.system": {
    "message": "Follow system setting",
    "description": "settings > theme. src/renderer/settings.js"
  },
  "settings.title": {
    "message": "Settings",
    "description": "Settings: the overview's title, above the rail of sections. src/renderer/settings.js (render)"
  },
  "settings.sections.general": {
    "message": "General",
    "description": "Settings overview: the first section in the rail and its heading: tabs, setup, appearance, the tray and keyboard shortcuts. src/renderer/settings.js"
  },
  "settings.sections.accounts": {
    "message": "Accounts",
    "description": "Settings overview: section in the rail and its heading, with the Rukoo account and the email accounts. src/renderer/settings.js"
  },
  "settings.sections.mail": {
    "message": "Mail",
    "description": "Settings overview: section in the rail and its heading, with reading, writing and filtering mail. src/renderer/settings.js"
  },
  "settings.sections.calendar": {
    "message": "Calendar & booking",
    "description": "Settings overview: section in the rail and its heading, with the calendar's settings, the booking page and video meetings. src/renderer/settings.js"
  },
  "settings.sections.meetings": {
    "message": "Meetings & Voice",
    "description": "Settings overview: section in the rail and its heading, with Rukoo Voice's connection and what Rukoo does during a meeting. src/renderer/meeting-settings.js"
  },
  "settings.sections.agents": {
    "message": "Agents & phone",
    "description": "Settings overview: section in the rail and its heading, with the default agent, permissions, quick actions, the connected agents and Rukoo for Android. src/renderer/settings.js"
  },
  "settings.sections.notifications": {
    "message": "Notifications",
    "description": "Settings overview: section in the rail and its heading, with every notification, sound and badge setting. src/renderer/settings.js"
  },
  "settings.sections.about": {
    "message": "Updates & about",
    "description": "Settings overview: last section in the rail and its heading, with the update check, About Rukoo, the release notes and the setup wizard. src/renderer/settings.js"
  },
  "settings.sections.attention": {
    "message": "Needs attention",
    "description": "Settings overview: what the red dot on Accounts in the rail means, for screen readers and as its tooltip, when an email account has an error. src/renderer/settings.js"
  },
  "settings.title.short": {
    "message": "Settings",
    "description": "settings > title. src/renderer/app.js (renderSidebar); src/renderer/app.js (listAction)"
  },
  "settings.vip.add": {
    "message": "Add VIP",
    "description": "settings > vip. src/renderer/settings.js (openSettings)"
  },
  "settings.vip.empty": {
    "message": "No VIPs yet. Add a sender from the More actions menu in an email.",
    "description": "settings > vip. src/renderer/settings.js (render)"
  },
  "settings.vip.count": {
    "message": { "one": "{count} sender", "other": "{count} senders" },
    "description": "Settings > Mail: value of the VIPs row; count is the number of VIP senders. src/renderer/settings.js"
  },
  "setup.account.added": {
    "message": "{email} has been added",
    "description": "setup > account. src/renderer/setup.js (done)"
  },
  "setup.appPassword.create": {
    "message": "Create app password",
    "description": "Setup form for Google and Yahoo: link that opens the provider's app password page in the browser. Shown in the note above the password field and under a refused sign-in. src/renderer/setup.js (showLogin)"
  },
  "setup.demo.action": {
    "message": "Try a demo account first",
    "description": "setup > demo. src/renderer/setup.js (showGrid)"
  },
  "setup.chat.title": {
    "message": "Team chat",
    "description": "Heading of the team chat box under the provider grid on the first-run setup page, shown when the Rukoo account server has team chat and nobody is signed in. src/renderer/setup.js"
  },
  "setup.chat.body": {
    "message": "Got an invitation link from a colleague? Team chat works without a mail account.",
    "description": "Text of the team chat box on the first-run setup page. src/renderer/setup.js"
  },
  "setup.chat.account": {
    "message": "Sign in or create an account",
    "description": "Link button in the team chat box on the setup page: the Rukoo account form without an invitation link. src/renderer/setup.js"
  },
  "setup.chat.linkTitle": {
    "message": "Join your team's chat",
    "description": "Title of the setup step that asks for the invitation link. src/renderer/setup.js"
  },
  "setup.chat.linkHelp": {
    "message": "Paste the invitation link a colleague sent you. Next you create a Rukoo account or sign in to yours: team chat runs on it.",
    "description": "Text above the invitation link field on the setup page. src/renderer/setup.js"
  },
  "setup.chat.noLink": {
    "message": "I don't have a link",
    "description": "Link button beside Continue on the invitation link step: goes to the account form without a link. src/renderer/setup.js"
  },
  "setup.chat.continue": {
    "message": "Continue",
    "description": "Button of the invitation link step on the setup page. src/renderer/setup.js"
  },
  "setup.chat.otherServer": {
    "message": "This invitation is for {host}, and Rukoo uses {own} for team chat. You can change the server in Settings > Rukoo account.",
    "description": "Error under the invitation link field on the setup page for a link to another account server. {host}: the link's server; {own}: the server Rukoo uses. src/renderer/setup.js"
  },
  "setup.chat.signUpTitle": {
    "message": "Create a Rukoo account",
    "description": "Title of the setup step that makes a Rukoo account for team chat. src/renderer/setup.js"
  },
  "setup.chat.signInTitle": {
    "message": "Sign in to Rukoo",
    "description": "Title of the setup step that signs in to a Rukoo account for team chat. src/renderer/setup.js"
  },
  "setup.chat.accountLead": {
    "message": "Team chat runs on your Rukoo account at {host}.",
    "description": "Text at the top of the account step on the setup page, without an invitation link. {host}: the account server. src/renderer/setup.js"
  },
  "setup.chat.accountLeadLink": {
    "message": "Team chat runs on your Rukoo account at {host}. Once you are in, Rukoo opens the workspace your link invites you to.",
    "description": "Text at the top of the account step on the setup page, after an invitation link. {host}: the account server. src/renderer/setup.js"
  },
  "setup.chat.toSignIn": {
    "message": "I already have an account",
    "description": "Link button on the sign-up form of the setup page: switches to signing in. src/renderer/setup.js"
  },
  "setup.chat.toSignUp": {
    "message": "I don't have an account yet",
    "description": "Link button on the sign-in form of the setup page: switches to making an account. src/renderer/setup.js"
  },
  "setup.demo.name": {
    "message": "Demo User",
    "description": "setup > demo. src/main/engine.js"
  },
  "setup.fields.appPasswordHint": {
    "message": "App password",
    "description": "Setup form for Google and Yahoo: placeholder in the password field, which only takes an app password there. src/renderer/setup.js (showLogin)"
  },
  "setup.fields.email": {
    "message": "Email address",
    "description": "setup > fields. src/renderer/setup.js (showLogin)"
  },
  "setup.fields.emailExample": {
    "message": "name@example.com",
    "description": "setup > fields. src/renderer/settings.js (openSettings); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.hidePassword": {
    "message": "Hide password",
    "description": "Login form password visibility toggle when the password is visible."
  },
  "setup.fields.imap": {
    "message": "IMAP server",
    "description": "setup > fields. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.password": {
    "message": "Password",
    "description": "setup > fields. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.passwordHint": {
    "message": "Password or app password",
    "description": "setup > fields. src/renderer/setup.js (showLogin)"
  },
  "setup.fields.port": {
    "message": "Port",
    "description": "setup > fields. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.showPassword": {
    "message": "Show password",
    "description": "setup > fields. src/renderer/setup.js (showLogin)"
  },
  "setup.fields.smtp": {
    "message": "SMTP server",
    "description": "setup > fields. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.username": {
    "message": "Username",
    "description": "setup > fields. src/renderer/settings.js (render); src/renderer/setup.js (showLogin)"
  },
  "setup.fields.usernameHint": {
    "message": "Usually your email address",
    "description": "setup > fields. src/renderer/setup.js (showLogin)"
  },
  "setup.google.action": {
    "message": "Sign in with Google",
    "description": "setup > google. src/renderer/setup.js (showGoogle)"
  },
  "setup.google.cancelled": {
    "message": "Sign-in cancelled",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.closeTab": {
    "message": "You can close this tab.",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.failed": {
    "message": "Sign-in failed",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.help": {
    "message": "Your browser will open Google's sign-in page. Choose your account and allow Rukoo Mail to access Gmail. You will then return here automatically.",
    "description": "setup > google. src/renderer/setup.js (showGoogle)"
  },
  "setup.google.import": {
    "message": "Import sign-in file…",
    "description": "Google password form, inside Advanced: button that opens a file picker for your own Google sign-in setup (an OAuth client JSON file); also the file picker's title. src/renderer/setup.js (googleAdvanced); src/main/main.js (googleImportClient)"
  },
  "setup.google.invalidRequest": {
    "message": "Invalid request. Start sign-in again from Rukoo Mail.",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.passwordMode": {
    "message": "Use an app password",
    "description": "setup > google. src/renderer/setup.js (showGoogle)"
  },
  "setup.google.ready": {
    "message": "Google sign-in is ready",
    "description": "setup > google. src/renderer/setup.js (openSetup)"
  },
  "setup.google.return": {
    "message": "You can close this tab and return to Rukoo Mail.",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.signedIn": {
    "message": "Signed in to Google",
    "description": "setup > google. src/renderer/settings.js (openSettings)"
  },
  "setup.google.success": {
    "message": "You are signed in",
    "description": "setup > google. src/main/google.js"
  },
  "setup.google.title": {
    "message": "Sign in to Google",
    "description": "setup > google. src/renderer/setup.js (showGoogle)"
  },
  "setup.google.unavailable": {
    "message": "Google sign-in through your browser isn't set up in this copy of Rukoo, so it asks for an app password.",
    "description": "Google password form, inside Advanced (setup.google.advanced): why the form asks for an app password instead of opening the browser. src/renderer/setup.js (googleAdvanced)"
  },
  "setup.google.wait": {
    "message": "Waiting for sign-in in your browser...",
    "description": "setup > google. src/renderer/setup.js (showGoogle)"
  },
  "setup.google.waitToast": {
    "message": "Sign in through your browser...",
    "description": "setup > google. src/renderer/settings.js (openSettings)"
  },
  "setup.language.label": {
    "message": "Language",
    "description": "First-run provider picker: interface language selection."
  },
  "setup.manual.action": {
    "message": "Manual setup",
    "description": "setup > manual. Shared interface label."
  },
  "setup.providers.exchange.note": {
    "message": "Enter the IMAP and SMTP servers for your Exchange environment.",
    "description": "setup > providers > exchange. src/main/providers.js"
  },
  "setup.providers.google.note": {
    "message": "Gmail only accepts an app password here, not your normal Google password. Create one in your Google account and enter it below. IMAP must be enabled in Gmail.",
    "description": "Google password form: the note above the password field, followed by the Create app password link. src/main/providers.js; src/renderer/setup.js (showLogin)"
  },
  "setup.providers.office365.note": {
    "message": "Your administrator must enable IMAP and SMTP AUTH for your mailbox.",
    "description": "setup > providers > office365. src/main/providers.js"
  },
  "setup.providers.other.label": {
    "message": "Other server",
    "description": "Setup page and the wizard's Email step: the tile for any other mail server, set up with IMAP and SMTP. src/main/providers.js"
  },
  "setup.providers.other.note": {
    "message": "Rukoo fills in the servers from your address. Check them under Manual setup.",
    "description": "Sign-in form under the Other server tile: note under the password field. Manual setup is the link that shows the server fields (setup.manual.action). src/main/providers.js"
  },
  "setup.providers.outlook.note": {
    "message": "Only works if your account allows IMAP with a password or app password.",
    "description": "setup > providers > outlook. src/main/providers.js"
  },
  "setup.providers.yahoo.note": {
    "message": "Yahoo Mail only accepts an app password here, not your normal Yahoo password. Create one under Account security and enter it below.",
    "description": "Yahoo password form: the note above the password field, followed by the Create app password link to Yahoo's Account security page. src/main/providers.js; src/renderer/setup.js (showLogin)"
  },
  "setup.signIn.action": {
    "message": "Sign in",
    "description": "setup > signIn. src/renderer/setup.js (showLogin); src/renderer/setup.js (openSetup)"
  },
  "setup.signIn.pending": {
    "message": "Signing in...",
    "description": "setup > signIn. Setup login form: progress label while connecting to the account."
  },
  "setup.signIn.title": {
    "message": "Sign in to {provider}",
    "description": "setup > signIn. Provider login form heading; provider is a provider display name."
  },
  "errors.credentials.linuxKeyring": {
    "message": "Rukoo cannot securely save credentials. Install and unlock GNOME Keyring or KWallet, then restart Rukoo and try again.",
    "description": "src/main/secrets.js: account or agent credential save error when Linux has no secure system keyring. No parameters."
  },
  "settings.general.mailtoMacHelp": {
    "message": "Open email links from your browser and other apps in Rukoo. macOS may ask you to confirm the change.",
    "description": "macOS email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "settings.general.mailtoMacUnavailable": {
    "message": "Move Rukoo Mail to Applications and open it there to use it for email links.",
    "description": "macOS email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "settings.general.mailtoMacFailed": {
    "message": "Could not set the default email app. Open Apple Mail, choose Mail > Settings > General, then select Rukoo Mail as the default email reader.",
    "description": "macOS email-link integration in Settings > General. src/renderer/settings.js and src/main/main.js."
  },
  "errors.credentials.macKeychain": {
    "message": "Rukoo cannot securely save credentials. Unlock your login keychain in Keychain Access, then restart Rukoo and try again.",
    "description": "macOS credential storage error. src/main/secrets.js."
  },
  "native.menu.view": {"message": "View", "description": "Native macOS View menu, src/main/desktop.js (macMenu)."},
  "native.menu.zoomIn": {"message": "Zoom in", "description": "Native macOS View menu, src/main/desktop.js (macMenu)."},
  "native.menu.zoomOut": {"message": "Zoom out", "description": "Native macOS View menu, src/main/desktop.js (macMenu)."},
  "native.menu.actualSize": {"message": "Actual size", "description": "Native macOS View menu, src/main/desktop.js (macMenu)."},
  "native.menu.edit": {
    "message": "Edit",
    "description": "macOS native Edit menu command. src/main/main.js."
  },
  "native.menu.undo": {
    "message": "Undo",
    "description": "macOS native Edit menu command. src/main/main.js."
  },
  "native.menu.redo": {
    "message": "Redo",
    "description": "macOS native Edit menu command. src/main/main.js."
  },
  "native.menu.selectAll": {
    "message": "Select all",
    "description": "macOS native Edit menu command. src/main/main.js."
  },
  "settings.general.macMenuBarIcon": {
    "message": "Show menu bar icon",
    "description": "macOS Settings > General: optional menu bar icon and minimize behavior. src/renderer/settings.js."
  },
  "settings.general.macMenuBarIconHelp": {
    "message": "Add Rukoo to the menu bar. Closing the window always keeps Rukoo running; reopen it from the Dock. Press ⌘+Q to quit. Turning this off also turns off minimizing to the menu bar.",
    "description": "macOS Settings > General: optional menu bar icon and minimize behavior. src/renderer/settings.js."
  },
  "settings.general.macMinimize": {
    "message": "Minimize to menu bar",
    "description": "macOS Settings > General: optional menu bar icon and minimize behavior. src/renderer/settings.js."
  },
  "settings.general.macMinimizeHelp": {
    "message": "Hide the minimized window and show a menu bar icon. Reopen Rukoo from that icon or the Dock.",
    "description": "macOS Settings > General: optional menu bar icon and minimize behavior. src/renderer/settings.js."
  },
  "settings.general.macZoomHelp": {
    "message": "Use ⌘+Plus and ⌘+Minus. ⌘+0 goes back to 100%.",
    "description": "macOS Settings > General: explanation below Zoom, naming the keyboard shortcuts. Replaces settings.general.zoomHelp on a Mac, where the mouse wheel doesn't zoom. src/renderer/settings.js (zoomRow)"
  },
  "setup.title": {
    "message": "Set up email",
    "description": "Plain setup page (Add account, and the first-run page where the wizard is off): title over the provider tiles. src/renderer/setup.js (showGrid)"
  },
  "setup.wizard.calendar.accountNone": {
    "message": "This email account brings no calendar by itself. Choose A CalDAV calendar to add its calendar server.",
    "description": "First-run setup wizard, Calendar step: help under From your email account when the account added signs in with a password and has no calendar server, so it gives no calendar. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldavNeeded": {
    "message": "Enter the calendar server's address, or choose From your email account.",
    "description": "First-run setup wizard, Calendar step: error after Continue with A CalDAV calendar chosen and no address. src/renderer/setup.js"
  },
  "setup.wizard.ready.noCalendar": {
    "message": "No calendar server yet",
    "description": "First-run setup wizard, Ready step: value of the Calendar row when the email account added has no calendar of its own and no CalDAV server. src/renderer/setup.js"
  },
  "setup.signIn.otherTitle": {
    "message": "Connect your mail server",
    "description": "Setup page and the wizard's Email step: title of the sign-in form under the Other server tile, which names no company. src/renderer/setup.js (loginTitle)"
  },
  "setup.appPassword.refused": {
    "message": "{provider} turned down this password.",
    "description": "Setup form for Google and Yahoo: error after the provider refused the password. The note above the field already says to use an app password and links to the page, so this line stays short. {provider}: Google or Yahoo. src/renderer/setup.js (submit)"
  },
  "setup.google.advanced": {
    "message": "Advanced: use your own Google sign-in setup",
    "description": "Google password form when this copy of Rukoo has no Google OAuth client: the collapsed row under the form that opens the import. src/renderer/setup.js (googleAdvanced)"
  },
  "setup.google.importHelp": {
    "message": "Have your own Google sign-in setup? Import its file, and Rukoo signs in through your browser.",
    "description": "Google password form, inside Advanced: what the import button does. The file is a Google OAuth client (JSON). src/renderer/setup.js (googleAdvanced)"
  },
  "setup.google.guide": {
    "message": "Setup guide",
    "description": "Google password form, inside Advanced: link to the help center page that explains how to set up your own Google sign-in. Opens in the browser. src/renderer/setup.js (googleAdvanced)"
  },
  "settings.video.advanced": {
    "message": "Advanced",
    "description": "Settings > Video meetings: toggle on the row of Zoom or Teams when this copy of Rukoo has no sign-in setup for it; opens a row with the import. src/renderer/video-settings.js"
  },
  "settings.video.ownSetup": {
    "message": "Have your own {service} sign-in setup? Import its file. The guide says what it needs.",
    "description": "Settings > Video meetings: text of the row Advanced opens under Zoom or Teams. The file is an OAuth client file (JSON) from whoever registered Rukoo with the service. service is Zoom or Microsoft Teams. src/renderer/video-settings.js"
  },
  "settings.video.guide": {
    "message": "Setup guide",
    "description": "Settings > Video meetings: link beside the import under Advanced; opens the help center page on video services in the browser. src/renderer/video-settings.js"
  },
  "setup.wizard.title": {
    "message": "Set up Rukoo",
    "description": "First-run setup wizard: accessible name of the step list on the left. src/renderer/setup.js (startWizard)"
  },
  "setup.wizard.stepOf": {
    "message": "Step {step} of {count}",
    "description": "First-run setup wizard: progress line over the step in a narrow window, where the step list is hidden, followed by the step's name. src/renderer/setup.js (render)"
  },
  "setup.wizard.next": {
    "message": "Continue",
    "description": "First-run setup wizard: the footer's primary button that goes to the next step. src/renderer/setup.js (render)"
  },
  "setup.wizard.skip": {
    "message": "Skip for now",
    "description": "First-run setup wizard: quiet footer button on the Email, Calendar, Rukoo account and Agent steps: goes on without setting this up. src/renderer/setup.js (render)"
  },
  "setup.wizard.steps.welcome": {
    "message": "Welcome",
    "description": "First-run setup wizard: name of the first step in the step list. src/renderer/setup.js"
  },
  "setup.wizard.steps.modules": {
    "message": "What you'll use",
    "description": "First-run setup wizard: name of the step where you pick Mail, Calendar, Meetings, Team chat and Agent chat. src/renderer/setup.js"
  },
  "setup.wizard.steps.mail": {
    "message": "Email",
    "description": "First-run setup wizard: name of the step that connects an email account. src/renderer/setup.js"
  },
  "setup.wizard.steps.calendar": {
    "message": "Calendar",
    "description": "First-run setup wizard: name of the step about the calendar and the booking page. src/renderer/setup.js"
  },
  "setup.wizard.steps.account": {
    "message": "Rukoo account",
    "description": "First-run setup wizard: name of the step about the Rukoo account (team chat, booking page, sync). src/renderer/setup.js"
  },
  "setup.wizard.steps.agent": {
    "message": "Agent",
    "description": "First-run setup wizard: name of the step that picks the agent for the chat panel. src/renderer/setup.js"
  },
  "setup.wizard.steps.voice": {
    "message": "Rukoo Voice",
    "description": "First-run setup wizard: name of the step that installs Rukoo Voice, the companion app for meetings and dictation. src/renderer/setup.js"
  },
  "setup.wizard.steps.ready": {
    "message": "Ready",
    "description": "First-run setup wizard: name of the last step, the recap with Open Rukoo. src/renderer/setup.js"
  },
  "setup.wizard.welcome.title": {
    "message": "Welcome to Rukoo",
    "description": "First-run setup wizard, Welcome step: title. src/renderer/setup.js"
  },
  "setup.wizard.welcome.lead": {
    "message": "Mail, calendar, meetings and team chat in one window, with your own agent beside them. Set up only what you use; the rest stays out of sight.",
    "description": "First-run setup wizard, Welcome step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.welcome.themeSystem": {
    "message": "System",
    "description": "First-run setup wizard, Welcome step: theme choice that follows the computer's light or dark setting, beside Dark and Light. Short: it sits in a segmented control. src/renderer/setup.js"
  },
  "setup.wizard.welcome.start": {
    "message": "Get started",
    "description": "First-run setup wizard, Welcome step: the primary button. src/renderer/setup.js"
  },
  "setup.wizard.welcome.demo": {
    "message": "Try it with sample data",
    "description": "First-run setup wizard, Welcome step: quiet button that adds the demo account and opens Rukoo at once, skipping the rest. src/renderer/setup.js"
  },
  "setup.wizard.welcome.signIn": {
    "message": "I have a Rukoo account",
    "description": "First-run setup wizard, Welcome step: quiet button that goes straight to the Rukoo account step to sign in. src/renderer/setup.js"
  },
  "setup.wizard.welcome.openSource": {
    "message": "Open source",
    "description": "First-run setup wizard, Welcome step: first of three short facts at the bottom. src/renderer/setup.js"
  },
  "setup.wizard.welcome.noAccount": {
    "message": "Mail works without a Rukoo account",
    "description": "First-run setup wizard, Welcome step: second short fact at the bottom. src/renderer/setup.js"
  },
  "setup.wizard.welcome.later": {
    "message": "Change anything later in Settings",
    "description": "First-run setup wizard, Welcome step: third short fact at the bottom. src/renderer/setup.js"
  },
  "setup.wizard.modules.title": {
    "message": "What will you use Rukoo for?",
    "description": "First-run setup wizard, What you'll use step: title. src/renderer/setup.js"
  },
  "setup.wizard.modules.lead": {
    "message": "Your choices decide which tabs the title bar shows. Leave out what you don't need.",
    "description": "First-run setup wizard, What you'll use step: text under the title. The choices are saved as the tabs in Settings > General > Tabs. src/renderer/setup.js"
  },
  "setup.wizard.modules.mail.title": {
    "message": "Mail",
    "description": "First-run setup wizard, What you'll use step: title of the Mail card. src/renderer/setup.js"
  },
  "setup.wizard.modules.mail.desc": {
    "message": "Gmail, Outlook.com, Microsoft 365, Yahoo, Exchange or any IMAP account.",
    "description": "First-run setup wizard, What you'll use step: text of the Mail card. src/renderer/setup.js"
  },
  "setup.wizard.modules.calendar.title": {
    "message": "Calendar and booking",
    "description": "First-run setup wizard, What you'll use step: title of the Calendar card, which also covers the booking page. src/renderer/setup.js"
  },
  "setup.wizard.modules.calendar.desc": {
    "message": "Your schedule and invitations, with a booking page if people should pick a time with you.",
    "description": "First-run setup wizard, What you'll use step: text of the Calendar card. src/renderer/setup.js"
  },
  "setup.wizard.modules.meeting.title": {
    "message": "Meetings and dictation",
    "description": "First-run setup wizard, What you'll use step: title of the Meetings card (the Meet tab, recorded by Rukoo Voice). src/renderer/setup.js"
  },
  "setup.wizard.modules.meeting.desc": {
    "message": "Live transcripts with speaker names, screen capture and push-to-talk dictation in any app.",
    "description": "First-run setup wizard, What you'll use step: text of the Meetings card. src/renderer/setup.js"
  },
  "setup.wizard.modules.meeting.needs": {
    "message": "Needs Rukoo Voice",
    "description": "First-run setup wizard, What you'll use step: small label on the Meetings card. src/renderer/setup.js"
  },
  "setup.wizard.modules.chat.title": {
    "message": "Team chat",
    "description": "First-run setup wizard, What you'll use step: title of the Team chat card. src/renderer/setup.js"
  },
  "setup.wizard.modules.chat.desc": {
    "message": "Workspaces and channels with your team, on desktop, phone and the web. A workspace's host can read its messages.",
    "description": "First-run setup wizard, What you'll use step: text of the Team chat card. Says plainly that team chat isn't end-to-end encrypted against the workspace's host. src/renderer/setup.js"
  },
  "setup.wizard.modules.chat.needs": {
    "message": "Needs a Rukoo account",
    "description": "First-run setup wizard, What you'll use step: small label on the Team chat card. src/renderer/setup.js"
  },
  "setup.wizard.modules.chat.missing": {
    "message": "Not on your Rukoo server",
    "description": "First-run setup wizard, What you'll use step: small label on the Team chat card when the account server has no team chat; the card can't be picked then. src/renderer/setup.js"
  },
  "setup.wizard.modules.agent.title": {
    "message": "Agent chat",
    "description": "First-run setup wizard, What you'll use step: title of the Agent chat card (the chat panel). src/renderer/setup.js"
  },
  "setup.wizard.modules.agent.desc": {
    "message": "Claude Code, Codex, Hermes or OpenClaw beside your mail, calendar and meetings. You choose what it may do on its own.",
    "description": "First-run setup wizard, What you'll use step: text of the Agent chat card. src/renderer/setup.js"
  },
  "setup.wizard.modules.preview": {
    "message": "Your title bar",
    "description": "First-run setup wizard, What you'll use step: caption of the preview of the title bar under the cards. src/renderer/setup.js"
  },
  "setup.wizard.modules.previewSub": {
    "message": "Changes as you choose",
    "description": "First-run setup wizard, What you'll use step: right side of the preview's caption. src/renderer/setup.js"
  },
  "setup.wizard.modules.search": {
    "message": "Search",
    "description": "First-run setup wizard, What you'll use step: the search field drawn in the title bar preview. src/renderer/setup.js"
  },
  "setup.wizard.modules.hint": {
    "message": "Anything you leave out, you can turn on later in Settings.",
    "description": "First-run setup wizard, What you'll use step: line under the preview. src/renderer/setup.js"
  },
  "setup.wizard.modules.none": {
    "message": "Pick at least one to continue.",
    "description": "First-run setup wizard, What you'll use step: line under the preview when nothing is picked; Continue is off then. src/renderer/setup.js"
  },
  "setup.wizard.mail.title": {
    "message": "Connect your email",
    "description": "First-run setup wizard, Email step: title. src/renderer/setup.js"
  },
  "setup.wizard.mail.lead": {
    "message": "Pick where your mail lives. You sign in on the next screen.",
    "description": "First-run setup wizard, Email step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.mail.leadNoTab": {
    "message": "Calendar and meetings run on an email account. Pick where yours lives; the Mail tab stays hidden.",
    "description": "First-run setup wizard, Email step: text under the title when Mail wasn't picked but Calendar or Meetings was. src/renderer/setup.js"
  },
  "setup.wizard.mail.provider": {
    "message": "Where your mail lives",
    "description": "First-run setup wizard, Email step: accessible name of the six provider tiles. src/renderer/setup.js"
  },
  "setup.wizard.mail.pickFirst": {
    "message": "Pick where your mail lives, or skip this step.",
    "description": "First-run setup wizard, Email step: error after Continue with no provider tile picked. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.google": {
    "message": "Google's sign-in page opens in your browser.",
    "description": "First-run setup wizard, Email step: note under the address with the Google tile picked, when this copy of Rukoo can sign in to Google through the browser. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.googlePassword": {
    "message": "Gmail takes an app password here. Rukoo links to the page where you make one.",
    "description": "First-run setup wizard, Email step: note under the address with the Google tile picked, when this copy of Rukoo has no Google browser sign-in. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.office365": {
    "message": "Your administrator must allow IMAP and SMTP for your mailbox.",
    "description": "First-run setup wizard, Email step: note under the address with the Microsoft 365 tile picked. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.outlook": {
    "message": "Works when your account allows IMAP with a password or an app password.",
    "description": "First-run setup wizard, Email step: note under the address with the Outlook.com tile picked. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.yahoo": {
    "message": "Yahoo only takes an app password. Rukoo links to the page where you make one.",
    "description": "First-run setup wizard, Email step: note under the address with the Yahoo tile picked. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.exchange": {
    "message": "You enter your IMAP and SMTP servers on the next screen.",
    "description": "First-run setup wizard, Email step: note under the address with the Exchange tile picked. src/renderer/setup.js"
  },
  "setup.wizard.mail.notes.other": {
    "message": "Rukoo fills in the servers from your address. You can check them under Manual setup.",
    "description": "First-run setup wizard, Email step: note under the address with the Other server tile picked. Manual setup is the link on the next screen (setup.manual.action). src/renderer/setup.js"
  },
  "setup.wizard.mail.connected": {
    "message": "Connected: {email}",
    "description": "First-run setup wizard, Email step: the account added, when you come back to the step. src/renderer/setup.js"
  },
  "setup.wizard.mail.inbox": {
    "message": "Your inbox",
    "description": "First-run setup wizard, Email step: heading of the choice between one inbox and inbox categories. src/renderer/setup.js"
  },
  "setup.wizard.mail.classic": {
    "message": "One inbox",
    "description": "First-run setup wizard, Email step: inbox choice without categories; also the recap's value for it. src/renderer/setup.js"
  },
  "setup.wizard.mail.classicHint": {
    "message": "Everything in one list, newest first.",
    "description": "First-run setup wizard, Email step: help under One inbox. src/renderer/setup.js"
  },
  "setup.wizard.mail.categoriesHint": {
    "message": "{names} under Inbox. Rukoo never moves or labels your mail.",
    "description": "First-run setup wizard, Email step: help under Inbox categories. {names}: the five category names, as a list. src/renderer/setup.js"
  },
  "setup.wizard.mail.sorting": {
    "message": "How Rukoo sorts",
    "description": "First-run setup wizard, Email step: accessible name of the choice between rules only and rules with Jev. src/renderer/setup.js"
  },
  "setup.wizard.mail.rulesHint": {
    "message": "Sorts by sender and headers. Nothing leaves this computer.",
    "description": "First-run setup wizard, Email step: help under Rules only. src/renderer/setup.js"
  },
  "setup.wizard.mail.jev": {
    "message": "Rules and Jev",
    "description": "First-run setup wizard, Email step: sorting choice that adds Jev, TypeSafe's sorting model, for mail the rules aren't sure about. src/renderer/setup.js"
  },
  "setup.wizard.mail.jevHint": {
    "message": "Jev, TypeSafe's sorting model, reads the mail Rukoo isn't sure about. Needs your TypeSafe key; TypeSafe charges for what you use.",
    "description": "First-run setup wizard, Email step: help under Rules and Jev. src/renderer/setup.js"
  },
  "setup.wizard.calendar.title": {
    "message": "Calendar and booking",
    "description": "First-run setup wizard, Calendar step: title. src/renderer/setup.js"
  },
  "setup.wizard.calendar.lead": {
    "message": "Choose where your calendar comes from, and whether people can book time with you.",
    "description": "First-run setup wizard, Calendar step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.calendar.source": {
    "message": "Calendar",
    "description": "First-run setup wizard, Calendar step: heading of the choice of where the calendar comes from. src/renderer/setup.js"
  },
  "setup.wizard.calendar.account": {
    "message": "From your email account",
    "description": "First-run setup wizard, Calendar step: calendar source choice; also the recap's value for it. src/renderer/setup.js"
  },
  "setup.wizard.calendar.accountHint": {
    "message": "Rukoo shows the calendars of the account you connect.",
    "description": "First-run setup wizard, Calendar step: help under From your email account. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldav": {
    "message": "A CalDAV calendar",
    "description": "First-run setup wizard, Calendar step: calendar source choice with a server address field. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldavHint": {
    "message": "iCloud, Fastmail, Nextcloud or another CalDAV server. Rukoo signs in with your email account's username and password.",
    "description": "First-run setup wizard, Calendar step: help under A CalDAV calendar, with an email account that signs in with a password. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldavNoAccount": {
    "message": "Connect an email account with a password first; Rukoo signs in to the calendar with it.",
    "description": "First-run setup wizard, Calendar step: help under A CalDAV calendar when no email account was connected, or it has no password; the choice is off then. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldavGoogle": {
    "message": "Not for a Google account: its calendar comes with Google sign-in.",
    "description": "First-run setup wizard, Calendar step: help under A CalDAV calendar when the connected account is Google's; the choice is off then. src/renderer/setup.js"
  },
  "setup.wizard.calendar.caldavPlaceholder": {
    "message": "For example caldav.example.com",
    "description": "First-run setup wizard, Calendar step: placeholder of the calendar server field. src/renderer/setup.js"
  },
  "setup.wizard.calendar.bookingOff": {
    "message": "Calendar only",
    "description": "First-run setup wizard, Calendar step: choice without a booking page. src/renderer/setup.js"
  },
  "setup.wizard.calendar.bookingOffHint": {
    "message": "Your schedule and invitations.",
    "description": "First-run setup wizard, Calendar step: help under Calendar only. src/renderer/setup.js"
  },
  "setup.wizard.calendar.bookingOn": {
    "message": "Calendar and booking page",
    "description": "First-run setup wizard, Calendar step: choice with a booking page; it adds the Rukoo account step. src/renderer/setup.js"
  },
  "setup.wizard.calendar.bookingOnHint": {
    "message": "People pick a free time on your page. Needs a Rukoo account.",
    "description": "First-run setup wizard, Calendar step: help under Calendar and booking page. src/renderer/setup.js"
  },
  "setup.wizard.account.title": {
    "message": "Your Rukoo account",
    "description": "First-run setup wizard, Rukoo account step: title. src/renderer/setup.js"
  },
  "setup.wizard.account.lead": {
    "message": "Team chat and your booking page run on a Rukoo account. Mail never needs one.",
    "description": "First-run setup wizard, Rukoo account step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.account.needs": {
    "message": "Needed for: {list}",
    "description": "First-run setup wizard, Rukoo account step: line under the lead that says what the account is for. {list}: Team chat, Booking page and Same categories on every device, as far as chosen, joined as a list. src/renderer/setup.js"
  },
  "setup.wizard.account.needChat": {
    "message": "Team chat",
    "description": "First-run setup wizard, Rukoo account step: small label after \"Needed for\". src/renderer/setup.js"
  },
  "setup.wizard.account.needBooking": {
    "message": "Booking page",
    "description": "First-run setup wizard, Rukoo account step: small label after \"Needed for\". src/renderer/setup.js"
  },
  "setup.wizard.account.needSync": {
    "message": "Same categories on every device",
    "description": "First-run setup wizard, Rukoo account step: small label after \"Needed for\", with inbox categories picked. src/renderer/setup.js"
  },
  "setup.wizard.account.e2eText": {
    "message": "Rukoo encrypts your account data on this device with a key only your devices have. The server never sees your mail, senders or category names.",
    "description": "First-run setup wizard, Rukoo account step: privacy note after \"End-to-end encrypted.\" (whatsNew.account.e2e). src/renderer/setup.js"
  },
  "setup.wizard.account.chatTitle": {
    "message": "Team chat works differently:",
    "description": "First-run setup wizard, Rukoo account step: start of the privacy note on team chat, in bold, followed by setup.wizard.account.chatText. src/renderer/setup.js"
  },
  "setup.wizard.account.chatText": {
    "message": "the host of a workspace can read its messages, and agents in a channel pass what they read on to the system that runs them.",
    "description": "First-run setup wizard, Rukoo account step: rest of the privacy note on team chat, after setup.wizard.account.chatTitle. Starts lowercase. src/renderer/setup.js"
  },
  "setup.wizard.account.bookingTitle": {
    "message": "Your booking page is public:",
    "description": "First-run setup wizard, Rukoo account step: start of the privacy note on the booking page, in bold, followed by setup.wizard.account.bookingText. src/renderer/setup.js"
  },
  "setup.wizard.account.bookingText": {
    "message": "the server keeps your name, meeting types and busy times, without titles, so people can book while your computers are off.",
    "description": "First-run setup wizard, Rukoo account step: rest of the privacy note on the booking page, after setup.wizard.account.bookingTitle. Starts lowercase. See docs/booking.md, What the server sees and keeps. src/renderer/setup.js"
  },
  "setup.wizard.account.link": {
    "message": "Join with an invitation link",
    "description": "First-run setup wizard, Rukoo account step: choice for someone with a team chat invitation link. src/renderer/setup.js"
  },
  "setup.wizard.account.linkHint": {
    "message": "Paste the link a colleague sent you. You make your account or sign in after it.",
    "description": "First-run setup wizard, Rukoo account step: help under Join with an invitation link. src/renderer/setup.js"
  },
  "setup.wizard.account.createHint": {
    "message": "Free. If you forget your password, only your recovery key gets you back in.",
    "description": "First-run setup wizard, Rukoo account step: help under Create a Rukoo account on a server that takes new accounts without an invite code. src/renderer/setup.js"
  },
  "setup.wizard.account.local": {
    "message": "Not now",
    "description": "First-run setup wizard, Rukoo account step: choice to go on without a Rukoo account. src/renderer/setup.js"
  },
  "setup.wizard.account.localHint": {
    "message": "Team chat and the booking page stay off. You can add an account later in Settings.",
    "description": "First-run setup wizard, Rukoo account step: help under Not now. src/renderer/setup.js"
  },
  "setup.wizard.account.signedInHelp": {
    "message": "Team chat, your booking page and your categories use this account.",
    "description": "First-run setup wizard, Rukoo account step: line under \"Signed in as\" once signed in. src/renderer/setup.js"
  },
  "setup.wizard.account.joined": {
    "message": "Rukoo opens the workspace your link invites you to.",
    "description": "First-run setup wizard, Rukoo account step and Ready step: line under \"Signed in as\" after an invitation link came along. src/renderer/setup.js"
  },
  "setup.wizard.agent.title": {
    "message": "Connect your agent",
    "description": "First-run setup wizard, Agent step: title. src/renderer/setup.js"
  },
  "setup.wizard.agent.lead": {
    "message": "Rukoo doesn't come with an agent of its own. Connect one you use, and it works beside your mail, calendar and meetings.",
    "description": "First-run setup wizard, Agent step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.agent.here": {
    "message": "On this computer",
    "description": "First-run setup wizard, Agent step: heading over Claude Code and Codex. src/renderer/setup.js"
  },
  "setup.wizard.agent.server": {
    "message": "On a server",
    "description": "First-run setup wizard, Agent step: heading over Hermes and OpenClaw. src/renderer/setup.js"
  },
  "setup.wizard.agent.found": {
    "message": "Found",
    "description": "First-run setup wizard, Agent step: pill beside Claude Code or Codex when Rukoo found the program on this computer. src/renderer/setup.js"
  },
  "setup.wizard.agent.notFound": {
    "message": "Not found",
    "description": "First-run setup wizard, Agent step: pill beside Claude Code or Codex when Rukoo didn't find the program on this computer. src/renderer/setup.js"
  },
  "setup.wizard.agent.local": {
    "message": "Rukoo runs it in the background, with Rukoo's tools.",
    "description": "First-run setup wizard, Agent step: help under Claude Code and Codex. src/renderer/setup.js"
  },
  "setup.wizard.agent.install": {
    "message": "Install it first; Rukoo finds it by itself afterwards.",
    "description": "First-run setup wizard, Agent step: help under Claude Code or Codex when it isn't on this computer. src/renderer/setup.js"
  },
  "setup.wizard.agent.serverHint": {
    "message": "You add the server's address and a token in Settings.",
    "description": "First-run setup wizard, Agent step: help under Hermes and OpenClaw. src/renderer/setup.js"
  },
  "setup.wizard.agent.later": {
    "message": "Set up later",
    "description": "First-run setup wizard, Agent step: choice to pick no agent now; also the recap's value for it. src/renderer/setup.js"
  },
  "setup.wizard.agent.laterHint": {
    "message": "The chat panel shows how to connect one.",
    "description": "First-run setup wizard, Agent step: help under Set up later. src/renderer/setup.js"
  },
  "setup.wizard.agent.autonomy": {
    "message": "What may it do on its own?",
    "description": "First-run setup wizard, Agent step: heading of the permission level choice. src/renderer/setup.js"
  },
  "setup.wizard.agent.ask": {
    "message": "Ask before every action",
    "description": "First-run setup wizard, Agent step: permission level Ask. src/renderer/setup.js"
  },
  "setup.wizard.agent.askHint": {
    "message": "It asks you before each change it makes.",
    "description": "First-run setup wizard, Agent step: help under Ask before every action. src/renderer/setup.js"
  },
  "setup.wizard.agent.recommended": {
    "message": "Recommended",
    "description": "First-run setup wizard, Agent step: pill beside Ask before every action. src/renderer/setup.js"
  },
  "setup.wizard.agent.auto": {
    "message": "Ask before sending or deleting",
    "description": "First-run setup wizard, Agent step: permission level Auto (src/main/agents/permission.js). src/renderer/setup.js"
  },
  "setup.wizard.agent.autoHint": {
    "message": "Archives, moves, marks and stars mail and adds events without guests to your calendar on its own. Asks before deleting anything and before anything other people see.",
    "description": "First-run setup wizard, Agent step: help under Ask before sending or deleting, which is the Auto level of permission.js. src/renderer/setup.js"
  },
  "setup.wizard.agent.full": {
    "message": "Full permission, which never asks, is only in Settings.",
    "description": "First-run setup wizard, Agent step: line under the permission choice. src/renderer/setup.js"
  },
  "setup.wizard.voice.title": {
    "message": "Install Rukoo Voice",
    "description": "First-run setup wizard, Rukoo Voice step: title. src/renderer/setup.js"
  },
  "setup.wizard.voice.lead": {
    "message": "Meetings and dictation run in Rukoo Voice, a small companion app. Install it once; Rukoo finds it on its own.",
    "description": "First-run setup wizard, Rukoo Voice step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.keepsTitle": {
    "message": "Keeps recording",
    "description": "First-run setup wizard, Rukoo Voice step: first of four reasons Voice is a separate app. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.keepsText": {
    "message": "A separate recorder writes to disk as it goes, so a crash or closing Rukoo never costs the meeting.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the first reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.localTitle": {
    "message": "Transcribes here if you want",
    "description": "First-run setup wizard, Rukoo Voice step: second reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.localText": {
    "message": "Use a local speech model, or a provider with your own key.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the second reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.pttTitle": {
    "message": "Push-to-talk in every app",
    "description": "First-run setup wizard, Rukoo Voice step: third reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.pttText": {
    "message": "Hold a key, speak and let go. The text lands where your cursor is.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the third reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.connectsTitle": {
    "message": "Connects by itself",
    "description": "First-run setup wizard, Rukoo Voice step: fourth reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.why.connectsText": {
    "message": "Voice leaves its address in a file only your account can read. Rukoo picks it up.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the fourth reason. src/renderer/setup.js"
  },
  "setup.wizard.voice.osLabel": {
    "message": "Instructions for",
    "description": "First-run setup wizard, Rukoo Voice step: accessible name of the choice between Windows, macOS and Linux. src/renderer/setup.js"
  },
  "setup.wizard.voice.thisComputer": {
    "message": "This computer: {os}",
    "description": "First-run setup wizard, Rukoo Voice step: the system Rukoo runs on, beside the system choice. {os}: Windows, macOS or Linux. src/renderer/setup.js"
  },
  "setup.wizard.voice.win1Title": {
    "message": "Download and run the installer.",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: step 1, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.win1Text": {
    "message": "If Windows shows \"Windows protected your PC\", choose More info, then Run anyway.",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: step 1 after the bold part. Quotes Windows SmartScreen; use the labels Windows shows in this language. src/renderer/setup.js"
  },
  "setup.wizard.voice.win2Title": {
    "message": "Open Rukoo Voice and allow the microphone.",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: step 2, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.win2Text": {
    "message": "It lives in the tray.",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: step 2 after the bold part. src/renderer/setup.js"
  },
  "setup.wizard.voice.win3Title": {
    "message": "Rukoo connects by itself.",
    "description": "First-run setup wizard, Rukoo Voice step: last install step, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.win3Text": {
    "message": "The card below turns green.",
    "description": "First-run setup wizard, Rukoo Voice step: last install step after the bold part. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac1Title": {
    "message": "Open the disk image and drag Rukoo Voice to Applications.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 1, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac1Text": {
    "message": "It runs from there.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 1 after the bold part. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac2Title": {
    "message": "Open it.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 2, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac2Text": {
    "message": "macOS says it can't check the app: open System Settings > Privacy & Security, choose Open Anyway, then open Rukoo Voice again.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 2 after the bold part (Gatekeeper). Use the labels macOS shows in this language. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac3Title": {
    "message": "Allow what it asks for:",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 3, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac3Text": {
    "message": "Microphone, System Audio Recording Only, Accessibility for dictation and Screen & System Audio Recording for screen capture.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 3 after the bold part: the four macOS permissions (voice/README.md). Use the names macOS shows in this language. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac4Title": {
    "message": "Rukoo connects by itself.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 4, in bold. src/renderer/setup.js"
  },
  "setup.wizard.voice.mac4Text": {
    "message": "The card below turns green.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: step 4 after the bold part. src/renderer/setup.js"
  },
  "setup.wizard.voice.downloadWindows": {
    "message": "Download for Windows",
    "description": "First-run setup wizard, Rukoo Voice step: button that opens rukoo.io/download/voice-installer in the browser. src/renderer/setup.js"
  },
  "setup.wizard.voice.downloadMac": {
    "message": "Download for Mac",
    "description": "First-run setup wizard, Rukoo Voice step: button that opens rukoo.io/download/voice-mac-dmg in the browser. src/renderer/setup.js"
  },
  "setup.wizard.voice.zipWindows": {
    "message": "Or get the portable zip",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: link to the portable version (rukoo.io/download/voice-portable). src/renderer/setup.js"
  },
  "setup.wizard.voice.zipMac": {
    "message": "Or get the zip",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: link to the zip (rukoo.io/download/voice-mac-zip). src/renderer/setup.js"
  },
  "setup.wizard.voice.macRequires": {
    "message": "Needs an Apple silicon Mac with macOS 15 or later.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: line in the download card. src/renderer/setup.js"
  },
  "setup.wizard.voice.ownkey": {
    "message": "Coming from Ownkey? Voice takes over its settings and the speech models it already downloaded.",
    "description": "First-run setup wizard, Rukoo Voice step, Windows: note in the download card for people who used Ownkey for Windows. src/renderer/setup.js"
  },
  "setup.wizard.voice.macPermissions": {
    "message": "After a Voice update, macOS can drop these permissions. Remove the old entry in Privacy & Security and add Rukoo Voice again.",
    "description": "First-run setup wizard, Rukoo Voice step, macOS: note in the download card. src/renderer/setup.js"
  },
  "setup.wizard.voice.linuxTitle": {
    "message": "Rukoo Voice records on Windows and on Apple silicon Macs for now.",
    "description": "First-run setup wizard, Rukoo Voice step, Linux: first line of the notice. src/renderer/setup.js"
  },
  "setup.wizard.voice.linuxText": {
    "message": "Meetings and dictation stay off on this computer. The rest of Rukoo works as usual.",
    "description": "First-run setup wizard, Rukoo Voice step, Linux: second line of the notice. src/renderer/setup.js"
  },
  "setup.wizard.voice.waitTitle": {
    "message": "Waiting for Rukoo Voice",
    "description": "First-run setup wizard, Rukoo Voice step: title of the connection card while Voice isn't running. src/renderer/setup.js"
  },
  "setup.wizard.voice.waitText": {
    "message": "Open Rukoo Voice after you install it. This card changes by itself.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the connection card while Voice isn't running. src/renderer/setup.js"
  },
  "setup.wizard.voice.checkAgain": {
    "message": "Check again",
    "description": "First-run setup wizard, Rukoo Voice step: button on the connection card that asks for Voice's state again. src/renderer/setup.js"
  },
  "setup.wizard.voice.connectingTitle": {
    "message": "Connecting to Rukoo Voice",
    "description": "First-run setup wizard, Rukoo Voice step: title of the connection card while Rukoo connects. src/renderer/setup.js"
  },
  "setup.wizard.voice.connectingText": {
    "message": "Rukoo found Voice and is connecting.",
    "description": "First-run setup wizard, Rukoo Voice step: text of the connection card while Rukoo connects. src/renderer/setup.js"
  },
  "setup.wizard.voice.connectedTitle": {
    "message": "Rukoo Voice is connected",
    "description": "First-run setup wizard, Rukoo Voice step: title of the connection card once Voice is connected; the privacy switches follow. src/renderer/setup.js"
  },
  "setup.wizard.voice.updateRukooTitle": {
    "message": "Rukoo needs an update",
    "description": "First-run setup wizard, Rukoo Voice step: title of the connection card when this Rukoo Voice is newer than Rukoo. src/renderer/setup.js"
  },
  "setup.wizard.voice.updateVoiceTitle": {
    "message": "Rukoo Voice needs an update",
    "description": "First-run setup wizard, Rukoo Voice step: title of the connection card when this Rukoo Voice is older than Rukoo. src/renderer/setup.js"
  },
  "setup.wizard.voice.updateVoice": {
    "message": "Download the latest Rukoo Voice",
    "description": "First-run setup wizard, Rukoo Voice step: button on the connection card when Voice is older than Rukoo; opens the download in the browser. src/renderer/setup.js"
  },
  "setup.wizard.voice.later": {
    "message": "Install later",
    "description": "First-run setup wizard, Rukoo Voice step: quiet footer button that goes on without Voice. src/renderer/setup.js"
  },
  "setup.wizard.ready.title": {
    "message": "You're ready",
    "description": "First-run setup wizard, Ready step: title. src/renderer/setup.js"
  },
  "setup.wizard.ready.lead": {
    "message": "Here's what you set up. Settings has all of it.",
    "description": "First-run setup wizard, Ready step: text under the title. src/renderer/setup.js"
  },
  "setup.wizard.ready.tabs": {
    "message": "Tabs",
    "description": "First-run setup wizard, Ready step: recap row with the tabs the title bar shows. src/renderer/setup.js"
  },
  "setup.wizard.ready.noTabs": {
    "message": "Mail, since Rukoo always shows one tab",
    "description": "First-run setup wizard, Ready step: value of the Tabs row when no tab was picked (Agent chat alone): Mail stays on. src/renderer/setup.js"
  },
  "setup.wizard.ready.email": {
    "message": "Email",
    "description": "First-run setup wizard, Ready step: recap row for the email account. src/renderer/setup.js"
  },
  "setup.wizard.ready.notConnected": {
    "message": "Not connected yet",
    "description": "First-run setup wizard, Ready step: value of the Email row when no account was added. src/renderer/setup.js"
  },
  "setup.wizard.ready.categoriesRules": {
    "message": "Inbox categories, rules only",
    "description": "First-run setup wizard, Ready step: line under the email account. src/renderer/setup.js"
  },
  "setup.wizard.ready.categoriesJev": {
    "message": "Inbox categories with Jev",
    "description": "First-run setup wizard, Ready step: line under the email account. src/renderer/setup.js"
  },
  "setup.wizard.ready.calendar": {
    "message": "Calendar",
    "description": "First-run setup wizard, Ready step: recap row for the calendar. src/renderer/setup.js"
  },
  "setup.wizard.ready.caldav": {
    "message": "CalDAV at {host}",
    "description": "First-run setup wizard, Ready step: value of the Calendar row with a CalDAV server. {host}: the server's host name. src/renderer/setup.js"
  },
  "setup.wizard.ready.bookingOn": {
    "message": "Booking page: you make it in Settings",
    "description": "First-run setup wizard, Ready step: line under the calendar when a booking page was picked. src/renderer/setup.js"
  },
  "setup.wizard.ready.bookingOff": {
    "message": "No booking page",
    "description": "First-run setup wizard, Ready step: line under the calendar without a booking page. src/renderer/setup.js"
  },
  "setup.wizard.ready.account": {
    "message": "Rukoo account",
    "description": "First-run setup wizard, Ready step: recap row for the Rukoo account. src/renderer/setup.js"
  },
  "setup.wizard.ready.accountNone": {
    "message": "Not now: team chat and the booking page stay off",
    "description": "First-run setup wizard, Ready step: value of the Rukoo account row without an account. src/renderer/setup.js"
  },
  "setup.wizard.ready.agent": {
    "message": "Agent",
    "description": "First-run setup wizard, Ready step: recap row for the agent. src/renderer/setup.js"
  },
  "setup.wizard.ready.agentAsk": {
    "message": "Asks before every action.",
    "description": "First-run setup wizard, Ready step: line under the agent with the Ask level. src/renderer/setup.js"
  },
  "setup.wizard.ready.agentAuto": {
    "message": "Asks before sending or deleting.",
    "description": "First-run setup wizard, Ready step: line under the agent with the Auto level. src/renderer/setup.js"
  },
  "setup.wizard.ready.agentServer": {
    "message": "Add its server's address in Settings.",
    "description": "First-run setup wizard, Ready step: added to the line under Hermes or OpenClaw. src/renderer/setup.js"
  },
  "setup.wizard.ready.voice": {
    "message": "Rukoo Voice",
    "description": "First-run setup wizard, Ready step: recap row for Rukoo Voice. src/renderer/setup.js"
  },
  "setup.wizard.ready.voiceWaiting": {
    "message": "Not connected yet",
    "description": "First-run setup wizard, Ready step: Voice pill while Voice isn't connected. src/renderer/setup.js"
  },
  "setup.wizard.ready.voiceLater": {
    "message": "Install later",
    "description": "First-run setup wizard, Ready step: Voice pill after Install later. src/renderer/setup.js"
  },
  "setup.wizard.ready.voiceLaterHelp": {
    "message": "Rukoo connects by itself once Voice runs.",
    "description": "First-run setup wizard, Ready step: line under Rukoo Voice after Install later. src/renderer/setup.js"
  },
  "setup.wizard.ready.voiceLinux": {
    "message": "Not available on Linux yet",
    "description": "First-run setup wizard, Ready step: Voice pill on Linux. src/renderer/setup.js"
  },
  "setup.wizard.ready.open": {
    "message": "Open Rukoo",
    "description": "First-run setup wizard, Ready step: the primary button that closes the wizard. src/renderer/setup.js"
  },
  "setup.wizard.ready.noAccount": {
    "message": "Rukoo opens with an email account or team chat. Connect your email, or look around with sample data first.",
    "description": "First-run setup wizard, Ready step: line over the buttons when no email account was added and team chat can't open the window. src/renderer/setup.js"
  },
  "setup.wizard.ready.sample": {
    "message": "Open with sample data",
    "description": "First-run setup wizard, Ready step: button that adds the demo account and opens Rukoo, when no email account was added. src/renderer/setup.js"
  },
  "setup.wizard.ready.connectEmail": {
    "message": "Connect email",
    "description": "First-run setup wizard, Ready step: button that goes back to the Email step, when no email account was added. src/renderer/setup.js"
  },
  "account.errors.invalid": {
    "message": "The server didn't accept the request. Update Rukoo and try again.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers invalid or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.unauthorized": {
    "message": "The email address, password or recovery key is wrong.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers unauthorized or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.wrong_password": {
    "message": "That password is wrong.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers wrong_password or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.code_required": {
    "message": "This server checks your email address with a code first.",
    "description": "Rukoo account error: a sign-up on a server that checks addresses came without a code sent by email (403 code_required). The forms usually send a code at once instead of showing this. src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.code_wrong": {
    "message": "That code is wrong.",
    "description": "Rukoo account error: the six digits sent with a sign-up, sign-in or recovery don't match the emailed code (403 code_wrong). The code step says how many tries are left instead (settings.rukoo.code.wrong). src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.code_expired": {
    "message": "This code no longer works. Send a new code, or paste the long code from the email.",
    "description": "Rukoo account error: the emailed code is unknown, expired, already used or out of tries (403 code_expired), or six digits were typed that Rukoo has no request for (asked on another device or before a restart). The long code in the same email works on any device for a day. src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.code_in_use": {
    "message": "This code is being checked right now. Try again in a moment.",
    "description": "Rukoo account error: another request is using the same emailed code right now (409 code_in_use). src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.mail_unavailable": {
    "message": "This server can't send codes by email.",
    "description": "Rukoo account error: Rukoo asked for a code by email, and the server has no mail set up (503 mail_unavailable). src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.code_format": {
    "message": "Enter the 6-digit code, or paste the long code from the email.",
    "description": "Rukoo account error: what was typed in the code field is neither six digits nor the long code of 43 letters, digits, - and _ from the email. Checked before anything goes to the server. src/main/account/index.js (fail, requestCode, emailCodeFor); worded in src/renderer/email-code.js (codeErrorText)."
  },
  "account.errors.locked": {
    "message": "Too many attempts. Try again in 15 minutes.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers locked or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.rate_limited": {
    "message": "Too many requests from this network. Wait a minute and try again.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers rate_limited or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.exists": {
    "message": "There is already an account with this email address. Sign in instead.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers exists or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.signups_closed": {
    "message": "This server doesn't take new accounts.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers signups_closed or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.invite_required": {
    "message": "This server needs a valid invite code.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers invite_required or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.quota": {
    "message": "Your account has reached this server's limit.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers quota or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.too_large": {
    "message": "Something is too large for this server to store.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers too_large or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.not_configured": {
    "message": "This server isn't fully set up yet. Its operator needs to finish the setup.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers not_configured or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.network": {
    "message": "Can't reach the server. Check your connection.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers network or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.server": {
    "message": "The server ran into a problem. Try again later.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers server or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.invalid_email": {
    "message": "Enter a valid email address.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers invalid_email or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.weak_password": {
    "message": "Use a password of at least 12 characters.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers weak_password or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.recovery_key": {
    "message": "That isn't a recovery key. A recovery key has 32 letters and digits in groups of four.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers recovery_key or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.weak_kdf": {
    "message": "The server asked for weaker password protection than Rukoo allows, so Rukoo didn't send your password's key.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers weak_kdf or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.no_server": {
    "message": "Enter the address of a Rukoo account server, starting with https://.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers no_server or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.protocol": {
    "message": "This isn't a Rukoo account server, or it needs a newer version of Rukoo.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers protocol or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.signed_in": {
    "message": "Sign out of your Rukoo account first.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers signed_in or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.signed_out": {
    "message": "You were signed out because your password changed or this device was removed. Sign in again.",
    "description": "Rukoo account error, shown in Settings > Rukoo account when the account server answers signed_out or the input is refused. src/main/account/index.js (fail)."
  },
  "account.errors.account_changed": {
    "message": "This browser is now signed in to another account, so nothing changed. Check which account this is and try again.",
    "description": "Rukoo in the browser: error in Settings > Rukoo account and on the chat-off page when another tab signed this browser in to another account while the Sign out or Delete account dialog was open, or while this tab's sign-out was on its way to the server. Nothing was signed out or deleted. src/web/host.js (sameAccount, accountSignOut)"
  },
  "account.errors.handle_taken": {
    "message": "Another account uses this address. Pick another one.",
    "description": "Rukoo account error from the booking routes: the booking page address (handle) belongs to another account. Settings > Booking page. src/main/account/index.js (fail)."
  },
  "account.errors.handle_reserved": {
    "message": "That address is reserved. Pick another one.",
    "description": "Rukoo account error from the booking routes: the booking page address is a reserved word or still reserved for its last owner. src/main/account/index.js (fail)."
  },
  "account.errors.handle_lost": {
    "message": "Your booking page's address belongs to another account now. Turn the page on with a new address.",
    "description": "Rukoo account error from the booking routes: this account no longer owns its booking page's address. src/main/account/index.js (fail)."
  },
  "account.errors.handle_changes": {
    "message": "You changed your booking page's address 3 times in the last 30 days. Try again later.",
    "description": "Rukoo account error from the booking routes: a booking page address can change at most 3 times in 30 days. src/main/account/index.js (fail)."
  },
  "account.errors.has_bookings": {
    "message": "The address can't change while bookings are coming up.",
    "description": "Rukoo account error from the booking routes: renaming the booking page is refused while it has future bookings. src/main/account/index.js (fail)."
  },
  "account.errors.other_device": {
    "message": "Another computer handles your bookings.",
    "description": "Rukoo account error from the booking routes: only the booking device may publish or act on bookings. src/main/account/index.js (fail)."
  },
  "account.errors.not_found": {
    "message": "It isn't on the server any more.",
    "description": "Rukoo account error: the server answered not_found, for a booking or a device that no longer exists. src/main/account/index.js (fail)."
  },
  "account.errors.slot_taken": {
    "message": "That time isn't free.",
    "description": "Rukoo account error from the booking routes: the time asked for isn't an open slot. src/main/account/index.js (fail)."
  },
  "account.errors.stale_version": {
    "message": "The booking changed in the meantime. Rukoo now shows it as it is.",
    "description": "Rukoo account error from the booking routes: the booking changed since this computer last read it; Rukoo reads it again. src/main/account/index.js (fail)."
  },
  "account.errors.not_active": {
    "message": "This booking is over, so it can't be cancelled.",
    "description": "Rukoo account error from the booking routes: the host tried to cancel a booking whose meeting has ended. src/main/account/index.js (fail)."
  },
  "booking.errors.unsupported": {
    "message": "This server doesn't support booking pages.",
    "description": "Booking page error: the Rukoo account server doesn't list booking in its features. src/main/booking/index.js."
  },
  "booking.errors.signedOut": {
    "message": "Sign in to your Rukoo account to use a booking page.",
    "description": "Booking page error: a booking action needs a signed-in Rukoo account. src/main/booking/index.js."
  },
  "booking.errors.noDestination": {
    "message": "Choose a calendar that can take bookings: a Google calendar you can edit, or a CalDAV calendar whose server sends invitations.",
    "description": "Booking page error: the calendar chosen for bookings can't take them. Settings > Booking page setup. src/main/booking/index.js."
  },
  "booking.errors.destinationGone": {
    "message": "The calendar for bookings isn't on this computer any more. Choose another one.",
    "description": "Booking page error: the destination calendar can't be found or written on this computer. src/main/booking/index.js."
  },
  "booking.errors.calendarUnreadable": {
    "message": "Rukoo couldn't read the calendar for bookings. Check the connection and try again.",
    "description": "Booking page error: the destination calendar couldn't be read, so Rukoo can't tell whether a booked event is still there (for example when cancelling a booking). src/main/booking/index.js (bookingEvents, findEvent)."
  },
  "booking.errors.noKey": {
    "message": "Rukoo couldn't set up the key for your booking page. Check your connection and try again.",
    "description": "Booking page error: the key pair guest details are sealed to couldn't be made or confirmed with the account server. src/main/booking/index.js (ensureKey)."
  },
  "booking.errors.keyMismatch": {
    "message": "The key for your booking page on this computer is damaged. Sync your Rukoo account and try again.",
    "description": "Booking page error: the stored key pair doesn't hold together. src/main/booking/index.js (ensureKey)."
  },
  "booking.errors.tooLarge": {
    "message": "Your booking page settings are too long. Shorten the descriptions or remove a meeting type.",
    "description": "Booking page error: the settings record is over 12 KiB. Settings > Booking page. src/main/booking/rules.js (checkSettings)."
  },
  "booking.errors.invalidHandle": {
    "message": "Use 3 to 32 lowercase letters, digits and single hyphens, without a hyphen at the start or end.",
    "description": "Booking page error next to the address (handle) field: the handle doesn't follow the rules. src/main/booking/rules.js."
  },
  "booking.errors.reservedHandle": {
    "message": "That address is reserved. Pick another one.",
    "description": "Booking page error next to the address (handle) field: the handle is a reserved word such as api or meet. src/main/booking/rules.js."
  },
  "booking.errors.invalidSlug": {
    "message": "A link name uses 1 to 40 lowercase letters, digits and single hyphens.",
    "description": "Booking page error next to a meeting type's link name (slug). src/main/booking/rules.js."
  },
  "booking.errors.reservedSlug": {
    "message": "That link name is reserved. Pick another one.",
    "description": "Booking page error next to a meeting type's link name: the slug is a reserved word such as api or ics. src/main/booking/rules.js."
  },
  "booking.errors.duplicateSlug": {
    "message": "Two meeting types have the same link name.",
    "description": "Booking page error: two meeting types share a slug. src/main/booking/rules.js."
  },
  "booking.errors.invalidType": {
    "message": "Check the meeting type: one of its fields isn't valid.",
    "description": "Booking page error: a meeting type field is out of range (length, buffers, notice, window, interval, limit, location). src/main/booking/rules.js."
  },
  "booking.errors.invalidHours": {
    "message": "Check the hours: each range ends after it starts, ranges can't overlap, and a day has at most 6.",
    "description": "Booking page error: the booking hours or a date's hours don't make valid ranges. src/main/booking/rules.js."
  },
  "booking.errors.noMeet": {
    "message": "Google Meet needs a Google calendar that allows it as the calendar for bookings.",
    "description": "Booking page error: a meeting type uses Google Meet but the destination calendar can't add it. src/main/booking/rules.js."
  },
  "booking.errors.videoElsewhere": {
    "message": "Choose a video service on the computer that handles your bookings, where it is connected.",
    "description": "Booking page error: a meeting type's location was set to Zoom, Microsoft Teams or Jitsi Meet on a computer that doesn't handle bookings. src/main/booking/index.js (save)."
  },
  "booking.errors.notBookingDevice": {
    "message": "Another computer handles your bookings. Use this computer for bookings first.",
    "description": "Booking page error: only the booking device can publish, rename the page or act on bookings. src/main/booking/index.js."
  },
  "booking.errors.deleteFirst": {
    "message": "Rukoo couldn't turn off your booking page, so your account wasn't deleted. Check your connection and try again.",
    "description": "Settings > Rukoo account > Delete account: deleting stops because the booking page couldn't be turned off first. src/main/booking/index.js (disableForDelete)."
  },
  "booking.errors.invalidName": {
    "message": "Enter a name of up to 100 characters.",
    "description": "Booking page error next to the display name field. src/main/booking/rules.js."
  },
  "booking.errors.invalidIntro": {
    "message": "The introduction can be at most 1000 characters.",
    "description": "Booking page error next to the introduction field. src/main/booking/rules.js."
  },
  "booking.errors.invalidContact": {
    "message": "The contact line can be at most 200 characters on one line.",
    "description": "Booking page error next to the contact line shown when no times are open. src/main/booking/rules.js."
  },
  "booking.errors.invalidZone": {
    "message": "Choose a time zone from the list.",
    "description": "Booking page error next to the time zone field. src/main/booking/rules.js."
  },
  "booking.errors.invalidCap": {
    "message": "The daily limit is a number from 1 to 50.",
    "description": "Booking page error next to the daily booking limit. src/main/booking/rules.js."
  },
  "booking.errors.invalidOverrides": {
    "message": "Check the dates with other hours: at most 60 dates with up to 6 ranges each.",
    "description": "Booking page error: the date overrides (blocked days or other hours) don't fit the limits. src/main/booking/rules.js."
  },
  "booking.errors.invalidMessage": {
    "message": "The message can be at most 500 characters.",
    "description": "Booking page error: the host's message to a guest when declining or cancelling is too long. src/main/booking/index.js (action)."
  },
  "booking.errors.notFound": {
    "message": "This booking isn't there any more.",
    "description": "Booking page error: an action names a booking or notice this computer doesn't have, or one that can't take it. src/main/booking/index.js (action)."
  },
  "booking.errors.notOn": {
    "message": "Your booking page is off.",
    "description": "Booking page error: an action that needs the page to be on. src/main/booking/index.js."
  },
  "booking.errors.serverAnswer": {
    "message": "The server sent an answer Rukoo can't use. Try again later.",
    "description": "Booking page error: the list of bookings from the account server breaks the protocol's order rules. src/main/booking/index.js (fetchRows)."
  },
  "booking.defaults.typeTitle": {
    "message": "{minutes} minute meeting",
    "description": "Booking page: the title Rukoo gives a meeting type of one length, in the booking page's language, such as the first type's \"30 minute meeting\". minutes is the length. The event of a booking at another length gets this title with that length. src/main/booking/rules.js (defaultType, titleFor); src/renderer/booking-settings.js (meeting type editor)."
  },
  "booking.defaults.typeTitleAny": {
    "message": "Meeting",
    "description": "Booking page: the title Rukoo gives a meeting type once guests can pick from several lengths, replacing a title such as \"30 minute meeting\" it made before, in the booking page's language. src/renderer/booking-settings.js (meeting type editor)."
  },
  "booking.event.title": {
    "message": "{type}: {host} and {guest}",
    "description": "Title of the calendar event a booking becomes, in the booking page's language. type is the meeting type's title, host the page's display name, guest the guest's cleaned short name. src/main/booking/index.js (eventInput)."
  },
  "booking.event.titleNoGuest": {
    "message": "{type}: {host}",
    "description": "Title of the calendar event a booking becomes when the guest's name has nothing usable. type is the meeting type's title, host the page's display name. src/main/booking/index.js (eventInput)."
  },
  "booking.event.reschedule": {
    "message": "Pick another time: {url}",
    "description": "Line in a booked event's description, in the booking page's language; the guest reads it in their invitation. url is the long link that opens the booking page to move this booking; keep it at the end of the line. Same words as the button on the guest's manage page (server/src/booking-text.js manage.reschedule). src/main/booking/index.js (guestLines)."
  },
  "booking.event.cancel": {
    "message": "Cancel booking: {url}",
    "description": "Last line of a booked event's description, in the booking page's language; the guest reads it in their invitation. url is the long link to the guest's manage page, which has the Cancel button (opening it cancels nothing); keep it at the end of the line. Same words as that button (server/src/booking-text.js manage.cancel). src/main/booking/index.js (guestLines)."
  },
  "booking.event.video": {
    "message": "Join with {service}: {url}",
    "description": "First line of a booked event's description when its meeting type uses a video service, in the booking page's language; guests see it in their invitation. service is Zoom, Microsoft Teams or Jitsi Meet; url the meeting's link. src/main/video/index.js (withMeeting)."
  },
  "booking.decline.subject": {
    "message": "{type} on {when}",
    "description": "Subject of the optional email to a guest whose request the host declined, in the booking page's language. type is the meeting type, when the requested time. src/main/booking/index.js (declineMail)."
  },
  "booking.decline.body": {
    "message": "Sorry, I can't make {type} on {when}.",
    "description": "Body of the optional decline email when the host wrote no message, in the booking page's language, written as the host. src/main/booking/index.js (declineMail)."
  },
  "booking.decline.again": {
    "message": "You can pick another time here: {url}",
    "description": "Last line of the optional decline email, in the booking page's language. url is the booking page. src/main/booking/index.js (declineMail)."
  },
  "booking.notifications.newTitle": {
    "message": "New booking",
    "description": "Desktop notification or toast title when someone books time on the booking page. src/main/booking/index.js (tell)."
  },
  "booking.notifications.newBody": {
    "message": "{guest} booked {type} for {when}.",
    "description": "Desktop notification text for a new booking. guest is the guest's cleaned short name, type the meeting type, when the day and time. src/main/booking/index.js (tell)."
  },
  "booking.notifications.requestTitle": {
    "message": "Booking request",
    "description": "Desktop notification title for a booking that waits for the host's approval. src/main/booking/index.js (tell)."
  },
  "booking.notifications.requestBody": {
    "message": "{guest} asks for {type} on {when}. Accept or decline it in Rukoo.",
    "description": "Desktop notification text for a booking request. guest is the guest's cleaned short name, type the meeting type, when the day and time. src/main/booking/index.js (tell)."
  },
  "booking.notifications.rescheduledTitle": {
    "message": "Booking moved",
    "description": "Desktop notification title when a guest moves a booking. src/main/booking/index.js (tell)."
  },
  "booking.notifications.rescheduledBody": {
    "message": "{guest} moved {type} to {when}.",
    "description": "Desktop notification text when a guest moves a booking. guest is the guest's cleaned short name, type the meeting type, when the new day and time. src/main/booking/index.js (tell)."
  },
  "booking.notifications.cancelledTitle": {
    "message": "Booking cancelled",
    "description": "Desktop notification title when a guest cancels a booking. src/main/booking/index.js (tell)."
  },
  "booking.notifications.cancelledBody": {
    "message": "{guest} cancelled {type} on {when}.",
    "description": "Desktop notification text when a guest cancels. guest is the guest's cleaned short name, type the meeting type, when the day and time. src/main/booking/index.js (tell)."
  },
  "booking.notifications.withdrawnTitle": {
    "message": "Request withdrawn",
    "description": "Desktop notification title when a guest cancels a booking request the host hadn't answered yet. src/main/booking/index.js (tell)."
  },
  "booking.notifications.withdrawnBody": {
    "message": "{guest} withdrew the request for {type} on {when}.",
    "description": "Desktop notification text when a guest cancels a booking request. guest is the guest's cleaned short name, type the meeting type, when the requested day and time. src/main/booking/index.js (tell)."
  },
  "booking.notifications.someone": {
    "message": "A guest",
    "description": "Booking notifications and notices: stands in for a guest whose name has nothing usable. src/main/booking/index.js."
  },
  "booking.notices.actions.keep": {
    "message": "Keep",
    "description": "Booking notice button: keep a booking that overlaps another event. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.cancel": {
    "message": "Cancel booking",
    "description": "Booking notice button: cancel the booking the notice is about. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.reconnect": {
    "message": "Reconnect",
    "description": "Booking notice button: sign in to a calendar account again. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.takeover": {
    "message": "Use this computer",
    "description": "Booking notice button: make this computer the one that handles bookings. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.dismiss": {
    "message": "Dismiss",
    "description": "Booking notice button: hide the notice. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.open": {
    "message": "Open",
    "description": "Booking notice button: open the booked event or request. src/main/booking/index.js (notices)."
  },
  "booking.notices.actions.video": {
    "message": "Video meetings",
    "description": "Booking notice button: opens Settings > Video meetings to connect or renew a video service. src/main/booking/index.js (notices)."
  },
  "booking.notices.handleLostTitle": {
    "message": "Your booking page's address is gone",
    "description": "Booking notice title: another account now owns the page's address. src/main/booking/index.js (notices)."
  },
  "booking.notices.handleLostText": {
    "message": "Another account has {handle} now. Turn your booking page on again with a new address.",
    "description": "Booking notice text when the page's address was lost. handle is the old address. src/main/booking/index.js (notices)."
  },
  "booking.notices.otherDeviceTitle": {
    "message": "Bookings are handled by {device}",
    "description": "Booking notice title on a computer that isn't the booking device. device is that computer's name. src/main/booking/index.js (notices)."
  },
  "booking.notices.otherDeviceText": {
    "message": "That computer publishes your free times and adds bookings to your calendar.",
    "description": "Booking notice text on a computer that isn't the booking device. src/main/booking/index.js (notices)."
  },
  "booking.notices.otherDeviceVideoText": {
    "message": "That computer publishes your free times and adds bookings to your calendar. Before you use this computer instead, connect {services} here in Settings → Video meetings.",
    "description": "Booking notice text on a computer that isn't the booking device, when meeting types use video services that aren't connected on this computer. services lists them, such as 'Zoom and Microsoft Teams'. src/main/booking/index.js (notices)."
  },
  "booking.notices.otherDeviceUnknown": {
    "message": "another computer",
    "description": "Booking notices: stands in for the booking device's name when the server doesn't know it, inside a sentence. src/main/booking/index.js (notices)."
  },
  "booking.notices.keyTitle": {
    "message": "Guest details can't be opened",
    "description": "Booking notice title: the key guest details are sealed to is missing, different or damaged on this computer. src/main/booking/index.js (notices)."
  },
  "booking.notices.keyMissingText": {
    "message": "This computer doesn't have the key for your booking page yet. Sync your Rukoo account.",
    "description": "Booking notice text: the key pair hasn't reached this computer. src/main/booking/index.js (notices)."
  },
  "booking.notices.keyMismatchText": {
    "message": "Your booking page uses a key this computer doesn't have. Sync your Rukoo account, or turn the page off and on again.",
    "description": "Booking notice text: the published key isn't in this computer's keyring. src/main/booking/index.js (notices)."
  },
  "booking.notices.keyUnreadableText": {
    "message": "The key for your booking page on this computer is damaged, so new bookings can't be opened.",
    "description": "Booking notice text: the keyring itself doesn't open on this computer. src/main/booking/index.js (notices)."
  },
  "booking.notices.unopenedTitle": {
    "message": { "one": "{count} booking can't be opened", "other": "{count} bookings can't be opened" },
    "description": "Booking notice title: the guest details of upcoming bookings or requests couldn't be opened on this computer. count is how many. src/main/booking/index.js (notices)."
  },
  "booking.notices.unopenedText": {
    "message": { "one": "Rukoo couldn't open the guest details of {count} booking, so it isn't in your calendar. The details may be damaged, or locked with a key this computer doesn't have.", "other": "Rukoo couldn't open the guest details of {count} bookings, so they aren't in your calendar. The details may be damaged, or locked with a key this computer doesn't have." },
    "description": "Booking notice text when guest details couldn't be opened. count is how many bookings. src/main/booking/index.js (notices)."
  },
  "booking.notices.staleTitle": {
    "message": "Your booking page is out of date",
    "description": "Booking notice title: the free times weren't published for over 24 hours. src/main/booking/index.js (notices)."
  },
  "booking.notices.staleText": {
    "message": "Rukoo hasn't updated your free times for over 24 hours, so new bookings wait for your approval.",
    "description": "Booking notice text on the booking device when its last publish is over 24 hours old. src/main/booking/index.js (notices)."
  },
  "booking.notices.staleOtherText": {
    "message": "{device} hasn't updated your free times for over 24 hours, so new bookings wait for your approval. Start Rukoo there, or use this computer.",
    "description": "Booking notice text on another computer when the booking device hasn't published for over 24 hours. device is the booking device's name. src/main/booking/index.js (notices)."
  },
  "booking.notices.capTitle": {
    "message": "Today's booking limit reached",
    "description": "Booking notice title: the page took as many bookings today as its daily limit. src/main/booking/index.js (notices)."
  },
  "booking.notices.capText": {
    "message": { "one": "Your booking page took {count} booking today, its daily limit. It offers times again tomorrow.", "other": "Your booking page took {count} bookings today, its daily limit. It offers times again tomorrow." },
    "description": "Booking notice text when the daily limit is reached. count is the limit. src/main/booking/index.js (notices)."
  },
  "booking.notices.uncheckedTitle": {
    "message": "Couldn't check {email}",
    "description": "Booking notice title: a calendar account that counts toward availability couldn't be read for 12 hours. email is that account's address. src/main/booking/index.js (notices)."
  },
  "booking.notices.uncheckedText": {
    "message": "Rukoo couldn't read this calendar for 12 hours, so every booking now waits for your approval. Reconnect the account to fix this.",
    "description": "Booking notice text when a calendar account couldn't be read for 12 hours. src/main/booking/index.js (notices)."
  },
  "booking.notices.publishFailedTitle": {
    "message": "Couldn't update your booking page",
    "description": "Booking notice title: the last publish of free times failed. src/main/booking/index.js (notices)."
  },
  "booking.notices.publishFailedText": {
    "message": "Rukoo tries again in a few minutes. {error}",
    "description": "Booking notice text when publishing failed. error is the localised reason. src/main/booking/index.js (notices)."
  },
  "booking.notices.destinationTitle": {
    "message": "New bookings can't reach your calendar",
    "description": "Booking notice title on the booking device: the calendar bookings are written to isn't on this computer or can't be written. src/main/booking/index.js (notices)."
  },
  "booking.notices.destinationText": {
    "message": "The calendar for bookings, in {email}, isn't on this computer. New and moved bookings get no event and no invitation until you choose another calendar in Settings → Booking page.",
    "description": "Booking notice text when the destination calendar is missing on the booking device. email is the mail account the calendar belongs to. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoMissingTitle": {
    "message": "No {service} links for new bookings",
    "description": "Booking notice title on the booking device: a meeting type uses a video service that can't make meetings on this computer. service is Zoom, Microsoft Teams or Jitsi Meet. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoMissingText": {
    "message": "{service} isn't connected on this computer, so new bookings of {types} go in your calendar without a link. Connect it in Settings → Video meetings.",
    "description": "Booking notice text when a video service a meeting type uses isn't connected on the booking device. service is Zoom, Microsoft Teams or Jitsi Meet; types lists the meeting types' titles. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoRenewText": {
    "message": "The {service} connection on this computer needs renewing, so new bookings of {types} go in your calendar without a link. Renew it in Settings → Video meetings.",
    "description": "Booking notice text when the sign-in to a video service a meeting type uses stopped working on the booking device. service is Zoom or Microsoft Teams; types lists the meeting types' titles. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoBookingsTitle": {
    "message": "{service} meetings can't follow their bookings",
    "description": "Booking notice title on the booking device: upcoming bookings have Zoom or Teams meetings, but that service can't be used on this computer, so moves and cancellations can't change the meetings. service is Zoom or Microsoft Teams. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoBookingsText": {
    "message": { "one": "{why} Until that's fixed, Rukoo can't move or delete the {service} meeting of {count} upcoming booking.", "other": "{why} Until that's fixed, Rukoo can't move or delete the {service} meetings of {count} upcoming bookings." },
    "description": "Booking notice text for the title above. why is one sentence with the reason (not connected here, or the connection needs renewing), service the video service, count how many upcoming bookings have such a meeting. src/main/booking/index.js (notices)."
  },
  "booking.notices.videoCreateTitle": {
    "message": "No {service} link for a booking",
    "description": "Booking notice title: Rukoo couldn't make the video meeting for a new booking. service is Zoom, Microsoft Teams or Jitsi Meet. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoCreateText": {
    "message": "Rukoo couldn't make a {service} meeting for {type} with {guest} on {when}, so the booking is in your calendar without a link. {why} Add a link to the event yourself, or cancel the booking.",
    "description": "Booking notice text when a new booking's video meeting couldn't be made. service is the video service, type the meeting type, guest the cleaned short name, when the day and time, why one sentence with the reason. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoUpdateTitle": {
    "message": "{service} meeting not moved",
    "description": "Booking notice title: a booking moved, but its video meeting couldn't be moved along. service is Zoom or Microsoft Teams. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoUpdateText": {
    "message": "{type} with {guest} moved to {when}, but Rukoo couldn't move its {service} meeting. {why} The link in the invitation still works; change the meeting's time in {service} if you need to.",
    "description": "Booking notice text when a moved booking's video meeting kept its old time. type is the meeting type, guest the cleaned short name, when the new day and time, service the video service, why one sentence with the reason. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoDeleteTitle": {
    "message": "{service} meeting not deleted",
    "description": "Booking notice title: a booking was cancelled, but its video meeting couldn't be deleted. service is Zoom or Microsoft Teams. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoDeleteText": {
    "message": "{type} with {guest} on {when} is cancelled, but Rukoo couldn't delete its {service} meeting. {why} You can delete it in {service} yourself.",
    "description": "Booking notice text when a cancelled booking's video meeting is still there. type is the meeting type, guest the cleaned short name, when the day and time, service the video service, why one sentence with the reason. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoWhyRenew": {
    "message": "The {service} connection on this computer needs renewing.",
    "description": "Reason sentence inside a video booking notice: the stored sign-in stopped working. service is Zoom or Microsoft Teams. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoWhyOff": {
    "message": "{service} isn't connected on this computer.",
    "description": "Reason sentence inside a video booking notice: the service isn't connected on the booking device. service is Zoom, Microsoft Teams or Jitsi Meet. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.videoWhyFailed": {
    "message": "{service} didn't answer as expected.",
    "description": "Reason sentence inside a video booking notice when the service gave no message. service is Zoom or Microsoft Teams. src/main/booking/index.js (storedNotice)."
  },
  "booking.notices.overlapTitle": {
    "message": "A booking overlaps another event",
    "description": "Booking notice title: a new or moved booking overlaps another busy event. src/main/booking/index.js (notices)."
  },
  "booking.notices.overlapText": {
    "message": "{type} with {guest} on {when} overlaps something in your calendar. Keep both, or cancel the booking.",
    "description": "Booking notice text for an overlap. type is the meeting type, guest the cleaned short name, when the day and time. src/main/booking/index.js (notices)."
  },
  "booking.notices.mailBudgetTitle": {
    "message": "No email sent to a guest",
    "description": "Booking notice title: the page reached its daily email limit, so a calendar change went out without mail. src/main/booking/index.js (notices)."
  },
  "booking.notices.mailBudgetText": {
    "message": "Your booking page reached today's email limit, so Rukoo changed {type} with {guest} on {when} in your calendar without emailing them.",
    "description": "Booking notice text when a change was made without mail. type is the meeting type, guest the cleaned short name, when the day and time. src/main/booking/index.js (notices)."
  },
  "booking.notices.guestCancelledTitle": {
    "message": "{guest} cancelled",
    "description": "Booking notice title when a guest cancelled. guest is the cleaned short name; type and when are given too. src/main/booking/index.js (notices)."
  },
  "booking.notices.guestCancelledText": {
    "message": "{type} on {when} is off. Rukoo removed it from your calendar.",
    "description": "Booking notice text when a guest cancelled. type is the meeting type, when the day and time; guest is given too. src/main/booking/index.js (notices)."
  },
  "booking.notices.guestDeclinedTitle": {
    "message": "{guest} declined",
    "description": "Booking notice title when the guest declined the calendar invitation. guest is the cleaned short name. src/main/booking/index.js (notices)."
  },
  "booking.notices.guestDeclinedText": {
    "message": "{guest} declined the invitation for {type} on {when}, so Rukoo cancelled the booking.",
    "description": "Booking notice text when the guest declined the invitation. guest is the cleaned short name, type the meeting type, when the day and time. src/main/booking/index.js (notices)."
  },
  "booking.notices.hostDeletedTitle": {
    "message": "Booking cancelled",
    "description": "Booking notice title: the host deleted a booked event, so the booking was cancelled. src/main/booking/index.js (notices)."
  },
  "booking.notices.hostDeletedText": {
    "message": "You deleted {type} with {guest} on {when} from your calendar, so Rukoo cancelled the booking.",
    "description": "Booking notice text when the host deleted a booked event. type is the meeting type, guest the cleaned short name, when the day and time. src/main/booking/index.js (notices)."
  },
  "reminders.untitled": {
    "message": "(No title)",
    "description": "Desktop reminder notification title for an event without a title. src/main/calendar/reminder-runner.js."
  },
  "reminders.now": {
    "message": "Starts now",
    "description": "Desktop reminder notification text for an event that starts now. src/main/calendar/reminder-runner.js."
  },
  "reminders.in": {
    "message": { "one": "Starts in {count} minute", "other": "Starts in {count} minutes" },
    "description": "Desktop reminder notification text for an event starting within the hour. count is minutes. src/main/calendar/reminder-runner.js."
  },
  "reminders.started": {
    "message": { "one": "Started {count} minute ago", "other": "Started {count} minutes ago" },
    "description": "Desktop reminder notification text for a timed event that started up to 5 minutes ago. count is minutes. src/main/calendar/reminder-runner.js."
  },
  "reminders.at": {
    "message": "{day} at {time}",
    "description": "Desktop reminder notification text for an event more than an hour away. day is Today, Tomorrow or a date; time the start time. src/main/calendar/reminder-runner.js."
  },
  "reminders.today": {
    "message": "Today",
    "description": "Desktop reminder notifications: the day word for today, inside reminders.at and reminders.allDay. src/main/calendar/reminder-runner.js."
  },
  "reminders.tomorrow": {
    "message": "Tomorrow",
    "description": "Desktop reminder notifications: the day word for tomorrow, inside reminders.at and reminders.allDay. src/main/calendar/reminder-runner.js."
  },
  "reminders.allDay": {
    "message": "{day}, all day",
    "description": "Desktop reminder notification text for an all-day event. day is Today, Tomorrow or a date. src/main/calendar/reminder-runner.js."
  },
  "reminders.join": {
    "message": "Click to join",
    "description": "Desktop reminder notification line for an event with a video meeting link; a click opens the event card with its Join button. src/main/calendar/reminder-runner.js."
  },
  "reminders.many": {
    "message": { "one": "{count} event coming up", "other": "{count} events coming up" },
    "description": "Desktop reminder notification title when several reminders show at once. count is the number of events. src/main/calendar/reminder-runner.js."
  },
  "reminders.more": {
    "message": { "one": "and {count} more", "other": "and {count} more" },
    "description": "Last line of a combined desktop reminder when more events are due than it lists. count is how many more. src/main/calendar/reminder-runner.js."
  },
  "settings.rukoo.title": {
    "message": "Rukoo account",
    "description": "Settings > Rukoo account: page title and the row on the Settings overview. src/renderer/settings.js."
  },
  "settings.rukoo.rowSignedOut": {
    "message": "Team chat, your booking page and the same categories on every device",
    "description": "Settings > Accounts: under Sign in or create an account, what a Rukoo account brings. src/renderer/rukoo-account.js (rowHtml)"
  },
  "settings.rukoo.webRowSignedOut": {
    "message": "Sign in to use team chat",
    "description": "Settings in the browser: description of the Rukoo account row while signed out; the browser version of settings.rukoo.rowSignedOut. src/renderer/rukoo-account.js (rowHtml)."
  },
  "settings.rukoo.rowSignedIn": {
    "message": "Signed in as {email}",
    "description": "Settings > Rukoo account: description of the Rukoo account row while signed in. {email}: the account email address. src/renderer/settings.js."
  },
  "settings.rukoo.rowSignIn": {
    "message": "Sign in or create an account",
    "description": "Settings > Accounts: the Rukoo account row while signed out; it opens the Rukoo account page. src/renderer/rukoo-account.js (rowHtml)"
  },
  "settings.rukoo.rowSignedInHelp": {
    "message": "Team chat, your booking page and synced categories",
    "description": "Settings > Accounts: under the signed-in address in the Rukoo account row, what the account does on this computer. src/renderer/rukoo-account.js (rowHtml)"
  },
  "settings.rukoo.webRowSignedInHelp": {
    "message": "Team chat in this browser",
    "description": "Rukoo in the browser, Settings: under the signed-in address in the Rukoo account row. src/renderer/rukoo-account.js (rowHtml), src/renderer/web-shell.js"
  },
  "settings.rukoo.intro": {
    "message": "A Rukoo account signs you in to team chat, publishes your booking page and keeps Rukoo's own data the same on your phone and computers: your inbox categories, the category each email got and your corrections. Rukoo encrypts that data on this device before it leaves, and only your devices have the key. Your mail and your mail passwords never go to the account.",
    "description": "Settings > Rukoo account: explanation at the top of the page while signed out. src/renderer/settings.js."
  },
  "settings.rukoo.webIntro": {
    "message": "Your Rukoo account signs you in to team chat. This browser keeps your sign-in, your settings and which conversation you last had open. Your messages load from the server each time you open the page.",
    "description": "Settings > Rukoo account in the browser: explanation at the top of the page while signed out; the browser version of settings.rukoo.intro. src/renderer/rukoo-account.js (signedOutPage)."
  },
  "settings.rukoo.server": {
    "message": "Server",
    "description": "Settings > Rukoo account: row title for the account server the app uses. src/renderer/settings.js."
  },
  "settings.rukoo.serverNone": {
    "message": "No server set",
    "description": "Settings > Rukoo account: value of the Server row when no server address is configured. src/renderer/settings.js."
  },
  "settings.rukoo.serverRunBy": {
    "message": "Run by {operator}",
    "description": "Settings > Rukoo account: Server row description. {operator}: the name of whoever runs the server. src/renderer/settings.js."
  },
  "settings.rukoo.serverUnreachable": {
    "message": "Can't reach this server right now",
    "description": "Settings > Rukoo account: Server row description when the server info could not be fetched. src/renderer/settings.js."
  },
  "settings.rukoo.serverPrompt": {
    "message": "Account server address",
    "description": "Settings > Rukoo account: title of the dialog to enter another account server address. src/renderer/settings.js."
  },
  "settings.rukoo.serverSaved": {
    "message": "Account server changed",
    "description": "Settings > Rukoo account: toast after changing the account server. src/renderer/settings.js."
  },
  "settings.rukoo.where.eu": {
    "message": "Data stored in the EU",
    "description": "Settings > Rukoo account: where the server keeps account data: European Union jurisdiction. src/renderer/settings.js."
  },
  "settings.rukoo.where.us": {
    "message": "Data stored in the United States",
    "description": "Settings > Rukoo account: where the server keeps account data: US jurisdiction. src/renderer/settings.js."
  },
  "settings.rukoo.where.fedramp": {
    "message": "Data stored in FedRAMP data centers in the United States",
    "description": "Settings > Rukoo account: where the server keeps account data: FedRAMP jurisdiction. src/renderer/settings.js."
  },
  "settings.rukoo.where.any": {
    "message": "Data stored wherever Cloudflare places it",
    "description": "Settings > Rukoo account: where the server keeps account data when no jurisdiction is set. src/renderer/settings.js."
  },
  "settings.rukoo.signUp": {
    "message": "Create an account",
    "description": "Settings > Rukoo account: row and page title to sign up. src/renderer/settings.js."
  },
  "settings.rukoo.signIn": {
    "message": "Sign in",
    "description": "Settings > Rukoo account: row, page title and button to sign in. src/renderer/settings.js."
  },
  "settings.rukoo.forgot": {
    "message": "Forgot your password?",
    "description": "Settings > Rukoo account: row that opens the recovery-key form. src/renderer/settings.js."
  },
  "settings.rukoo.privacy": {
    "message": "What's stored and shared",
    "description": "Settings > Rukoo account: row and page title of the data and privacy page. src/renderer/settings.js."
  },
  "settings.rukoo.privacyHelp": {
    "message": "Where your account's data lives and who can see what",
    "description": "Settings > Rukoo account: description of the data and privacy row. src/renderer/settings.js."
  },
  "settings.rukoo.passwordHelp": {
    "message": "At least 12 characters. Nobody can reset it for you, so choose one you'll remember or keep it in a password manager.",
    "description": "Settings > Rukoo account: help under the password field on the sign-up and recovery forms. src/renderer/settings.js."
  },
  "settings.rukoo.repeat": {
    "message": "Repeat password",
    "description": "Settings > Rukoo account: label of the second password field on the sign-up and recovery forms. src/renderer/settings.js."
  },
  "settings.rukoo.mismatch": {
    "message": "The passwords don't match.",
    "description": "Settings > Rukoo account: form error when both password fields differ. src/renderer/settings.js."
  },
  "settings.rukoo.invite": {
    "message": "Invite code",
    "description": "Settings > Rukoo account: label of the invite code field on the sign-up form, shown when the server is invite-only. src/renderer/settings.js."
  },
  "settings.rukoo.inviteChatHelp": {
    "message": "An invitation link to a team chat workspace works as an invite code too.",
    "description": "Settings > Rukoo account: hint under the invite code field of the sign-up form, while team chat is available and the server accepts sign-ups with an invitation. src/renderer/rukoo-account.js"
  },
  "settings.rukoo.code.label": {
    "message": "Code from the email",
    "description": "Rukoo account forms: label (placeholder in the What's new guide) of the field for the code Rukoo had the server email, on the sign-up form of a server that checks addresses and on the sign-in and recovery forms of a locked account. Takes the six digits or the long code. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.sent": {
    "message": "We sent a code to {email}.",
    "description": "Rukoo account forms: line above the code field once the server took the request for a code. {email}: the address, as the server reads it (trimmed, lowercase). src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.notSent": {
    "message": "No new code went to {email} yet. The long code from an earlier email works too.",
    "description": "Rukoo account forms: line above the code field when the server sent no new code for now (429 rate_limited; the error line says how long to wait). The long code from any email sent before still works, also from one someone else asked for. {email}: the address. src/renderer/email-code.js (codeStep send)"
  },
  "settings.rukoo.code.inviteWrong": {
    "message": "That invite code didn't work. Enter the code from the email instead.",
    "description": "Rukoo account forms: error on the sign-up form when an invite code typed while the code step showed was turned down (403 code_required); the emailed code still works. src/renderer/email-code.js (codeStep submit)"
  },
  "settings.rukoo.code.resent": {
    "message": "We sent a new code to {email}. Use the one in the newest email.",
    "description": "Rukoo account forms: the line above the code field after Send a new code. Only the newest email's six digits work on this device; any email's long code works. {email}: the address. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.help": {
    "message": "Or paste the long code from the email. It works on any device for a day.",
    "description": "Rukoo account forms: hint under the code field. Each email has six digits for this device (for 10 minutes) and a long code of 43 characters that works once on any device for a day. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.resend": {
    "message": "Send a new code",
    "description": "Rukoo account forms: link button under the code field that asks the server for another code to the same address. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.resendIn": {
    "message": { "one": "New code in {count} second", "other": "New code in {count} seconds" },
    "description": "Rukoo account forms: the disabled Send a new code button while the server's minute between two codes runs; counts down each second. count: seconds left. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.wrong": {
    "message": { "one": "That code is wrong. You can try {count} more time.", "other": "That code is wrong. You can try {count} more times." },
    "description": "Rukoo account forms: error after six digits that don't match the emailed code (403 code_wrong). count: tries the code has left, 1 to 4. src/renderer/email-code.js (codeErrorText)"
  },
  "settings.rukoo.code.wrongLast": {
    "message": "Too many wrong codes. Send a new code, or paste the long code from the email.",
    "description": "Rukoo account forms: error after the fifth wrong six digits: they no longer work, but the long code in the same email still does. src/renderer/email-code.js (codeErrorText)"
  },
  "settings.rukoo.code.missing": {
    "message": "Enter the code from the email.",
    "description": "Rukoo account forms: error when the form is sent with the code field empty. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.waitSeconds": {
    "message": { "one": "You can ask for a new code in {count} second.", "other": "You can ask for a new code in {count} seconds." },
    "description": "Rukoo account forms: error when the server refused another code for now (429 rate_limited). count: seconds to wait, under a minute. src/renderer/email-code.js (waitText)"
  },
  "settings.rukoo.code.waitMinutes": {
    "message": { "one": "You can ask for a new code in {count} minute.", "other": "You can ask for a new code in {count} minutes." },
    "description": "Rukoo account forms: error when the server refused another code for now (429 rate_limited): an address gets at most five codes an hour. count: minutes to wait, rounded up. src/renderer/email-code.js (waitText)"
  },
  "settings.rukoo.code.waitHours": {
    "message": { "one": "You can ask for a new code in {count} hour.", "other": "You can ask for a new code in {count} hours." },
    "description": "Rukoo account forms: error when the server refused another code for now (429 rate_limited): an address gets at most ten codes a day. count: hours to wait, rounded up. src/renderer/email-code.js (waitText)"
  },
  "settings.rukoo.code.inviteFailed": {
    "message": "That invite code didn't work, so we sent a code to {email} instead.",
    "description": "Rukoo account forms: line on the sign-up form of a server that checks addresses, after the server turned down the invite code and Rukoo had it email a code instead. {email}: the address. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.locked": {
    "message": "Too many attempts on this account. Wait 15 minutes, or get a code by email and go on now.",
    "description": "Rukoo account forms: error on the sign-in and recovery forms when too many wrong passwords locked the account (429 locked) and the server sends codes to get past the lock. Followed by the Email me a code button (settings.rukoo.code.emailMe). src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.code.emailMe": {
    "message": "Email me a code",
    "description": "Rukoo account forms: link button after settings.rukoo.code.locked; asks the server to email a code that lets this sign-in or recovery past the lock. src/renderer/email-code.js (codeStep)"
  },
  "settings.rukoo.inviteOptional": {
    "message": "Invite code (optional)",
    "description": "Settings > Rukoo account and the setup page's team chat step: label of the invite code field on the sign-up form of a server that checks addresses with a code sent by email; without an invite code, the form asks for that code. Placeholder in the What's new guide. src/renderer/rukoo-account.js (inviteField), src/renderer/setup.js (showChatAccount), src/renderer/whats-new.js (invitePlaceholder)"
  },
  "settings.rukoo.inviteOptionalHelp": {
    "message": "Without one, Rukoo emails you a code to check your address.",
    "description": "Settings > Rukoo account and the setup page's team chat step: hint under the optional invite code field (settings.rukoo.inviteOptional). src/renderer/rukoo-account.js (inviteField), src/renderer/setup.js (showChatAccount)"
  },
  "settings.rukoo.webInvitation": {
    "message": "Your invitation link is used to create the account and then to join the workspace.",
    "description": "Settings > Rukoo account in the browser: line on the sign-up form when the page was opened from a team chat invitation link. It takes the place of the invite code field, which the link stands in for. src/renderer/rukoo-account.js (signUpPage)."
  },
  "settings.rukoo.webInvitationGone": {
    "message": "This invitation link no longer works. Ask the person who sent it for a new one, or enter an invite code.",
    "description": "Settings > Rukoo account in the browser: error on the sign-up form when the server refused the invitation link the page was opened with (used, withdrawn or expired) and the invite code field comes back. Takes the place of account.errors.invite_required there. src/renderer/rukoo-account.js (submit)."
  },
  "settings.rukoo.understand": {
    "message": "I understand that if I forget my password, only my recovery key gets me back in.",
    "description": "Settings > Rukoo account: checkbox on the sign-up form. src/renderer/settings.js."
  },
  "settings.rukoo.needUnderstand": {
    "message": "Tick the box to confirm.",
    "description": "Settings > Rukoo account: form error when the sign-up checkbox is not ticked. src/renderer/settings.js."
  },
  "settings.rukoo.create": {
    "message": "Create account",
    "description": "Settings > Rukoo account: submit button of the sign-up form. src/renderer/settings.js."
  },
  "settings.rukoo.working": {
    "message": "Working…",
    "description": "Settings > Rukoo account: submit button text while the password is hashed and the server answers. src/renderer/settings.js."
  },
  "settings.rukoo.recoveryKeyField": {
    "message": "Recovery key",
    "description": "Settings > Rukoo account: label of the recovery key field on the forgot-password form. src/renderer/settings.js."
  },
  "settings.rukoo.newPassword": {
    "message": "New password",
    "description": "Settings > Rukoo account: label of the new password field. src/renderer/settings.js."
  },
  "settings.rukoo.recoverHelp": {
    "message": "Enter the recovery key you saved when you made the account, and choose a new password. Your other devices sign out and need the new password.",
    "description": "Settings > Rukoo account: explanation on the forgot-password form. src/renderer/settings.js."
  },
  "settings.rukoo.recoverSubmit": {
    "message": "Set new password",
    "description": "Settings > Rukoo account: submit button of the forgot-password form. src/renderer/settings.js."
  },
  "settings.rukoo.closed": {
    "message": "This server doesn't take new accounts. Sign in with an existing account, or choose another server.",
    "description": "Settings > Rukoo account: note on the sign-up page when the server has sign-ups closed. src/renderer/settings.js."
  },
  "settings.rukoo.webClosed": {
    "message": "This server doesn't take new accounts. Sign in with an existing account.",
    "description": "Settings > Rukoo account in the browser: the sign-up page when the server takes no new accounts. The browser can't choose another server, so unlike settings.rukoo.closed it doesn't offer that. src/renderer/rukoo-account.js (signUpPage)."
  },
  "settings.rukoo.keyTitle": {
    "message": "Save your recovery key",
    "description": "Settings > Rukoo account: title of the dialog that shows the recovery key once. src/renderer/settings.js."
  },
  "settings.rukoo.keyHelp": {
    "message": "If you forget your password, this key is the only way back into your account. Rukoo shows it only now. Keep it somewhere safe, such as a password manager.",
    "description": "Settings > Rukoo account: explanation in the recovery key dialog. src/renderer/settings.js."
  },
  "settings.rukoo.copy": {
    "message": "Copy",
    "description": "Settings > Rukoo account: button in the recovery key dialog that copies the key. src/renderer/settings.js."
  },
  "settings.rukoo.copied": {
    "message": "Recovery key copied",
    "description": "Settings > Rukoo account: toast after copying the recovery key. src/renderer/settings.js."
  },
  "settings.rukoo.keySaved": {
    "message": "I saved it",
    "description": "Settings > Rukoo account: button that closes the recovery key dialog. src/renderer/settings.js."
  },
  "settings.rukoo.welcome": {
    "message": "Account created. This computer now syncs.",
    "description": "Settings > Rukoo account: toast after signing up. src/renderer/settings.js."
  },
  "settings.rukoo.webWelcome": {
    "message": "Account created. You're signed in.",
    "description": "Settings > Rukoo account in the browser: toast after signing up; the browser version of settings.rukoo.welcome. src/renderer/rukoo-account.js (submit)."
  },
  "settings.rukoo.signedIn": {
    "message": "Signed in. This computer now syncs.",
    "description": "Settings > Rukoo account: toast after signing in or recovering. src/renderer/settings.js."
  },
  "settings.rukoo.webSignedIn": {
    "message": "Signed in.",
    "description": "Settings > Rukoo account in the browser: toast after signing in or recovering; the browser version of settings.rukoo.signedIn. src/renderer/rukoo-account.js (submit)."
  },
  "settings.rukoo.account": {
    "message": "Account",
    "description": "Settings > Rukoo account: group title above the signed-in account row. src/renderer/settings.js."
  },
  "settings.rukoo.neverSynced": {
    "message": "Not synced yet",
    "description": "Settings > Rukoo account: sync status before the first sync. src/renderer/settings.js."
  },
  "settings.rukoo.syncing": {
    "message": "Syncing…",
    "description": "Settings > Rukoo account: sync status while syncing. src/renderer/settings.js."
  },
  "settings.rukoo.syncNow": {
    "message": "Sync now",
    "description": "Settings > Rukoo account: row that syncs right away. src/renderer/settings.js."
  },
  "settings.rukoo.synced": {
    "message": "Synced",
    "description": "Settings > Rukoo account: toast after a manual sync. src/renderer/settings.js."
  },
  "settings.rukoo.pending": {
    "message": { "one": "{count} change waiting to sync", "other": "{count} changes waiting to sync" },
    "description": "Settings > Rukoo account: sync status when local changes have not reached the server yet. {count}: number of changes. src/renderer/settings.js."
  },
  "settings.rukoo.devices": {
    "message": "Devices",
    "description": "Settings > Rukoo account: group title above the list of signed-in devices. src/renderer/settings.js."
  },
  "settings.rukoo.thisDevice": {
    "message": "This device",
    "description": "Settings > Rukoo account: description of the device row for this computer. src/renderer/settings.js."
  },
  "settings.rukoo.lastSeen": {
    "message": "Last seen on {date}",
    "description": "Settings > Rukoo account: description of another device row. {date}: when it last connected. src/renderer/settings.js."
  },
  "settings.rukoo.devicesUnavailable": {
    "message": "Can't load your devices right now.",
    "description": "Settings > Rukoo account: shown instead of the device list when the server could not be reached. src/renderer/settings.js."
  },
  "settings.rukoo.removeDevice": {
    "message": "Sign out {name}?",
    "description": "Settings > Rukoo account: title of the dialog to sign another device out. {name}: device name. src/renderer/settings.js."
  },
  "settings.rukoo.removeDeviceHelp": {
    "message": "{name} stops syncing with this account. It keeps its own copy.",
    "description": "Settings > Rukoo account: text of the dialog to sign another device out. src/renderer/settings.js."
  },
  "settings.rukoo.removeDeviceAction": {
    "message": "Sign out",
    "description": "Settings > Rukoo account: confirm button of the dialog to sign another device out. src/renderer/settings.js."
  },
  "settings.rukoo.deviceRemoved": {
    "message": "Device signed out",
    "description": "Settings > Rukoo account: toast after signing another device out. src/renderer/settings.js."
  },
  "settings.rukoo.platform.win32": {
    "message": "Windows",
    "description": "Settings > Rukoo account: platform name in a device row. src/renderer/settings.js."
  },
  "settings.rukoo.platform.darwin": {
    "message": "macOS",
    "description": "Settings > Rukoo account: platform name in a device row. src/renderer/settings.js."
  },
  "settings.rukoo.platform.linux": {
    "message": "Linux",
    "description": "Settings > Rukoo account: platform name in a device row. src/renderer/settings.js."
  },
  "settings.rukoo.platform.android": {
    "message": "Android",
    "description": "Settings > Rukoo account: platform name in a device row. src/renderer/settings.js."
  },
  "settings.rukoo.platform.web": {
    "message": "Browser",
    "description": "Settings > Rukoo account: platform name in a device row, for a session in a web browser (Rukoo in the browser at rukoo.io/app). src/renderer/rukoo-account.js (platformName)."
  },
  "settings.rukoo.security": {
    "message": "Security",
    "description": "Settings > Rukoo account: group title above password and recovery key rows. src/renderer/settings.js."
  },
  "settings.rukoo.changePassword": {
    "message": "Change password",
    "description": "Settings > Rukoo account: row and dialog title to change the password. src/renderer/settings.js."
  },
  "settings.rukoo.changePasswordHelp": {
    "message": "Your other devices sign out and need the new password.",
    "description": "Settings > Rukoo account: description of the change password row. src/renderer/settings.js."
  },
  "settings.rukoo.currentPassword": {
    "message": "Current password",
    "description": "Settings > Rukoo account: label of the current password field. src/renderer/settings.js."
  },
  "settings.rukoo.passwordChanged": {
    "message": "Password changed",
    "description": "Settings > Rukoo account: toast after changing the password. src/renderer/settings.js."
  },
  "settings.rukoo.newKey": {
    "message": "New recovery key",
    "description": "Settings > Rukoo account: row that makes a new recovery key. src/renderer/settings.js."
  },
  "settings.rukoo.newKeyHelp": {
    "message": "Your current recovery key stops working.",
    "description": "Settings > Rukoo account: description of the new recovery key row. src/renderer/settings.js."
  },
  "settings.rukoo.enterPassword": {
    "message": "Enter your password",
    "description": "Settings > Rukoo account: title of the dialog that asks for the password before a sensitive action. src/renderer/settings.js."
  },
  "settings.rukoo.continue": {
    "message": "Continue",
    "description": "Settings > Rukoo account: confirm button of the password dialog. src/renderer/settings.js."
  },
  "settings.rukoo.yourData": {
    "message": "Your data",
    "description": "Settings > Rukoo account: group title above the privacy and export rows. src/renderer/settings.js."
  },
  "settings.rukoo.export": {
    "message": "Export my data",
    "description": "Settings > Rukoo account: row and save dialog title to export the account data. src/renderer/settings.js."
  },
  "settings.rukoo.exportHelp": {
    "message": "Save everything in your account as a readable JSON file",
    "description": "Settings > Rukoo account: description of the export row. src/renderer/settings.js."
  },
  "settings.rukoo.exported": {
    "message": "Data exported",
    "description": "Settings > Rukoo account: toast after saving the export. src/renderer/settings.js."
  },
  "settings.rukoo.signOut": {
    "message": "Sign out",
    "description": "Settings > Rukoo account: row that signs this computer out. src/renderer/settings.js."
  },
  "settings.rukoo.signOutHelp": {
    "message": "This computer stops syncing. Team chat and your booking page stop here until you sign in again. Your categories stay on this computer.",
    "description": "Settings > Rukoo account: description of the sign out row. src/renderer/settings.js."
  },
  "settings.rukoo.webSignOutHelp": {
    "message": "This browser forgets your sign-in.",
    "description": "Settings > Rukoo account in the browser: description of the sign out row and text of its confirmation; the browser version of settings.rukoo.signOutHelp. src/renderer/rukoo-account.js."
  },
  "settings.rukoo.unsentChat": {
    "message": { "one": "{count} chat message hasn't been sent yet and is lost when you sign out.", "other": "{count} chat messages haven't been sent yet and are lost when you sign out." },
    "description": "Settings > Rukoo account: line added to the sign-out confirmation while team chat messages wait to be sent. {count}: those messages. src/renderer/rukoo-account.js"
  },
  "settings.rukoo.webUnsentChat": {
    "message": { "one": "{count} chat message in this browser hasn't been sent yet and is lost when you sign out.", "other": "{count} chat messages in this browser haven't been sent yet and are lost when you sign out." },
    "description": "Settings > Rukoo account in the browser: line added to the sign-out confirmation while team chat messages wait to be sent in this tab or another tab of the browser, which all share the sign-in. The browser version of settings.rukoo.unsentChat. {count}: those messages. src/renderer/rukoo-account.js"
  },
  "settings.rukoo.signedOut": {
    "message": "Signed out",
    "description": "Settings > Rukoo account: toast after signing out. src/renderer/settings.js."
  },
  "settings.rukoo.delete": {
    "message": "Delete account",
    "description": "Settings > Rukoo account: row and dialog title to delete the account. src/renderer/settings.js."
  },
  "settings.rukoo.deleteHelp": {
    "message": "Turns your booking page off and deletes its bookings, takes you out of every team chat workspace, then deletes your account and everything in it from the server. Your devices keep their own copy of your categories. This can't be undone.",
    "description": "Settings > Rukoo account: description of the delete row and text of its confirmation. src/renderer/settings.js."
  },
  "settings.rukoo.deleteChatNote": {
    "message": "Messages you wrote in team chat stay in their workspaces under a deleted member, until each workspace's retention removes them.",
    "description": "Settings > Rukoo account: note in the delete-account dialog while team chat is available. src/renderer/rukoo-account.js"
  },
  "settings.rukoo.webDeleteBooking": {
    "message": "If you have a booking page, deleting your account here also turns it off and deletes its bookings, and nobody can use its link again, a new account of yours included. To keep the link, delete your account in the Rukoo app on your computer.",
    "description": "Settings > Rukoo account in the browser: note in the delete-account dialog. The browser keeps no key for the booking page's link (its handle), so a deletion here gives the link up for good; the desktop app keeps a key that lets a new account take it back. src/renderer/rukoo-account.js"
  },
  "settings.rukoo.deleted": {
    "message": "Account deleted",
    "description": "Settings > Rukoo account: toast after deleting the account. src/renderer/settings.js."
  },
  "settings.rukoo.stored": {
    "message": "Stored in your account",
    "description": "Settings > Rukoo account: privacy page: group title above the counts of stored records while signed in. src/renderer/settings.js."
  },
  "settings.rukoo.storedLocal": {
    "message": "Stored on this computer",
    "description": "Settings > Rukoo account: privacy page: group title above the counts while signed out. src/renderer/settings.js."
  },
  "settings.rukoo.storedHelp": {
    "message": "Encrypted on your device before it leaves. Only your devices have the key.",
    "description": "Settings > Rukoo account: privacy page: note under the stored counts. src/renderer/settings.js."
  },
  "settings.rukoo.count.category": {
    "message": { "one": "{count} category", "other": "{count} categories" },
    "description": "Settings > Rukoo account: privacy page: number of inbox categories stored. src/renderer/settings.js."
  },
  "settings.rukoo.count.classification": {
    "message": { "one": "{count} sorted email", "other": "{count} sorted emails" },
    "description": "Settings > Rukoo account: privacy page: number of emails with a stored category. src/renderer/settings.js."
  },
  "settings.rukoo.count.correction": {
    "message": { "one": "{count} correction", "other": "{count} corrections" },
    "description": "Settings > Rukoo account: privacy page: number of corrections the user made. src/renderer/settings.js."
  },
  "settings.rukoo.serverUsage": {
    "message": "{size} on the server, encrypted",
    "description": "Settings > Rukoo account: privacy page: how much the account uses on the server. {size}: for example 12 KB. src/renderer/settings.js."
  },
  "settings.rukoo.canSee": {
    "message": "What the server can see",
    "description": "Settings > Rukoo account: privacy page: group title. src/renderer/settings.js."
  },
  "settings.rukoo.see.email": {
    "message": "Your email address",
    "description": "Settings > Rukoo account: privacy page: item the server can see. src/renderer/settings.js."
  },
  "settings.rukoo.see.devices": {
    "message": "Your devices' names and when they last connected",
    "description": "Settings > Rukoo account: privacy page: item the server can see. src/renderer/settings.js."
  },
  "settings.rukoo.see.records": {
    "message": "How many records you have, how large they are and when they change",
    "description": "Settings > Rukoo account: privacy page: item the server can see. src/renderer/settings.js."
  },
  "settings.rukoo.see.ip": {
    "message": "Your IP address, in the hosting provider's logs",
    "description": "Settings > Rukoo account: privacy page: item the server can see. src/renderer/settings.js."
  },
  "settings.rukoo.cantSee": {
    "message": "What it can't see",
    "description": "Settings > Rukoo account: privacy page: group title. src/renderer/settings.js."
  },
  "settings.rukoo.cantSeeHelp": {
    "message": "Your categories, your corrections, which email went where, and anything in your mail.",
    "description": "Settings > Rukoo account: privacy page: what stays unreadable to the server. src/renderer/settings.js."
  },
  "settings.rukoo.services": {
    "message": "Who handles your data",
    "description": "Settings > Rukoo account: privacy page: group title above the list of parties. src/renderer/settings.js."
  },
  "settings.rukoo.operatorHelp": {
    "message": "Runs the server. Gets your email address, your device names and your encrypted records.",
    "description": "Settings > Rukoo account: privacy page: what the server operator handles. src/renderer/settings.js."
  },
  "settings.rukoo.hostHelp": {
    "message": "Hosts the server, from {country}. {where}. Handles what the server sees, plus IP addresses in its logs.",
    "description": "Settings > Rukoo account: privacy page: what the hosting company handles. {country}: country name. {where}: a sentence like \"Data stored in the EU\". src/renderer/settings.js."
  },
  "settings.rukoo.usLaw": {
    "message": "As a US company it falls under US law, also for data stored in the EU.",
    "description": "Settings > Rukoo account: privacy page: note when the hosting company is based in the United States. src/renderer/settings.js."
  },
  "settings.rukoo.country.US": {
    "message": "the United States",
    "description": "Settings > Rukoo account: privacy page: country name used in hostHelp. src/renderer/settings.js."
  },
  "settings.rukoo.mailProviders": {
    "message": "Your mail providers",
    "description": "Settings > Rukoo account: privacy page: party title. src/renderer/settings.js."
  },
  "settings.rukoo.mailProvidersHelp": {
    "message": "Keep your mail as always. Nothing from your Rukoo account goes to them.",
    "description": "Settings > Rukoo account: privacy page: what mail providers handle. src/renderer/settings.js."
  },
  "settings.rukoo.nobodyElse": {
    "message": "Nobody else",
    "description": "Settings > Rukoo account: privacy page: party title. src/renderer/settings.js."
  },
  "settings.rukoo.nobodyElseHelp": {
    "message": "Rukoo uses no analytics, advertising or tracking services.",
    "description": "Settings > Rukoo account: privacy page: there are no other parties. src/renderer/settings.js."
  },
  "settings.rukoo.policy": {
    "message": "Privacy policy",
    "description": "Settings > Rukoo account: privacy page: row that opens the server operator's privacy policy. src/renderer/settings.js."
  },
  "settings.rukoo.policyHelp": {
    "message": "{operator}'s privacy policy",
    "description": "Settings > Rukoo account: privacy page: description of the privacy policy row. {operator}: who runs the server. src/renderer/settings.js."
  },
  "settings.rukoo.protocol": {
    "message": "How the encryption works",
    "description": "Settings > Rukoo account: privacy page: row that opens Rukoo's account protocol on GitHub. src/renderer/settings.js."
  },
  "settings.rukoo.protocolHelp": {
    "message": "Rukoo's account protocol on GitHub",
    "description": "Settings > Rukoo account: privacy page: description of the protocol row. src/renderer/settings.js."
  },
  "settings.rukoo.selfHost": {
    "message": "Run your own server",
    "description": "Settings > Rukoo account: privacy page: row that opens the self-hosting guide. src/renderer/settings.js."
  },
  "settings.rukoo.selfHostHelp": {
    "message": "Rukoo is open source. The guide shows how to host your own account server.",
    "description": "Settings > Rukoo account: privacy page: description of the self-hosting row. src/renderer/settings.js."
  },
  "categories.presets.needs-you.name": {
    "message": "Needs you",
    "description": "Inbox categories: the name of Rukoo's own \"Needs you\" category until the person renames it. A tab above the inbox and a row in Settings. src/main/categories/index.js (list)."
  },
  "categories.presets.needs-you.description": {
    "message": "Mail from people that asks you to do something: reply, decide, approve, sign, pay or show up.",
    "description": "Inbox categories: what belongs in the \"Needs you\" category. Shown in Settings and read by Jev, the model that sorts mail, so it must describe the mail clearly. src/main/categories/index.js (list)."
  },
  "categories.presets.to-read.name": {
    "message": "To read",
    "description": "Inbox categories: the name of Rukoo's own \"To read\" category until the person renames it. A tab above the inbox and a row in Settings. src/main/categories/index.js (list)."
  },
  "categories.presets.to-read.description": {
    "message": "Mail from people or organisations worth reading that needs nothing from you: news from colleagues, threads you are copied on, personal updates.",
    "description": "Inbox categories: what belongs in the \"To read\" category. Shown in Settings and read by Jev, the model that sorts mail, so it must describe the mail clearly. src/main/categories/index.js (list)."
  },
  "categories.presets.money.name": {
    "message": "Money",
    "description": "Inbox categories: the name of Rukoo's own \"Money\" category until the person renames it. A tab above the inbox and a row in Settings. src/main/categories/index.js (list)."
  },
  "categories.presets.money.description": {
    "message": "Invoices, payment requests, receipts, order confirmations, bank and tax mail, subscriptions and refunds.",
    "description": "Inbox categories: what belongs in the \"Money\" category. Shown in Settings and read by Jev, the model that sorts mail, so it must describe the mail clearly. src/main/categories/index.js (list)."
  },
  "categories.presets.updates.name": {
    "message": "Updates",
    "description": "Inbox categories: the name of Rukoo's own \"Updates\" category until the person renames it. A tab above the inbox and a row in Settings. src/main/categories/index.js (list)."
  },
  "categories.presets.updates.description": {
    "message": "Automatic notifications: deliveries, account and security alerts, comments and mentions in apps, social networks and forums.",
    "description": "Inbox categories: what belongs in the \"Updates\" category. Shown in Settings and read by Jev, the model that sorts mail, so it must describe the mail clearly. src/main/categories/index.js (list)."
  },
  "categories.presets.promotions.name": {
    "message": "Promotions",
    "description": "Inbox categories: the name of Rukoo's own \"Promotions\" category until the person renames it. A tab above the inbox and a row in Settings. src/main/categories/index.js (list)."
  },
  "categories.presets.promotions.description": {
    "message": "Newsletters, marketing, offers and discounts, and events or webinars someone is selling.",
    "description": "Inbox categories: what belongs in the \"Promotions\" category. Shown in Settings and read by Jev, the model that sorts mail, so it must describe the mail clearly. src/main/categories/index.js (list)."
  },
  "categories.errors.tooMany": {
    "message": "You can have up to {count} categories.",
    "description": "Inbox categories: error when adding a category past the limit. {count}: the limit. src/main/categories/index.js (saveCategory)."
  },
  "categories.errors.needName": {
    "message": "Give the category a name.",
    "description": "Inbox categories: error when saving a new category without a name. src/main/categories/index.js (saveCategory)."
  },
  "categories.errors.last": {
    "message": "Keep at least one category. To stop sorting, turn categories off.",
    "description": "Inbox categories: error when deleting the last category. src/main/categories/index.js (removeCategory)."
  },
  "mailbox.categories.label": {
    "message": "Inbox categories",
    "description": "Inbox categories in the main window: accessible name of the row of category tabs above the inbox. src/renderer/app.js."
  },
  "mailbox.categories.all": {
    "message": "All",
    "description": "Inbox categories in the main window: first category tab: the whole inbox. src/renderer/app.js."
  },
  "mailbox.categories.move": {
    "message": "Move to category",
    "description": "Inbox categories in the main window: message menu item that moves the email to another inbox category. src/renderer/app.js."
  },
  "mailbox.categories.pick": {
    "message": "Move to category",
    "description": "Inbox categories in the main window: title of the dialog that lists the categories to move emails to. src/renderer/app.js."
  },
  "mailbox.categories.moved": {
    "message": "Moved to {name}",
    "description": "Inbox categories in the main window: toast after moving emails to a category. {name}: the category. src/renderer/app.js."
  },
  "mailbox.categories.always": {
    "message": "Also future mail",
    "description": "Inbox categories in the main window: button in the toast after a move that also moves every later email from the same sender. src/renderer/app.js."
  },
  "mailbox.categories.alwaysDone": {
    "message": "Mail from {sender} goes to {name} from now on",
    "description": "Inbox categories in the main window: toast after choosing Also future mail for one sender. {sender}: the sender; {name}: the category. src/renderer/app.js."
  },
  "mailbox.categories.alwaysDoneMany": {
    "message": "Mail from these {count} senders goes to {name} from now on",
    "description": "Inbox categories in the main window: toast after choosing Also future mail for emails from several senders. {count}: number of senders; {name}: the category. src/renderer/app.js."
  },
  "mailbox.categories.empty": {
    "message": "Nothing in {name}",
    "description": "Inbox categories in the main window: empty inbox list when a category tab has no mail. {name}: the category. src/renderer/app.js."
  },
  "mailbox.categories.unreadCount": {
    "message": { "one": "{count} unread", "other": "{count} unread" },
    "description": "Inbox categories in the main window: accessible name of the unread count on a category tab. src/renderer/app.js."
  },
  "mailbox.categories.hidden": {
    "message": "Not shown in Inbox",
    "description": "Inbox categories: accessible name and tooltip of the crossed-out eye beside a category whose Show in Inbox switch is off, in the sidebar and in Settings > Inbox categories. src/renderer/app.js; src/renderer/categories-settings.js."
  },
  "mailbox.categories.hiddenTitle": {
    "message": "{name} isn't shown in Inbox",
    "description": "Inbox categories in the main window: tooltip of a category under Inbox in the sidebar whose Show in Inbox switch is off. {name}: the category. src/renderer/app.js."
  },
  "settings.general.categories": {
    "message": "Inbox categories",
    "description": "Settings > General: row that opens the inbox categories page. src/renderer/settings.js (render)."
  },
  "settings.general.categoriesOn": {
    "message": "On",
    "description": "Settings > General: value of the Inbox categories row when categories are on. src/renderer/settings.js (render)."
  },
  "settings.general.categoriesOff": {
    "message": "Off",
    "description": "Settings > General: value of the Inbox categories row when categories are off. src/renderer/settings.js (render)."
  },
  "settings.categories.title": {
    "message": "Inbox categories",
    "description": "Settings > Inbox categories: page title. src/renderer/categories-settings.js."
  },
  "settings.categories.on": {
    "message": "Sort the inbox into categories",
    "description": "Settings > Inbox categories: switch that turns categories on. src/renderer/categories-settings.js."
  },
  "settings.categories.onHelp": {
    "message": "The inbox gets tabs, like Needs you and Promotions. Nothing moves or changes on your mail server, and other mail apps see your inbox as before.",
    "description": "Settings > Inbox categories: help under the switch. src/renderer/categories-settings.js."
  },
  "settings.categories.list": {
    "message": "Categories",
    "description": "Settings > Inbox categories: group title above the list of categories. src/renderer/categories-settings.js."
  },
  "settings.categories.listHelp": {
    "message": "Each email goes to one category. When several fit, the one higher in the list wins.",
    "description": "Settings > Inbox categories: note under the list of categories. src/renderer/categories-settings.js."
  },
  "settings.categories.add": {
    "message": "Add a category",
    "description": "Settings > Inbox categories: row that adds a category. src/renderer/categories-settings.js."
  },
  "settings.categories.up": {
    "message": "Move up",
    "description": "Settings > Inbox categories: button that moves a category up the list. src/renderer/categories-settings.js."
  },
  "settings.categories.down": {
    "message": "Move down",
    "description": "Settings > Inbox categories: button that moves a category down the list. src/renderer/categories-settings.js."
  },
  "settings.categories.unsure": {
    "message": "When Rukoo isn't sure",
    "description": "Settings > Inbox categories: row: the category that gets mail Rukoo can't place. src/renderer/categories-settings.js."
  },
  "settings.categories.editTitle": {
    "message": "Edit category",
    "description": "Settings > Inbox categories: title of the dialog that edits a category. src/renderer/categories-settings.js."
  },
  "settings.categories.newTitle": {
    "message": "New category",
    "description": "Settings > Inbox categories: title of the dialog that adds a category. src/renderer/categories-settings.js."
  },
  "settings.categories.name": {
    "message": "Name",
    "description": "Settings > Inbox categories: label of the name field in the category dialog. src/renderer/categories-settings.js."
  },
  "settings.categories.description": {
    "message": "What belongs here",
    "description": "Settings > Inbox categories: label of the description field in the category dialog. src/renderer/categories-settings.js."
  },
  "settings.categories.descriptionHelp": {
    "message": "Rukoo, and Jev when it is on, read this to decide which mail goes here. Name the kinds of mail and senders.",
    "description": "Settings > Inbox categories: help under the description field. src/renderer/categories-settings.js."
  },
  "settings.categories.color": {
    "message": "Color",
    "description": "Settings > Inbox categories: label of the color choice in the category dialog. src/renderer/categories-settings.js."
  },
  "settings.categories.inbox": {
    "message": "Show in Inbox",
    "description": "Settings > Inbox categories: switch in the category dialog; off keeps the category's mail out of Inbox itself. Inbox is the label of mailbox.folders.inbox. src/renderer/categories-settings.js."
  },
  "settings.categories.inboxHelp": {
    "message": "When off, this mail stays out of Inbox and its unread count. You find it under the category in the sidebar, and search still finds it.",
    "description": "Settings > Inbox categories: help under the Show in Inbox switch in the category dialog. src/renderer/categories-settings.js."
  },
  "settings.categories.notify": {
    "message": "Notifications",
    "description": "Settings > Inbox categories: label of the switch in the category dialog that turns desktop notifications for the category's new mail on or off. src/renderer/categories-settings.js."
  },
  "settings.categories.notifyHelp": {
    "message": "Show a desktop notification for new mail in this category. This choice stays on this computer.",
    "description": "Settings > Inbox categories: help under the notifications switch in the category dialog. The choice isn't synced, so a phone can differ. src/renderer/categories-settings.js."
  },
  "settings.categories.notifyBlocked": {
    "message": "Notifications are off for all new mail, so this category stays quiet too. Turn on Email notifications in Settings > Notifications first.",
    "description": "Settings > Inbox categories: help under the disabled notifications switch in the category dialog while notifications are off for all mail (settings.general.notifications, whose label is the Notifications named here). src/renderer/categories-settings.js."
  },
  "settings.categories.notifyOff": {
    "message": "Notifications off",
    "description": "Settings > Inbox categories: tooltip and accessible name of the bell icon on a category row whose notifications are off. src/renderer/categories-settings.js."
  },
  "settings.categories.restore": {
    "message": "Use Rukoo's text",
    "description": "Settings > Inbox categories: button in the dialog that puts back the original name and description of one of Rukoo's own categories. src/renderer/categories-settings.js."
  },
  "settings.categories.deleteTitle": {
    "message": "Delete {name}?",
    "description": "Settings > Inbox categories: title of the confirmation before deleting a category. {name}: the category. src/renderer/categories-settings.js."
  },
  "settings.categories.deleteHelp": {
    "message": "Its mail goes to the other categories. Sender rules for it stop working.",
    "description": "Settings > Inbox categories: text of the confirmation before deleting a category. src/renderer/categories-settings.js."
  },
  "settings.categories.sorting": {
    "message": "Sorting",
    "description": "Settings > Inbox categories: group title above the sorting options. src/renderer/categories-settings.js."
  },
  "settings.categories.rules": {
    "message": "Rukoo sorts by the sender and the mail's headers, and by Gmail's own tabs for Gmail accounts. You can move any email, and choose to do the same for its sender from then on.",
    "description": "Settings > Inbox categories: explanation of how sorting works without Jev. src/renderer/categories-settings.js."
  },
  "settings.categories.jev": {
    "message": "Sort with Jev",
    "description": "Settings > Inbox categories: switch that turns on sorting with Jev, TypeSafe's decision model. src/renderer/categories-settings.js."
  },
  "settings.categories.jevHelp": {
    "message": "Jev, a decision model by TypeSafe, reads each new email and picks a category from your descriptions. Needs your own TypeSafe API key.",
    "description": "Settings > Inbox categories: help under the Jev switch. src/renderer/categories-settings.js."
  },
  "settings.categories.jevShares": {
    "message": "With Jev on, this computer sends the sender, the subject and the first 1,000 characters of each new inbox email, with your category names and descriptions, to TypeSafe, Inc. in the United States. TypeSafe's own terms apply to what it keeps. Nothing else leaves this computer.",
    "description": "Settings > Inbox categories: what turning Jev on shares, shown under the Jev rows. src/renderer/categories-settings.js."
  },
  "settings.categories.key": {
    "message": "TypeSafe API key",
    "description": "Settings > Inbox categories: row that sets the TypeSafe API key. src/renderer/categories-settings.js."
  },
  "settings.categories.keySet": {
    "message": "Set on this computer",
    "description": "Settings > Inbox categories: value of the API key row when a key is stored. src/renderer/categories-settings.js."
  },
  "settings.categories.keyMissing": {
    "message": "Not set",
    "description": "Settings > Inbox categories: value of the API key row without a key. src/renderer/categories-settings.js."
  },
  "settings.categories.keyPrompt": {
    "message": "TypeSafe API key",
    "description": "Settings > Inbox categories: title of the dialog to enter the API key. src/renderer/categories-settings.js."
  },
  "settings.categories.keyRemove": {
    "message": "Remove key",
    "description": "Settings > Inbox categories: button in the API key dialog that removes the stored key. src/renderer/categories-settings.js."
  },
  "settings.categories.needKey": {
    "message": "Add your TypeSafe API key first.",
    "description": "Settings > Inbox categories: toast when turning Jev on without a key. src/renderer/categories-settings.js."
  },
  "settings.categories.jevError.key": {
    "message": "TypeSafe didn't accept the API key. Check it, or turn Jev off.",
    "description": "Settings > Inbox categories: error under the Jev switch when the key is refused. src/renderer/categories-settings.js."
  },
  "settings.categories.jevError.busy": {
    "message": "TypeSafe is busy. Rukoo tries again in a few minutes and sorts by rules meanwhile.",
    "description": "Settings > Inbox categories: error under the Jev switch when TypeSafe is busy. src/renderer/categories-settings.js."
  },
  "settings.categories.jevError.network": {
    "message": "Can't reach TypeSafe. Rukoo tries again in a few minutes and sorts by rules meanwhile.",
    "description": "Settings > Inbox categories: error under the Jev switch when TypeSafe can't be reached. src/renderer/categories-settings.js."
  },
  "settings.categories.again": {
    "message": "Sort the inbox again",
    "description": "Settings > Inbox categories: row that sorts the whole inbox again. src/renderer/categories-settings.js."
  },
  "settings.categories.againHelp": {
    "message": "From the start, apart from the emails you moved yourself",
    "description": "Settings > Inbox categories: description of the sort again row. src/renderer/categories-settings.js."
  },
  "settings.categories.againDone": {
    "message": { "one": "Sorted {count} email", "other": "Sorted {count} emails" },
    "description": "Settings > Inbox categories: toast after sorting again. {count}: emails sorted. src/renderer/categories-settings.js."
  },
  "settings.categories.senders": {
    "message": "Senders with a rule",
    "description": "Settings > Inbox categories: group title above the list of sender rules. src/renderer/categories-settings.js."
  },
  "settings.categories.senderHelp": {
    "message": "Goes to {name}. Choose to remove the rule.",
    "description": "Settings > Inbox categories: description of a sender rule row. {name}: the category. src/renderer/categories-settings.js."
  },
  "settings.categories.senderRemove": {
    "message": "Remove the rule for {sender}?",
    "description": "Settings > Inbox categories: title of the confirmation before removing a sender rule. src/renderer/categories-settings.js."
  },
  "settings.categories.senderRemoveHelp": {
    "message": "New mail from this sender is sorted like any other mail again.",
    "description": "Settings > Inbox categories: text of the confirmation before removing a sender rule. src/renderer/categories-settings.js."
  },
  "settings.categories.sync": {
    "message": "Your categories, the category each email got and your corrections are in your Rukoo account, so your other devices show the same.",
    "description": "Settings > Inbox categories: note when signed in to a Rukoo account. src/renderer/categories-settings.js."
  },
  "settings.categories.syncLocal": {
    "message": "These stay on this computer. Sign in to a Rukoo account to see the same categories on your other devices.",
    "description": "Settings > Inbox categories: note when not signed in to a Rukoo account. src/renderer/categories-settings.js."
  },
  "settings.rukoo.typesafe": {
    "message": "TypeSafe, Inc.",
    "description": "Settings > Rukoo account > What's stored and shared: name of the party that sorts mail with Jev. src/renderer/rukoo-account.js (privacyPage)."
  },
  "settings.rukoo.typesafeHelp": {
    "message": "Sorts your inbox with Jev, because you turned it on on this computer. Gets the sender, subject and first 1,000 characters of each new inbox email, in the United States. Its own terms apply to what it keeps.",
    "description": "Settings > Rukoo account > What's stored and shared: what TypeSafe handles when Jev is on. src/renderer/rukoo-account.js (privacyPage)."
  },
  "whatsNew.welcome.title": {
    "message": "Set up inbox categories",
    "description": "\"What's new in Rukoo 2.1\" guide: title of the first step. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.lead": {
    "message": "Rukoo can now sort your inbox into categories, the way Gmail does with its tabs, but for every account you use. Your mail itself doesn't change.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.categoriesTitle": {
    "message": "Inbox categories",
    "description": "\"What's new in Rukoo 2.1\" guide: first feature on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.categoriesText": {
    "message": "Needs you, To read, Money, Updates and Promotions, under Inbox in the sidebar. Rukoo never moves or labels mail, so other mail apps see your inbox as before.",
    "description": "\"What's new in Rukoo 2.1\" guide: text of the first feature. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.syncTitle": {
    "message": "The same on every device",
    "description": "\"What's new in Rukoo 2.1\" guide: second feature on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.syncText": {
    "message": "A free Rukoo account keeps your categories and corrections the same on your computers and phone. It is end-to-end encrypted.",
    "description": "\"What's new in Rukoo 2.1\" guide: text of the second feature. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.jevTitle": {
    "message": "Smarter sorting, if you want it",
    "description": "\"What's new in Rukoo 2.1\" guide: third feature on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.jevText": {
    "message": "With your own TypeSafe key, Jev sorts the mail Rukoo's rules aren't sure about.",
    "description": "\"What's new in Rukoo 2.1\" guide: text of the third feature. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.calendarTitle": {
    "message": "Calendar and booking page",
    "description": "\"What's new in Rukoo 2.1\" guide: fourth feature on the first step, the calendar's additions and the booking page. src/renderer/whats-new.js."
  },
  "whatsNew.welcome.calendarText": {
    "message": "A month view, repeating events and reminders. On your booking page, people and their AI assistants pick a time with you.",
    "description": "\"What's new in Rukoo 2.1\" guide: text of the fourth feature, about the calendar and the booking page (Settings → Booking page). src/renderer/whats-new.js."
  },
  "whatsNew.notNow": {
    "message": "Not now",
    "description": "\"What's new in Rukoo 2.1\" guide: button that closes the guide on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.start": {
    "message": "Set it up",
    "description": "\"What's new in Rukoo 2.1\" guide: button that starts the guide on the first step. src/renderer/whats-new.js."
  },
  "whatsNew.next": {
    "message": "Next",
    "description": "\"What's new in Rukoo 2.1\" guide: button to the next step. src/renderer/whats-new.js."
  },
  "whatsNew.step": {
    "message": "Step {step} of {count}",
    "description": "\"What's new\" guide: accessible name of the progress dots. {step}: this step, {count}: all steps. src/renderer/whats-new.js."
  },
  "whatsNew.categories.title": {
    "message": "Choose your categories",
    "description": "\"What's new in Rukoo 2.1\" guide: title of the categories step. src/renderer/whats-new.js."
  },
  "whatsNew.categories.lead": {
    "message": "Rukoo starts with these five. Turn off the ones you don't need; you can rename them, change their colors or add your own later in Settings.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the categories step for someone without categories yet. src/renderer/whats-new.js."
  },
  "whatsNew.categories.leadExisting": {
    "message": "These are your categories. Change them in Settings > Mail > Inbox categories.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the categories step for someone who already has categories. src/renderer/whats-new.js."
  },
  "whatsNew.categories.unsureHelp": {
    "message": "Mail the rules can't place goes here.",
    "description": "\"What's new in Rukoo 2.1\" guide: help under \"When Rukoo isn't sure\" on the categories step. src/renderer/whats-new.js."
  },
  "whatsNew.categories.keepOne": {
    "message": "Keep at least one category.",
    "description": "\"What's new in Rukoo 2.1\" guide: toast when every category is turned off. src/renderer/whats-new.js."
  },
  "whatsNew.account.title": {
    "message": "Keep them the same on every device",
    "description": "\"What's new in Rukoo 2.1\" guide: title of the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.lead": {
    "message": "Your categories, the category each email got and your corrections live in a Rukoo account, so your phone and other computers sort the same way.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.e2e": {
    "message": "End-to-end encrypted.",
    "description": "\"What's new in Rukoo 2.1\" guide: start of the note about encryption on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.e2eText": {
    "message": "Rukoo encrypts it on this device with a key only your devices have. The server never sees your mail, senders or category names.",
    "description": "\"What's new in Rukoo 2.1\" guide: rest of the note about encryption on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.email": {
    "message": "Email address",
    "description": "\"What's new in Rukoo 2.1\" guide: placeholder of the email field on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.password": {
    "message": "Password, at least 12 characters",
    "description": "\"What's new in Rukoo 2.1\" guide: placeholder of the new password field on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.passwordSignIn": {
    "message": "Password",
    "description": "\"What's new in Rukoo 2.1\" guide: placeholder of the password field when signing in on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.signedInHelp": {
    "message": "Your categories sync with your other devices.",
    "description": "\"What's new in Rukoo 2.1\" guide: shown under \"Signed in as\" on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.create": {
    "message": "Create a Rukoo account",
    "description": "\"What's new in Rukoo 2.1\" guide: first choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.createHint": {
    "message": "Free. While sign-ups are limited, you need an invite code.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under the first choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.createHintCode": {
    "message": "Free. Rukoo emails you a code to check your address.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under the first choice on the account step, on a server that checks addresses with a code sent by email instead of asking for an invite code (whatsNew.account.createHint). src/renderer/whats-new.js."
  },
  "whatsNew.account.signIn": {
    "message": "I already have an account",
    "description": "\"What's new in Rukoo 2.1\" guide: second choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.signInHint": {
    "message": "Sign in with the account you made on another device.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under the second choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.local": {
    "message": "Only on this computer",
    "description": "\"What's new in Rukoo 2.1\" guide: third choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.inviteOrLink": {
    "message": "Invite code or invitation link",
    "description": "Placeholder of the invite field in the What's new account step, when the server takes a team chat invitation link as an invite code. src/renderer/whats-new.js"
  },
  "whatsNew.account.inviteOrLinkOptional": {
    "message": "Invite code or invitation link (optional)",
    "description": "Placeholder of the invite field in the What's new account step, when the server takes a team chat invitation link as an invite code and checks addresses with a code sent by email, so the field may stay empty. src/renderer/whats-new.js (invitePlaceholder)"
  },
  "whatsNew.account.localHint": {
    "message": "No account. You can make one later in Settings > Rukoo account.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under the third choice on the account step. src/renderer/whats-new.js."
  },
  "whatsNew.account.saveKey": {
    "message": "Tick the box once you saved the key.",
    "description": "\"What's new in Rukoo 2.1\" guide: toast on the recovery key step when the box is not ticked. src/renderer/whats-new.js."
  },
  "whatsNew.jev.title": {
    "message": "Smarter sorting with Jev",
    "description": "\"What's new in Rukoo 2.1\" guide: title of the Jev step. src/renderer/whats-new.js."
  },
  "whatsNew.jev.lead": {
    "message": "Rukoo sorts by the sender and the mail's headers, and on Gmail accounts by Gmail's own tabs. For mail it isn't sure about, Jev, a decision model by TypeSafe, can read the email and choose from your categories.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the Jev step. src/renderer/whats-new.js."
  },
  "whatsNew.jev.rules": {
    "message": "Rules only",
    "description": "\"What's new in Rukoo 2.1\" guide: first choice on the Jev step. src/renderer/whats-new.js."
  },
  "whatsNew.jev.rulesHint": {
    "message": "Nothing leaves this computer. Mail Rukoo isn't sure about goes to {name}.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under \"Rules only\". {name}: the category for unsure mail. src/renderer/whats-new.js."
  },
  "whatsNew.jev.use": {
    "message": "Use Jev with my TypeSafe key",
    "description": "\"What's new in Rukoo 2.1\" guide: second choice on the Jev step. src/renderer/whats-new.js."
  },
  "whatsNew.jev.useHint": {
    "message": "Optional. TypeSafe charges you for what you use.",
    "description": "\"What's new in Rukoo 2.1\" guide: hint under the second choice on the Jev step. src/renderer/whats-new.js."
  },
  "whatsNew.jev.keySaved": {
    "message": "Key saved; enter a new one to replace it",
    "description": "\"What's new in Rukoo 2.1\" guide: placeholder of the key field when a key is already saved. src/renderer/whats-new.js."
  },
  "whatsNew.jev.needKey": {
    "message": "Enter your TypeSafe key, or choose Rules only.",
    "description": "\"What's new in Rukoo 2.1\" guide: toast when Jev is chosen without a key. src/renderer/whats-new.js."
  },
  "whatsNew.done.title": {
    "message": "You're all set",
    "description": "\"What's new in Rukoo 2.1\" guide: title of the last step. src/renderer/whats-new.js."
  },
  "whatsNew.done.lead": {
    "message": "Rukoo sorts your inbox now, and new mail as it arrives. Move an email to another category any time; Rukoo can remember that for its sender.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the last step. src/renderer/whats-new.js."
  },
  "whatsNew.done.leadExisting": {
    "message": "Your inbox is already sorted. Rukoo keeps doing it as new mail arrives.",
    "description": "\"What's new in Rukoo 2.1\" guide: introduction on the last step when categories were already on. src/renderer/whats-new.js."
  },
  "whatsNew.done.categories": {
    "message": { "one": "{count} category", "other": "{count} categories" },
    "description": "\"What's new\" guide, last step: how many categories. {count}: the number. src/renderer/whats-new.js."
  },
  "whatsNew.done.synced": {
    "message": "Synced with {email}",
    "description": "\"What's new in Rukoo 2.1\" guide: summary line when signed in. {email}: the account email address. src/renderer/whats-new.js."
  },
  "whatsNew.done.syncedHelp": {
    "message": "Your other devices show the same categories.",
    "description": "\"What's new in Rukoo 2.1\" guide: help under the synced summary line. src/renderer/whats-new.js."
  },
  "whatsNew.done.local": {
    "message": "Only on this computer",
    "description": "\"What's new in Rukoo 2.1\" guide: summary line without an account. src/renderer/whats-new.js."
  },
  "whatsNew.done.localHelp": {
    "message": "Make an account any time in Settings > Rukoo account.",
    "description": "\"What's new in Rukoo 2.1\" guide: help under the summary line without an account. src/renderer/whats-new.js."
  },
  "whatsNew.done.jev": {
    "message": "Jev sorts what the rules aren't sure about",
    "description": "\"What's new in Rukoo 2.1\" guide: summary line with Jev on. src/renderer/whats-new.js."
  },
  "whatsNew.done.jevHelp": {
    "message": "With your TypeSafe key.",
    "description": "\"What's new in Rukoo 2.1\" guide: help under the Jev summary line. src/renderer/whats-new.js."
  },
  "whatsNew.done.rules": {
    "message": "Sorted by rules",
    "description": "\"What's new in Rukoo 2.1\" guide: summary line without Jev. src/renderer/whats-new.js."
  },
  "whatsNew.done.sort": {
    "message": "Sort my inbox",
    "description": "\"What's new in Rukoo 2.1\" guide: button that finishes the guide and sorts the inbox. src/renderer/whats-new.js."
  },
  "whatsNew.done.close": {
    "message": "Done",
    "description": "\"What's new in Rukoo 2.1\" guide: button that closes the guide when categories were already on. src/renderer/whats-new.js."
  },
  "whatsNew.settingsRow": {
    "message": "Set up inbox categories",
    "description": "Settings > General: row that opens the inbox categories guide again (src/renderer/whats-new.js), titled the same. The first-run setup wizard (src/renderer/setup.js) is something else. src/renderer/settings.js"
  },
  "whatsNew.settingsHelp": {
    "message": "Step by step, with the Rukoo account and Jev",
    "description": "Settings > About: description of the \"What's new\" row. src/renderer/settings.js."
  },
  "updates.button.label": {
    "message": "Update to {version}",
    "description": "Sidebar: small button above the sync status when a newer Rukoo is on GitHub. {version}: e.g. 2.1.0. src/renderer/app.js (updateButton)."
  },
  "updates.button.title": {
    "message": "Rukoo {version} is available. Opens its download page.",
    "description": "Sidebar: tooltip of the update button. {version}: e.g. 2.1.0. src/renderer/app.js (updateButton)."
  },
  "settings.updates.title": {
    "message": "Automatic update checks",
    "description": "Settings > Updates & about: switch for checking GitHub for new releases every few hours. src/renderer/settings.js"
  },
  "settings.updates.helpDownloads": {
    "message": "Rukoo asks GitHub for new releases every few hours and downloads them. GitHub sees your IP address.",
    "description": "Settings > Updates & about: help under Automatic update checks on installs that can update themselves (the Windows installer and the Linux AppImage). src/renderer/settings.js"
  },
  "settings.updates.helpNotify": {
    "message": "Rukoo asks GitHub for new releases every few hours and tells you when one is out. GitHub sees your IP address.",
    "description": "Settings > Updates & about: help under Automatic update checks on installs that can't update themselves (macOS, the portable Windows app, the .deb package and a checkout). src/renderer/settings.js"
  },
  "settings.updates.checkNow": {
    "message": "Check for updates",
    "description": "Settings > Updates & about: row that checks for a new release now; its value says what the last check found. src/renderer/settings.js"
  },
  "settings.updates.checkNowCue": {
    "message": "Check now",
    "description": "Settings > Updates & about: drawn like a button at the end of the Check for updates row, which checks when clicked. src/renderer/settings.js"
  },
  "settings.updates.available": {
    "message": "Rukoo {version} is available",
    "description": "Settings > About: value of Check now, and a toast, when a newer Rukoo exists. {version}: e.g. 2.1.0. src/renderer/settings.js."
  },
  "settings.updates.upToDate": {
    "message": "Rukoo is up to date",
    "description": "Settings > About: value of Check now, and a toast, when no newer Rukoo exists. src/renderer/settings.js."
  },
  "settings.updates.failed": {
    "message": "Couldn't reach GitHub. Try again later.",
    "description": "Settings > About: toast when the update check failed. src/renderer/settings.js."
  },
  "updates.button.restart": {
    "message": "Restart to update",
    "description": "Sidebar: the update button once a newer Rukoo has downloaded; restarts into it. src/renderer/app.js (updateButton)."
  },
  "updates.button.restartTitle": {
    "message": "Rukoo {version} has downloaded. Restarts Rukoo to install it.",
    "description": "Sidebar: tooltip of the Restart to update button. {version}: e.g. 2.1.1. src/renderer/app.js (updateButton)."
  },
  "settings.updates.channel": {
    "message": "Update channel",
    "description": "Settings > About: row and picker title for which releases the update check offers. src/renderer/settings.js."
  },
  "settings.updates.stable": {
    "message": "Stable",
    "description": "Settings > About > Update channel: option for tested releases. src/renderer/settings.js (CHANNELS)."
  },
  "settings.updates.stableHint": {
    "message": "Tested releases, about every two weeks. Coming from Nightly, Rukoo waits for the next one.",
    "description": "Settings > About > Update channel: explanation under Stable. Switching back from Nightly never installs an older version. src/renderer/settings.js (CHANNELS)."
  },
  "settings.updates.nightly": {
    "message": "Nightly",
    "description": "Settings > About > Update channel: option for daily development builds. Product term; keep it short. src/renderer/settings.js (CHANNELS)."
  },
  "settings.updates.nightlyHint": {
    "message": "The newest changes, built each day something changed. Can contain bugs.",
    "description": "Settings > About > Update channel: explanation under Nightly. src/renderer/settings.js (CHANNELS)."
  },
  "settings.updates.downloading": {
    "message": "Downloading Rukoo {version} ({percent}%)",
    "description": "Settings > About: value of Check now while an update downloads. {version}: e.g. 2.1.1; {percent}: 0 to 100. src/renderer/settings.js (updatesValue)."
  },
  "settings.updates.ready": {
    "message": "Rukoo {version} installs when you quit",
    "description": "Settings > About: value of Check now, and a toast, once an update has downloaded. {version}: e.g. 2.1.1. src/renderer/settings.js (updatesValue)."
  },
  "settings.updates.restart": {
    "message": "Restart to update",
    "description": "Settings > About: row that restarts Rukoo into a downloaded update. src/renderer/settings.js."
  },
  "settings.updates.restartHelp": {
    "message": "Closes Rukoo, installs the new version and opens it again.",
    "description": "Settings > About: description of the Restart to update row. src/renderer/settings.js."
  },
  "settings.keyboard.title": {
    "message": "Keyboard shortcuts",
    "description": "Settings > Keyboard shortcuts: page title and row on the Settings overview. src/renderer/settings.js."
  },
  "settings.keyboard.rowHelp": {
    "message": "Use the shortcuts of the mail app you know",
    "description": "Settings > Keyboard shortcuts: description of the row on the Settings overview. src/renderer/settings.js."
  },
  "settings.keyboard.intro": {
    "message": "Pick the mail app whose shortcuts you know. Rukoo's own are the default.",
    "description": "Settings > Keyboard shortcuts: text above the list of schemes. src/renderer/settings.js."
  },
  "settings.keyboard.list": {
    "message": "Shortcuts in {scheme}",
    "description": "Settings > Keyboard shortcuts: group title above the shortcuts of the chosen scheme. {scheme}: e.g. Gmail. src/renderer/settings.js."
  },
  "settings.keyboard.fixed": {
    "message": "In every scheme, Ctrl+J opens the chat, Ctrl+Z undoes and Esc closes or clears. With mail from one sender grouped, Right arrow and Left arrow open and close a group. Once you've selected an email with the key for it, the keys for the next and previous email move the blue outline without opening anything, and the selection stays until you press Esc. Enter opens the email in the outline.",
    "description": "Settings > Keyboard shortcuts: note under the list of shortcuts. The blue outline is the keyboard's focus ring on a row of the message list; the key for selecting is the Select or deselect email shortcut. src/renderer/settings.js."
  },
  "settings.keyboard.actions.compose": {
    "message": "New message",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.reply": {
    "message": "Reply",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.replyAll": {
    "message": "Reply all",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.forward": {
    "message": "Forward",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.archive": {
    "message": "Archive",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.delete": {
    "message": "Delete",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.read": {
    "message": "Mark as read",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.unread": {
    "message": "Mark as unread",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.toggleRead": {
    "message": "Mark as read or unread",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.readAll": {
    "message": "Mark all as read",
    "description": "Settings > Keyboard shortcuts: name of the action that marks every unread email the list shows read, in the list of shortcuts. src/renderer/settings.js."
  },
  "settings.keyboard.actions.star": {
    "message": "Star",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.move": {
    "message": "Move to folder",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.category": {
    "message": "Move to category",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.next": {
    "message": "Next email",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.previous": {
    "message": "Previous email",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.toggleSelect": {
    "message": "Select or deselect email",
    "description": "Settings > Keyboard shortcuts: name of the action that adds the email at the keyboard's focus ring to the selection, or takes it out again, in the list of shortcuts. src/renderer/settings.js."
  },
  "settings.keyboard.actions.focusNext": {
    "message": "Next email without opening it",
    "description": "Settings > Keyboard shortcuts: name of the action that moves the keyboard's focus ring to the next email in the list without opening it or changing the selection, in the list of shortcuts. src/renderer/settings.js."
  },
  "settings.keyboard.actions.focusPrevious": {
    "message": "Previous email without opening it",
    "description": "Settings > Keyboard shortcuts: name of the action that moves the keyboard's focus ring to the previous email in the list without opening it or changing the selection, in the list of shortcuts. src/renderer/settings.js."
  },
  "settings.keyboard.actions.search": {
    "message": "Search",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.sync": {
    "message": "Sync",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.print": {
    "message": "Print",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.keyboard.actions.selectAll": {
    "message": "Select all",
    "description": "Settings > Keyboard shortcuts: name of an action in the list of shortcuts, and in a scheme's example line. src/renderer/settings.js."
  },
  "settings.swipe.title": {
    "message": "Swipe and quick actions",
    "description": "Settings > Swipe and quick actions: page title and row on the Settings overview. src/renderer/settings.js."
  },
  "settings.swipe.rowHelp": {
    "message": "What a swipe or the buttons on an email do",
    "description": "Settings > Swipe and quick actions: description of the row on the Settings overview. src/renderer/settings.js."
  },
  "settings.swipe.touch": {
    "message": "Swipe on touch screens",
    "description": "Settings > Swipe and quick actions: switch for swiping list rows. src/renderer/settings.js."
  },
  "settings.swipe.touchHelp": {
    "message": "Swipe an email in the list with a finger or pen.",
    "description": "Settings > Swipe and quick actions: description of the swipe switch. src/renderer/settings.js."
  },
  "settings.swipe.right": {
    "message": "Swipe right",
    "description": "Settings > Swipe and quick actions: row and dialog title: the action of a swipe to the right. src/renderer/settings.js."
  },
  "settings.swipe.left": {
    "message": "Swipe left",
    "description": "Settings > Swipe and quick actions: row and dialog title: the action of a swipe to the left. src/renderer/settings.js."
  },
  "settings.swipe.quick": {
    "message": "Quick actions",
    "description": "Settings > Swipe and quick actions: group title above the quick action switches. src/renderer/settings.js."
  },
  "settings.swipe.quickHelp": {
    "message": "The buttons on an email under the mouse, at most four.",
    "description": "Settings > Swipe and quick actions: text under the quick action switches. src/renderer/settings.js."
  },
  "settings.swipe.quickMax": {
    "message": "Choose at most four quick actions.",
    "description": "Settings > Swipe and quick actions: toast when a fifth quick action is turned on. src/renderer/settings.js."
  },
  "settings.actions.none": {
    "message": "Nothing",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.read": {
    "message": "Mark as read or unread",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.archive": {
    "message": "Archive",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.delete": {
    "message": "Delete",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.star": {
    "message": "Star",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.move": {
    "message": "Move to folder",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "settings.actions.category": {
    "message": "Move to category",
    "description": "Settings > Swipe and quick actions: an action for a swipe or a quick action button. src/renderer/settings.js."
  },
  "mailbox.selection.all": {
    "message": "Select all",
    "description": "List toolbar while selecting: tooltip of the checkbox that selects every email shown, with its shortcut. src/renderer/app.js (renderListTools)."
  },
  "categories.activity.sorting": {
    "message": "Sorting your inbox",
    "description": "Sidebar, sorting status and its panel: line above the sync status while the rules sort a lot of email. src/renderer/sort-activity.js."
  },
  "categories.activity.sortingJev": {
    "message": "Jev is sorting",
    "description": "Sidebar, sorting status and its panel: line above the sync status while Jev sorts, followed by a count such as 12/48. src/renderer/sort-activity.js."
  },
  "categories.activity.sorted": {
    "message": { "one": "Sorted {count} email", "other": "Sorted {count} emails" },
    "description": "Sidebar, sorting status and its panel: line above the sync status, and in the panel, after a sort someone asked for. {count}: emails sorted. src/renderer/sort-activity.js."
  },
  "categories.activity.nothing": {
    "message": "Nothing new to sort",
    "description": "Sidebar, sorting status and its panel: line above the sync status after a sort that found nothing to sort. src/renderer/sort-activity.js."
  },
  "categories.activity.waitingUntil": {
    "message": "Jev waits until {time}",
    "description": "Sidebar, sorting status and its panel: line above the sync status while TypeSafe is busy or out of reach. {time}: when Rukoo tries again, such as 14:32. src/renderer/sort-activity.js."
  },
  "categories.activity.waitingTitle": {
    "message": "Jev is waiting",
    "description": "Sidebar, sorting status and its panel: panel title, and the line above the sync status, while TypeSafe is busy or out of reach. src/renderer/sort-activity.js."
  },
  "categories.activity.keyRefused": {
    "message": "Jev can't use your key",
    "description": "Sidebar, sorting status and its panel: line above the sync status and panel title when TypeSafe refused the API key. src/renderer/sort-activity.js."
  },
  "categories.activity.show": {
    "message": "What Jev is doing",
    "description": "Sidebar, sorting status and its panel: tooltip of the line above the sync status, and the accessible name of its panel. src/renderer/sort-activity.js."
  },
  "categories.activity.titleJev": {
    "message": "Jev is sorting your inbox",
    "description": "Sidebar, sorting status and its panel: panel title while Jev sorts. src/renderer/sort-activity.js."
  },
  "categories.activity.titleSorting": {
    "message": "Sorting your inbox",
    "description": "Sidebar, sorting status and its panel: panel title while the rules sort, without Jev. src/renderer/sort-activity.js."
  },
  "categories.activity.titleDone": {
    "message": "Your inbox is sorted",
    "description": "Sidebar, sorting status and its panel: panel title when nothing is being sorted. src/renderer/sort-activity.js."
  },
  "categories.activity.progress": {
    "message": "{done} of {total} sorted",
    "description": "Sidebar, sorting status and its panel: panel, under the title while sorting. {done}: emails sorted so far, {total}: emails in this sort. src/renderer/sort-activity.js."
  },
  "categories.activity.lessThanMinute": {
    "message": "less than a minute left",
    "description": "Sidebar, sorting status and its panel: panel, after the progress while sorting. src/renderer/sort-activity.js."
  },
  "categories.activity.minutesLeft": {
    "message": { "one": "about {count} minute left", "other": "about {count} minutes left" },
    "description": "Sidebar, sorting status and its panel: panel, after the progress while sorting. {count}: minutes. src/renderer/sort-activity.js."
  },
  "categories.activity.busy": {
    "message": "TypeSafe is busy.",
    "description": "Sidebar, sorting status and its panel: panel text while TypeSafe is busy. src/renderer/sort-activity.js."
  },
  "categories.activity.network": {
    "message": "Rukoo can't reach TypeSafe.",
    "description": "Sidebar, sorting status and its panel: panel text while TypeSafe is out of reach. src/renderer/sort-activity.js."
  },
  "categories.activity.retryAt": {
    "message": "Rukoo tries again at {time}.",
    "description": "Sidebar, sorting status and its panel: panel text after why Jev waits. {time}: such as 14:32. src/renderer/sort-activity.js."
  },
  "categories.activity.keyText": {
    "message": "TypeSafe didn't accept your API key. Check it in Settings, or turn Jev off.",
    "description": "Sidebar, sorting status and its panel: panel text when TypeSafe refused the API key. src/renderer/sort-activity.js."
  },
  "categories.activity.waitingCount": {
    "message": { "one": "{count} email waits for Jev.", "other": "{count} emails wait for Jev." },
    "description": "Sidebar, sorting status and its panel: panel text while Jev waits. {count}: emails. src/renderer/sort-activity.js."
  },
  "categories.activity.newMailJev": {
    "message": "Jev sorts new email as it comes in.",
    "description": "Sidebar, sorting status and its panel: panel text when sorting is done, with Jev on. src/renderer/sort-activity.js."
  },
  "categories.activity.newMail": {
    "message": "Rukoo sorts new email as it comes in.",
    "description": "Sidebar, sorting status and its panel: panel text when sorting is done, without Jev. src/renderer/sort-activity.js."
  },
  "categories.activity.recent": {
    "message": "Just sorted",
    "description": "Sidebar, sorting status and its panel: panel, heading above Jev's last decisions. src/renderer/sort-activity.js."
  },
  "categories.activity.sure": {
    "message": "{percent}% sure",
    "description": "Sidebar, sorting status and its panel: panel, after the sender of an email Jev sorted. {percent}: Jev's confidence. src/renderer/sort-activity.js."
  },
  "categories.activity.unsure": {
    "message": "not sure it's {name} ({percent}%)",
    "description": "Sidebar, sorting status and its panel: panel, after the sender of an email Jev wasn't sure about, which went to the category for unsure mail. {name}: the category Jev leaned to, {percent}: its confidence. src/renderer/sort-activity.js."
  },
  "categories.activity.meanwhile": {
    "message": "Emails Jev hasn't reached yet stay where they are for now.",
    "description": "Sidebar, sorting status and its panel: panel note while Jev sorts or waits. src/renderer/sort-activity.js."
  },
  "categories.activity.settings": {
    "message": "Settings",
    "description": "Sidebar, sorting status and its panel: panel button that opens Settings > Inbox categories. src/renderer/sort-activity.js."
  },
  "categories.activity.checkKey": {
    "message": "Check the key",
    "description": "Sidebar, sorting status and its panel: panel button that opens Settings > Inbox categories when the key was refused. src/renderer/sort-activity.js."
  },
  "meeting.title": {
    "message": "Meetings",
    "description": "Accessible name of the meeting view, the third mode next to Mail and Calendar. src/renderer/app.js (renderShell)"
  },
  "meeting.mode.label": {
    "message": "Meet",
    "description": "Title bar mode tabs: the tab that shows Rukoo Voice meetings. Short; the tabs share the title bar with the search. src/renderer/app.js (renderModeSwitch)"
  },
  "meeting.mode.shortcut": {
    "message": "Meet (Ctrl+3)",
    "description": "Tooltip of the Meet tab in the title bar's mode tabs, with its keyboard shortcut. A narrow window shows the tab as an icon, so this also names it. src/renderer/app.js (renderModeSwitch)"
  },
  "meeting.untitled": {
    "message": "Meeting at {time}",
    "description": "Meeting view, sidebar list and title bar: title of a meeting without a title or linked event; time is when it started, such as 09:31. src/renderer/meeting.js (titleOf)"
  },
  "meeting.untitledNoTime": {
    "message": "Meeting",
    "description": "Meeting view and chat panel: title of a meeting without a title, a linked event or a start time yet. src/renderer/meeting.js (titleOf)"
  },
  "meeting.errors.offline": {
    "message": "Rukoo Voice isn't running, or Rukoo can't reach it.",
    "description": "Meeting view toast: a command to Rukoo Voice failed because it is not connected (error code offline). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.timeout": {
    "message": "Rukoo Voice didn't answer. Try again.",
    "description": "Meeting view toast: Rukoo Voice did not answer a command in time (timeout). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.busy": {
    "message": "Rukoo Voice is already recording a meeting.",
    "description": "Meeting view toast: Record was clicked while another meeting records (busy). src/renderer/meeting.js (voiceError, notReadyText)"
  },
  "meeting.errors.not_found": {
    "message": "Rukoo Voice doesn't have this meeting.",
    "description": "Meeting view toast: Rukoo Voice no longer has the meeting a command named (not_found). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.not_recording": {
    "message": "This meeting isn't recording.",
    "description": "Meeting view toast: Stop, Pause, Resume or Mark on a meeting that no longer records (not_recording). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.not_available": {
    "message": "Rukoo Voice can't do that for this meeting.",
    "description": "Meeting view toast: Rukoo Voice cannot do the command for this meeting or in its version (not_available). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.failed": {
    "message": "Rukoo Voice couldn't do that.",
    "description": "Meeting view toast: Rukoo Voice tried a command and failed, or another error. src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.bad_request": {
    "message": "Rukoo Voice didn't understand the request. Update Rukoo Voice or Rukoo.",
    "description": "Meeting view toast: Rukoo Voice refused a command it could not read (bad_request). src/renderer/meeting.js (voiceError)"
  },
  "meeting.errors.unknown_command": {
    "message": "This Rukoo Voice can't do that yet. Update Rukoo Voice.",
    "description": "Meeting view toast: an older Rukoo Voice does not know the command (unknown_command). src/renderer/meeting.js (voiceError)"
  },
  "meeting.voice.connecting": {
    "message": "Connecting to Rukoo Voice…",
    "description": "Meeting view empty state heading and toast while Rukoo connects to Rukoo Voice. src/renderer/meeting.js (emptyHtml, notReadyText)"
  },
  "meeting.voice.updateRukoo": {
    "message": "This Rukoo Voice is newer than Rukoo. Update Rukoo to record meetings.",
    "description": "Meeting view and Settings > Meetings: Rukoo Voice speaks only a newer bridge protocol than this Rukoo. src/renderer/meeting.js (notReadyText), src/renderer/meeting-settings.js"
  },
  "meeting.voice.updateVoice": {
    "message": "This Rukoo Voice is older than Rukoo. Update Rukoo Voice to record meetings.",
    "description": "Meeting view and Settings > Meetings: Rukoo Voice speaks only an older bridge protocol than this Rukoo. src/renderer/meeting.js (notReadyText), src/renderer/meeting-settings.js"
  },
  "meeting.voice.insecure": {
    "message": "Rukoo didn't connect: other accounts on this computer can read Rukoo Voice's connection file. Start Rukoo Voice again to fix it.",
    "description": "Meeting view and Settings > Meetings: the discovery file of Rukoo Voice is readable by other users, so Rukoo refuses it. src/renderer/meeting.js (notReadyText), src/renderer/meeting-settings.js"
  },
  "meeting.voice.absent": {
    "message": "Open Rukoo Voice to record meetings.",
    "description": "Meeting view toast, for example after Record on a calendar event's card, while Rukoo Voice is not running. Rukoo cannot start it itself. src/renderer/meeting.js (notReadyText)"
  },
  "meeting.voice.recording": {
    "message": "Recording",
    "description": "Sidebar status line in meeting mode while Rukoo Voice records a meeting. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.connected": {
    "message": "Voice connected",
    "description": "Sidebar status line in meeting mode while Rukoo is connected to Rukoo Voice. Short: it shares the sidebar foot with two buttons. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.version": {
    "message": "Rukoo Voice {version}",
    "description": "Tooltip of the sidebar status line in meeting mode; version is the version of Rukoo Voice, such as 0.1.0. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.connectingShort": {
    "message": "Connecting…",
    "description": "Sidebar status line in meeting mode while Rukoo connects to Rukoo Voice. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.offShort": {
    "message": "Voice not running",
    "description": "Sidebar status line in meeting mode while Rukoo Voice is not running. Short: it shares the sidebar foot with two buttons. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.updateShort": {
    "message": "Update needed",
    "description": "Sidebar status line in meeting mode while Rukoo Voice runs a bridge version this Rukoo can't talk to: Rukoo or Voice needs an update (the tooltip says which). Short: it shares the sidebar foot with two buttons. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.notConnectedShort": {
    "message": "Not connected",
    "description": "Sidebar status line in meeting mode when Rukoo refused Rukoo Voice's connection file because other accounts on this computer can read it (the tooltip says so). Short: it shares the sidebar foot with two buttons. src/renderer/meeting.js (footStatus)"
  },
  "meeting.voice.get": {
    "message": "Get Rukoo Voice",
    "description": "Button in the meeting view's empty state, link under Record in the sidebar, and button in Settings > Meetings & Voice while Rukoo Voice is not running: opens the Rukoo Voice download for this computer's system on rukoo.io in the browser. src/renderer/meeting.js (stepsHtml, sidebarHtml), src/renderer/meeting-settings.js"
  },
  "meeting.voice.checkAgain": {
    "message": "Check again",
    "description": "Button in the meeting view's empty state and in Settings > Meetings & Voice while Rukoo can't use Rukoo Voice: has Rukoo look for Rukoo Voice right away and for a few seconds more, and says so when nothing changed. src/renderer/meeting.js (stepsHtml), src/renderer/meeting-settings.js"
  },
  "meeting.voice.checking": {
    "message": "Checking…",
    "description": "Label of the Check again button while Rukoo looks for Rukoo Voice. src/renderer/meeting.js (stepsHtml), src/renderer/meeting-settings.js"
  },
  "meeting.voice.stillAbsent": {
    "message": "Rukoo Voice still isn't running. Rukoo connects by itself once you open it.",
    "description": "Toast after Check again when Rukoo Voice is still not running. src/renderer/meeting-settings.js (stillText)"
  },
  "meeting.voice.checkUpdates": {
    "message": "Check for updates",
    "description": "Primary button in the meeting view's empty state, link under Record in the sidebar, and button in Settings > Meetings & Voice when Rukoo Voice is newer than this Rukoo: runs the same update check as Settings > Updates & about. src/renderer/meeting.js (stepsHtml, sidebarHtml), src/renderer/meeting-settings.js"
  },
  "meeting.voice.updateVoiceAction": {
    "message": "Update Rukoo Voice",
    "description": "Button in the meeting view's empty state, link under Record in the sidebar, and button in Settings > Meetings & Voice when Rukoo Voice is older than this Rukoo: opens the Rukoo Voice download for this system on rukoo.io. src/renderer/meeting.js (stepsHtml, sidebarHtml), src/renderer/meeting-settings.js"
  },
  "meeting.empty.title": {
    "message": "Record a meeting",
    "description": "Meeting view empty state heading while Rukoo Voice is connected and no meeting is on screen. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.absent": {
    "message": "Rukoo Voice isn't running",
    "description": "Meeting view empty state heading while Rukoo Voice is not running or not installed. Rukoo cannot start it itself. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.cantConnect": {
    "message": "Rukoo can't connect to Rukoo Voice",
    "description": "Meeting view empty state heading when Rukoo Voice runs but Rukoo refuses its connection file because it is not private. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.updateRukoo": {
    "message": "Rukoo needs an update",
    "description": "Meeting view empty state heading when Rukoo Voice is newer than this Rukoo, so they can't talk until Rukoo is updated. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.updateVoice": {
    "message": "Rukoo Voice needs an update",
    "description": "Meeting view empty state heading when Rukoo Voice is older than this Rukoo, so they can't talk until Voice is updated. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.body": {
    "message": "Rukoo Voice records your microphone and the call. The transcript shows here as people speak, next to your agent.",
    "description": "Meeting view empty state: what recording a meeting does. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.calendarHint": {
    "message": "You can also record an event from its card in the calendar.",
    "description": "Meeting view empty state: hint under the Record a meeting button. src/renderer/meeting.js (emptyHtml)"
  },
  "meeting.empty.openWindows": {
    "message": "Open it from the Start menu, or install it first.",
    "description": "Meeting view empty state on Windows while Rukoo Voice is not running, after meeting.empty.body: where to start Rukoo Voice. Rukoo cannot launch it. src/renderer/meeting.js (emptyHtml), src/renderer/voice-links.js"
  },
  "meeting.empty.openMac": {
    "message": "Open it from Applications, or install it first.",
    "description": "Meeting view empty state on macOS while Rukoo Voice is not running, after meeting.empty.body: where to start Rukoo Voice. Applications is the Finder folder. src/renderer/meeting.js (emptyHtml), src/renderer/voice-links.js"
  },
  "meeting.empty.openOther": {
    "message": "Rukoo Voice runs on Windows and on Macs with Apple silicon.",
    "description": "Meeting view empty state on Linux and other systems while Rukoo Voice is not running, after meeting.empty.body: Voice has no build for this system, so there is no download. src/renderer/meeting.js (emptyHtml), src/renderer/voice-links.js"
  },
  "meeting.actions.record": {
    "message": "Record a meeting",
    "description": "Meeting view: sidebar button and empty state button that start a recording in Rukoo Voice. src/renderer/meeting.js (sidebarHtml, emptyHtml)"
  },
  "meeting.record.whyAbsent": {
    "message": "Open Rukoo Voice to record.",
    "description": "Meeting view sidebar: line under the disabled Record a meeting button, and its tooltip, while Rukoo Voice is not running. src/renderer/meeting.js (recordWhy)"
  },
  "meeting.record.whyUpdateRukoo": {
    "message": "Update Rukoo to record.",
    "description": "Meeting view sidebar: line under the disabled Record a meeting button, and its tooltip, when Rukoo Voice is newer than this Rukoo. src/renderer/meeting.js (recordWhy)"
  },
  "meeting.record.whyUpdateVoice": {
    "message": "Update Rukoo Voice to record.",
    "description": "Meeting view sidebar: line under the disabled Record a meeting button, and its tooltip, when Rukoo Voice is older than this Rukoo. src/renderer/meeting.js (recordWhy)"
  },
  "meeting.record.whyInsecure": {
    "message": "Start Rukoo Voice again to record.",
    "description": "Meeting view sidebar: line under the disabled Record a meeting button, and its tooltip, when Rukoo refused Rukoo Voice's connection file because it isn't private; starting Voice again writes a new one. src/renderer/meeting.js (recordWhy)"
  },
  "meeting.actions.mark": {
    "message": "Mark",
    "description": "Meeting view header button while recording: marks this moment in the meeting. src/renderer/meeting.js (renderHead)"
  },
  "meeting.actions.pause": {
    "message": "Pause",
    "description": "Meeting view header button while recording: pauses the recording. src/renderer/meeting.js (renderHead)"
  },
  "meeting.actions.resume": {
    "message": "Resume",
    "description": "Meeting view header button while paused: records again. src/renderer/meeting.js (renderHead)"
  },
  "meeting.actions.stop": {
    "message": "Stop",
    "description": "Meeting view header button while recording: the first click asks Stop recording?, the second stops. src/renderer/meeting.js (renderHead)"
  },
  "meeting.screen.liveChoose": { "message": "Screen recording", "description": "Meeting header menu heading for changing screen recording during a live or paused meeting. src/renderer/meeting.js" },
  "meeting.screen.control.off": { "message": "Off", "description": "Live meeting screen menu: stop capturing the screen while audio continues. src/renderer/meeting.js" },
  "meeting.screen.control.frames": { "message": "Frames", "description": "Live meeting screen menu: record screen images and their text. src/renderer/meeting.js" },
  "meeting.screen.control.video": { "message": "Video", "description": "Live meeting screen menu: record video and screen frames. src/renderer/meeting.js" },
  "meeting.mark.screen.off": { "message": "Screen recording off", "description": "Transcript timestamp marker when the user disables screen capture. src/renderer/meeting.js" },
  "meeting.mark.screen.frames": { "message": "Screen recording on · Frames", "description": "Transcript timestamp marker when the user selects screen frames. src/renderer/meeting.js" },
  "meeting.mark.screen.video": { "message": "Screen recording on · Video", "description": "Transcript timestamp marker when the user selects screen video. src/renderer/meeting.js" },
  "agent.panel.meetingDeleted": { "message": "Meeting deleted", "description": "Context chip subtitle in a retained chat whose meeting was deleted; the conversation itself remains. src/renderer/agent/panel.js" },
  "meeting.actions.rename": { "message": "Rename meeting", "description": "Header edit button and sidebar menu action; opens the meeting title field. src/renderer/meeting.js" },
  "meeting.actions.more": { "message": "Meeting actions", "description": "Accessible label for the meeting header menu containing rename and delete. src/renderer/meeting.js" },
  "meeting.actions.delete": { "message": "Delete meeting", "description": "Destructive action in the meeting menu and delete confirmation. src/renderer/meeting.js" },
  "meeting.rename.invalid": { "message": "Use a title of 1 to 200 characters.", "description": "Validation error for the inline meeting title editor. src/renderer/meeting.js" },
  "meeting.delete.title": { "message": "Delete “{title}”?", "description": "Confirmation heading before permanently deleting a meeting; title is the meeting name. src/renderer/meeting.js" },
  "meeting.delete.body": { "message": "This permanently deletes the audio, screen recording, transcript, notes, speaker names and corrections from this computer. Synced copies are marked deleted when Voice next connects; encrypted bucket files follow the bucket's lifecycle rules. Chats about the meeting stay. This cannot be undone.", "description": "Explains local deletion, the queued bucket tombstone, retained encrypted bucket objects and retained chats. src/renderer/meeting.js" },
  "meeting.delete.done": { "message": "Meeting deleted", "description": "Toast after Voice and Rukoo accept a meeting deletion. src/renderer/meeting.js" },
  "meeting.delete.updateVoice": { "message": "Update Rukoo Voice to delete meetings.", "description": "Error when an older Voice does not implement meeting.delete. src/renderer/meeting.js" },
  "meeting.actions.stopConfirm": {
    "message": "Stop recording?",
    "description": "Meeting view header button after the first click on Stop; a second click within 3 seconds stops the recording. src/renderer/meeting.js (renderHead)"
  },
  "meeting.actions.marked": {
    "message": "Marked at {time}",
    "description": "Meeting view toast after Mark; time is the meeting time, such as 12:03. src/renderer/meeting.js (onClick)"
  },
  "meeting.actions.screen": {
    "message": "Screen recording",
    "description": "Meeting view header button while a meeting records: opens the menu of what Rukoo Voice records of the screen and on which monitor. Not the transcript's Frames switch (meeting.frame.visibility). src/renderer/meeting.js (renderHead)"
  },
  "meeting.screen.menu": {
    "message": "Screen recording",
    "description": "Meeting view sidebar and empty state, calendar event card: accessible name of the small arrow beside Record that opens the choice of what to record of the screen. src/renderer/meeting.js (sidebarHtml, emptyHtml); src/renderer/calendar-event.js"
  },
  "meeting.screen.choose": {
    "message": "Choose what to record",
    "description": "Screen recording menu: heading above the choices of what Rukoo Voice records of the screen in the new meeting. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.default": {
    "message": "Voice's default ({mode})",
    "description": "Screen recording menu: the choice that records with Rukoo Voice's own setting; mode is one of meeting.screen.modeOff, modeFrames or modeVideo, in lower case. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.defaultPlain": {
    "message": "Voice's default",
    "description": "Screen recording menu: the same choice when Rukoo Voice didn't say what its setting is. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.off": {
    "message": "Audio only",
    "description": "Screen recording menu: records the meeting's audio and nothing of the screen. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.frames": {
    "message": "Audio and screen frames",
    "description": "Screen recording menu: records the audio and a still image of the screen each time it changes, with the text read from it. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.video": {
    "message": "Audio and screen video",
    "description": "Screen recording menu: records the audio, a video of the screen and the frames. src/renderer/meeting.js (screenMenu)"
  },
  "meeting.screen.modeOff": {
    "message": "no screen",
    "description": "What the screen recording is, inside meeting.screen.default and meeting.head.screen: nothing of the screen. Lower case, part of a sentence. src/renderer/meeting.js (screenMode)"
  },
  "meeting.screen.modeFrames": {
    "message": "frames",
    "description": "What the screen recording is, inside meeting.screen.default and meeting.head.screen: still images of the screen. Lower case, part of a sentence. src/renderer/meeting.js (screenMode)"
  },
  "meeting.screen.modeVideo": {
    "message": "video",
    "description": "What the screen recording is, inside meeting.screen.default and meeting.head.screen: a video of the screen. Lower case, part of a sentence. src/renderer/meeting.js (screenMode)"
  },
  "meeting.monitor.heading": {
    "message": "Record this monitor",
    "description": "Screen menu in the meeting view header: heading above the monitors Rukoo Voice can record. src/renderer/meeting.js (monitorMenu)"
  },
  "meeting.monitor.primary": {
    "message": "Main display",
    "description": "Screen menu: tag beside the monitor Windows uses as its main display. src/renderer/meeting.js (monitorMenu)"
  },
  "meeting.monitor.size": {
    "message": "{width} × {height}",
    "description": "Screen menu: a monitor's size in pixels under its name, such as 2560 × 1440. src/renderer/meeting.js (monitorMenu)"
  },
  "meeting.monitor.stopped": {
    "message": "Screen recording stopped",
    "description": "Screen menu: disabled line when Rukoo Voice no longer records the screen in this meeting, for example after a full disk. src/renderer/meeting.js (monitorMenu)"
  },
  "meeting.monitor.loading": {
    "message": "Asking Rukoo Voice…",
    "description": "Screen menu: shown while Rukoo asks Rukoo Voice which monitors there are. src/renderer/meeting.js (monitorMenu)"
  },
  "meeting.tabs.label": {
    "message": "What the meeting view shows",
    "description": "Meeting view in a narrow window: accessible name of the tabs that switch between transcript, notes and details. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.tabs.transcript": {
    "message": "Transcript",
    "description": "Meeting view: tab in a narrow window, and accessible name of the transcript pane. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.tabs.notes": {
    "message": "Notes",
    "description": "Meeting view tab in a narrow window: your notes. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.tabs.details": {
    "message": "Details",
    "description": "Meeting view tab in a narrow window: the linked calendar event and the people. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.transcript.label": {
    "message": "Transcript. Arrow keys move between lines; Enter corrects one.",
    "description": "Meeting view: accessible name of the transcript list, with its keyboard use. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.transcript.latest": {
    "message": "Latest",
    "description": "Meeting view: button over the transcript that scrolls down to new lines after you scrolled up. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.transcript.dictating": {
    "message": "Dictation",
    "description": "Meeting view: tag on a transcript line you dictated into another app during the meeting. src/renderer/meeting.js (passageHtml)"
  },
  "meeting.transcript.dictatingHelp": {
    "message": "You dictated this into another app. The call heard it, but it wasn't part of the conversation.",
    "description": "Meeting view: tooltip of the Dictation tag on a transcript line. src/renderer/meeting.js (passageHtml)"
  },
  "meeting.transcript.corrected": {
    "message": "Corrected by you",
    "description": "Meeting view: note under a transcript line whose text you corrected. src/renderer/meeting.js (passageHtml)"
  },
  "meeting.transcript.correctLabel": {
    "message": "Corrected text",
    "description": "Meeting view: accessible name of the field that corrects a transcript line. src/renderer/meeting.js (editPassage)"
  },
  "meeting.transcript.correctHint": {
    "message": "Enter saves, Esc cancels",
    "description": "Meeting view: hint beside Cancel and Save while correcting a transcript line. src/renderer/meeting.js (editPassage)"
  },
  "meeting.transcript.correct": {
    "message": "Correct the text",
    "description": "Meeting view: context menu item on a transcript line that opens it for correcting. src/renderer/meeting.js (onContextMenu)"
  },
  "meeting.transcript.restore": {
    "message": "Restore what was recognized",
    "description": "Meeting view: context menu item on a corrected transcript line that brings back the text Rukoo Voice recognized. src/renderer/meeting.js (onContextMenu)"
  },
  "meeting.event.title": {
    "message": "Calendar event",
    "description": "Meeting view side column: heading of the calendar event the meeting is linked to. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.event.change": {
    "message": "Change",
    "description": "Meeting view side column: button that picks another calendar event for the meeting. src/renderer/meeting.js (renderEvent)"
  },
  "meeting.event.link": {
    "message": "Link",
    "description": "Meeting view side column: button that links a calendar event to a meeting without one. src/renderer/meeting.js (renderEvent)"
  },
  "meeting.event.none": {
    "message": "Not linked to an event",
    "description": "Meeting view side column: the meeting has no calendar event. src/renderer/meeting.js (renderEvent)"
  },
  "meeting.event.missing": {
    "message": "The linked event isn't in your calendar any more",
    "description": "Meeting view side column: the linked calendar event was deleted or is out of reach. src/renderer/meeting.js (renderEvent)"
  },
  "meeting.event.open": {
    "message": "Open in the calendar",
    "description": "Meeting view side column: tooltip of the linked event title, which opens it in the calendar. src/renderer/meeting.js (renderEvent)"
  },
  "meeting.event.around": {
    "message": "Events around the start",
    "description": "Meeting view: heading of the menu that links a calendar event; it lists events within 15 minutes of the start. src/renderer/meeting.js (eventMenu)"
  },
  "meeting.event.noneFound": {
    "message": "No events around the start",
    "description": "Meeting view: menu line when no calendar event lies within 15 minutes of the meeting start. src/renderer/meeting.js (eventMenu)"
  },
  "meeting.event.someFailed": {
    "message": "Some calendars couldn't be read",
    "description": "Meeting view: menu line when a calendar account failed while looking for events. src/renderer/meeting.js (eventMenu)"
  },
  "meeting.event.unlink": {
    "message": "Unlink the event",
    "description": "Meeting view: menu item that removes the link between the meeting and its calendar event. src/renderer/meeting.js (eventMenu)"
  },
  "meeting.speakers.title": {
    "message": "People",
    "description": "Meeting view side column: heading of the voices in the meeting, with their names. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.speakers.you": {
    "message": "You",
    "description": "Meeting view: name of your own voice (the microphone) in the transcript and the people list. src/renderer/meeting.js (speakerName)"
  },
  "meeting.speakers.unknown": {
    "message": "Someone",
    "description": "Meeting view: name of a voice Rukoo Voice has no label for yet. src/renderer/meeting.js (speakerName)"
  },
  "meeting.speakers.numbered": {
    "message": "Speaker {n}",
    "description": "Meeting view: name of an unnamed voice on the call in the transcript, the people list and the name picker; n is the number Rukoo Voice gave the voice in the order it first heard it, such as 2. src/renderer/meeting.js (speakerLabel)"
  },
  "meeting.speakers.taken": {
    "message": "Already chosen for {name}",
    "description": "Meeting view name picker: second line under a guest who is already the name of another voice on the call; it can still be chosen. name is that other voice's name. src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.speakers.autoCheck": {
    "message": "Guessed from the invitation; check it",
    "description": "Meeting view people list: second line under a name Rukoo filled in by itself when the call had one voice and the event one guest, shown once a second voice is on the call. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.microphone": {
    "message": "Your microphone",
    "description": "Meeting view people list: second line under You. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.was": {
    "message": "Was {label}",
    "description": "Meeting view people list: second line under a named voice; label is what Rukoo Voice called it, such as Speaker 1. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.pick": {
    "message": "Choose who this is",
    "description": "Meeting view people list: second line under an unnamed voice when the linked event has guests to pick from. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.nameIt": {
    "message": "Give this voice a name",
    "description": "Meeting view people list: second line under an unnamed voice without guests to pick from. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.choose": {
    "message": "Choose a name for {name}",
    "description": "Meeting view people list: tooltip of a voice button that opens the name picker; name is its current name or label. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.fromEvent": {
    "message": "Guests of {title}",
    "description": "Meeting view name picker: heading above the guests of the linked calendar event; title is the event title. src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.speakers.guests": {
    "message": "Guests",
    "description": "Meeting view name picker: heading above the guests when the event title is unknown. src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.speakers.someoneElse": {
    "message": "Someone else…",
    "description": "Meeting view name picker: item that asks for a name to type. src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.speakers.clear": {
    "message": "Back to {label}",
    "description": "Meeting view name picker: item that forgets the name; label is what Rukoo Voice called the voice, such as Speaker 1. src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.speakers.nameTitle": {
    "message": "Who is {label}?",
    "description": "Meeting view: title of the dialog that names a voice; label is what Rukoo Voice called it, such as Speaker 1. src/renderer/meeting.js (nameSpeaker)"
  },
  "meeting.speakers.namePlaceholder": {
    "message": "Name",
    "description": "Meeting view: placeholder of the name field in the dialog that names a voice. src/renderer/meeting.js (nameSpeaker)"
  },
  "meeting.speakers.none": {
    "message": "Voices show here once someone speaks.",
    "description": "Meeting view people list before Rukoo Voice reported any voice. src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.atMic": {
    "message": "At your microphone",
    "description": "Meeting view people list: small heading over the voices that came through the user's own microphone (the user, and anyone next to them). src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.onCall": {
    "message": "On the call",
    "description": "Meeting view people list: small heading over the voices on the call audio (the other people in a call). src/renderer/meeting.js (renderPeople)"
  },
  "meeting.speakers.everyoneAtMic": {
    "message": "You and anyone next to you",
    "description": "Meeting view people list: second line under You, under the heading At your microphone, before the microphone is split into voices: people next to the user speak into the same microphone. src/renderer/meeting.js (personHtml)"
  },
  "meeting.speakers.lettered": {
    "message": "Speaker {letter}",
    "description": "Meeting view: name of an unnamed voice at the user's microphone after a split, such as Speaker A. Letters keep them apart from the call's numbered speakers. letter: A, B, C. src/renderer/meeting.js (speakerLabel)"
  },
  "meeting.speakers.someoneHere": {
    "message": "Someone at your microphone",
    "description": "Meeting view: speaker of a microphone passage Rukoo Voice couldn't place after splitting the microphone into voices. src/renderer/meeting.js (speakerLabel)"
  },
  "meeting.speakers.byAgent": {
    "message": "Named by your agent",
    "description": "Meeting view people list: second line under a voice the user's agent named (name_meeting_speaker) without an email address. src/renderer/meeting.js (personHtml)"
  },
  "meeting.speakers.youMenu": {
    "message": "Your microphone's voices",
    "description": "Meeting view people list: tooltip on the user's row after a split, which opens a menu to show the microphone as one voice again. src/renderer/meeting.js (personHtml)"
  },
  "meeting.speakers.noAudioHelp": {
    "message": "If you have a backup copy, put it back in the meeting's folder in Rukoo Voice's data folder, then restart Rukoo Voice.",
    "description": "Meeting view people list: second line under The call's recording is no longer on this computer, or the same for the microphone, in place of a Try again that would fail the same way: how to make the recording available again. Restarting Voice brings back Identify speakers and Split into voices. src/renderer/meeting.js (diarizeCallHtml, splitHtml)"
  },
  "meeting.clip.hearEach": {
    "message": "Hear each voice",
    "description": "Meeting view people card header: button that opens the player on the first voice without a name and plays a clip of it. src/renderer/meeting.js (hearEachHtml)"
  },
  "meeting.clip.hear": {
    "message": "Hear {name}",
    "description": "Meeting view people list: label of the play button on a voice's row, which opens a player with clips of that voice. name: the voice, such as Speaker 2 or a person's name. src/renderer/meeting.js (personHtml)"
  },
  "meeting.clip.label": {
    "message": "Clips of {name}",
    "description": "Meeting view: accessible name of the player under a voice. name: the voice. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.play": {
    "message": "Play",
    "description": "Meeting view voice player: play button. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.pause": {
    "message": "Pause",
    "description": "Meeting view voice player: pause button while a clip plays. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.prev": {
    "message": "Previous clip",
    "description": "Meeting view voice player: button for the voice's previous clip. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.next": {
    "message": "Next clip",
    "description": "Meeting view voice player: button for the voice's next clip, for when this one isn't clear. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.count": {
    "message": "{i} of {n}",
    "description": "Meeting view voice player: which clip plays, kept short to fit beside the buttons. i: this clip's number, n: how many clips the voice has. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.countLong": {
    "message": "Clip {i} of {n}",
    "description": "Meeting view voice player: tooltip of the clip counter. i: this clip's number, n: how many clips. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.assign": {
    "message": "Assign",
    "description": "Meeting view voice player: button that opens the names to give this voice (the event's guests, Someone else). Afterwards the player moves to the next voice without a name. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.recording": {
    "message": "Clips play after Stop. Until then Rukoo Voice would record them as call audio.",
    "description": "Meeting view voice player while the meeting records: why it shows the clip's words without sound. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.recordingOther": {
    "message": "Clips play when no meeting records. Until then Rukoo Voice would record them as call audio.",
    "description": "Meeting view voice player of a finished meeting while another meeting records: why it shows the clip's words without sound. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.offline": {
    "message": "Clips play while Rukoo Voice runs.",
    "description": "Meeting view voice player when Rukoo Voice isn't connected: the audio comes from Voice. src/renderer/meeting.js (playerHtml)"
  },
  "meeting.clip.failed": {
    "message": "Rukoo couldn't play this clip.",
    "description": "Meeting view voice player: a clip that came back unusable or didn't play. src/renderer/meeting.js (playClip)"
  },
  "meeting.split.action": {
    "message": "Split into voices",
    "description": "Meeting view people list, under the user's row: button that asks Rukoo Voice to tell apart the people who shared the user's microphone in a finished meeting. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.hint": {
    "message": "When someone next to you spoke too",
    "description": "Meeting view people list: second line of Split into voices, saying when to use it. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.hintSends": {
    "message": "When someone next to you spoke too. Sends microphone audio to {model}.",
    "description": "Meeting view people list: second line of Split into voices when the speaker label service chosen in Rukoo Voice's Settings runs in the cloud, so splitting uploads the user's microphone recording to it. model: the service and model, such as pyannoteAI · precision-3; a product name, not translated. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.sends": {
    "message": "Sends microphone audio to {model}",
    "description": "Meeting view people list: second line beside Try again after a split of the microphone failed, when the speaker label service runs in the cloud: trying again uploads the microphone recording. model: the service and model, such as pyannoteAI · precision-3. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.later": {
    "message": "Once the meeting has ended",
    "description": "Meeting view people list: second line of Split into voices while the meeting still records or Voice still transcribes it. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.starting": {
    "message": "Telling the voices apart…",
    "description": "Meeting view people list: Rukoo Voice started splitting the microphone into voices. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.running": {
    "message": "Telling the voices apart… {percent}%",
    "description": "Meeting view people list: progress of splitting the microphone into voices. percent: how much of the microphone audio Voice has labelled. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.stage.uploading": {
    "message": "Uploading microphone audio to {provider}…",
    "description": "Meeting view people list: progress of a split of the microphone while Rukoo Voice uploads the microphone recording to the cloud speaker label service. No percentage, because the service doesn't report one. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.stage.uploadingPlain": {
    "message": "Uploading microphone audio…",
    "description": "Meeting view people list: the same upload progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.stage.queued": {
    "message": "Waiting for {provider}…",
    "description": "Meeting view people list: progress of a split of the microphone while the uploaded recording waits in the cloud speaker label service's queue. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.stage.queuedPlain": {
    "message": "Waiting for the speaker label service…",
    "description": "Meeting view people list: the same waiting progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.stage.running": {
    "message": "Splitting voices on {provider}…",
    "description": "Meeting view people list: progress of a split of the microphone while the cloud speaker label service works on the recording. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.stage.runningPlain": {
    "message": "Splitting voices…",
    "description": "Meeting view people list: the same progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.split.one": {
    "message": "Rukoo Voice heard only you at your microphone.",
    "description": "Meeting view people list: a split found a single voice on the user's microphone, so nothing changed. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.join": {
    "message": "Show as one voice",
    "description": "Meeting view people list: menu item on the user's row after a split; shows everything said at the microphone as the user's again. src/renderer/meeting.js (youMenu)"
  },
  "meeting.split.unjoin": {
    "message": "Show the voices at your microphone",
    "description": "Meeting view people list: button under the user's row after the user chose Show as one voice; shows the split voices again. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.thisIsMe": {
    "message": "This is me",
    "description": "Meeting view people list: menu item on another voice at the user's microphone; makes that voice the user's (You). src/renderer/meeting.js (speakerMenu)"
  },
  "meeting.split.again": {
    "message": "Try again",
    "description": "Meeting view people list: button after a split of the microphone failed. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.update": {
    "message": "Update Rukoo Voice to split your microphone into voices.",
    "description": "Meeting view people list: this Rukoo Voice doesn't know how to split the microphone. src/renderer/meeting.js (splitError)"
  },
  "meeting.split.cantRun": {
    "message": "Speaker labels can't run on this computer, so Rukoo Voice can't split your microphone.",
    "description": "Meeting view people list: Voice's speaker model, runtime or processor support is missing. Voice's Settings, Speaker labels, says which. src/renderer/meeting.js (splitError)"
  },
  "meeting.split.noAudio": {
    "message": "Your microphone's recording is no longer on this computer, so Rukoo Voice can't split it into voices.",
    "description": "Meeting view people list: Voice can't split the microphone because its recording was removed from this computer. Shown without Try again; meeting.speakers.noAudioHelp follows. src/renderer/meeting.js (splitHtml)"
  },
  "meeting.split.offline": {
    "message": "Rukoo lost Rukoo Voice while it split your microphone.",
    "description": "Meeting view people list: the connection to Voice dropped or timed out during a split. src/renderer/meeting.js (splitError)"
  },
  "meeting.split.failed": {
    "message": "Rukoo Voice couldn't split your microphone.",
    "description": "Meeting view people list: Voice's speaker worker failed during a split. src/renderer/meeting.js (splitError)"
  },
  "meeting.diarize.action": {
    "message": "Identify speakers",
    "description": "Meeting view people list, under the heading On the call: button that asks Rukoo Voice to tell apart the voices on the call of a finished meeting that has no speaker labels yet. Also shown, disabled, while the meeting records. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.hint": {
    "message": "Tell apart the voices on the call",
    "description": "Meeting view people list: second line of Identify speakers when Rukoo Voice didn't say which speaker label model it uses. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.uses": {
    "message": "Uses {model}",
    "description": "Meeting view people list: second line of Identify speakers. model: the speaker label service and model chosen in Rukoo Voice's Settings, such as pyannoteAI · precision-3 or Nemotron; a product name, not translated. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.sends": {
    "message": "Sends call audio to {model}",
    "description": "Meeting view people list: second line of Identify speakers, and beside Run again and Try again, when the speaker label service chosen in Rukoo Voice's Settings runs in the cloud, so the action uploads the call recording to it. model: the service and model, such as pyannoteAI · precision-3; a product name, not translated. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.setUp": {
    "message": "Set up {model} in Rukoo Voice's Settings first",
    "description": "Meeting view people list: second line of Identify speakers or Re-identify speakers when Rukoo Voice says the chosen speaker label service isn't ready, for example without an API key. model: the service and model, such as pyannoteAI · precision-3. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.setUpSends": {
    "message": "Sends call audio to {model}. Set it up in Rukoo Voice's Settings first.",
    "description": "Meeting view people list: second line of Identify speakers or Re-identify speakers when the cloud speaker label service isn't ready yet, for example without an API key: says where the audio will go and where to set it up. model: the service and model, such as pyannoteAI · precision-3. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.later": {
    "message": "Available once the meeting finishes",
    "description": "Meeting view people list: second line of the disabled Identify speakers while the meeting still records or Rukoo Voice still transcribes it. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.starting": {
    "message": "Identifying speakers…",
    "description": "Meeting view people list, under the call's voices: Rukoo Voice started telling apart the voices on the call. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.running": {
    "message": "Identifying speakers… {percent}%",
    "description": "Meeting view people list, under the call's voices: progress of telling apart the voices on the call. percent: how much of the call audio Voice has labelled. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.stage.uploading": {
    "message": "Uploading call audio to {provider}…",
    "description": "Meeting view people list, under the call's voices: progress while Rukoo Voice uploads the call recording to the cloud speaker label service. No percentage, because the service doesn't report one. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.stage.uploadingPlain": {
    "message": "Uploading call audio…",
    "description": "Meeting view people list: the same upload progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.stage.queued": {
    "message": "Waiting for {provider}…",
    "description": "Meeting view people list, under the call's voices: progress while the uploaded call recording waits in the cloud speaker label service's queue. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.stage.queuedPlain": {
    "message": "Waiting for the speaker label service…",
    "description": "Meeting view people list: the same waiting progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.stage.running": {
    "message": "Identifying speakers on {provider}…",
    "description": "Meeting view people list, under the call's voices: progress while the cloud speaker label service works on the call recording. provider: the service, such as pyannoteAI. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.stage.runningPlain": {
    "message": "Identifying speakers…",
    "description": "Meeting view people list: the same progress when Rukoo Voice didn't say which speaker label service it uses. src/renderer/meeting.js (progressText)"
  },
  "meeting.diarize.reidentify": {
    "message": "Re-identify speakers",
    "description": "Meeting view people list, under the call's voices: button that asks Rukoo Voice to tell apart the voices on the call again, replacing the speakers it has, for example after choosing another speaker label model in Voice's Settings. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.reidentifySends": {
    "message": "Sends call audio to {model}. Speaker labels may change; your notes and edits stay.",
    "description": "Meeting view people list: second line of Re-identify speakers with a cloud speaker label service: the call recording is uploaded, the voices are numbered anew so a named voice can go, and the user's notes and transcript corrections are kept. model: the service and model, such as pyannoteAI · precision-3. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.reidentifyUses": {
    "message": "Uses {model}. Speaker labels may change; your notes and edits stay.",
    "description": "Meeting view people list: second line of Re-identify speakers with a speaker label model that runs on this computer, such as Nemotron: the voices are numbered anew so a named voice can go, and the user's notes and transcript corrections are kept. model: the service, such as Nemotron. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.reidentifyHint": {
    "message": "Speaker labels may change; your notes and edits stay.",
    "description": "Meeting view people list: second line of Re-identify speakers when Rukoo Voice didn't say which speaker label model it uses. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.againWith": {
    "message": "Run again with {model}",
    "description": "Meeting view people list: second line of Re-identify speakers, and tooltip of Run again. model: the speaker label service and model chosen in Rukoo Voice's Settings, such as pyannoteAI · precision-3. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.one": {
    "message": "Only one voice heard on the call",
    "description": "Meeting view people list, under the call's voices: identifying speakers found a single voice on the call. Followed by Run again. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.runAgain": {
    "message": "Run again",
    "description": "Meeting view people list: small button after Only one voice heard on the call; identifies the speakers again, for example with another model chosen in Rukoo Voice's Settings. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.again": {
    "message": "Try again",
    "description": "Meeting view people list: button after identifying the speakers on the call failed. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.update": {
    "message": "Update Rukoo Voice to identify the speakers on the call.",
    "description": "Meeting view people list: this Rukoo Voice doesn't know how to identify speakers after a meeting. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.diarize.busy": {
    "message": "Rukoo Voice is still busy with this meeting.",
    "description": "Meeting view people list: Voice refused to identify speakers because it still records, transcribes or labels this meeting. The row clears once the meeting's state changes. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.diarize.notFound": {
    "message": "Rukoo Voice doesn't have this meeting any more.",
    "description": "Meeting view people list: Voice can't identify speakers because it no longer has the meeting. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.diarize.noAudio": {
    "message": "The call's recording is no longer on this computer, so Rukoo Voice can't identify the speakers.",
    "description": "Meeting view people list: Voice can't identify the speakers on the call because the call's recording was removed from this computer. Shown without Try again; meeting.speakers.noAudioHelp follows. src/renderer/meeting.js (diarizeCallHtml)"
  },
  "meeting.diarize.cantRun": {
    "message": "Speaker labels can't run on this computer, so Rukoo Voice can't identify the speakers on the call.",
    "description": "Meeting view people list: Voice's speaker model, runtime or processor support is missing. Voice's Settings, Speaker labels, says which. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.diarize.needsKey": {
    "message": "Add the API key for speaker labels in Rukoo Voice's Settings.",
    "description": "Meeting view people list: the online speaker label service chosen in Rukoo Voice's Settings, such as pyannoteAI, has no API key. Shown after Identify speakers and after Split into voices. src/renderer/meeting.js (diarizeError, splitError)"
  },
  "meeting.diarize.needsConsent": {
    "message": "Allow Rukoo Voice to send audio for speaker labels in its Settings.",
    "description": "Meeting view people list: the online speaker label service chosen in Rukoo Voice's Settings needs the user's permission to send it the meeting's audio. Shown after Identify speakers and after Split into voices. src/renderer/meeting.js (diarizeError, splitError)"
  },
  "meeting.diarize.needsConfig": {
    "message": "Check the speaker label settings in Rukoo Voice.",
    "description": "Meeting view people list: the speaker label service chosen in Rukoo Voice's Settings isn't set up in a way that works. Shown after Identify speakers and after Split into voices. src/renderer/meeting.js (diarizeError, splitError)"
  },
  "meeting.diarize.offline": {
    "message": "Rukoo lost Rukoo Voice while it identified the speakers.",
    "description": "Meeting view people list: the connection to Voice dropped or timed out while it identified the speakers on the call. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.diarize.failed": {
    "message": "Rukoo Voice couldn't identify the speakers on the call.",
    "description": "Meeting view people list: Voice's speaker worker or the speaker label service failed while identifying the speakers on the call. src/renderer/meeting.js (diarizeError)"
  },
  "meeting.frame.visibility": {"message":"Frames","description":"Meeting transcript switch in meeting.js (framesSwitchHtml): shows or hides the screen frames between the transcript's lines; remembered on this device. Not the header's Screen recording menu (meeting.actions.screen)."},
  "meeting.frame.group": {"message":"Show {count} more screen frames","description":"Meeting transcript button opening the folded frame strip; count is the number of additional frames."},
  "meeting.notes.heading": {"message":"Heading","description":"Meeting notes toolbar action applying a level two heading with the shared editor."},
  "meeting.notes.title": {
    "message": "Your notes",
    "description": "Meeting view side column: heading of your notes about the meeting. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.notes.placeholder": {
    "message": "Notes for yourself. Your agent can read them too.",
    "description": "Meeting view: placeholder of the empty notes field. src/renderer/meeting.js (shellHtml)"
  },
  "meeting.notes.saved": {
    "message": "Saved",
    "description": "Meeting view: status beside the notes heading after Rukoo saved them. src/renderer/meeting.js (saveNotes)"
  },
  "meeting.notes.saving": {
    "message": "Saving…",
    "description": "Meeting view: status beside the notes heading while Rukoo saves them. src/renderer/meeting.js (saveNotes)"
  },
  "meeting.notes.failed": {
    "message": "Not saved",
    "description": "Meeting view: status beside the notes heading when saving failed; Rukoo tries again with the next change. src/renderer/meeting.js (saveNotes)"
  },
  "meeting.notes.tooLong": {
    "message": "Not saved: shorten the notes",
    "description": "Meeting notes status when serialized Markdown exceeds the storage limit. Saved notes remain unchanged; the pending editor text stays in memory so the user can shorten it. src/renderer/meeting.js (fillNotes, drainNotes)"
  },
  "meeting.notes.otherTheirs": {
    "message": "These notes also changed on {device}, {time}. That version is kept here.",
    "description": "Meeting view, bar above the notes: the notes changed on another of the user's computers at the same time as on this one; the notes shown are the newer, the other text waits in this bar. {device}: that computer's name, or meeting.notes.otherDevice. {time}: when it changed, such as \"Nov 25, 2026, 3:38 PM\". src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherMine": {
    "message": "Newer notes came from another computer. What you wrote here, {time}, is kept.",
    "description": "Meeting view, bar above the notes: another computer's newer notes replaced what the user wrote on this computer at the same time; their own text waits in this bar. {time}: when they wrote it, such as \"Nov 25, 2026, 3:38 PM\". src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherReplaced": {
    "message": "The notes you replaced ({time}) are kept here.",
    "description": "Meeting view, bar above the notes: after the user chose another computer's version with meeting.notes.otherUse, the notes it replaced wait in this bar, so the same button takes them back. {time}: when the replaced notes were written, such as \"Nov 25, 2026, 3:38 PM\". src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherDevice": {
    "message": "another computer",
    "description": "Meeting view, notes bar: stands in for {device} in meeting.notes.otherTheirs when the other computer has no name. src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherShow": {
    "message": "Show it",
    "description": "Meeting view, notes bar: button that shows the other version of the notes below the bar. src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherHide": {
    "message": "Hide it",
    "description": "Meeting view, notes bar: button that hides the other version of the notes again. src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherUse": {
    "message": "Use it instead",
    "description": "Meeting view, notes bar: button that makes the other version the notes. The text shown now takes its place in the bar, so pressing it again switches back. src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.notes.otherDismiss": {
    "message": "Dismiss",
    "description": "Meeting view, notes bar: button that keeps the notes as shown and lets the other version go. src/renderer/meeting.js (renderNotesOther)"
  },
  "meeting.state.recording": {
    "message": "Recording",
    "description": "Meeting view header: state pill while Rukoo Voice records the meeting. src/renderer/meeting.js (stateHtml)"
  },
  "meeting.state.paused": {
    "message": "Paused",
    "description": "Meeting view header: state pill while the recording is paused. src/renderer/meeting.js (stateHtml)"
  },
  "meeting.state.processing": {
    "message": "Finishing the transcript",
    "description": "Meeting view header: state pill after the recording stopped while Rukoo Voice still transcribes. src/renderer/meeting.js (stateHtml)"
  },
  "meeting.state.failed": {
    "message": "Transcript incomplete",
    "description": "Meeting view header: state pill when Rukoo Voice could not finish the transcript; the tooltip has its reason. src/renderer/meeting.js (stateHtml)"
  },
  "meeting.state.removed": {
    "message": "Deleted in Rukoo Voice",
    "description": "Meeting view header: state pill of a meeting Rukoo Voice deleted; your notes stay. src/renderer/meeting.js (stateHtml)"
  },
  "meeting.head.length": {
    "message": "How long the meeting ran",
    "description": "Meeting view header: tooltip of the meeting clock or length. src/renderer/meeting.js (renderHead)"
  },
  "meeting.head.hidden": {
    "message": "Hidden from screen recordings",
    "description": "Meeting view header while recording: Rukoo hides its windows from screen capture (Settings > Meetings). src/renderer/meeting.js (renderHead)"
  },
  "meeting.head.hiddenHelp": {
    "message": "Rukoo's windows stay out of screen recordings and screen shares until the meeting ends.",
    "description": "Meeting view header and title bar indicator: tooltip explaining Hidden from screen recordings. src/renderer/meeting.js (renderHead, renderIndicator)"
  },
  "meeting.head.screen": {
    "message": "Screen: {mode}",
    "description": "Meeting view header: chip saying what Rukoo Voice records of the screen in this meeting; mode is meeting.screen.modeFrames or modeVideo. src/renderer/meeting.js (renderHead)"
  },
  "meeting.head.visible": {
    "message": "Visible in screen recordings",
    "description": "Meeting view header while a meeting records the screen and Rukoo isn't hidden from screen capture: Rukoo can appear in the meeting's frames. src/renderer/meeting.js (renderHead)"
  },
  "meeting.head.visibleHelp": {
    "message": "Rukoo isn't hidden from screen recordings (Settings > Meetings & Voice), so this meeting's frames can show Rukoo.",
    "description": "Meeting view header: tooltip of Visible in screen recordings; names the setting that hides Rukoo. src/renderer/meeting.js (renderHead)"
  },
  "meeting.frame.alt": {
    "message": "The screen at {time}",
    "description": "Meeting view transcript: description of a screen frame image; time is the meeting time, such as 4:05. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.frame.showText": {
    "message": "Text on screen",
    "description": "Meeting view transcript: button under a screen frame that shows all the text Rukoo Voice read from the screen. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.frame.noText": {
    "message": "No text read from the screen",
    "description": "Meeting view transcript: beside a screen frame from which Rukoo Voice read no text. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.frame.offline": {
    "message": "The image shows while Rukoo Voice runs.",
    "description": "Meeting view transcript: beside a screen frame whose image Rukoo can't get because Rukoo Voice isn't connected; Voice keeps the images. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.frame.loading": {
    "message": "Loading from your bucket…",
    "description": "Meeting view transcript: beside a screen frame whose image Rukoo Voice is fetching back from the user's bucket now; the thumbnail shows a spinner. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.frame.inBucket": {
    "message": "The image shows once Rukoo Voice can reach your bucket.",
    "description": "Meeting view transcript: beside a screen frame whose image is only in the user's synced bucket while Rukoo Voice isn't running or can't reach the bucket. The frame's text still shows. src/renderer/meeting.js (frameNote)"
  },
  "meeting.clip.inBucket": {
    "message": "The audio is in your bucket. Clips play once Rukoo Voice can reach the bucket.",
    "description": "Meeting view voice player of a meeting whose audio is only in the user's synced bucket, while Rukoo Voice isn't running or can't reach the bucket. src/renderer/meeting.js (playerHtml, playClip)"
  },
  "meeting.actions.keep": {
    "message": "Keep on this computer",
    "description": "Meeting menu (header and sidebar right-click), a checkable item: Rukoo Voice downloads all of the meeting's audio, screen frames and video from the user's bucket and keeps them, for offline use. src/renderer/meeting.js (meetingMenu)"
  },
  "meeting.actions.keepSub": {
    "message": "For use without a connection",
    "description": "Meeting menu: second line under Keep on this computer, saying what it is for: Rukoo Voice downloads the meeting's media so it works offline. src/renderer/meeting.js (meetingMenu)"
  },
  "meeting.keep.progress": {
    "message": "Downloading {have} of {total}",
    "description": "Meeting view header while a meeting kept on this computer comes down from the user's bucket; have and total are sizes such as 48.2 MB. src/renderer/meeting.js (keepHtml)"
  },
  "meeting.keep.waiting": {
    "message": "Download waits for your bucket",
    "description": "Meeting view header: a meeting kept on this computer still misses media, and Rukoo Voice can't reach the bucket now or isn't running. src/renderer/meeting.js (keepHtml)"
  },
  "meeting.keep.label": {
    "message": "Downloaded for offline use",
    "description": "Accessible name of the progress bar in the meeting view header while a kept meeting's media comes down. src/renderer/meeting.js (keepHtml)"
  },
  "meeting.keep.unavailable": {
    "message": "Rukoo Voice can keep a meeting on this computer once bucket sync is on, in an up-to-date Voice.",
    "description": "Toast after Keep on this computer when Rukoo Voice can't: it is older, or bucket sync is off. src/renderer/meeting.js (refreshMedia)"
  },
  "meeting.frame.gone": {
    "message": "Rukoo Voice no longer has this image.",
    "description": "Meeting view transcript: beside a screen frame whose image Rukoo Voice removed, with the meeting's audio, under its retention setting. src/renderer/meeting.js (frameHtml)"
  },
  "meeting.notice.removed": {
    "message": "Rukoo Voice deleted this meeting and its transcript. Your notes stay here.",
    "description": "Meeting view: line under the header of a meeting Rukoo Voice deleted. src/renderer/meeting.js (renderNotice)"
  },
  "meeting.notice.offline": {
    "message": "Rukoo Voice isn't connected. The transcript continues here once it is.",
    "description": "Meeting view: line under the header of a meeting that records or is being transcribed while Rukoo Voice is not connected. src/renderer/meeting.js (renderNotice)"
  },
  "meeting.notice.failed": {
    "message": "Rukoo Voice couldn't transcribe all of this meeting. The audio is still on your computer.",
    "description": "Meeting view: line under the header when the transcript failed and Rukoo Voice gave no reason. src/renderer/meeting.js (renderNotice)"
  },
  "meeting.notice.failedReason": {
    "message": "Part of this meeting wasn't transcribed: {reason} The audio is still on your computer.",
    "description": "Meeting view: line under the header when the transcript failed. reason is Rukoo Voice's own sentence, ending in a full stop and usually in English, such as \"The speech recognizer failed.\" src/renderer/meeting.js (renderNotice, failReason)"
  },
  "meeting.live.waiting": {
    "message": "Listening. The transcript follows as people speak.",
    "description": "Meeting view: line under an empty transcript while recording. src/renderer/meeting.js (renderLive)"
  },
  "meeting.live.listening": {
    "message": "Listening…",
    "description": "Meeting view: shimmering line after the transcript while recording. src/renderer/meeting.js (renderLive)"
  },
  "meeting.live.paused": {
    "message": "Paused. Nothing is recorded until you resume.",
    "description": "Meeting view: line after the transcript while paused. src/renderer/meeting.js (renderLive)"
  },
  "meeting.live.processing": {
    "message": "Rukoo Voice is finishing the transcript…",
    "description": "Meeting view: line after the transcript once the recording stopped and transcription goes on. src/renderer/meeting.js (renderLive)"
  },
  "meeting.live.nothing": {
    "message": "Nothing was transcribed in this meeting.",
    "description": "Meeting view: line in place of the transcript of a finished meeting without passages. src/renderer/meeting.js (renderLive)"
  },
  "meeting.track.mic": {
    "message": "Microphone",
    "description": "Meeting view transcript: the recorded track a gap or device mark is about, at the start of the mark line. src/renderer/meeting.js (markText)"
  },
  "meeting.track.call": {
    "message": "Call audio",
    "description": "Meeting view transcript: the computer audio track (the other people in the call), at the start of a gap or device mark line. src/renderer/meeting.js (markText)"
  },
  "meeting.track.screen": {
    "message": "Screen",
    "description": "Meeting view transcript: the screen track, at the start of a mark line. src/renderer/meeting.js (markText)"
  },
  "meeting.track.all": {
    "message": "Recording",
    "description": "Meeting view transcript: a mark about the whole recording, at the start of the mark line. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.user": {
    "message": "Marked",
    "description": "Meeting view transcript: a moment someone marked with Mark. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.userLabel": {
    "message": "Marked: {label}",
    "description": "Meeting view transcript: a marked moment with its label. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.dictation": {
    "message": "You dictated into another app for {length}",
    "description": "Meeting view transcript: a stretch you dictated into another app; length is like 18 sec. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.dictationOpen": {
    "message": "You dictated into another app",
    "description": "Meeting view transcript: a dictation stretch without a known end. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapCrash": {
    "message": "{track}: no audio for {length} while Rukoo Voice restarted",
    "description": "Meeting view transcript: a gap after the recorder crashed and restarted; track is Microphone or Call audio, length like 12 sec. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapDevice": {
    "message": "{track}: no audio for {length}, the device was gone",
    "description": "Meeting view transcript: a gap while the audio device was unplugged or failed; track is Microphone or Call audio. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapSuspend": {
    "message": "{track}: no audio for {length} while the computer slept",
    "description": "Meeting view transcript: a gap while the computer was asleep; track is Microphone or Call audio. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gap": {
    "message": "{track}: no audio for {length}",
    "description": "Meeting view transcript: a gap without a known reason; track is Microphone or Call audio. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.unnamedDevice": {
    "message": "an unnamed device",
    "description": "Meeting view transcript: stands in for the device name in a device mark when Rukoo Voice gave none. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.deviceBack": {
    "message": "{track}: {device} is back",
    "description": "Meeting view transcript: an audio device came back; device is its name, such as Jabra Evolve2. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.deviceLost": {
    "message": "{track}: {device} was lost",
    "description": "Meeting view transcript: an audio device was lost. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.deviceMoved": {
    "message": "{track}: now from {device}",
    "description": "Meeting view transcript: the track moved to another device, such as a new default microphone. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedDisk": {
    "message": "Screen recording stopped to keep recording audio: the disk is full",
    "description": "Meeting view transcript: Rukoo Voice dropped the screen recording because the disk filled up. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedEncoder": {
    "message": "Screen recording stopped to keep recording audio: the video encoder failed",
    "description": "Meeting view transcript: Rukoo Voice dropped the screen recording because the encoder failed. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedVideoDisk": {
    "message": "Video stopped to keep recording audio: the disk is almost full. Frames go on.",
    "description": "Meeting view transcript: Rukoo Voice stopped the screen video because the disk is almost full; the screen frames are still recorded. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedVideoEncoder": {
    "message": "Video stopped: no video encoder on this computer worked. Frames go on.",
    "description": "Meeting view transcript: Rukoo Voice records the screen as frames only, because no video encoder worked; the screen frames are still recorded. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedVideoDevice": {
    "message": "Video stopped: the graphics card couldn't start the video again",
    "description": "Meeting view transcript: Rukoo Voice stopped the screen video because the graphics device was reset and didn't come back with video support; the screen frames go on unless a mark that the screen recording stopped follows. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedDevice": {
    "message": "Screen recording stopped to keep recording audio: the graphics card couldn't start again",
    "description": "Meeting view transcript: Rukoo Voice stopped recording the screen because the graphics device was reset and couldn't be started again. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedCapture": {
    "message": "Screen recording stopped: the screen capture kept stopping",
    "description": "Meeting view transcript: the operating system's screen capture failed to start or stopped by itself ten times in a row, so Rukoo Voice no longer records the screen in this meeting; the audio goes on. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedPermission": {
    "message": "Screen recording off: Screen Recording isn't switched on for Rukoo Voice",
    "description": "Meeting view transcript: the meeting was to record the screen, but the Mac doesn't let Rukoo Voice record it, because its Screen Recording permission is off, so no screen is recorded in this meeting; the audio goes on. Name the permission as System Settings does in this language. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.droppedCrash": {
    "message": "Screen recording stopped: the screen recorder failed too often",
    "description": "Meeting view transcript: Rukoo Voice's screen recorder stopped five times in a row, so Voice no longer records the screen in this meeting; the audio goes on. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.monitor": {
    "message": "Screen recording moved to {name}",
    "description": "Meeting view transcript: the user moved the screen recording to another monitor; name is the monitor's name from Windows. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.silent": {
    "message": "{track}: no sound from here while another app had its audio output open. If people were talking, macOS may not have let Rukoo Voice record it: check that Rukoo Voice is switched on under System Settings › Privacy & Security › Screen & System Audio Recording › System Audio Recording Only.",
    "description": "Meeting view transcript: Rukoo Voice recorded only exact silence on the call for a minute while another app had its audio output open. That can mean System Audio Recording is off for Voice on the Mac, or simply that nobody talked, so it is a hint, not an error; track is Call audio. Name the System Settings panes as macOS does in this language. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.silentUntil": {
    "message": "{track}: no sound for {length} while another app had its audio output open, then the call had sound",
    "description": "Meeting view transcript: Rukoo Voice warned that the call was silent, and the call had sound after {length}, so the warning was taken back; track is Call audio, length a duration such as 2 min. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.monitorLost": {
    "message": "The recorded monitor went away; screen recording moved to {name}",
    "description": "Meeting view transcript: the monitor Rukoo Voice recorded was unplugged or turned off, so it records another; name is that monitor's name. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapScreen": {
    "message": "Screen: not recorded for {length}",
    "description": "Meeting view transcript: a stretch without screen frames; length is a duration such as \"1 min, 5 sec\". src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapScreenCrash": {
    "message": "Screen: not recorded for {length} while the screen recorder restarted",
    "description": "Meeting view transcript: no screen frames while Rukoo Voice's screen recorder restarted; length is a duration. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapScreenLocked": {
    "message": "Screen: not recorded for {length} while the computer was locked",
    "description": "Meeting view transcript: no screen frames while the computer was locked or its session disconnected; length is a duration. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapScreenDevice": {
    "message": "Screen: not recorded for {length} while the graphics card restarted",
    "description": "Meeting view transcript: no screen frames while the graphics device was reset; length is a duration. src/renderer/meeting.js (markText)"
  },
  "meeting.mark.gapScreenMonitor": {
    "message": "Screen: not recorded for {length} while no monitor was connected",
    "description": "Meeting view transcript: no screen frames because Rukoo Voice had no monitor to record, for example while the only monitor was turned off or unplugged; length is a duration. src/renderer/meeting.js (markText)"
  },
  "meeting.sidebar.label": {
    "message": "Meetings",
    "description": "Sidebar in meeting mode: accessible name of the sidebar and of its list of meetings. src/renderer/app.js (renderShell), src/renderer/meeting.js (sidebarHtml)"
  },
  "meeting.sidebar.undated": {
    "message": "Not started yet",
    "description": "Sidebar in meeting mode: group heading of meetings Rukoo Voice has not reported a start time for yet. src/renderer/meeting.js (sidebarHtml)"
  },
  "meeting.sidebar.recordingTitle": {
    "message": "{title}, recording now",
    "description": "Sidebar in meeting mode: tooltip and accessible name of the meeting that records; title is the meeting title. src/renderer/meeting.js (sidebarHtml)"
  },
  "meeting.sidebar.itemTitle": {
    "message": "{title}, {time}",
    "description": "Sidebar in meeting mode: tooltip and accessible name of a meeting; time is when it started, such as 09:31. src/renderer/meeting.js (sidebarHtml)"
  },
  "meeting.sidebar.empty": {
    "message": "No meetings yet",
    "description": "Sidebar in meeting mode when Rukoo has no meetings. src/renderer/meeting.js (sidebarHtml)"
  },
  "meeting.indicator.short": {
    "message": "Recording",
    "description": "Title bar indicator while a meeting records but its start time is not known yet. src/renderer/meeting.js (renderIndicator)"
  },
  "meeting.indicator.recording": {
    "message": "Recording {title}. Open the meeting",
    "description": "Title bar indicator: tooltip and accessible name while a meeting records; a click opens it. title is the meeting title. src/renderer/meeting.js (renderIndicator)"
  },
  "meeting.indicator.paused": {
    "message": "{title} is paused. Open the meeting",
    "description": "Title bar indicator: tooltip and accessible name while a meeting is paused; a click opens it. src/renderer/meeting.js (renderIndicator)"
  },
  "calendar.event.record": {
    "message": "Record with Rukoo Voice",
    "description": "Event card: starts recording this event in Rukoo Voice; shown while Voice is connected, from 15 minutes before the event until it ends. src/renderer/calendar-event.js (popHtml)"
  },
  "agent.panel.placeholderMeeting": {
    "message": "Ask {name} about this meeting...",
    "description": "Chat panel input placeholder in a chat about a Rukoo Voice meeting; name is the agent name."
  },
  "agent.panel.meetingChip": {
    "message": "Meeting",
    "description": "Chat panel input: second line of the chip that shows the meeting a chat is about. src/renderer/agent/panel.js (contextChip)"
  },
  "agent.empty.titleMeeting": {
    "message": "What should {name} do with this meeting?",
    "description": "Chat panel empty state heading in meeting mode with a meeting on screen; name is the agent."
  },
  "agent.empty.bodyMeeting": {
    "message": "Reads what was said so far and writes what you ask for. Sending stays with you.",
    "description": "Chat panel empty state line under the heading with a meeting on screen."
  },
  "agent.empty.bodyMeetingOff": {
    "message": "Agents can't read meetings now. Turn it on in Settings > Meetings & Voice.",
    "description": "Chat panel empty state line with a meeting on screen while Settings > Meetings > Agents can read meetings is off."
  },
  "agent.meetingActions.catchup.label": {
    "message": "Catch me up",
    "description": "Chat panel quick action chip in a chat about a meeting: the agent sums up what was said since it last read the transcript. src/renderer/agent/actions.js (MEETING_ACTIONS)"
  },
  "agent.meetingActions.catchup.description": {
    "message": "What was said since you last asked",
    "description": "Chat panel slash command menu: one-line description of the Catch me up meeting action."
  },
  "agent.meetingActions.asked.label": {
    "message": "What did they ask me?",
    "description": "Chat panel quick action chip in a chat about a meeting: questions and requests for you in the transcript. src/renderer/agent/actions.js (MEETING_ACTIONS)"
  },
  "agent.meetingActions.asked.description": {
    "message": "Questions and requests for you",
    "description": "Chat panel slash command menu: one-line description of the What did they ask me? meeting action."
  },
  "agent.meetingActions.notes.label": {
    "message": "Write the notes",
    "description": "Chat panel quick action chip in a chat about a meeting: the agent writes the meeting notes with its own skill and stores them. src/renderer/agent/actions.js (MEETING_ACTIONS)"
  },
  "agent.meetingActions.notes.description": {
    "message": "With your meeting-notes skill, where you keep notes",
    "description": "Chat panel slash command menu: one-line description of the Write the notes meeting action."
  },
  "agent.meetingActions.followup.label": {
    "message": "Draft the follow-up email",
    "description": "Chat panel quick action chip in a chat about a meeting: the agent drafts the follow-up email in the composer. src/renderer/agent/actions.js (MEETING_ACTIONS)"
  },
  "agent.meetingActions.followup.description": {
    "message": "To everyone in the meeting, as a draft",
    "description": "Chat panel slash command menu: one-line description of the Draft the follow-up email meeting action."
  },
  "settings.meetings.voiceHelp": {
    "message": "Rukoo Voice is a separate app that records meetings on this computer. Rukoo shows them in the {tab} tab.",
    "description": "Settings > Meetings & Voice: line under the Rukoo Voice card. {tab}: the Meet tab's name in the title bar (meeting.mode.label). src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusAbsent": {
    "message": "Rukoo Voice isn't running",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card when Rukoo finds no Rukoo Voice, above Get Rukoo Voice and Check again. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusAbsentHelp": {
    "message": "Open it from the Start menu, or get it to record meetings in the {tab} tab.",
    "description": "Settings > Meetings & Voice: help under Rukoo Voice isn't running, on Windows. {tab}: the Meet tab's name. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusAbsentHelpMac": {
    "message": "Open it from Applications, or get it to record meetings in the {tab} tab.",
    "description": "Settings > Meetings & Voice: help under Rukoo Voice isn't running, on macOS. {tab}: the Meet tab's name. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusAbsentHelpLinux": {
    "message": "Rukoo Voice runs on Windows and on Macs with Apple silicon, so this computer can't record meetings with it.",
    "description": "Settings > Meetings & Voice: help under Rukoo Voice isn't running, on Linux, where Voice has no build and Get Rukoo Voice doesn't show. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusConnected": {
    "message": "Connected",
    "description": "Setup wizard, Rukoo Voice step and recap: short status pill while Rukoo is connected to Rukoo Voice. src/renderer/setup.js"
  },
  "settings.meetings.headlineConnected": {
    "message": "Connected to Rukoo Voice",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card when it is connected and didn't say its version. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusConnectedVersion": {
    "message": "Connected, version {version}",
    "description": "Setup wizard, Rukoo Voice step and recap: short status pill while connected; version is the version of Rukoo Voice, such as 0.1.0. src/renderer/setup.js"
  },
  "settings.meetings.headlineConnectedVersion": {
    "message": "Connected to Rukoo Voice {version}",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card when it is connected; {version} is Rukoo Voice's version. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusConnectedHelp": {
    "message": "Record a meeting from the {tab} tab or from Rukoo Voice.",
    "description": "Settings > Meetings & Voice: help under the headline while Rukoo Voice is connected and not recording. {tab}: the Meet tab's name. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusRecording": {
    "message": "A meeting is recording now.",
    "description": "Settings > Meetings: line under Rukoo Voice while it records a meeting. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusConnecting": {
    "message": "Connecting to Rukoo Voice",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card while Rukoo connects to it. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusConnectingHelp": {
    "message": "Rukoo found Rukoo Voice and is connecting to it.",
    "description": "Settings > Meetings: line under Rukoo Voice while connecting. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusIncompatible": {
    "message": "Needs an update",
    "description": "Setup wizard, Rukoo Voice step and recap: short status pill when Rukoo and Rukoo Voice speak different bridge versions; the step says which to update. src/renderer/setup.js"
  },
  "settings.meetings.headlineIncompatible": {
    "message": "Update needed",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card when Rukoo and Rukoo Voice speak different versions of their protocol; the help under it says which to update. src/renderer/meeting-settings.js"
  },
  "settings.meetings.statusInsecure": {
    "message": "Not connected",
    "description": "Setup wizard, Rukoo Voice step: heading when Rukoo refused the connection file of Rukoo Voice. src/renderer/setup.js"
  },
  "settings.meetings.headlineInsecure": {
    "message": "Rukoo Voice isn't connected",
    "description": "Settings > Meetings & Voice: headline of the Rukoo Voice card when Rukoo refused to connect, because other accounts can read Voice's connection file. src/renderer/meeting-settings.js"
  },
  "settings.meetings.privacy": {
    "message": "During a meeting",
    "description": "Settings > Meetings: group heading above hiding from screen recordings and agent access. src/renderer/meeting-settings.js"
  },
  "settings.meetings.hide": {
    "message": "Hide Rukoo from screen recordings during a meeting",
    "description": "Settings > Meetings: switch (meetingHideWindow) that hides every Rukoo window from screen capture while a meeting records. src/renderer/meeting-settings.js"
  },
  "settings.meetings.hideHelpWindows": {
    "message": "While a meeting records, screen recordings and screen shares in apps such as Teams and Zoom leave Rukoo's windows out. Remote access tools that capture the screen show them black; Remote Desktop still shows them.",
    "description": "Settings > Meetings on Windows: what hiding from screen recordings does and does not cover. src/renderer/meeting-settings.js"
  },
  "settings.meetings.hideHelpMac": {
    "message": "While a meeting records, Rukoo Voice and older screen recorders leave Rukoo's windows out. On macOS 15 and later, other apps' screen shares still show them.",
    "description": "Settings > Meetings on macOS: what hiding from screen recordings does and does not cover. src/renderer/meeting-settings.js"
  },
  "settings.meetings.hideHelpLinux": {
    "message": "Linux has no way to hide a window from screen recordings. Keep Rukoo on a monitor you don't share or record.",
    "description": "Settings > Meetings on Linux, in place of the switch: hiding is not possible there. src/renderer/meeting-settings.js"
  },
  "settings.meetings.notices": {
    "message": "While Rukoo Voice records the screen, Rukoo holds back mail and booking notifications so they stay out of the recording. Calendar reminders still show.",
    "description": "Settings > Meetings: line under the hide-from-capture switch about notifications held back while a meeting records the screen; the badge still counts. src/renderer/meeting-settings.js"
  },
  "settings.meetings.hiddenNow": {
    "message": "Rukoo is hidden from screen recordings now, because a meeting is recording.",
    "description": "Settings > Meetings: note under the switches while the windows are hidden. src/renderer/meeting-settings.js"
  },
  "settings.meetings.agents": {
    "message": "Agents can read meetings",
    "description": "Settings > Meetings: switch (meetingAgentsCanRead) that lets agents read transcripts and notes through the meeting tools. src/renderer/meeting-settings.js"
  },
  "settings.meetings.agentsHelp": {
    "message": "Your agents read transcripts and your meeting notes through Rukoo's meeting tools, marked as text from other people. Turned off, they get nothing from your meetings.",
    "description": "Settings > Meetings: what the Agents can read meetings switch does. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others": {
    "message": "Your other computers",
    "description": "Settings > Meetings: group heading above sharing Rukoo Voice's bucket with the user's other computers through the Rukoo account. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.noAccount": {
    "message": "To sync meetings to the same bucket on another computer, open Rukoo Voice's Settings > Storage there, fill in the bucket's details and its secret, and paste the encryption key from this computer.",
    "description": "Settings > Meetings > Your other computers, without a Rukoo account: how another computer gets the bucket by hand. 'Settings > Storage' and 'encryption key' are the names Rukoo Voice's own Settings use. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.noVoice": {
    "message": "Start Rukoo Voice to use its bucket on your other computers.",
    "description": "Settings > Meetings > Your other computers, signed in while Rukoo Voice isn't connected. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.oldVoice": {
    "message": "Update Rukoo Voice to share its bucket with your other computers through your Rukoo account.",
    "description": "Settings > Meetings > Your other computers, when the connected Rukoo Voice is too old to share its bucket settings. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.offer": {
    "message": "Your other computer syncs meetings to a bucket",
    "description": "Settings > Meetings > Your other computers: title of the row offering the bucket another computer shares through the account, while Rukoo Voice here syncs nowhere or to another bucket. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.offerHelp": {
    "message": "{device} syncs to the bucket {bucket}. Rukoo Voice here can sync to it too, with the same encryption key, so the meetings of both computers are in one place.",
    "description": "Settings > Meetings > Your other computers: line under the offer. device: the other computer's name; bucket: the bucket's name. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.offerHelpNoName": {
    "message": "Another computer syncs to the bucket {bucket}. Rukoo Voice here can sync to it too, with the same encryption key, so the meetings of both computers are in one place.",
    "description": "Settings > Meetings > Your other computers: line under the offer when the other computer has no name. bucket: the bucket's name. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.offerReplaces": {
    "message": "Rukoo Voice here then stops syncing to its current bucket.",
    "description": "Settings > Meetings > Your other computers: sentence after the offer's line while Rukoo Voice here already syncs to another bucket, which Use it here too replaces. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.use": {
    "message": "Use it here too",
    "description": "Settings > Meetings > Your other computers: button on the offer; Rukoo Voice here then syncs to the other computer's bucket. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.using": {
    "message": "Connecting…",
    "description": "Settings > Meetings > Your other computers: the offer's button while Rukoo Voice tests the bucket and turns sync on. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.share": {
    "message": "Use this bucket on my other computers",
    "description": "Settings > Meetings > Your other computers: switch, off by default, that keeps Rukoo Voice's bucket in the Rukoo account for the user's other computers. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.shareHelp": {
    "message": "Your Rukoo account keeps the bucket's details, its secret and the encryption key, encrypted on this computer so the account's server can't read them. Your other computers signed in to this account can then sync to it with one click.",
    "description": "Settings > Meetings > Your other computers: what the share switch does and what the account keeps. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.syncOff": {
    "message": "Rukoo Voice doesn't sync to a bucket on this computer. Turn it on in Rukoo Voice's Settings > Storage to share the bucket with your other computers.",
    "description": "Settings > Meetings > Your other computers, signed in and connected, while Rukoo Voice here has bucket sync off and no other computer shares one. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.following": {
    "message": "Rukoo Voice here uses the bucket your other computer shares. When its details change there, Rukoo changes them here too.",
    "description": "Settings > Meetings > Your other computers: line after the user chose Use it here too once; later changes then apply by themselves. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorScreen": {
    "message": "Stop the meeting's screen recording first, then try again.",
    "description": "Settings > Meetings > Your other computers: error while a meeting records the screen; Rukoo Voice doesn't hand over or take its keys then. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorApplying": {
    "message": "Rukoo Voice is still switching to a bucket. Try again in a moment.",
    "description": "Settings > Meetings > Your other computers: error of the share switch while Rukoo Voice is busy taking or putting back a bucket's settings, so it doesn't hand them over yet. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorKeyInUse": {
    "message": "Rukoo Voice on this computer already uploaded meetings with its own encryption key. It keeps that key, so it can't use this bucket.",
    "description": "Settings > Meetings > Your other computers: error of Use it here too when this computer's Rukoo Voice keeps its own key. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorTest": {
    "message": "Rukoo Voice couldn't connect to the bucket from this computer. Check on your other computer that the bucket and its access key still work.",
    "description": "Settings > Meetings > Your other computers: error of Use it here too when the bucket's connection test failed here; nothing changed in Rukoo Voice. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorSecret": {
    "message": "Rukoo Voice couldn't keep the bucket's secret on this computer.",
    "description": "Settings > Meetings > Your other computers: error of Use it here too when Rukoo Voice couldn't store the secret; nothing changed. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorOld": {
    "message": "Update Rukoo Voice to use a bucket from your other computers.",
    "description": "Settings > Meetings > Your other computers: error when the connected Rukoo Voice doesn't know the command. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorNoAnswer": {
    "message": "Rukoo Voice didn't answer. Check that it runs, then try again.",
    "description": "Settings > Meetings > Your other computers: error when Rukoo Voice went away or didn't answer in time. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorSyncOff": {
    "message": "Turn on sync in Rukoo Voice's Settings > Storage first.",
    "description": "Settings > Meetings > Your other computers: error of the share switch when Rukoo Voice syncs to no bucket. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorShare": {
    "message": "Rukoo couldn't read the bucket's details from Rukoo Voice. Try again.",
    "description": "Settings > Meetings > Your other computers: other error of the share switch. src/renderer/meeting-settings.js"
  },
  "settings.meetings.others.errorUse": {
    "message": "Rukoo Voice couldn't use the bucket. Try again, or fill it in by hand in Rukoo Voice's Settings > Storage.",
    "description": "Settings > Meetings > Your other computers: other error of Use it here too; nothing changed in Rukoo Voice. src/renderer/meeting-settings.js"
  },
  "settings.agents.removedAgent": {
    "message": "Removed agent",
    "description": "Name shown for a chat whose custom agent the user removed in Settings > Agents. src/renderer/settings.js, src/renderer/agent/panel.js"
  },
  "settings.agents.preset.booper": {
    "message": "Booper",
    "description": "Settings > Agents: product name of a custom agent on Booper, beside its name and in the agent menus. A product name; keep it."
  },
  "settings.agents.preset.runs": {
    "message": "Runs API agent",
    "description": "Settings > Agents: kind of a custom agent on a server with the Hermes Runs API, beside its name and in the agent menus."
  },
  "settings.agents.preset.openai": {
    "message": "OpenAI-compatible agent",
    "description": "Settings > Agents: kind of a custom agent on a server with an OpenAI-compatible Chat Completions endpoint, beside its name and in the agent menus."
  },
  "settings.agents.presetHint.booper": {
    "message": "An agent on Booper, reached through its app channel.",
    "description": "Settings > Agents > Add an agent: hint under the Booper choice."
  },
  "settings.agents.presetHint.runs": {
    "message": "Any server with the Runs API of Hermes Agent.",
    "description": "Settings > Agents > Add an agent: hint under the Runs API choice."
  },
  "settings.agents.presetHint.openai": {
    "message": "Any agent framework or model server with an OpenAI-compatible Chat Completions endpoint.",
    "description": "Settings > Agents > Add an agent: hint under the OpenAI-compatible choice."
  },
  "settings.agents.customAdd": {
    "message": "Add an agent",
    "description": "Settings > Agents: row, and title of the dialog, that adds a custom agent. src/renderer/settings.js"
  },
  "settings.agents.customAddHelp": {
    "message": "Booper, another Runs API server, or an OpenAI-compatible agent",
    "description": "Settings > Agents: description of the Add an agent row."
  },
  "settings.agents.customRemote": {
    "message": "Let {name} use Rukoo from another computer",
    "description": "Settings > Agents, custom agent card: toggle that lets the agent call Rukoo's tools over Tailscale. {name} is the agent's name."
  },
  "settings.agents.customRemoteHelp": {
    "message": "For an agent elsewhere in your tailnet. Rukoo then also listens on its Tailscale address.",
    "description": "Settings > Agents, custom agent card: description of the remote toggle while it is off."
  },
  "settings.agents.customHistory": {
    "message": "Send earlier messages",
    "description": "Settings > Agents, OpenAI-compatible agent card: toggle that sends the chat's earlier turns with each message."
  },
  "settings.agents.customHistoryHelp": {
    "message": "For a server that doesn't keep the conversation itself. Turn it off for one that does.",
    "description": "Settings > Agents, OpenAI-compatible agent card: description of the earlier messages toggle."
  },
  "settings.agents.customCopy": {
    "message": "Copy {name} setup",
    "description": "Settings > Agents, custom agent card: row that copies what lets the agent use Rukoo's tools. {name} is the agent's name."
  },
  "settings.agents.copyBooperHelp": {
    "message": "The block for booper.yaml and the variable with Rukoo's token. It holds a token, so don't share it.",
    "description": "Settings > Agents, Booper card: description of the copy setup row."
  },
  "settings.agents.copyCustomHelp": {
    "message": "Rukoo's MCP server, as most agents take it. It holds a token, so don't share it.",
    "description": "Settings > Agents, custom agent card (not Booper): description of the copy setup row."
  },
  "settings.agents.copiedCustom": {
    "message": "Copied. Add it to {name} on this computer, then restart {name}.",
    "description": "Settings > Agents: toast after copying a custom agent's setup for an agent on this computer."
  },
  "settings.agents.copiedCustomRemote": {
    "message": "Copied, with {url}. Add it to {name} on its computer, then restart {name}.",
    "description": "Settings > Agents: toast after copying a custom agent's setup for an agent on another computer. {url} is Rukoo's Tailscale address."
  },
  "settings.agents.customRemove": {
    "message": "Remove {name}",
    "description": "Settings > Agents, custom agent card: row, and title of the confirmation, that removes the agent."
  },
  "settings.agents.customRemoveConfirm": {
    "message": "Rukoo forgets {name}'s address and key, and the token that gives {name} Rukoo's tools stops working. Your chats with {name} stay, but they can't take new messages.",
    "description": "Settings > Agents: confirmation before removing a custom agent."
  },
  "settings.agents.customRemoveOk": {
    "message": "Remove",
    "description": "Settings > Agents: confirm button that removes a custom agent."
  },
  "settings.agents.customRemoved": {
    "message": "{name} removed",
    "description": "Settings > Agents: toast after removing a custom agent."
  },
  "chat.mode.label": {
    "message": "Chat",
    "description": "Title bar mode tabs: label of the fourth tab, which opens team chat. The tab shows only while team chat is available. src/renderer/app.js (renderModeSwitch)"
  },
  "chat.mode.shortcut": {
    "message": "Chat (Ctrl+4)",
    "description": "Title bar mode tabs: tooltip of the Chat tab, with its keyboard shortcut. A narrow window shows the tab as an icon, so this also names it. src/renderer/app.js (renderModeSwitch)"
  },
  "chat.mode.switchLabel": {
    "message": "Mail, calendar, meetings or chat",
    "description": "Title bar mode tabs: accessible name of the tabs while they include Chat. Without team chat they keep calendar.mode.label. src/renderer/app.js (renderModeSwitch)"
  },
  "chat.mode.badgeCount": {
    "message": { "one": "Chat, {count} message for you", "other": "Chat, {count} messages for you" },
    "description": "Title bar mode tabs: accessible name of the Chat tab while its pill counts direct messages and mentions for the user. {count}: that number. src/renderer/chat.js (modeBadge), src/renderer/app.js (renderModeBadges)"
  },
  "chat.mode.badgeUnread": {
    "message": "Chat, unread messages",
    "description": "Title bar mode tabs: accessible name of the Chat tab when it shows a dot: unread messages, none of them addressed to the user. src/renderer/chat.js (modeBadge), src/renderer/app.js (renderModeBadges)"
  },
  "chat.view.label": {
    "message": "Team chat",
    "description": "Chat view: accessible name of the team chat section that replaces the mail panes in Chat mode. src/renderer/app.js, src/renderer/chat.js"
  },
  "chat.sidebar.label": {
    "message": "Channels and direct messages",
    "description": "Chat sidebar: accessible name of the sidebar while Chat mode is open. src/renderer/app.js, src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.channels": {
    "message": "Channels",
    "description": "Chat sidebar: heading over the channels the user joined. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.direct": {
    "message": "Direct messages",
    "description": "Chat sidebar: heading over the direct messages. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.addChannel": {
    "message": "Add a channel",
    "description": "Chat sidebar: tooltip and accessible name of the + button beside the Channels heading. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.makeChannel": {
    "message": "Make a channel",
    "description": "Chat sidebar: menu item under the + beside Channels that opens the Make a channel dialog. src/renderer/chat.js (sidebarClick)"
  },
  "chat.sidebar.browse": {
    "message": "Browse channels",
    "description": "Chat sidebar: row and menu item that opens the list of the workspace's channels. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.newMessage": {
    "message": "New message",
    "description": "Chat sidebar: button that starts a direct message; full members only. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.newMessageShortcut": {
    "message": "New message (Ctrl+N)",
    "description": "Chat sidebar: tooltip of the New message button, with its keyboard shortcut. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.rowUnread": {
    "message": { "one": "{name}, {count} unread message", "other": "{name}, {count} unread messages" },
    "description": "Chat sidebar: accessible name of a channel or direct message row with unread messages. {name}: the channel or the people in the conversation; {count}: unread messages. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.rowMentions": {
    "message": { "one": "{name}, {count} mention", "other": "{name}, {count} mentions" },
    "description": "Chat sidebar: accessible name of a channel row where someone mentioned the user. {name}: the channel; {count}: mentions. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.rowMuted": {
    "message": "{name}, muted",
    "description": "Chat sidebar: accessible name of a row the user muted on this computer; muted rows are dimmed and show no badge. {name}: the channel or the people in the conversation. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.rowClosed": {
    "message": "{name}, closed",
    "description": "Chat sidebar: accessible name of a closed direct message, which is dimmed and sorted last. {name}: the people in the conversation. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.closedTag": {
    "message": "Closed",
    "description": "Chat sidebar: tag at the end of a closed direct message row, where an unread count would be. Android chat_sidebar_closed_tag. src/renderer/chat.js (roomRow)"
  },
  "chat.sidebar.noChannels": {
    "message": "No channels yet",
    "description": "Chat sidebar: line under Channels when the user is in no channel. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.sidebar.noDirect": {
    "message": "No direct messages yet",
    "description": "Chat sidebar: line under Direct messages when the user has none. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.workspace.switch": {
    "message": "Switch workspace",
    "description": "Chat sidebar: tooltip of the workspace switcher at the top. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.workspace.sub": {
    "message": "{role} · {host}",
    "description": "Chat sidebar: second line of the workspace switcher. {role}: the user's role in the workspace (chat.roles.*); {host}: the server's host name. src/renderer/chat.js (sidebarHtml)"
  },
  "chat.workspace.menuHeading": {
    "message": "Workspaces",
    "description": "Workspace menu under the switcher: heading over the list of workspaces. src/renderer/chat.js"
  },
  "chat.workspace.make": {
    "message": "Make a workspace",
    "description": "Workspace menu item, sidebar row and button on the No workspace empty state that opens Make a workspace. src/renderer/chat.js"
  },
  "chat.workspace.join": {
    "message": "Join with an invitation link",
    "description": "Workspace menu item, sidebar row and button on the No workspace empty state that opens Join a workspace. src/renderer/chat.js"
  },
  "chat.apps.title": {
    "message": "Rukoo on your other devices",
    "description": "Heading of the card at the bottom of the Chat sidebar, shown once after the first workspace was joined or made. src/renderer/chat.js"
  },
  "chat.apps.android": {
    "message": "Rukoo for Android",
    "description": "Row in that card: opens the Android download page. src/renderer/chat.js"
  },
  "chat.apps.androidBody": {
    "message": "Team chat and mail on your phone",
    "description": "Second line of the Android row. src/renderer/chat.js"
  },
  "chat.apps.voice": {
    "message": "Rukoo Voice",
    "description": "Row in that card: opens the Rukoo Voice download. Product name, keep as is. src/renderer/chat.js"
  },
  "chat.apps.voiceBody": {
    "message": "Dictation and meeting recording",
    "description": "Second line of the Rukoo Voice row. src/renderer/chat.js"
  },
  "chat.apps.dismiss": {
    "message": "Hide",
    "description": "Tooltip and accessible name of the close button on that card; it doesn't come back. src/renderer/chat.js"
  },
  "chat.workspace.invite": {
    "message": "Invite people",
    "description": "Workspace menu item and button in a channel's intro that opens Invite people. src/renderer/chat.js, src/renderer/chat-view.js"
  },
  "chat.workspace.members": {
    "message": "Members",
    "description": "Workspace menu item that opens the list of the workspace's members. src/renderer/chat.js"
  },
  "chat.workspace.agents": {
    "message": "Agents",
    "description": "Workspace menu: item that opens the Agents dialog, for full members of a workspace whose server has agents in channels. src/renderer/chat-dialogs.js (workspaceItems)"
  },
  "chat.workspace.yourName": {
    "message": "Change your name",
    "description": "Workspace menu item that opens the dialog for the user's name in this workspace. src/renderer/chat.js"
  },
  "chat.workspace.settings": {
    "message": "Workspace settings",
    "description": "Workspace menu item that opens Workspace settings, and that dialog's title. src/renderer/chat.js, src/renderer/chat-dialogs.js"
  },
  "chat.workspace.leave": {
    "message": "Leave workspace",
    "description": "Workspace menu item that asks to leave the workspace. src/renderer/chat.js"
  },
  "chat.workspace.delete": {
    "message": "Delete workspace",
    "description": "Workspace menu item for owners, under Leave workspace, and the button in Workspace settings. It asks with chat.delete.title. src/renderer/chat.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.owner": {
    "message": "Owner",
    "description": "Workspace role in the switcher's second line, member lists and Workspace settings. src/renderer/chat.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.admin": {
    "message": "Admin",
    "description": "Workspace role in the switcher's second line, member lists and Workspace settings. src/renderer/chat.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.member": {
    "message": "Member",
    "description": "Workspace role in the switcher's second line, member lists, Invite people and Workspace settings. src/renderer/chat.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.guest": {
    "message": "Guest",
    "description": "Workspace role in the switcher's second line, member lists and Invite people; also the tag beside a guest's name in the message list. src/renderer/chat.js, src/renderer/chat-view.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.agent": {
    "message": "Agent",
    "description": "Tag beside an agent's name: a message author, the mention list and channel members. Workspace members and Add people show agents under the Agents heading instead. An agent is a bot account a member made, which answers mentions in channels. src/renderer/chat-model.js (memberTag), src/renderer/chat-input.js, src/renderer/chat-dialogs.js"
  },
  "chat.roles.manager": {
    "message": "Manager",
    "description": "Channel role: pill beside a channel manager in the channel's member list. src/renderer/chat-dialogs.js"
  },
  "chat.roles.owners": {
    "message": "Owners",
    "description": "Workspace members dialog: group heading over the owners. src/renderer/chat-dialogs.js"
  },
  "chat.roles.admins": {
    "message": "Admins",
    "description": "Workspace members dialog: group heading over the admins. src/renderer/chat-dialogs.js"
  },
  "chat.roles.members": {
    "message": "Members",
    "description": "Workspace members dialog: group heading over the members. src/renderer/chat-dialogs.js"
  },
  "chat.roles.guests": {
    "message": "Guests",
    "description": "Workspace members dialog: group heading over the guests. src/renderer/chat-dialogs.js"
  },
  "chat.roles.agents": {
    "message": "Agents",
    "description": "Workspace members dialog and Add people: group heading over the agents. src/renderer/chat-dialogs.js"
  },
  "chat.status.connected": {
    "message": "Connected",
    "description": "Chat sidebar foot: status while the workspace's live connection is up. src/renderer/chat.js (footStatus)"
  },
  "chat.status.connectedTitle": {
    "message": "Connected to {host}",
    "description": "Chat sidebar foot: tooltip of the Connected status. {host}: the server's host name. src/renderer/chat.js (footStatus)"
  },
  "chat.status.connecting": {
    "message": "Connecting…",
    "description": "Chat sidebar foot: status while Rukoo connects to the workspace. src/renderer/chat.js (footStatus)"
  },
  "chat.status.reconnecting": {
    "message": "Reconnecting…",
    "description": "Chat sidebar foot: status after the connection dropped, while Rukoo tries again. src/renderer/chat.js (footStatus)"
  },
  "chat.status.catchingUp": {
    "message": "Catching up…",
    "description": "Chat sidebar foot: status while Rukoo loads the whole workspace from the server again. src/renderer/chat.js (footStatus)"
  },
  "chat.status.offline": {
    "message": "Offline",
    "description": "Chat sidebar foot: status while this computer can't reach the server. src/renderer/chat.js (footStatus)"
  },
  "chat.status.signedOut": {
    "message": "Signed out",
    "description": "Chat sidebar foot: status without a Rukoo account session; a click opens Settings on the Rukoo account page. src/renderer/chat.js (footStatus)"
  },
  "chat.status.stopped": {
    "message": "Stopped",
    "description": "Chat sidebar foot: short status while the workspace on screen is stopped because its server is behind what this computer saw; the banner over the conversation says why and offers Start over. src/renderer/chat.js (footStatus)"
  },
  "chat.status.update": {
    "message": "Update needed",
    "description": "Chat sidebar foot: short status while the server needs a newer Rukoo for the workspace on screen; its tooltip says to update. src/renderer/chat.js (footStatus)"
  },
  "chat.status.webUpdate": {
    "message": "Reload needed",
    "description": "Chat sidebar foot in the browser: short status while the server needs a newer Rukoo for the workspace on screen, which a reload brings; the browser version of chat.status.update. src/renderer/chat.js (footStatus)"
  },
  "chat.empty.loading": {
    "message": "Loading team chat",
    "description": "Chat view: accessible name of the spinner while team chat loads. src/renderer/chat.js"
  },
  "chat.empty.signedOutTitle": {
    "message": "Sign in to use team chat",
    "description": "Chat view, signed out: title of the empty state when there is no Rukoo account session. src/renderer/chat.js"
  },
  "chat.empty.signedOutBody": {
    "message": "Team chat runs on your Rukoo account at {host}. Sign in, or create an account to make or join a workspace.",
    "description": "Chat view, signed out: text under the title. {host}: the host name of the Rukoo account server. src/renderer/chat.js"
  },
  "chat.empty.signUpAction": {
    "message": "Create an account",
    "description": "Chat view, signed out: button that opens Settings on the Rukoo account sign-up form. src/renderer/chat.js"
  },
  "chat.empty.signInAction": {
    "message": "Sign in",
    "description": "Chat view, signed out: button that opens Settings on the Rukoo account sign-in form. src/renderer/chat.js"
  },
  "chat.empty.inviteHint": {
    "message": "Got an invitation link? Paste it where Rukoo asks for an invite code.",
    "description": "Chat view in the browser, signed out: hint under the buttons when the server accepts sign-ups with an invitation. Desktop shows a Join with an invitation link button instead. src/renderer/chat-view.js (showState)."
  },
  "chat.empty.webInvitedHint": {
    "message": "You opened an invitation link. Create an account or sign in, and you can join the workspace right after.",
    "description": "Chat view in the browser, signed out: hint under the buttons when the page was opened from a team chat invitation link, which it keeps for after the sign-up or sign-in. Takes the place of chat.empty.inviteHint there. src/renderer/chat-view.js (showState)."
  },
  "chat.empty.webInvitedBody": {
    "message": "Team chat runs on your Rukoo account at {host}.",
    "description": "Chat view in the browser, signed out, when the page was opened from a team chat invitation link: text under the title, in place of chat.empty.signedOutBody. chat.empty.webInvitedHint under the buttons asks to create an account or sign in, so this text only says where team chat runs. {host}: the host name of the Rukoo account server. src/renderer/chat-view.js (showState)."
  },
  "chat.empty.storageTitle": {
    "message": "Team chat can't start",
    "description": "Chat view: title of the empty state when Rukoo can't open the chat cache on disk. src/renderer/chat.js"
  },
  "chat.empty.storageBody": {
    "message": "Rukoo couldn't open its chat storage on this computer. Restart Rukoo to try again.",
    "description": "Chat view: text of the empty state when Rukoo can't open the chat cache on disk. src/renderer/chat.js"
  },
  "chat.empty.webStorageBody": {
    "message": "Rukoo couldn't start team chat in this browser. Reload the page to try again.",
    "description": "Chat view in the browser: text of the empty state when the page couldn't start team chat: its chat storage didn't open, or the chat engine failed to start, for example because its WebAssembly didn't load. Shown with chat.empty.storageTitle and a Reload page button (chat.web.reload), and as the tooltip of the sidebar's status line then. The browser version of chat.empty.storageBody. src/renderer/chat-view.js (showState), src/renderer/web-shell.js (drawGate, gateStatus)."
  },
  "chat.empty.upgradeTitle": {
    "message": "Update Rukoo to use team chat",
    "description": "Chat view: title of the empty state when the server needs a newer Rukoo. src/renderer/chat.js"
  },
  "chat.empty.webUpgradeTitle": {
    "message": "Reload to use team chat",
    "description": "Chat view in the browser: title of the empty state when the server needs a newer Rukoo, which a reload of the page brings; the browser version of chat.empty.upgradeTitle. src/renderer/chat-view.js (showState)"
  },
  "chat.empty.upgradeBody": {
    "message": "{host} uses a newer version of team chat than this Rukoo knows.",
    "description": "Chat view: text of the empty state when the server needs a newer Rukoo. {host}: the server's host name. src/renderer/chat.js"
  },
  "chat.empty.webUpgradeBody": {
    "message": "{host} uses a newer version of team chat than this page. Reloading the page gets the newer version.",
    "description": "Chat view in the browser: text of the empty state when the server needs a newer Rukoo; the browser version of chat.empty.upgradeBody. {host}: the server's host name. src/renderer/chat-view.js (showState)"
  },
  "chat.empty.upgradeAction": {
    "message": "Check for updates",
    "description": "Chat view: button on the newer-Rukoo empty state that checks for an update. src/renderer/chat.js"
  },
  "chat.empty.webUpgradeAction": {
    "message": "Reload page",
    "description": "Chat view in the browser: button on the newer-Rukoo empty state that reloads the page; the browser version of chat.empty.upgradeAction. src/renderer/chat-view.js (showState)"
  },
  "chat.empty.noWorkspaceTitle": {
    "message": "No workspace yet",
    "description": "Chat view: title of the empty state before the user is in any workspace. src/renderer/chat.js"
  },
  "chat.empty.noWorkspaceBody": {
    "message": "Make a workspace for your team, or join one with an invitation link.",
    "description": "Chat view: text of the empty state before the user is in any workspace. src/renderer/chat.js"
  },
  "chat.empty.pickTitle": {
    "message": "Nothing open",
    "description": "Chat view: title of the empty state in a workspace when no conversation is open. src/renderer/chat.js"
  },
  "chat.empty.pickBody": {
    "message": "Pick a channel or a conversation on the left.",
    "description": "Chat view: text of the empty state in a workspace when no conversation is open. src/renderer/chat.js"
  },
  "chat.banner.offline": {
    "message": "Rukoo can't reach {host}. Messages you send wait until it reconnects.",
    "description": "Conversation pane: banner above the messages while Rukoo can't reach the chat server, with Try now. Mail can still work, so it names the server instead of saying the computer is offline. {host}: the server's host name. src/renderer/chat.js (bannerFor)"
  },
  "chat.banner.reconnecting": {
    "message": "Reconnecting to {host}…",
    "description": "Conversation pane: banner after 10 seconds of reconnecting. {host}: the server's host name. src/renderer/chat-view.js"
  },
  "chat.banner.tryNow": {
    "message": "Try now",
    "description": "Conversation pane: button on the offline and reconnecting banners that syncs at once. src/renderer/chat-view.js"
  },
  "chat.banner.paused": {
    "message": "Rukoo stopped syncing {workspace} because its server is behind what this computer saw. Start over to load it again from the server.",
    "description": "Conversation pane: banner while Rukoo stopped a workspace because the server's history is older than what this computer cached. {workspace}: the workspace name. src/renderer/chat-view.js"
  },
  "chat.banner.webPaused": {
    "message": "Rukoo stopped syncing {workspace} because its server is behind what this page saw. Start over to load it again from the server.",
    "description": "Conversation pane in the browser: banner while Rukoo stopped a workspace because the server's history is older than what the page loaded; the browser version of chat.banner.paused. {workspace}: the workspace name. src/renderer/chat.js (bannerFor, footStatus)"
  },
  "chat.banner.startOver": {
    "message": "Start over",
    "description": "Conversation pane: button on the paused banner that drops the workspace's cache and loads it from the server again. src/renderer/chat-view.js"
  },
  "chat.gone.conversationTitle": {
    "message": "You're no longer in {name}",
    "description": "Conversation pane: title after the user lost access to the open conversation. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.gone.conversationBody": {
    "message": "You were taken out of this conversation, or it no longer exists. Rukoo removed its messages from this computer.",
    "description": "Conversation pane: text under the title after the user lost access to the open conversation. src/renderer/chat-view.js"
  },
  "chat.gone.webConversationBody": {
    "message": "You were taken out of this conversation, or it no longer exists. Its messages no longer show here.",
    "description": "Conversation pane in the browser: text under the title after the user lost access to the open conversation; the browser version of chat.gone.conversationBody. src/renderer/chat-view.js (goneConversation)"
  },
  "chat.gone.workspaceTitle": {
    "message": "You're no longer in {workspace}",
    "description": "Chat view: title after the user lost access to the open workspace. {workspace}: the workspace name. src/renderer/chat.js"
  },
  "chat.gone.workspaceBody": {
    "message": "Rukoo removed its messages from this computer.",
    "description": "Chat view: text under the title after the user lost access to the open workspace. src/renderer/chat.js"
  },
  "chat.gone.webWorkspaceBody": {
    "message": "Its messages no longer show here.",
    "description": "Chat view in the browser: text under the title after the user lost access to the open workspace; the browser version of chat.gone.workspaceBody. src/renderer/chat-view.js (goneWorkspace)"
  },
  "chat.head.members": {
    "message": { "one": "{count} member", "other": "{count} members" },
    "description": "Conversation header: member count; also in the channel rows of Browse channels. {count}: members. src/renderer/chat-view.js, src/renderer/chat-dialogs.js"
  },
  "chat.head.agents": {
    "message": { "one": "{count} agent", "other": "{count} agents" },
    "description": "Conversation header of a channel: how many agents are in it, after the member count (\"3 members · 1 agent\"). Shown only when there is one. {count}: agents. src/renderer/chat-view.js"
  },
  "chat.head.private": {
    "message": "Private",
    "description": "Conversation header: marker after the member count of a private channel. src/renderer/chat-view.js"
  },
  "chat.head.direct": {
    "message": "Direct message · hosted by {host}",
    "description": "Conversation header: line under the title of a direct message. {host}: the server's host name. src/renderer/chat-view.js"
  },
  "chat.head.membersButton": {
    "message": "Members",
    "description": "Conversation header: accessible name of the Members button. src/renderer/chat-view.js"
  },
  "chat.head.more": {
    "message": "More actions",
    "description": "Conversation header: tooltip and accessible name of the More actions button. src/renderer/chat-view.js"
  },
  "chat.head.addPeople": {
    "message": "Add people",
    "description": "Conversation header More menu: item that adds people to the channel. src/renderer/chat-view.js"
  },
  "chat.head.rename": {
    "message": "Rename channel",
    "description": "Conversation header More menu: item that renames the channel. src/renderer/chat-view.js"
  },
  "chat.head.markRead": {
    "message": "Mark as read",
    "description": "Conversation header More menu: item that marks the conversation as read. src/renderer/chat-view.js"
  },
  "chat.head.mute": {
    "message": "Mute",
    "description": "Conversation header More menu: item that mutes the conversation on this computer, which stops its badges and notifications. src/renderer/chat-view.js"
  },
  "chat.head.unmute": {
    "message": "Unmute",
    "description": "Conversation header More menu: item that ends the mute of a muted conversation. src/renderer/chat-view.js"
  },
  "chat.head.leave": {
    "message": "Leave channel",
    "description": "Conversation header More menu: item that asks to leave the channel. src/renderer/chat-view.js"
  },
  "chat.head.leaveDm": {
    "message": "Close conversation",
    "description": "Conversation header More menu: item in an open direct message that asks to close it for everyone in it; the server calls this leaving the DM. Android chat_head_leave_dm. src/renderer/chat.js"
  },
  "chat.head.block": {
    "message": "Block {name}",
    "description": "Conversation header More menu: item in a one-to-one direct message that asks to block the other person. {name}: that person. src/renderer/chat-view.js"
  },
  "chat.head.archive": {
    "message": "Archive channel",
    "description": "Conversation header More menu: item that asks to archive the channel. src/renderer/chat-view.js"
  },
  "chat.log.label": {
    "message": "Messages in {name}",
    "description": "Conversation pane: accessible name of the message list. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.log.new": {
    "message": "New",
    "description": "Message list: divider before the first unread message. src/renderer/chat-view.js"
  },
  "chat.log.newLabel": {
    "message": "New messages",
    "description": "Message list: accessible name of the New divider. src/renderer/chat-view.js"
  },
  "chat.log.jumpUnread": {
    "message": { "one": "{count} new message", "other": "{count} new messages" },
    "description": "Message list: pill that scrolls up to the first unread message. {count}: unread messages above. src/renderer/chat-view.js"
  },
  "chat.log.latest": {
    "message": "Latest",
    "description": "Message list: pill that scrolls down to the newest message. src/renderer/chat-view.js"
  },
  "chat.log.latestCount": {
    "message": { "one": "{count} new", "other": "{count} new" },
    "description": "Message list: the Latest pill when new messages came in below. {count}: how many. src/renderer/chat-view.js"
  },
  "chat.log.loadingOlder": {
    "message": "Loading older messages…",
    "description": "Message list: row at the top while older messages load. src/renderer/chat-view.js"
  },
  "chat.log.olderFailed": {
    "message": "Couldn't load older messages.",
    "description": "Message list: row at the top when older messages failed to load. src/renderer/chat-view.js"
  },
  "chat.log.startChannel": {
    "message": "This is the start of #{name}",
    "description": "Message list: intro at the top of a channel. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.log.startChannelBy": {
    "message": "{name} made it on {date}.",
    "description": "Message list: line under the channel intro. {name}: who made the channel; {date}: when. src/renderer/chat-view.js"
  },
  "chat.log.startPublic": {
    "message": "Everyone in {workspace} can see and join it.",
    "description": "Message list: intro line of a channel the whole workspace can see. {workspace}: the workspace name. src/renderer/chat-view.js"
  },
  "chat.log.startPrivate": {
    "message": "Only people who are added, and {host}, which hosts this workspace, can read it.",
    "description": "Message list: intro line of a private channel, which also says the host can read it. {host}: who runs the server (the operator's name, else the server's host name). src/renderer/chat-view.js"
  },
  "chat.log.startArchived": {
    "message": "#{name} is archived",
    "description": "Message list: intro at the top of an archived channel, in place of \"This is the start of #{name}\", beside an archive icon. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.log.startArchivedRead": {
    "message": "Its members can still read it.",
    "description": "Message list: intro line of an archived channel the whole workspace could see, after \"{name} made it on {date}.\" Nobody can post or join any more. src/renderer/chat-view.js"
  },
  "chat.log.startArchivedPrivate": {
    "message": "Its members, and {host}, which hosts this workspace, can still read it.",
    "description": "Message list: intro line of an archived private channel, after \"{name} made it on {date}.\" Nobody can post any more; it also says the host can read it. {host}: who runs the server (the operator's name, else the server's host name). src/renderer/chat-view.js"
  },
  "chat.log.startDirect": {
    "message": "This is the start of your conversation with {names}.",
    "description": "Message list: intro of a direct message. {names}: the other people, joined with the locale's list format. src/renderer/chat-view.js"
  },
  "chat.log.hostNote": {
    "message": "{host} hosts this conversation and can read it.",
    "description": "Message list: host disclosure in the intro of a direct message. {host}: the server's host name. src/renderer/chat-view.js"
  },
  "chat.log.retentionFloor": {
    "message": { "one": "Messages older than {count} day were removed.", "other": "Messages older than {count} days were removed." },
    "description": "Message list: row at the top of a conversation whose oldest messages passed the workspace's retention. {count}: the retention in days. src/renderer/chat-view.js"
  },
  "chat.log.removed": {
    "message": "Message removed",
    "description": "Message list and thread panel: text of a removed message, which keeps its author and time. src/renderer/chat-view.js"
  },
  "chat.log.formerMember": {
    "message": "Former member",
    "description": "Message list: tag beside the name of an author who left the workspace. src/renderer/chat-view.js"
  },
  "chat.log.deletedMember": {
    "message": "Deleted member",
    "description": "Message list: name and tag of an author whose account was deleted; also in direct message titles. src/renderer/chat-view.js, src/renderer/chat-model.js"
  },
  "chat.log.replies": {
    "message": { "one": "{count} reply", "other": "{count} replies" },
    "description": "Message list: reply summary under a message with a thread, and the divider in the thread panel. {count}: replies. src/renderer/chat-view.js"
  },
  "chat.log.repliesUnread": {
    "message": { "one": "{count} reply, new", "other": "{count} replies, some new" },
    "description": "Message list: accessible name of the reply summary when some replies are new. {count}: replies. src/renderer/chat-view.js"
  },
  "chat.log.lastReply": {
    "message": "Last reply {time}",
    "description": "Message list: text beside the reply count. {time}: when the newest reply came. src/renderer/chat-view.js"
  },
  "chat.log.threadNew": {
    "message": { "one": "{count} new reply in a thread", "other": "{count} new replies in a thread" },
    "description": "Message list: pill at the top of a conversation when one thread whose first message is out of view has replies that came since you last read it; a click opens that thread. Replies show only in their thread. {count}: the new replies. src/renderer/chat-view.js"
  },
  "chat.log.threadsNew": {
    "message": { "one": "{count} new reply in {threads} threads", "other": "{count} new replies in {threads} threads" },
    "description": "Message list: the same pill when two or more threads out of view have new replies; a click opens the thread with the oldest of them. {count}: the new replies, always 2 or more; {threads}: the threads. src/renderer/chat-view.js"
  },
  "chat.log.repliesUnsent": {
    "message": { "one": "{count} reply not sent", "other": "{count} replies not sent" },
    "description": "Message list: part of the reply line under a thread's first message while replies of yours wait to go out or were refused; a click opens the thread, where they show with Retry and Discard. {count}: those replies. src/renderer/chat-view.js"
  },
  "chat.log.rootGone": {
    "message": "This message is no longer kept",
    "description": "Message list: row where the first message of a thread was, after the server stopped keeping it (retention) while it still keeps replies; the reply line under it opens the thread. src/renderer/chat-view.js"
  },
  "chat.log.rootEarlier": {
    "message": "Reply to an earlier message",
    "description": "Message list: row for replies of yours that weren't sent yet, to a message further up that isn't loaded; the reply line under it opens the thread. src/renderer/chat-view.js"
  },
  "chat.log.threadNewOpen": {
    "message": "open the thread",
    "description": "Message list: end of the accessible name of the new replies pill, after its text and a comma, as in \"2 new replies in a thread, open the thread\". src/renderer/chat-view.js"
  },
  "chat.sys.created": {
    "message": "{actor} made #{name}",
    "description": "Message list: system row when a channel was made. {actor}: who made it; {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.sys.renamed": {
    "message": "{actor} renamed the channel to #{name}",
    "description": "Message list: system row when a channel was renamed. {actor}: who renamed it; {name}: the new name, after #. src/renderer/chat-view.js"
  },
  "chat.sys.archived": {
    "message": "{actor} archived this channel",
    "description": "Message list: system row when a channel was archived. {actor}: who archived it. src/renderer/chat-view.js"
  },
  "chat.sys.joined": {
    "message": "{name} joined",
    "description": "Message list: system row when someone joined the channel. {name}: who joined. src/renderer/chat-view.js"
  },
  "chat.sys.added": {
    "message": "{actor} added {name}",
    "description": "Message list: system row when someone added another person. {actor}: who added; {name}: who was added. src/renderer/chat-view.js"
  },
  "chat.sys.left": {
    "message": "{name} left",
    "description": "Message list: system row when someone left the conversation. {name}: who left. src/renderer/chat-view.js"
  },
  "chat.sys.removedBy": {
    "message": "{actor} removed {name}",
    "description": "Message list: system row when someone took another person out of the channel. {actor}: who removed; {name}: who was removed. src/renderer/chat-view.js"
  },
  "chat.sys.dmStarted": {
    "message": "{actor} started this conversation",
    "description": "Message list: system row at the start of a direct message. {actor}: who started it. src/renderer/chat-view.js"
  },
  "chat.msg.actions": {
    "message": "Message actions",
    "description": "Message list: accessible name of the toolbar on a hovered or focused message. src/renderer/chat-view.js"
  },
  "chat.msg.reply": {
    "message": "Reply in thread",
    "description": "Message toolbar and message menu: item that opens the message's thread. src/renderer/chat-view.js"
  },
  "chat.msg.copy": {
    "message": "Copy text",
    "description": "Message toolbar and message menu: item that copies the message's text. src/renderer/chat-view.js"
  },
  "chat.msg.copied": {
    "message": "Copied",
    "description": "Message list: toast after Copy text. src/renderer/chat-view.js"
  },
  "chat.msg.more": {
    "message": "More actions for this message",
    "description": "Message toolbar: tooltip and accessible name of the button that opens the message menu. src/renderer/chat-view.js"
  },
  "chat.msg.remove": {
    "message": "Remove message",
    "description": "Message menu: item that asks to remove the message. src/renderer/chat-view.js"
  },
  "chat.msg.sender": {
    "message": "{name}, {time}",
    "description": "Message list: hidden label of a grouped message without its own name line. {name}: the author; {time}: when it was sent. src/renderer/chat-view.js"
  },
  "chat.msg.announce": {
    "message": "{name}: {text}",
    "description": "Message list: screen reader announcement of an incoming message. {name}: the author; {text}: the message. src/renderer/chat-view.js"
  },
  "chat.msg.mentionsYou": {
    "message": "Mentions you",
    "description": "Message list: hidden text on a message that mentions the user. src/renderer/chat-view.js"
  },
  "chat.msg.sending": {
    "message": "Sending…",
    "description": "Message list: line under a message on its way, after one second. src/renderer/chat-view.js"
  },
  "chat.msg.waiting": {
    "message": "Waits for a connection",
    "description": "Message list: line under a message written while offline, which Rukoo sends when it reconnects. src/renderer/chat-view.js"
  },
  "chat.msg.waitingTurn": {
    "message": "Waits for the message above",
    "description": "Message list: line under an unsent message that waits until the one before it in this conversation is sent. src/renderer/chat-view.js"
  },
  "chat.msg.failed": {
    "message": "Not sent: {reason}",
    "description": "Message list: line under a message the server refused. {reason}: the error text (chat.errors.*). src/renderer/chat-view.js"
  },
  "chat.msg.retry": {
    "message": "Try again",
    "description": "Message list: button under a refused message that sends it again. src/renderer/chat-view.js"
  },
  "chat.msg.discard": {
    "message": "Discard",
    "description": "Message list: button under an unsent message that throws it away. src/renderer/chat-view.js"
  },
  "chat.msg.unknown": {
    "message": "Rukoo can't tell whether this was sent.",
    "description": "Message list: line under a message when Rukoo can't tell whether the server got it. src/renderer/chat-view.js"
  },
  "chat.msg.sendAgain": {
    "message": "Send again",
    "description": "Message list: button under an unsent or uncertain message that sends a copy. src/renderer/chat-view.js"
  },
  "chat.msg.staleGrant": {
    "message": "You left or were taken out of this conversation before this was sent.",
    "description": "Message list: line under a message written while the user was in the conversation, who left or was taken out before it was sent. src/renderer/chat-view.js"
  },
  "chat.msg.sendAgainTitle": {
    "message": "Send this message again?",
    "description": "Message list: title of the confirmation before Send again on a message that may have arrived. src/renderer/chat-view.js"
  },
  "chat.msg.sendAgainBody": {
    "message": "If the first one did arrive, people see it twice.",
    "description": "Message list: text of the confirmation before Send again on a message that may have arrived. src/renderer/chat-view.js"
  },
  "chat.msg.sendWithoutMentions": {
    "message": "Send without mentions",
    "description": "Message list: button under a message refused because someone it mentions left the conversation; sends it without the mentions. src/renderer/chat-view.js"
  },
  "chat.msg.discarded": {
    "message": "Message discarded",
    "description": "Toast after Discard on an unsent message, with Undo, which puts its text back in the composer. src/renderer/chat-view.js"
  },
  "chat.msg.send": {
    "message": "Send",
    "description": "Message list: button under a message held because the user left the conversation before it went; sends it now that they are back. src/renderer/chat-view.js"
  },
  "chat.msg.retryAt": {
    "message": "tries again at {time}",
    "description": "Message list: after chat.msg.waiting and a middle dot, when Rukoo tries to send the message next. {time}: a time of day with seconds. src/renderer/chat-view.js"
  },
  "chat.msg.markUnread": {
    "message": "Mark unread",
    "description": "Message menu (More on a message's hover bar, right click, Shift+F10): item that marks the conversation unread from this message on. src/renderer/chat-view.js"
  },
  "chat.msg.markedUnread": {
    "message": "Marked unread",
    "description": "Toast after Mark unread: the conversation shows the New line at that message again. src/renderer/chat-view.js"
  },
  "chat.msg.messageAuthor": {
    "message": "Message {name}",
    "description": "Message menu: item that opens a direct message with the message's author. {name}: the author's name. src/renderer/chat-view.js"
  },
  "chat.react.add": {
    "message": "Add reaction",
    "description": "Hover bar of a message and the button after its reactions: tooltip and accessible name of the button that opens the emoji picker to react. src/renderer/chat-view.js; src/renderer/chat-rich.js"
  },
  "chat.react.label": {
    "message": "Reactions",
    "description": "Accessible name of the row of reaction chips under a message. src/renderer/chat-rich.js"
  },
  "chat.react.picker": {
    "message": "Choose a reaction",
    "description": "Accessible name of the emoji picker opened to react to a message. src/renderer/chat-view.js"
  },
  "chat.react.you": {
    "message": "You",
    "description": "In the list of who reacted (chat.react.who): the person themselves. src/renderer/chat-rich.js"
  },
  "chat.react.who": {
    "message": { "one": "{names} reacted with {emoji}", "other": "{names} reacted with {emoji}" },
    "description": "Tooltip and accessible name of a reaction chip under a message. {names}: who reacted, as a list (\"Olga and you\"), or chat.react.namesMore; {emoji}: the emoji; {count}: how many reacted, for the verb. src/renderer/chat-rich.js"
  },
  "chat.react.namesMore": {
    "message": { "one": "{names} and {count} other", "other": "{names} and {count} others" },
    "description": "In chat.react.who when more than eight people reacted: the first eight names, then how many more. {names}: names separated by commas; {count}: the rest. src/renderer/chat-rich.js"
  },
  "chat.files.openImage": {
    "message": "Open {name}",
    "description": "Accessible name of an image in a message, which opens the viewer. {name}: the file name. src/renderer/chat-rich.js"
  },
  "chat.files.openImageMore": {
    "message": { "one": "Open {name} and {count} more image", "other": "Open {name} and {count} more images" },
    "description": "Accessible name of the fourth image in a message with more than four, which shows \"+n\". {name}: its file name; {count}: the images not shown. src/renderer/chat-rich.js"
  },
  "chat.files.open": {
    "message": "Open {name}, {size}",
    "description": "Accessible name of a file card in a message: downloads the file and opens it in its app. {name}: the file name; {size}: its size, such as \"250 KB\". src/renderer/chat-rich.js"
  },
  "chat.files.openTitle": {
    "message": "Open in its app",
    "description": "Tooltip of a file card in a message. src/renderer/chat-rich.js"
  },
  "chat.files.save": {
    "message": "Download {name}",
    "description": "Accessible name of the download button on a file card in a message. {name}: the file name. src/renderer/chat-rich.js"
  },
  "chat.files.saveTitle": {
    "message": "Download",
    "description": "Tooltip of the download button on a file card in a message. src/renderer/chat-rich.js"
  },
  "chat.files.saved": {
    "message": "Saved {name}",
    "description": "Toast after a file from a message was saved where the person chose. {name}: the file name. src/renderer/chat-view.js"
  },
  "chat.files.trayLabel": {
    "message": "Files to send",
    "description": "Accessible name of the row of attached files above the composer's text. src/renderer/chat-rich.js"
  },
  "chat.files.preparing": {
    "message": "Preparing",
    "description": "State of an attached file above the composer while Rukoo measures it, before the upload starts. src/renderer/chat-rich.js"
  },
  "chat.files.uploading": {
    "message": "Uploading {percent}%",
    "description": "State of an attached file above the composer while it uploads. {percent}: 0 to 100. src/renderer/chat-rich.js"
  },
  "chat.files.webUploading": {
    "message": "Uploading",
    "description": "Rukoo in the browser: state of an attached file above the composer while it uploads, in place of chat.files.uploading. A page learns how much went only once the server answers, so there is no percentage; the progress bar moves without one. src/renderer/chat-rich.js"
  },
  "chat.files.ready": {
    "message": "Ready",
    "description": "State of an attached file above the composer once it's uploaded and goes with the next message. src/renderer/chat-rich.js"
  },
  "chat.files.failed": {
    "message": "Couldn't upload",
    "description": "State of an attached file above the composer when its upload failed for a reason without its own text; Retry and Remove follow. src/renderer/chat-rich.js; src/renderer/chat-input.js"
  },
  "chat.files.remove": {
    "message": "Remove {name}",
    "description": "Accessible name of the remove button on an attached file above the composer. {name}: the file name. src/renderer/chat-rich.js"
  },
  "chat.files.removeTitle": {
    "message": "Remove",
    "description": "Tooltip of the remove button on an attached file above the composer. src/renderer/chat-rich.js"
  },
  "chat.files.draftExpired": {
    "message": { "one": "{count} file in your draft expired before you sent it. Attach it again.", "other": "{count} files in your draft expired before you sent them. Attach them again." },
    "description": "Toast when a saved draft opens with files whose upload expired (an hour after it was made). {count}: how many. src/renderer/chat-input.js"
  },
  "chat.files.tooMany": {
    "message": { "one": "A message can hold {count} file.", "other": "A message can hold {count} files." },
    "description": "Toast when the person attaches more files than a message can hold; the rest isn't attached. {count}: the limit, 10. src/renderer/chat-input.js"
  },
  "chat.files.tooLarge": {
    "message": "{name} is larger than {size}, the most this server takes.",
    "description": "Toast when an attached file is over the server's limit. {name}: the file name; {size}: the limit, such as \"25 MB\". src/renderer/chat-input.js"
  },
  "chat.files.unreadable": {
    "message": "Rukoo couldn't read {name}.",
    "description": "Toast when a dropped or pasted file can't be read. {name}: the file name. src/renderer/chat-input.js"
  },
  "chat.files.dropHere": {
    "message": "Drop files to send them in {name}",
    "description": "Over the conversation while files are dragged over it. {name}: the conversation, \"#name\" or the people of a DM. src/renderer/chat-view.js"
  },
  "chat.files.dropThread": {
    "message": "Drop files to reply with them in this thread",
    "description": "Over the thread panel while files are dragged over it. src/renderer/chat-view.js"
  },
  "chat.cards.remove": {
    "message": "Remove the preview of {title}",
    "description": "Accessible name of the remove button on a link preview under your own message. {title}: the page's title. src/renderer/chat-rich.js"
  },
  "chat.cards.removeTitle": {
    "message": "Remove preview",
    "description": "Tooltip of the remove button on a link preview under your own message. src/renderer/chat-rich.js"
  },
  "chat.viewer.label": {
    "message": "Image",
    "description": "Accessible name of the image viewer when the image has no name. src/renderer/chat-rich.js"
  },
  "chat.viewer.open": {
    "message": "Open",
    "description": "Image viewer: button that opens the image in its app. src/renderer/chat-rich.js"
  },
  "chat.viewer.openTitle": {
    "message": "Open in its app",
    "description": "Image viewer: tooltip of the Open button. src/renderer/chat-rich.js"
  },
  "chat.viewer.save": {
    "message": "Save",
    "description": "Image viewer: button that saves the image where the person chooses. src/renderer/chat-rich.js"
  },
  "chat.viewer.saveTitle": {
    "message": "Save to this computer",
    "description": "Image viewer: tooltip of the Save button. src/renderer/chat-rich.js"
  },
  "chat.viewer.close": {
    "message": "Close (Esc)",
    "description": "Image viewer: tooltip and accessible name of the close button, with its key. src/renderer/chat-rich.js"
  },
  "chat.viewer.previous": {
    "message": "Previous image (Left arrow)",
    "description": "Image viewer with several images: the button that shows the one before. src/renderer/chat-rich.js"
  },
  "chat.viewer.next": {
    "message": "Next image (Right arrow)",
    "description": "Image viewer with several images: the button that shows the next one. src/renderer/chat-rich.js"
  },
  "chat.viewer.position": {
    "message": "{n} of {count} · {size}",
    "description": "Image viewer with several images: under the name, which image shows and its size. {n}: its place; {count}: the images; {size}: the file size. src/renderer/chat-rich.js"
  },
  "chat.files.webOpen": {
    "message": "Download {name}, {size}",
    "description": "Rukoo in the browser: accessible name of a file card in a message, in place of chat.files.open. A page can't open a file in an app on the computer, so the card downloads it. {name}: the file name; {size}: its size, such as \"250 KB\". src/renderer/chat-rich.js"
  },
  "chat.files.webOpenTitle": {
    "message": "Download",
    "description": "Rukoo in the browser: tooltip of a file card in a message, in place of chat.files.openTitle. src/renderer/chat-rich.js"
  },
  "chat.files.webOpenImage": {
    "message": "Open {name} in a new tab, {size}",
    "description": "Rukoo in the browser: accessible name of a file card for an image the log doesn't show as a picture (its size is unknown), in place of chat.files.open. {name}: the file name; {size}: its size. src/renderer/chat-rich.js"
  },
  "chat.files.webOpenImageTitle": {
    "message": "Open in a new tab",
    "description": "Rukoo in the browser: tooltip of a file card for an image, in place of chat.files.openTitle. src/renderer/chat-rich.js"
  },
  "chat.viewer.webOpenTitle": {
    "message": "Open in a new tab",
    "description": "Rukoo in the browser: image viewer, tooltip of the Open button (chat.viewer.open), in place of chat.viewer.openTitle. src/renderer/chat-rich.js"
  },
  "chat.viewer.webSave": {
    "message": "Download",
    "description": "Rukoo in the browser: image viewer, the button that downloads the image, in place of chat.viewer.save. The browser decides where downloads go. src/renderer/chat-rich.js"
  },
  "chat.viewer.webSaveTitle": {
    "message": "Download",
    "description": "Rukoo in the browser: image viewer, tooltip of the Download button, in place of chat.viewer.saveTitle. src/renderer/chat-rich.js"
  },
  "chat.emoji.label": {
    "message": "Emoji",
    "description": "Accessible name of the emoji picker and its grid. src/renderer/chat-rich.js"
  },
  "chat.emoji.composerLabel": {
    "message": "Insert an emoji",
    "description": "Accessible name of the emoji picker opened from the composer's Emoji button. src/renderer/chat-input.js"
  },
  "chat.emoji.search": {
    "message": "Search emoji",
    "description": "Emoji picker: placeholder and accessible name of the search field. src/renderer/chat-rich.js"
  },
  "chat.emoji.groups": {
    "message": "Emoji groups",
    "description": "Emoji picker: accessible name of the row of group tabs. src/renderer/chat-rich.js"
  },
  "chat.emoji.recent": {
    "message": "Recently used",
    "description": "Emoji picker: the heading and tab of the emoji used last on this computer. src/renderer/chat-rich.js"
  },
  "chat.emoji.results": {
    "message": "Search results",
    "description": "Emoji picker: the heading over what a search found. src/renderer/chat-rich.js"
  },
  "chat.emoji.none": {
    "message": "No emoji found",
    "description": "Emoji picker: a search that finds nothing. src/renderer/chat-rich.js"
  },
  "chat.emoji.loading": {
    "message": "Loading emoji",
    "description": "Emoji picker: accessible name of the spinner while its data loads. src/renderer/chat-rich.js"
  },
  "chat.emoji.failed": {
    "message": "Rukoo couldn't load the emoji.",
    "description": "Emoji picker: its data couldn't load. src/renderer/chat-rich.js"
  },
  "chat.emoji.completion": {
    "message": "Emoji",
    "description": "Accessible name of the list of emoji that opens while the person types \":\" and part of a name in the composer. src/renderer/chat-input.js"
  },
  "chat.emoji.tone": {
    "message": "Skin tone",
    "description": "Emoji picker: accessible name of the row of skin tones. src/renderer/chat-rich.js"
  },
  "chat.emoji.toneButton": {
    "message": "Choose a skin tone",
    "description": "Emoji picker: tooltip and accessible name of the button that opens the skin tones. src/renderer/chat-rich.js"
  },
  "chat.emoji.tone0": {
    "message": "Default",
    "description": "Emoji picker: the skin tone choice without a tone (yellow). src/renderer/chat-rich.js"
  },
  "chat.emoji.tone1": {
    "message": "Light",
    "description": "Emoji picker: skin tone 1 of 5. src/renderer/chat-rich.js"
  },
  "chat.emoji.tone2": {
    "message": "Medium light",
    "description": "Emoji picker: skin tone 2 of 5. src/renderer/chat-rich.js"
  },
  "chat.emoji.tone3": {
    "message": "Medium",
    "description": "Emoji picker: skin tone 3 of 5. src/renderer/chat-rich.js"
  },
  "chat.emoji.tone4": {
    "message": "Medium dark",
    "description": "Emoji picker: skin tone 4 of 5. src/renderer/chat-rich.js"
  },
  "chat.emoji.tone5": {
    "message": "Dark",
    "description": "Emoji picker: skin tone 5 of 5. src/renderer/chat-rich.js"
  },
  "chat.format.label": {
    "message": "Formatting",
    "description": "Accessible name of the formatting bar above the composer's text. src/renderer/chat-rich.js"
  },
  "chat.format.bold": {
    "message": "Bold",
    "description": "Formatting bar: makes the selection bold (Markdown **). Its shortcut follows in the tooltip. src/renderer/chat-rich.js"
  },
  "chat.format.italic": {
    "message": "Italic",
    "description": "Formatting bar: makes the selection italic (Markdown _). src/renderer/chat-rich.js"
  },
  "chat.format.strike": {
    "message": "Strikethrough",
    "description": "Formatting bar: strikes the selection through (Markdown ~~). src/renderer/chat-rich.js"
  },
  "chat.format.code": {
    "message": "Code",
    "description": "Formatting bar: marks the selection as inline code (Markdown backticks). src/renderer/chat-rich.js"
  },
  "chat.format.link": {
    "message": "Link",
    "description": "Formatting bar: makes the selection a link, [label](address). src/renderer/chat-rich.js"
  },
  "chat.format.bullets": {
    "message": "Bulleted list",
    "description": "Formatting bar: makes the selected lines a bulleted list. src/renderer/chat-rich.js"
  },
  "chat.format.numbers": {
    "message": "Numbered list",
    "description": "Formatting bar: makes the selected lines a numbered list. src/renderer/chat-rich.js"
  },
  "chat.format.quote": {
    "message": "Quote",
    "description": "Formatting bar: makes the selected lines a quote (Markdown >). src/renderer/chat-rich.js"
  },
  "chat.format.codeBlock": {
    "message": "Code block",
    "description": "Formatting bar: puts the selected lines in a code block (Markdown fences). src/renderer/chat-rich.js"
  },
  "chat.input.tools": {
    "message": "Composer tools",
    "description": "Accessible name of the row of buttons under the composer's text: Mention, Attach, Emoji, Formatting. src/renderer/chat-input.js"
  },
  "chat.input.mention": {
    "message": "Mention someone",
    "description": "Composer: tooltip and accessible name of the @ button, which puts in an @ and opens the list of people. src/renderer/chat-input.js"
  },
  "chat.input.attach": {
    "message": "Attach files",
    "description": "Composer: tooltip and accessible name of the paperclip button, which opens the file picker. src/renderer/chat-input.js"
  },
  "chat.input.emoji": {
    "message": "Emoji",
    "description": "Composer: tooltip and accessible name of the button that opens the emoji picker. src/renderer/chat-input.js"
  },
  "chat.input.formatting": {
    "message": "Formatting",
    "description": "Composer: tooltip and accessible name of the Aa button, which shows or hides the formatting bar. src/renderer/chat-input.js"
  },
  "chat.input.sendWaitsFiles": {
    "message": "Send waits for the files to upload",
    "description": "Composer: tooltip of the Send button while an attached file still uploads. src/renderer/chat-input.js"
  },
  "chat.notify.sentFile": {
    "message": "Sent a file",
    "description": "What a message without text says in a notification, the screen reader announcement and the Remove dialog: it holds one file. src/main/workspaces/notify.js; src/renderer/chat-view.js"
  },
  "chat.notify.sentFiles": {
    "message": { "one": "Sent {count} file", "other": "Sent {count} files" },
    "description": "What a message without text says in a notification, the screen reader announcement and the Remove dialog: it holds several files. {count}: how many. src/main/workspaces/notify.js; src/renderer/chat-view.js"
  },
  "chat.remove.title": {
    "message": "Remove this message?",
    "description": "Remove a message: confirmation title. src/renderer/chat-view.js"
  },
  "chat.remove.body": {
    "message": "It's removed for everyone in {name}. You can't undo this.",
    "description": "Remove a message: confirmation text for the user's own message. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.remove.bodyOther": {
    "message": "It's removed for everyone in {name}, and {author} sees that it was removed.",
    "description": "Remove a message: confirmation text when a channel manager removes someone else's message. {name}: the channel; {author}: who wrote it. src/renderer/chat-view.js"
  },
  "chat.remove.quote": {
    "message": "“{text}”",
    "description": "Remove a message: first line of the confirmation text, the message being removed, quoted. {text}: its first line, cut to 120 characters. src/renderer/chat-view.js"
  },
  "chat.remove.replies": {
    "message": "Replies to it stay.",
    "description": "Remove a message: added to the confirmation text when the message has replies in a thread. src/renderer/chat-view.js"
  },
  "chat.remove.confirm": {
    "message": "Remove",
    "description": "Remove a message: confirmation button. src/renderer/chat-view.js"
  },
  "chat.input.placeholderChannel": {
    "message": "Message #{name}",
    "description": "Chat composer: placeholder and accessible name in a channel. {name}: the channel name, after #. src/renderer/chat-input.js"
  },
  "chat.input.placeholderDirect": {
    "message": "Message {name}",
    "description": "Chat composer: placeholder and accessible name in a direct message. {name}: the other people. src/renderer/chat-input.js"
  },
  "chat.input.placeholderThread": {
    "message": "Reply…",
    "description": "Chat composer: placeholder in the thread panel. src/renderer/chat-input.js"
  },
  "chat.input.send": {
    "message": "Send (Enter)",
    "description": "Chat composer: tooltip and accessible name of the Send button, with its key. src/renderer/chat-input.js"
  },
  "chat.input.keyTitle": {
    "message": "Send an agent's key?",
    "description": "Chat composer: title of the question that opens when the person sends a message, or a text file attached to it, with an agent's key in it (rka_ and 66 characters). src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyInText": {
    "message": "This message holds an agent's key.",
    "description": "Chat composer, agent key question: where the key is, when it is in the message's text only. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyInFiles": {
    "message": { "one": "The file {files} holds an agent's key.", "other": "The files {files} hold an agent's key." },
    "description": "Chat composer, agent key question: where the key is, when it is in attached text files only. {files}: their names, quoted and separated by commas. {count}: how many files. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyInBoth": {
    "message": { "one": "This message and the file {files} hold an agent's key.", "other": "This message and the files {files} hold an agent's key." },
    "description": "Chat composer, agent key question: where the key is, when it is in the message's text and in attached text files. {files}: their names, quoted and separated by commas. {count}: how many files. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyBody": {
    "message": "Anyone who reads this conversation could use the key to read every channel the agent is in and write there as the agent. An agent's key belongs in its runner, never in a message.",
    "description": "Chat composer, agent key question: why it asks, under where the key is. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyRemove": {
    "message": "Take the key out",
    "description": "Chat composer, agent key question: the primary button. It puts [agent key removed] in place of each key in the message, has each attached file uploaded again without the key, and then sends the message. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keySendAnyway": {
    "message": "Send anyway",
    "description": "Chat composer, agent key question: the button that sends the message with the key in it. src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyOutWaiting": {
    "message": "The key is out of the file. The message goes once the file has uploaded again, unless you change the message first.",
    "description": "Chat composer: toast after Take the key out for a file, while the copy without the key uploads; the message goes by itself once it is ready, unless the person changes its text or files first (chat.input.keyOutStopped). src/renderer/chat-input.js (askAboutKey, keyDialog)"
  },
  "chat.input.keyOutStopped": {
    "message": "You changed the message, so it won't go by itself. Press Send when it's ready.",
    "description": "Chat composer: toast when the person changes the text or the attached files while the copy of a file without its agent key uploads after Take the key out. The message then waits for Send (chat.input.send) instead of going by itself. src/renderer/chat-input.js (keepOrDropSend)"
  },
  "chat.input.keyFileGone": {
    "message": "Rukoo can't take the key out of {file}: it no longer has the copy that was uploaded. Remove the file and attach it again.",
    "description": "Chat composer: toast after Take the key out (chat.input.keyRemove) for an attached file whose uploaded bytes Rukoo can't read any more: a file of a saved draft after Rukoo restarted, or a picked file that was moved or deleted. Nothing is sent, and Send asks about the key again. {file}: the file's name in quotes. src/renderer/chat-input.js (askAboutKey)"
  },
  "chat.input.keyFileChanged": {
    "message": "{file} changed after it was attached, so Rukoo can't take the key out of the copy that was uploaded. Remove the file and attach it again.",
    "description": "Chat composer: toast after Take the key out (chat.input.keyRemove) for a file that was edited on disk after it uploaded with the key. Nothing is sent, and Send asks about the key again. {file}: the file's name in quotes. src/renderer/chat-input.js (askAboutKey)"
  },
  "chat.input.tooLong": {
    "message": "This message is too long to send. Split it in two.",
    "description": "Chat composer: note while the message is over 16 KB, when Send is disabled. src/renderer/chat-input.js"
  },
  "chat.input.tooManyMentions": {
    "message": "A message can mention 32 people at most.",
    "description": "Chat composer: note while the message mentions more than 32 people, when Send is disabled. src/renderer/chat-input.js"
  },
  "chat.input.notJoined": {
    "message": "You're not in #{name} yet.",
    "description": "Conversation pane: bar instead of the composer in a channel opened from Browse channels that the user hasn't joined. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.input.join": {
    "message": "Join #{name}",
    "description": "Conversation pane: button on the not-joined bar that joins the channel. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.input.archived": {
    "message": "#{name} is archived. You can still read it.",
    "description": "Conversation pane: bar instead of the composer in an archived channel. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.input.closedLeft": {
    "message": "Someone left, so this conversation is closed. You can still read it.",
    "description": "Conversation pane: bar instead of the composer in a direct message that closed because someone left. src/renderer/chat-view.js"
  },
  "chat.input.closedIneligible": {
    "message": "This conversation closed when someone became a guest. You can still read it.",
    "description": "Conversation pane: bar instead of the composer in a direct message that closed because someone became a guest. src/renderer/chat-view.js"
  },
  "chat.input.closedBlocked": {
    "message": "This conversation is closed. You can still read it.",
    "description": "Conversation pane: bar instead of the composer in a direct message closed for another reason, such as a block. src/renderer/chat-view.js"
  },
  "chat.input.closedYouBlocked": {
    "message": "You blocked {name}. You can still read this conversation.",
    "description": "Conversation pane: bar instead of the composer in a closed direct message with someone the user blocked; its button is Unblock. {name}: that person. Android chat_input_closed_you_blocked. src/renderer/chat-view.js"
  },
  "chat.input.newConversation": {
    "message": "Start a new conversation",
    "description": "Conversation pane: button on the closed-conversation bar that starts a new direct message with the same people. src/renderer/chat-view.js"
  },
  "chat.input.removeFromList": {
    "message": "Remove from list",
    "description": "Conversation pane: button on the closed-conversation bar that leaves it, so it goes from the sidebar. src/renderer/chat-view.js"
  },
  "chat.input.paused": {
    "message": "Sending is stopped until you start {workspace} over.",
    "description": "Conversation pane: bar instead of the composer while Rukoo stopped the workspace (see chat.banner.paused). {workspace}: the workspace name. src/renderer/chat-view.js"
  },
  "chat.mentions.label": {
    "message": "People to mention",
    "description": "Chat composer: accessible name of the list of people to mention, after typing @. src/renderer/chat-input.js"
  },
  "chat.mentions.none": {
    "message": "Nobody here by that name",
    "description": "Chat composer: line in the mention list when no member matches. src/renderer/chat-input.js"
  },
  "chat.thread.label": {
    "message": "Thread",
    "description": "Thread panel: title and accessible name. src/renderer/chat-view.js"
  },
  "chat.thread.inChannel": {
    "message": "in #{name}",
    "description": "Thread panel: line under the title in a channel. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.thread.inDirect": {
    "message": "with {names}",
    "description": "Thread panel: line under the title in a direct message. {names}: the other people. src/renderer/chat-view.js"
  },
  "chat.thread.close": {
    "message": "Close thread (Esc)",
    "description": "Thread panel: tooltip and accessible name of the Close button, with its key. src/renderer/chat-view.js"
  },
  "chat.thread.back": {
    "message": "Back to {name}",
    "description": "Thread panel: Back button when the thread covers the messages in a narrow window. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.thread.loading": {
    "message": "Loading replies…",
    "description": "Thread panel: line while the replies load. src/renderer/chat-view.js"
  },
  "chat.thread.failed": {
    "message": "Couldn't load the replies.",
    "description": "Thread panel: line when the replies failed to load. src/renderer/chat-view.js"
  },
  "chat.thread.partial": {
    "message": "Older replies aren't on this computer yet.",
    "description": "Thread panel: line above a thread Rukoo could only partly load. src/renderer/chat-view.js"
  },
  "chat.thread.webPartial": {
    "message": "Older replies haven't loaded yet.",
    "description": "Thread panel in the browser: line above a thread Rukoo could only partly load; the browser version of chat.thread.partial. src/renderer/chat-view.js"
  },
  "chat.thread.loadEarlier": {
    "message": "Load earlier replies",
    "description": "Thread panel: link under the partial-thread line that loads earlier replies. src/renderer/chat-view.js"
  },
  "chat.thread.rootRemoved": {
    "message": "This message was removed, so nobody can reply to it.",
    "description": "Thread panel: note instead of the composer when the thread's first message was removed. src/renderer/chat-view.js"
  },
  "chat.thread.rootExpired": {
    "message": { "one": "The first message is older than {count} day and was removed.", "other": "The first message is older than {count} days and was removed." },
    "description": "Thread panel: line above the replies when the thread's first message passed the workspace's retention. {count}: the retention in days. src/renderer/chat-view.js"
  },
  "chat.host.line": {
    "message": "Hosted by {operator} on {host}. Data stored in {location}.",
    "description": "Make a workspace, Join and Workspace settings: who hosts the workspace, in the quieter line under who can read it. {operator}: who runs the server; {host}: its host name; {location}: where data is stored. src/renderer/chat-dialogs.js"
  },
  "chat.host.lineNoLocation": {
    "message": "Hosted by {operator} on {host}.",
    "description": "Make a workspace, Join and Workspace settings: who hosts the workspace, when the storage location is unknown, in the quieter line under who can read it. {operator}: who runs the server; {host}: its host name. src/renderer/chat-dialogs.js"
  },
  "chat.host.retention": {
    "message": { "one": "Messages are kept for {count} day.", "other": "Messages are kept for {count} days." },
    "description": "Make a workspace, Join and Workspace settings: how long messages are kept, after who hosts the workspace in the quieter line. {count}: days. src/renderer/chat.js (hostNote)"
  },
  "chat.host.reads": {
    "message": "The host can read messages in this workspace.",
    "description": "Make a workspace, Join and Workspace settings: first sentence of the host note, in bold, saying the host can read the messages. src/renderer/chat.js (hostNote)"
  },
  "chat.host.agents": {
    "message": "Agents in a channel pass what they read there on to the system that runs them.",
    "description": "Make a workspace, Join and Workspace settings: line after \"The host can read messages\", shown when the server has agents in channels; also under the Agents heading of Add people. An agent is run by software its maker chose, outside the host's control. src/renderer/chat.js (hostNote)"
  },
  "chat.make.title": {
    "message": "Make a workspace",
    "description": "Make a workspace dialog: title. src/renderer/chat-dialogs.js"
  },
  "chat.make.name": {
    "message": "Workspace name",
    "description": "Make a workspace dialog: label of the workspace name field. src/renderer/chat-dialogs.js"
  },
  "chat.make.namePlaceholder": {
    "message": "For example, your team or company",
    "description": "Make a workspace dialog: placeholder of the workspace name field. src/renderer/chat-dialogs.js"
  },
  "chat.make.yourName": {
    "message": "Your name in this workspace",
    "description": "Make a workspace and Join dialogs: label of the field for the user's name in the workspace. src/renderer/chat-dialogs.js"
  },
  "chat.make.submit": {
    "message": "Make workspace",
    "description": "Make a workspace dialog: button that makes it. src/renderer/chat-dialogs.js"
  },
  "chat.join.title": {
    "message": "Join a workspace",
    "description": "Join a workspace dialog: title. src/renderer/chat-dialogs.js"
  },
  "chat.join.link": {
    "message": "Invitation link",
    "description": "Join a workspace dialog: label of the invitation link field. src/renderer/chat-dialogs.js"
  },
  "chat.join.check": {
    "message": "Continue",
    "description": "Join a workspace dialog: button that checks the invitation link. src/renderer/chat-dialogs.js"
  },
  "chat.join.checking": {
    "message": "Checking the invitation…",
    "description": "Join a workspace dialog: line while Rukoo checks the invitation. src/renderer/chat-dialogs.js"
  },
  "chat.join.invitedBy": {
    "message": "{name} invited you as a member.",
    "description": "Join a workspace dialog: invitation card for a member invitation. {name}: who made the invitation. src/renderer/chat-dialogs.js"
  },
  "chat.join.invitedByGuest": {
    "message": "{name} invited you as a guest.",
    "description": "Join a workspace dialog: invitation card for a guest invitation. {name}: who made the invitation. src/renderer/chat-dialogs.js"
  },
  "chat.join.channels": {
    "message": { "one": "You'll be in {count} channel.", "other": "You'll be in {count} channels." },
    "description": "Join a workspace dialog: invitation card line. {count}: the channels the invitation adds the user to. src/renderer/chat-dialogs.js"
  },
  "chat.join.expires": {
    "message": "This invitation works until {date}.",
    "description": "Join a workspace dialog: invitation card line. {date}: when the invitation expires. src/renderer/chat-dialogs.js"
  },
  "chat.join.history": {
    "message": "Joining a channel lets you read its earlier messages.",
    "description": "Join a workspace dialog: invitation card line about earlier messages. src/renderer/chat-dialogs.js"
  },
  "chat.join.submit": {
    "message": "Join {name}",
    "description": "Join a workspace dialog: button that joins. {name}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.join.otherHost": {
    "message": "This invitation is for {host}. Rukoo joins workspaces on {own}, the server of your Rukoo account.",
    "description": "Join a workspace dialog: message for an invitation to a workspace on another server, shown with Close only. {host}: the invitation's server; {own}: the server of the user's Rukoo account. src/renderer/chat-dialogs.js"
  },
  "chat.join.already": {
    "message": "You're already in {name}.",
    "description": "Join a workspace dialog: message when the user is already in the workspace, shown with an Open button. {name}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.join.open": {
    "message": "Open",
    "description": "Join a workspace dialog: button that opens the workspace the user is already in. src/renderer/chat-dialogs.js"
  },
  "chat.join.badLink": {
    "message": "This isn't a Rukoo invitation link. Copy the whole link, or ask for a new one.",
    "description": "Join a workspace dialog and the setup page's team chat step: error under the field when the text isn't a Rukoo invitation link, with what to do next. src/renderer/chat-dialogs.js; src/renderer/setup.js"
  },
  "chat.invite.title": {
    "message": "Invite people to {workspace}",
    "description": "Invite people dialog: title. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.invite.role": {
    "message": "Invite as",
    "description": "Invite people dialog: label of the role choice. src/renderer/chat-dialogs.js"
  },
  "chat.invite.memberHint": {
    "message": "Members see every channel the workspace can see, and can join them.",
    "description": "Invite people dialog: hint under the Member choice. src/renderer/chat-dialogs.js"
  },
  "chat.invite.guestHint": {
    "message": "Guests see only the channels you pick.",
    "description": "Invite people dialog: hint under the Guest choice. src/renderer/chat-dialogs.js"
  },
  "chat.invite.channels": {
    "message": "Add to channels",
    "description": "Invite people dialog: label of the list of channels to add the invited person to. src/renderer/chat-dialogs.js"
  },
  "chat.invite.channelsNone": {
    "message": "You don't manage any channels yet.",
    "description": "Invite people dialog: line instead of the channel list when the user manages no channel. src/renderer/chat-dialogs.js"
  },
  "chat.invite.guestNeedsChannel": {
    "message": "Pick at least one channel for a guest.",
    "description": "Invite people dialog: hint while a guest invitation has no channel picked. src/renderer/chat-dialogs.js"
  },
  "chat.invite.expires": {
    "message": "Link works for",
    "description": "Invite people dialog: label of the expiry choice. src/renderer/chat-dialogs.js"
  },
  "chat.invite.days": {
    "message": { "one": "{count} day", "other": "{count} days" },
    "description": "Invite people dialog: an expiry choice. {count}: days. src/renderer/chat-dialogs.js"
  },
  "chat.invite.make": {
    "message": "Make link",
    "description": "Invite people dialog: button that makes the invitation link. src/renderer/chat-dialogs.js"
  },
  "chat.invite.readyMember": {
    "message": "One person can join as a member until {date}.",
    "description": "Invite people dialog: line under the finished link of a member invitation without channels. {date}: when it expires. src/renderer/chat-dialogs.js"
  },
  "chat.invite.readyMemberIn": {
    "message": "One person can join as a member, with {channels}, until {date}.",
    "description": "Invite people dialog: line under the finished link of a member invitation. {channels}: the picked channels, such as '#general' or '#general and #design' (chat.invite.listAnd, chat.invite.listMore). {date}: when it expires. src/renderer/chat-dialogs.js"
  },
  "chat.invite.readyGuest": {
    "message": "One person can join as a guest, only in {channels}, until {date}.",
    "description": "Invite people dialog: line under the finished link of a guest invitation. {channels}: the picked channels, such as '#design' (chat.invite.listAnd, chat.invite.listMore). {date}: when it expires. src/renderer/chat-dialogs.js"
  },
  "chat.invite.listAnd": {
    "message": "{list} and {last}",
    "description": "Invite people dialog: two or three channel names in the line under the link. {list}: the first names, comma-separated, such as '#general, #design'. {last}: the last name. src/renderer/chat-model.js"
  },
  "chat.invite.listMore": {
    "message": "{list} and {count} more",
    "description": "Invite people dialog: more than three channel names in the line under the link. {list}: the first three, comma-separated. {count}: how many more channels. src/renderer/chat-model.js"
  },
  "chat.invite.once": {
    "message": "You'll see this link only once.",
    "description": "Invite people dialog: line under Copy link. The link can't be shown again after the dialog closes. src/renderer/chat-dialogs.js"
  },
  "chat.invite.closeTitle": {
    "message": "Close without copying the link?",
    "description": "Invite people dialog: title of the question when the person closes it before copying the new link. src/renderer/chat-dialogs.js"
  },
  "chat.invite.closeBody": {
    "message": "The invitation stays open until it expires. You can withdraw it under Open invitations.",
    "description": "Invite people dialog: text of the question when the person closes it before copying the new link. 'Open invitations' is chat.invite.open. src/renderer/chat-dialogs.js"
  },
  "chat.invite.goBack": {
    "message": "Go back",
    "description": "Invite people dialog: button of the close question that returns to the link. src/renderer/chat-dialogs.js"
  },
  "chat.invite.withdrawn": {
    "message": "Withdrawn. This link no longer works.",
    "description": "Invite people dialog: line under the new link after the person withdrew it under Open invitations. src/renderer/chat-dialogs.js"
  },
  "chat.invite.guestNoChannels": {
    "message": "Guests can only be added to channels you manage. Make a channel, or ask a channel's manager to make you one.",
    "description": "Invite people dialog: line instead of the channel list when Guest is picked and the person manages no channel. 'one' is a channel manager. src/renderer/chat-dialogs.js"
  },
  "chat.invite.newChannel": {
    "message": "New channel",
    "description": "Invite people dialog: button under chat.invite.guestNoChannels that opens Make a channel. src/renderer/chat-dialogs.js"
  },
  "chat.invite.copy": {
    "message": "Copy link",
    "description": "Invite people dialog: button that copies the link. src/renderer/chat-dialogs.js"
  },
  "chat.invite.copied": {
    "message": "Link copied",
    "description": "Invite people dialog: toast after copying the link. src/renderer/chat-dialogs.js"
  },
  "chat.invite.done": {
    "message": "Done",
    "description": "Invite people dialog: button that closes the dialog. src/renderer/chat-dialogs.js"
  },
  "chat.invite.open": {
    "message": "Open invitations",
    "description": "Invite people dialog and Workspace settings: heading over the open invitations. src/renderer/chat-dialogs.js"
  },
  "chat.invite.channelCount": {
    "message": { "one": "{count} channel", "other": "{count} channels" },
    "description": "Open invitations list: how many channels an invitation adds, when none of their names is known. {count}: channels. src/renderer/chat-model.js"
  },
  "chat.invite.namesMore": {
    "message": "{names} +{count}",
    "description": "Open invitations list: the channels an invitation adds, two names and how many more. {names}: such as '#general, #design'. {count}: the other channels. src/renderer/chat-model.js"
  },
  "chat.invite.until": {
    "message": "Until {date}",
    "description": "Open invitations list: when an invitation expires. {date}: the date. src/renderer/chat-dialogs.js"
  },
  "chat.invite.by": {
    "message": "By {name}",
    "description": "Open invitations list: who made an invitation. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.invite.withdraw": {
    "message": "Withdraw",
    "description": "Open invitations list: button that withdraws an invitation. src/renderer/chat-dialogs.js"
  },
  "chat.invite.none": {
    "message": "No open invitations",
    "description": "Open invitations list: line when there are none. src/renderer/chat-dialogs.js"
  },
  "chat.channel.makeTitle": {
    "message": "Make a channel",
    "description": "Make a channel dialog: title. src/renderer/chat-dialogs.js"
  },
  "chat.channel.name": {
    "message": "Name",
    "description": "Make a channel and Rename dialogs: label of the name field. src/renderer/chat-dialogs.js"
  },
  "chat.channel.who": {
    "message": "Who can see it",
    "description": "Make a channel dialog: label of the visibility choice. src/renderer/chat-dialogs.js"
  },
  "chat.channel.public": {
    "message": "Everyone in {workspace}",
    "description": "Make a channel dialog: choice for a channel the whole workspace can see. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.channel.publicHint": {
    "message": "Members can find it and join.",
    "description": "Make a channel dialog: hint under the workspace-wide choice. src/renderer/chat-dialogs.js"
  },
  "chat.channel.private": {
    "message": "Only people you add",
    "description": "Make a channel dialog: choice for a private channel. src/renderer/chat-dialogs.js"
  },
  "chat.channel.privateHint": {
    "message": "Everyone else can't see its name.",
    "description": "Make a channel dialog: hint under the private choice. src/renderer/chat-dialogs.js"
  },
  "chat.channel.fixed": {
    "message": "You can't change this later.",
    "description": "Make a channel dialog: note under the visibility choices. src/renderer/chat-dialogs.js"
  },
  "chat.channel.make": {
    "message": "Make channel",
    "description": "Make a channel dialog: button that makes the channel. src/renderer/chat-dialogs.js"
  },
  "chat.channel.renameTitle": {
    "message": "Rename #{name}",
    "description": "Rename a channel dialog: title. {name}: the current channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.archiveTitle": {
    "message": "Archive #{name}?",
    "description": "Archive a channel: confirmation title. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.archiveBody": {
    "message": "Nobody can post in it anymore. Its members can read its history until the workspace's retention removes it. You can't undo this.",
    "description": "Archive a channel: confirmation text. src/renderer/chat-dialogs.js"
  },
  "chat.channel.archive": {
    "message": "Archive",
    "description": "Archive a channel: confirmation button. src/renderer/chat-dialogs.js"
  },
  "chat.channel.leaveTitle": {
    "message": "Leave #{name}?",
    "description": "Leave a channel: confirmation title. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.leaveBodyPublic": {
    "message": "You can join again from Browse channels.",
    "description": "Leave a channel: confirmation text for a channel the whole workspace can see. src/renderer/chat-dialogs.js"
  },
  "chat.channel.leaveBodyPrivate": {
    "message": "Someone has to add you again before you can read it.",
    "description": "Leave a channel: confirmation text for a private channel. src/renderer/chat-dialogs.js"
  },
  "chat.channel.leaveBodyLast": {
    "message": "You're the last one here, so leaving archives #{name}.",
    "description": "Leave a channel: confirmation text when the user is its last member. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.leaveAgent": {
    "message": "Your agent {name} leaves with you.",
    "description": "Leave a private channel, leave any channel as its last person, or hand a private channel over and leave: second paragraph when one agent the user made is in it, since a private channel keeps someone's agents only while they are in it and the last person's leaving archives the channel and takes every agent out. {name}: the agent's name. Android chat_channel_leave_agent. src/renderer/chat-model.js (leavingAgentsText)"
  },
  "chat.channel.leaveAgents": {
    "message": "Your agents {names} leave with you.",
    "description": "The same as chat.channel.leaveAgent, for two or three agents. {names}: their names as the language lists them (\"Clark and Bee\"). Android chat_channel_leave_agents. src/renderer/chat-model.js (leavingAgentsText)"
  },
  "chat.channel.leaveAgentsMany": {
    "message": { "one": "Your {count} agent in this channel leaves with you.", "other": "Your {count} agents in this channel leave with you." },
    "description": "The same as chat.channel.leaveAgents, for more than three agents. {count}: how many. Android chat_channel_leave_agents_many. src/renderer/chat-model.js (leavingAgentsText)"
  },
  "chat.channel.leaveAgentsUnknown": {
    "message": "Any agents of yours in this channel leave with you.",
    "description": "The same as chat.channel.leaveAgent, when the channel's members couldn't be loaded, so the user's agents in it can't be named. It must be true whether or not any are in it. Android chat_channel_leave_agents_unknown. src/renderer/chat-model.js (leavingAgentsText)"
  },
  "chat.channel.leave": {
    "message": "Leave",
    "description": "Leave a channel: confirmation button. src/renderer/chat-dialogs.js"
  },
  "chat.channel.successorTitle": {
    "message": "Choose a new manager for #{name}",
    "description": "Leave a channel, as its only manager: title of the dialog that picks a new channel manager. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.successorBody": {
    "message": "You're its only manager. Pick someone to take over before you leave.",
    "description": "Leave a channel, as its only manager: text of the dialog that picks a new channel manager. src/renderer/chat-dialogs.js"
  },
  "chat.channel.successorSubmit": {
    "message": "Hand over and leave",
    "description": "Leave a channel, as its only manager: button that hands the channel over and leaves. src/renderer/chat-dialogs.js"
  },
  "chat.channel.browseTitle": {
    "message": "Channels in {workspace}",
    "description": "Browse channels dialog: title. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.channel.search": {
    "message": "Find a channel",
    "description": "Browse channels dialog: placeholder of the search field. src/renderer/chat-dialogs.js"
  },
  "chat.channel.join": {
    "message": "Join",
    "description": "Browse channels dialog: row button that joins a channel. src/renderer/chat-dialogs.js"
  },
  "chat.channel.joined": {
    "message": "Joined",
    "description": "Browse channels dialog: status after a green check on a channel the user is in, where other channels have a Join button. src/renderer/chat-dialogs.js"
  },
  "chat.channel.archivedSection": {
    "message": { "one": "Archived ({count})", "other": "Archived ({count})" },
    "description": "Browse channels dialog: collapsible section of archived channels. {count}: how many. src/renderer/chat-dialogs.js"
  },
  "chat.channel.noneFound": {
    "message": "No channels match.",
    "description": "Browse channels dialog: line when the search matches no channel. src/renderer/chat-dialogs.js"
  },
  "chat.channel.membersTitle": {
    "message": "Members of #{name}",
    "description": "Channel members dialog: title. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.makeManager": {
    "message": "Make manager",
    "description": "Channel members dialog: row menu item that makes someone a channel manager. src/renderer/chat-dialogs.js"
  },
  "chat.channel.makeMember": {
    "message": "Make member",
    "description": "Channel members dialog: row menu item that turns a channel manager back into a member. src/renderer/chat-dialogs.js"
  },
  "chat.channel.nowManager": {
    "message": "{name} is now a manager",
    "description": "Channel members dialog: toast after making someone a channel manager, with Undo. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.channel.nowMember": {
    "message": "{name} is now a member",
    "description": "Channel members dialog: toast after turning a channel manager back into a plain channel member, with Undo. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.channel.removeMember": {
    "message": "Remove from #{name}",
    "description": "Channel members dialog: row menu item that takes someone out of the channel. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.removeTitle": {
    "message": "Remove {member} from #{name}?",
    "description": "Channel members dialog: confirmation title before taking someone out. {member}: that person; {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.removeBody": {
    "message": "{member} won't be in #{name} anymore. What they wrote stays.",
    "description": "Channel members dialog: confirmation text before taking someone out of this one channel; they stay in the workspace. {member}: that person; {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.addTitle": {
    "message": "Add people to #{name}",
    "description": "Channel members dialog: button and title of the picker that adds people to the channel. {name}: the channel name, after #. src/renderer/chat-dialogs.js"
  },
  "chat.channel.addGuestNeedsAdmin": {
    "message": "Only an owner or admin can add a guest.",
    "description": "Channel members dialog: note on a guest the user can't add, and the error when the server asks for an owner or admin. src/renderer/chat-dialogs.js, src/renderer/chat.js (chatErrorText)"
  },
  "chat.channel.addAgents": {
    "message": "Add agents",
    "description": "Room menu and channel members dialog: item and button that open the picker for someone who doesn't manage the channel but made agents they may add to it. They can't add people, so the label says agents. Android chat_channel_add_agents. src/renderer/chat.js (roomItems), src/renderer/chat-dialogs.js (channelMembers)"
  },
  "chat.channel.addAgentsTitle": {
    "message": "Add agents to #{name}",
    "description": "Channel members dialog: title of the picker for someone who may add only their own agents to the channel. {name}: the channel name, after #. Android chat_channel_add_agents_title. src/renderer/chat-dialogs.js (channelMembers)"
  },
  "chat.channel.addEveryone": {
    "message": "Everyone in {workspace} is already in #{name}",
    "description": "Add people picker of a channel: line when every other workspace member is in the channel already; owners and admins get an Invite people button beside it. {workspace}: the workspace name. {name}: the channel name, after #. Android chat_channel_add_everyone. src/renderer/chat-dialogs.js"
  },
  "chat.channel.peopleGroup": {
    "message": "People",
    "description": "Add people picker of a channel: group heading over the people, shown when agents can be added too (their group is headed Agents). src/renderer/chat-dialogs.js"
  },
  "chat.channel.addFailed": {
    "message": "Couldn't add {names}.",
    "description": "Channel members dialog: error after some people couldn't be added. {names}: those people. src/renderer/chat-dialogs.js"
  },
  "chat.channel.previewBody": {
    "message": "Join #{name} to read its messages and post in it.",
    "description": "Conversation pane: text in place of the log in a channel opened from Browse channels that the user hasn't joined. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.channel.previewTitle": {
    "message": "#{name}",
    "description": "Conversation pane: title in place of the log in a channel opened from Browse channels that the user hasn't joined; the channel name only, as its messages are hidden until joining. {name}: the channel name, after #. src/renderer/chat-view.js"
  },
  "chat.members.title": {
    "message": "Members of {workspace}",
    "description": "Workspace members dialog: title. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.members.search": {
    "message": "Find a member",
    "description": "Workspace members dialog: placeholder of the search field. src/renderer/chat-dialogs.js"
  },
  "chat.members.you": {
    "message": "{name} (you)",
    "description": "Workspace members dialog: the user's own row. {name}: the user's name in the workspace. src/renderer/chat-dialogs.js"
  },
  "chat.members.message": {
    "message": "Message",
    "description": "Workspace members dialog: row menu item that starts a direct message; full members only. src/renderer/chat-dialogs.js"
  },
  "chat.members.changeRole": {
    "message": "Change role",
    "description": "Workspace members dialog: row menu heading over the role choices. src/renderer/chat-dialogs.js"
  },
  "chat.members.ownerTitle": {
    "message": "Make {name} an owner?",
    "description": "Workspace members dialog: confirmation title before making someone an owner. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.ownerBody": {
    "message": "Owners can change everything in {workspace}, including removing you.",
    "description": "Workspace members dialog: confirmation text before making someone an owner, who can then also remove the user. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.members.ownerConfirm": {
    "message": "Make owner",
    "description": "Workspace members dialog: confirmation button that makes someone an owner. src/renderer/chat-dialogs.js"
  },
  "chat.members.guestTitle": {
    "message": "Make {name} a guest?",
    "description": "Workspace members dialog: confirmation title before making someone a guest. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.guestBody": {
    "message": "{name} will only see the channels someone adds them to. The direct messages {name} is in close for everyone in them.",
    "description": "Workspace members dialog: confirmation text before making someone a guest; their direct messages close for good, for every participant. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.guestConfirm": {
    "message": "Make guest",
    "description": "Workspace members dialog: confirmation button that makes someone a guest. src/renderer/chat-dialogs.js"
  },
  "chat.members.nowAdmin": {
    "message": "{name} is now an admin",
    "description": "Workspace members dialog: toast after making someone an admin, with Undo. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.nowMember": {
    "message": "{name} is now a member",
    "description": "Workspace members dialog: toast after making someone a member of the workspace, with Undo. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.remove": {
    "message": "Remove from workspace",
    "description": "Workspace members dialog: row menu item that asks to take someone out of the workspace. src/renderer/chat-dialogs.js"
  },
  "chat.members.removeTitle": {
    "message": "Remove {name} from {workspace}?",
    "description": "Workspace members dialog: confirmation title before taking someone out. {name}: that person; {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.members.removeBody": {
    "message": "{name} loses access to every channel and direct message here. What they wrote stays.",
    "description": "Workspace members dialog: confirmation text before taking someone out. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.members.removeConfirm": {
    "message": "Remove",
    "description": "Workspace members and channel members dialogs: confirmation button before taking someone out. src/renderer/chat-dialogs.js"
  },
  "chat.members.more": {
    "message": "More actions for {name}",
    "description": "Workspace members and channel members dialogs: accessible name of the button that opens the menu of one person. {name}: their name. src/renderer/chat-dialogs.js"
  },
  "chat.members.blocked": {
    "message": "Blocked",
    "description": "Workspace members dialog: tag after the name of someone the user blocked. src/renderer/chat-dialogs.js"
  },
  "chat.agents.title": {
    "message": "Agents in {workspace}",
    "description": "Agents dialog: title. {workspace}: the workspace name. src/renderer/chat-dialogs.js (agentsDialog)"
  },
  "chat.agents.intro": {
    "message": "An agent answers when someone mentions it in a channel it was added to. It runs outside Rukoo, on a computer or server you choose, and connects with a key.",
    "description": "Agents dialog: line above the list that explains what an agent is. src/renderer/chat-dialogs.js (agentsDialog)"
  },
  "chat.agents.add": {
    "message": "Add an agent",
    "description": "Agents dialog: button above the list that opens the Add an agent form. src/renderer/chat-dialogs.js (agentsDialog)"
  },
  "chat.agents.none": {
    "message": "No agents yet.",
    "description": "Agents dialog: line in place of the list when the workspace has no agents. src/renderer/chat-dialogs.js (agentsDialog)"
  },
  "chat.agents.madeBy": {
    "message": "Made by {name}",
    "description": "Part of the line under an agent in the Agents dialog, Workspace members and a channel's members: who made it (its sponsor). Left out when the app doesn't know that member. {name}: that member. Android chat_agents_made_by. src/renderer/chat-model.js (agentNote)"
  },
  "chat.agents.answersEveryone": {
    "message": "Answers everyone",
    "description": "Who an agent answers, in the Agents dialog, Add people and the mention list: everyone who can post in its channels. src/renderer/chat-model.js (agentAnswersText)"
  },
  "chat.agents.answersOnly": {
    "message": "Answers only {names}",
    "description": "Who an agent answers, in the Agents dialog, Add people and the mention list (where it shows only to someone it won't answer). {names}: one to three names joined by the list format, the person who made it first (\"Olga\", \"Olga, Bart and Sanne\"). src/renderer/chat-model.js (agentAnswersText)"
  },
  "chat.agents.answersMore": {
    "message": { "one": "Answers only {names} and {count} other", "other": "Answers only {names} and {count} others" },
    "description": "Who an agent answers, when it answers more than three people. {names}: the first two names with a comma between (\"Olga, Bart\"); {count}: how many more. src/renderer/chat-model.js (agentAnswersText)"
  },
  "chat.agents.answersSponsorGone": {
    "message": "Answers only the person who made it",
    "description": "Who an agent answers, when the app doesn't know who made it, such as for a guest whose channels don't include that person. Android chat_agents_answers_sponsor_gone. src/renderer/chat-model.js (agentAnswersText)"
  },
  "chat.agents.answersAgents": {
    "message": "Answers other agents",
    "description": "Part of the line under an agent in the Agents dialog, Workspace members and a channel's members, when it answers mentions by other agents. src/renderer/chat-model.js (agentNote)"
  },
  "chat.agents.lastActive": {
    "message": "Last active {date}",
    "description": "Part of an agent's line in the Agents dialog, a channel's Members, Workspace members and the mention list: when its runner last reached the server. {date}: how long ago, from the browser's relative time format (\"5 minutes ago\", \"yesterday\"), or after a week a day and month (\"12 Nov\"). src/renderer/chat-agents.js (agentSeenText)"
  },
  "chat.agents.neverActive": {
    "message": "Not connected yet",
    "description": "Part of an agent's line in the Agents dialog, a channel's Members, Workspace members and the mention list, when its runner never reached the server: a mention gets no answer yet. src/renderer/chat-agents.js (agentSeenText)"
  },
  "chat.agents.edit": {
    "message": "Edit agent",
    "description": "Agents dialog and Workspace members: menu item that opens the agent's form. src/renderer/chat-dialogs.js"
  },
  "chat.agents.newKey": {
    "message": "New key",
    "description": "Agents dialog and Workspace members: menu item that replaces the agent's key. Only the person who made the agent sees it. src/renderer/chat-dialogs.js (agentMenu)"
  },
  "chat.agents.remove": {
    "message": "Remove agent",
    "description": "Agents dialog and Workspace members: menu item that removes the agent from the workspace. src/renderer/chat-dialogs.js"
  },
  "chat.agents.newKeyTitle": {
    "message": "Make a new key for {name}?",
    "description": "Confirmation before New key: title. {name}: the agent. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.newKeyBody": {
    "message": "The current key stops working at once, and a runner that uses it disconnects. You'll see the new key only once.",
    "description": "Confirmation before New key: body. {name}: the agent (not used in English). A runner is the program that connects an agent to the workspace. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.newKeyConfirm": {
    "message": "Make new key",
    "description": "Confirmation before New key: the button. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.removeTitle": {
    "message": "Remove {name}?",
    "description": "Confirmation before removing an agent: title. {name}: the agent. src/renderer/chat-dialogs.js (removeAgent)"
  },
  "chat.agents.removeBody": {
    "message": "{name} leaves every channel and its key stops working. Its messages stay.",
    "description": "Confirmation before removing an agent: body. {name}: the agent. src/renderer/chat-dialogs.js (removeAgent)"
  },
  "chat.agents.removeConfirm": {
    "message": "Remove",
    "description": "Confirmation before removing an agent: the button. src/renderer/chat-dialogs.js (removeAgent)"
  },
  "chat.agents.removed": {
    "message": "{name} was removed.",
    "description": "Toast after an agent was removed. {name}: the agent. src/renderer/chat-dialogs.js (removeAgent)"
  },
  "chat.agents.copyLabel": {
    "message": "Copy an agent",
    "description": "Add an agent on the computer: label of the list of agents this computer runs in other workspaces, which the form can start from. Shown only when there is one. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyNone": {
    "message": "Don't copy",
    "description": "Add an agent, Copy an agent: the first choice, which starts from an empty form. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyOption": {
    "message": "{name}, in {workspace}",
    "description": "Add an agent, Copy an agent: one agent this computer runs in another workspace. {name}: the agent. {workspace}: that workspace's name. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyHelp": {
    "message": "Takes the name, whom it answers, whether it answers other agents and what answers for it from an agent this computer runs in another workspace. The new agent gets a key of its own.",
    "description": "Add an agent: the line under Copy an agent. 'What answers for it' is the agent of Settings > Agents that the key step then picks. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyChosen": {
    "message": "{name} answers chosen people in {workspace}. They are members of that workspace, so the new agent starts on Only me here.",
    "description": "Add an agent, under Copy an agent: the copied agent answers Chosen people, which don't carry over to another workspace. Only me is chat.agents.answersMeOption. {name}: the agent. {workspace}: its workspace. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyLoading": {
    "message": "Reading the settings of {name} in {workspace}…",
    "description": "Add an agent, under Copy an agent: while the picked agent's settings load from its workspace. Add agent (chat.agents.make) stays off until they are in. {name}: the agent. {workspace}: its workspace. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.copyUnread": {
    "message": "Rukoo couldn't read the settings of {name} in {workspace}, so the new agent starts on Only me. What answers for it carries over.",
    "description": "Add an agent, under Copy an agent: the copied agent's settings couldn't be loaded from its workspace (offline, or it was removed). {name}: the agent. {workspace}: its workspace. src/renderer/chat-dialogs.js (agentForm, copyFrom)"
  },
  "chat.agents.addTitle": {
    "message": "Add an agent",
    "description": "Add an agent form: title. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.editTitle": {
    "message": "Edit {name}",
    "description": "Edit agent form: title. {name}: the agent. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.make": {
    "message": "Add agent",
    "description": "Add an agent form: the button that makes the agent and shows its key. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.name": {
    "message": "Name",
    "description": "Add an agent and Edit agent: label of the name field; people mention the agent by this name. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.namePlaceholder": {
    "message": "Assistant",
    "description": "Add an agent: placeholder of the name field, an example name for an agent. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answers": {
    "message": "Who it answers",
    "description": "Add an agent and Edit agent: heading over the three choices of whose mentions the agent answers. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersEveryoneOption": {
    "message": "Everyone",
    "description": "Add an agent and Edit agent: the choice that the agent answers everyone. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersEveryoneHelp": {
    "message": "Anyone who can post in a channel it's in.",
    "description": "Add an agent and Edit agent: help under Everyone. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersMeOption": {
    "message": "Only me",
    "description": "Add an agent and Edit agent: the choice that the agent answers only the person who made it, when that is the user. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersSponsorOption": {
    "message": "Only {name}",
    "description": "Edit agent, for an owner or admin editing someone else's agent: the choice that it answers only the person who made it. {name}: that person. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersOnlyHelp": {
    "message": "It doesn't answer anyone else, but it still reads every message in its channels.",
    "description": "Add an agent and Edit agent: help under Only me and Only {name}. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersChosenOption": {
    "message": "Chosen people",
    "description": "Add an agent and Edit agent: the choice that the agent answers its maker and the people picked below it; also the accessible name of that list. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersChosenHelp": {
    "message": "You and the people you pick.",
    "description": "Add an agent and Edit agent: help under Chosen people, when the user made the agent. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersChosenSponsorHelp": {
    "message": "{name} and the people you pick.",
    "description": "Edit agent, for someone else's agent: help under Chosen people. {name}: who made the agent. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.chosenCount": {
    "message": { "one": "{count} person picked", "other": "{count} people picked" },
    "description": "Add an agent and Edit agent: line under the people list of Chosen people. {count}: how many are picked (at most 50). src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.chosenNone": {
    "message": "Pick at least one person.",
    "description": "Add an agent and Edit agent: line under the people list of Chosen people while nobody is picked, shown as a warning; the Make agent or Save button stays off until someone is picked. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.allIn": {
    "message": "All your agents are in #{name} already",
    "description": "Add agents picker: line when every agent the user made is in the channel already. {name}: the channel name, after #. Android chat_agents_all_in. src/renderer/chat-dialogs.js (channelMembers)"
  },
  "chat.agents.nobodyToPick": {
    "message": "Nobody else is in this workspace yet.",
    "description": "Add an agent and Edit agent: line in place of the people list of Chosen people when there is nobody to pick. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersAgentsOption": {
    "message": "Answers other agents",
    "description": "Add an agent and Edit agent: checkbox that lets the agent answer mentions by other agents. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersAgentsHelp": {
    "message": { "one": "When another agent mentions it. A chain of agents answering each other stops after {count} reply.", "other": "When another agent mentions it. A chain of agents answering each other stops after {count} replies." },
    "description": "Add an agent and Edit agent: help under Answers other agents. {count}: the server's depth limit, 3 by default. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.answersAgentsHelpPlain": {
    "message": "When another agent mentions it. A chain of agents answering each other stops after a few replies.",
    "description": "Add an agent and Edit agent: help under Answers other agents, when the server doesn't say its depth limit. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.runsNote": {
    "message": "Next you choose who answers for it and copy a config for the runner, the program that connects the two.",
    "description": "Add an agent, in the browser app, where the key step has Copy config: note above the buttons about the next step. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.runsNoteSave": {
    "message": "Next you choose who answers for it and save a config for the runner, the program that connects the two.",
    "description": "Add an agent, on the computer where Rukoo can't run agents itself and the key step has Save config: note above the buttons about the next step. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.keyTitle": {
    "message": "Connect {name}",
    "description": "Key step after Add an agent and New key: title. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.keyOnce": {
    "message": "It holds {name}'s key, which you'll see only once. Keep it private, like a password.",
    "description": "Key step: line under the runner config. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.useMine": {
    "message": "Answers with",
    "description": "Key step, step 1: label of the list of agents the runner can hand mentions to. On desktop the user's agents from Settings → Agents (Hermes, OpenClaw, Claude Code, Codex, a custom agent), ready ones first; in the browser Claude Code and Codex. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.config": {
    "message": "Runner config",
    "description": "Key step, step 2: label of the read-only JSON config for the reference runner (integrations/agent-runner), with Copy config beside it. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.keyEnv": {
    "message": "Set {name} to that agent's key or token before you start the runner.",
    "description": "Key step: line under Answers with when the agent picked needs a secret, which the config names as an environment variable. {name}: the variable, such as HERMES_API_KEY. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.copyConfig": {
    "message": "Copy config",
    "description": "Key step: the filled button that copies the runner config, until something was copied. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.saveConfig": {
    "message": "Save config",
    "description": "Key step on the computer, where only Rukoo's main process has the agent's key: the button that, after a native question, saves the runner config with the key to a file. It takes the place of Copy config there. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.configCopied": {
    "message": "Config copied",
    "description": "Toast after Copy config. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.configRun": {
    "message": "On the computer that should answer, with Node.js 22 or newer: get the runner, save the config next to runner.js as agent.json, and run:",
    "description": "Key step, step 3: line before the command that starts the runner. Keep Node.js 22, runner.js and agent.json. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.closeTitle": {
    "message": "Close without copying the config?",
    "description": "Question when the key step closes before the config was copied, in the browser app, where the button is Copy config: title. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.closeBody": {
    "message": "You won't see this key again. Without it the agent can't connect, and you'd need a new key.",
    "description": "Question when the key step closes before the config was copied, in the browser app: body. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.closeSaveTitle": {
    "message": "Close without saving the config?",
    "description": "Question when the key step closes before the config was saved, on the computer where Rukoo can't run the agent itself and the button is Save config: title. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.closeSaveBody": {
    "message": "Rukoo lets go of this key when you close. Without it the agent can't connect, and you'd need a new key.",
    "description": "Question when the key step closes before the agent runs on this computer or its config was saved, on the computer: body, under chat.agents.closeSaveTitle or chat.agents.closeRunTitle. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.useOwn": {
    "message": "A program of my own",
    "description": "Key step: the last choice of Answers with, which leaves a placeholder command in the config for the user's own program. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.ownHelp": {
    "message": "Put your program in place of {command} in the config. It gets the question on stdin and answers on stdout.",
    "description": "Key step: line under Answers with while A program of my own is picked. {command}: the placeholder in the config, my-agent. Keep stdin and stdout. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.runTitle": {
    "message": "Start the runner",
    "description": "Key step, step 3: heading over how to start the runner. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.getRunner": {
    "message": "Get the runner on GitHub",
    "description": "Key step, step 3: link that opens the runner's README on GitHub, which says how to download it. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.joinChannel": {
    "message": "Add {name} to #{channel}",
    "description": "Key step after Add an agent: checkbox, on by default, that adds the new agent to the channel on screen when the person chooses Done (chat.invite.done) with it checked. Closing the step another way adds it nowhere. {name}: the agent; {channel}: the channel name, after #. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.noneUsable": {
    "message": "None of your agents in Settings → Agents can answer: each is off, not set up or not installed.",
    "description": "Key step, desktop: first sentence of the line under Answers with when no agent of Settings → Agents can answer, so A program of my own is the only choice. Followed by chat.agents.ownHelp. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.joinRetry": {
    "message": "Choose Done to try again, or clear the box and add {name} later with Add agents in the channel's menu.",
    "description": "Key step: after the error when the server refused to add the new agent to the channel, under the Add to #channel box. {name}: the agent. Done and Add agents are chat.invite.done and chat.channel.addAgents. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.keyLost": {
    "message": "The key for {name} wasn't saved. New key in the Agents dialog makes another.",
    "description": "Toast when the key step closed on its own before the config was copied, because the person signed out (also in another window or tab), left the workspace, was removed from it or it was deleted. The key can't be shown again. {name}: the agent. New key is chat.agents.newKey. src/renderer/chat-dialogs.js (keyLost)"
  },
  "chat.agents.notConnectedSent": {
    "message": "{name} isn't connected yet, so it won't answer until its runner starts.",
    "description": "Toast after sending a message that mentions an agent whose runner never reached the server. {name}: the agent. src/renderer/chat-view.js (noteSilentAgents)"
  },
  "chat.agents.introHere": {
    "message": "An agent answers when someone mentions it in a channel it was added to. Rukoo can run it on this computer, or you run it on a computer or server you choose, where it connects with a key.",
    "description": "Agents dialog: line above the list on the computer, where Rukoo can run an agent itself (src/main/agent-runs.js). src/renderer/chat-dialogs.js (agentsDialog)"
  },
  "chat.agents.runsNoteHere": {
    "message": "Next you choose who answers for it, and Rukoo runs it on this computer.",
    "description": "Add an agent, on the computer where Rukoo can run agents: note above the buttons about the next step. src/renderer/chat-dialogs.js (agentForm)"
  },
  "chat.agents.runHere": {
    "message": "Run on this computer",
    "description": "Key step: the filled button that starts the agent on this computer, with the agent picked under Answers with; also the menu item of an agent that isn't set up here, which makes a new key first. src/renderer/chat-dialogs.js (showAgentKey, runItems)"
  },
  "chat.agents.runHereHelp": {
    "message": "Rukoo runs {name} while it's open, also from the tray, and keeps its key encrypted on this computer. While this computer sleeps or Rukoo is closed, {name} doesn't answer.",
    "description": "Key step: line under Run on this computer. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.runOwnHelp": {
    "message": "Rukoo can run only the agents of Settings > Agents. For a program of your own, start the runner yourself with the config below.",
    "description": "Key step: line under Answers with while A program of my own is picked, where Run on this computer is off. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.elsewhere": {
    "message": "Run it on another computer instead",
    "description": "Key step: the closed section with the runner's config, to run the agent somewhere else than this computer. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.noKeyring": {
    "message": "To run agents on this computer, Rukoo needs a keyring to keep their keys, such as GNOME Keyring or KWallet.",
    "description": "Key step on a computer that can't keep a key encrypted (Linux without a keyring): line under the steps, where Run on this computer isn't offered; also the error of a refused start. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.keyGone": {
    "message": "Rukoo no longer holds this key. Make a new key for {name} to connect it.",
    "description": "Key step: line under the config when Rukoo no longer holds the key: the step stayed open longer than 10 minutes, or the window reloaded. Also the error of a start without a key. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.closeRunTitle": {
    "message": "Close without connecting {name}?",
    "description": "Question when the key step closes before the agent runs on this computer or its config was saved: title. {name}: the agent. The body is chat.agents.closeSaveBody. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.newKeyBodyHere": {
    "message": "The current key stops working at once, so a runner elsewhere that uses it disconnects. {name} keeps running on this computer with the new key.",
    "description": "Confirmation before New key for an agent set up on this computer: body. {name}: the agent. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.runHereTitle": {
    "message": "Run {name} on this computer?",
    "description": "Confirmation before Run on this computer for an agent that isn't set up here, which needs a new key: title. {name}: the agent. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.runHereBody": {
    "message": "Rukoo makes a new key for {name} and keeps it on this computer. The current key stops working at once, so a runner elsewhere that uses it disconnects.",
    "description": "Confirmation before Run on this computer for an agent that isn't set up here: body. {name}: the agent. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.runHereConfirm": {
    "message": "Make a new key",
    "description": "Confirmation before Run on this computer for an agent that isn't set up here: the button, which makes the key and opens the key step. src/renderer/chat-dialogs.js (newAgentKey)"
  },
  "chat.agents.startHere": {
    "message": "Start on this computer",
    "description": "Agents dialog and Workspace members: menu item of an agent set up on this computer and stopped there. src/renderer/chat-dialogs.js (runItems)"
  },
  "chat.agents.stopHere": {
    "message": "Stop on this computer",
    "description": "Agents dialog and Workspace members: menu item of an agent that runs on this computer. Its key stays, so Start runs it again. src/renderer/chat-dialogs.js (runItems)"
  },
  "chat.agents.forgetHere": {
    "message": "Remove from this computer",
    "description": "Agents dialog and Workspace members: menu item that stops an agent on this computer and deletes its key there; the agent stays in the workspace. src/renderer/chat-dialogs.js (runItems)"
  },
  "chat.agents.forgetHereTitle": {
    "message": "Remove {name} from this computer?",
    "description": "Confirmation before Remove from this computer: title. {name}: the agent. src/renderer/chat-dialogs.js (forgetHere)"
  },
  "chat.agents.forgetHereBody": {
    "message": "Rukoo stops {name} here and deletes its key from this computer. {name} stays in the workspace. To run it here again, make a new key.",
    "description": "Confirmation before Remove from this computer: body. {name}: the agent. src/renderer/chat-dialogs.js (forgetHere)"
  },
  "chat.agents.forgetHereConfirm": {
    "message": "Remove",
    "description": "Confirmation before Remove from this computer: the button. src/renderer/chat-dialogs.js (forgetHere)"
  },
  "chat.agents.elsewhereTitle": {
    "message": "Is {name} running somewhere else?",
    "description": "Question before Start on this computer when the agent's key was used elsewhere after it stopped here: title. {name}: the agent. src/renderer/chat-dialogs.js (startHere)"
  },
  "chat.agents.elsewhereBody": {
    "message": "Its key was used {date}, after {name} stopped on this computer. If it runs in two places, both answer its mentions. Stop the other one first, or make a new key so only this computer has it.",
    "description": "Question before Start on this computer when the agent's key was used elsewhere: body. {name}: the agent; {date}: how long ago, from the relative time format (\"2 minutes ago\"). src/renderer/chat-dialogs.js (startHere)"
  },
  "chat.agents.startAnyway": {
    "message": "Start anyway",
    "description": "Question before Start on this computer when the key ran elsewhere: the button that starts it here too. src/renderer/chat-dialogs.js (startHere)"
  },
  "chat.agents.runFailed": {
    "message": "Couldn't start {name} on this computer.",
    "description": "Error when Run on this computer or Start fails for a reason without its own line. {name}: the agent. src/renderer/chat-dialogs.js (runErrorText)"
  },
  "chat.agents.saveFailed": {
    "message": "Rukoo couldn't save that on this computer.",
    "description": "Key step or Agents dialog on the computer: the setups file or the exported config couldn't be written. src/renderer/chat-dialogs.js (runErrorText)"
  },
  "chat.agents.newKeyUnsaved": {
    "message": "Rukoo couldn't keep the new key for {name} on this computer, so {name} doesn't run here now. Run on this computer tries again, and Save config saves the key to a file.",
    "description": "Key step after New key for an agent set up on this computer: the new key could not be encrypted or written, so the setup here has none that works; main holds the new key for this window. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.stoppedHereSent": {
    "message": "{name} is stopped on this computer, so it won't answer unless it runs somewhere else.",
    "description": "Toast after sending a message that mentions an agent set up on this computer and stopped there. {name}: the agent. src/renderer/chat-view.js (noteSilentAgents)"
  },
  "chat.agents.refusedHereSent": {
    "message": "{name}'s key no longer works on this computer, so it won't answer until you make a new key.",
    "description": "Toast after sending a message that mentions an agent set up on this computer whose key stopped working. {name}: the agent. src/renderer/chat-view.js (noteSilentAgents)"
  },
  "chat.agents.run.starting": {
    "message": "Starting on this computer…",
    "description": "What an agent does on this computer, in the Agents dialog and the key step: its runner is starting. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.running": {
    "message": "Running on this computer",
    "description": "What an agent does on this computer: its runner is connected and answers mentions. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.noChannel": {
    "message": "Running on this computer, in no channel yet",
    "description": "What an agent does on this computer: connected, but in no channel, so no mention reaches it. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.offline": {
    "message": "Running on this computer, but it can't reach the server",
    "description": "What an agent does on this computer: its runner can't reach the account server now and tries again. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failed": {
    "message": "Running on this computer. The last mention got no answer from {use}.",
    "description": "What an agent does on this computer: the agent it answers with failed on the last mention, for a reason without a line of its own. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.missing": {
    "message": "Can't answer: {use} isn't installed on this computer",
    "description": "What an agent does on this computer: the program it answers with (Claude Code, Codex) is not installed. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.unreachable": {
    "message": "Can't answer: nothing answers at {use}'s address. Check it in Settings > Agents.",
    "description": "What an agent does on this computer: the server of the agent it answers with (Hermes, OpenClaw, a custom agent) does not answer. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.backendKey": {
    "message": "Can't answer: {use} refused its key or token. Check it in Settings > Agents.",
    "description": "What an agent does on this computer: the server of the agent it answers with refused the key from Settings, Agents. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.problem": {
    "message": "Can't answer: {use} isn't ready. Check it in Settings > Agents.",
    "description": "What an agent does on this computer: the agent it answers with has a problem without a line of its own. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.waiting": {
    "message": "Stopped unexpectedly. Starting again {time}",
    "description": "What an agent does on this computer: its runner ended by itself and starts again after a pause. {time}: when, from the relative time format (\"in 30 seconds\"). src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.stopped": {
    "message": "Stopped on this computer",
    "description": "What an agent does on this computer: stopped with Stop on this computer. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.refused": {
    "message": "Stopped: its key was replaced or the agent was removed. Make a new key to run it here.",
    "description": "What an agent does on this computer: the server refused its key. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.unknownUse": {
    "message": "Can't start: the agent it answers with isn't in Settings > Agents any more.",
    "description": "What an agent does on this computer: the agent of Settings, Agents it answers with was removed or lost its address. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.keyUnreadable": {
    "message": "Can't start: its key can't be read on this computer. Make a new key to run it here.",
    "description": "What an agent does on this computer: the stored key can't be decrypted, as after a profile was copied from another computer or user. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.cantStart": {
    "message": "Couldn't start on this computer",
    "description": "What an agent does on this computer: its runner couldn't start. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.unresolved": {
    "message": "Can't start: Rukoo needs the full path of {use}'s program, an .exe on Windows, and of its settings folder. Set them in Settings > Agents.",
    "description": "What an agent does on this computer, or why Run on this computer was refused: the program of Claude Code or Codex, or its settings folder, isn't given in full (a relative path, or a program found on PATH through a relative folder), or on Windows the program isn't an .exe. {use}: Claude Code or Codex. src/renderer/chat-agents.js (runStateText), src/renderer/chat-dialogs.js (runErrorText)"
  },
  "chat.agents.run.plainHttp": {
    "message": "Can't start: Rukoo sends {use}'s key over plain http only to this computer or your own network. Use an https address in Settings > Agents.",
    "description": "What an agent does on this computer, or why Run on this computer was refused: the agent of Settings > Agents it answers with has a key and an http address outside loopback, private and tailnet addresses. {use}: that agent. src/renderer/chat-agents.js (runStateText), src/renderer/chat-dialogs.js (runErrorText)"
  },
  "chat.agents.run.startingOffline": {
    "message": "Starting on this computer, but it can't reach the server yet",
    "description": "What an agent does on this computer: its runner is starting and can't reach the account server; it keeps trying. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.stale": {
    "message": "Running on this computer. Checking again after sleep…",
    "description": "What an agent does on this computer: the computer woke from sleep and the runner hasn't checked the workspace since. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failedHttp": {
    "message": "Running on this computer. The last mention got no answer: {use} answered with an error (HTTP {status}).",
    "description": "What an agent does on this computer: the server of the agent it answers with answered the last mention with an HTTP error. {use}: that agent; {status}: the HTTP status. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failedTimeout": {
    "message": "Running on this computer. The last mention got no answer: {use} took too long.",
    "description": "What an agent does on this computer: the agent it answers with didn't answer the last mention in time. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failedExit": {
    "message": "Running on this computer. The last mention got no answer: {use} stopped with an error.",
    "description": "What an agent does on this computer: the program it answers with (Claude Code, Codex) ended with an error on the last mention. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failedEmpty": {
    "message": "Running on this computer. The last mention got no answer: {use} answered nothing.",
    "description": "What an agent does on this computer: the agent it answers with gave an empty answer to the last mention. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.failedOffline": {
    "message": "Running on this computer. The last mention got no answer: {use} couldn't be reached.",
    "description": "What an agent does on this computer: the server of the agent it answers with couldn't be reached for the last mention. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.changed": {
    "message": "Stopped: {use} changed in Settings > Agents. Run it again on this computer to approve it as it is now.",
    "description": "What an agent does on this computer: the program or address of the agent it answers with changed in Settings > Agents since it was approved, so it stopped. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.run.gone": {
    "message": "Stopped: {use} is off or no longer in Settings > Agents.",
    "description": "What an agent does on this computer: the agent it answers with was turned off or removed in Settings > Agents, so it stopped. {use}: that agent. src/renderer/chat-agents.js (runStateText)"
  },
  "chat.agents.runAgainHere": {
    "message": "Run again on this computer",
    "description": "Agents dialog: menu item of an agent set up on this computer whose agent in Settings > Agents changed; it asks for approval again. src/renderer/chat-dialogs.js (runItems)"
  },
  "chat.agents.keyHidden": {
    "message": "Rukoo keeps the key out of this window, so nothing shown here can read it. Save config asks you first, then saves the config with the key to a file.",
    "description": "Key step on the computer: line under the config, whose key is hidden. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.keyKeptHere": {
    "message": "Rukoo keeps this key for {name} on this computer now. To run {name} somewhere else instead, remove it from this computer and make a new key.",
    "description": "Key step on the computer, once the agent runs here: line under the config, whose key now lives encrypted on this computer only. {name}: the agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.configSaved": {
    "message": "Config saved",
    "description": "Toast after the key step's config was saved to a file. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.toolsWarning": {
    "message": "{use} keeps its own tools and can use them for anyone {name} answers in a channel.",
    "description": "Key step: line under Answers with when the agent picked keeps tools of its own (Hermes, OpenClaw, a custom agent). {use}: that agent; {name}: the team chat agent. src/renderer/chat-dialogs.js (showAgentKey)"
  },
  "chat.agents.runChanged": {
    "message": "Settings > Agents changed while Rukoo asked. Run {name} again to approve it as it is now.",
    "description": "Error when Run on this computer finds that the agent it answers with changed in Settings while the approval question was open. {name}: the agent. src/renderer/chat-dialogs.js (runErrorText)"
  },
  "chat.new.title": {
    "message": "New message",
    "description": "New message dialog: title. src/renderer/chat-dialogs.js"
  },
  "chat.new.to": {
    "message": "To",
    "description": "New message dialog: label of the field with the picked people. src/renderer/chat-dialogs.js"
  },
  "chat.new.search": {
    "message": "Find people in {workspace}",
    "description": "New message dialog: placeholder of the search field. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.new.removePerson": {
    "message": "Remove {name}",
    "description": "New message dialog: accessible name of the x on a picked person. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.new.limit": {
    "message": "A conversation can have 8 people, you included.",
    "description": "New message dialog: note when eight people are picked. src/renderer/chat-dialogs.js"
  },
  "chat.new.none": {
    "message": "Nobody found",
    "description": "New message dialog: line when the search finds nobody. src/renderer/chat-dialogs.js"
  },
  "chat.new.blockedRow": {
    "message": "You blocked {name}",
    "description": "New message dialog: a person the user blocked, shown switched off with an Unblock button. {name}: that person. Android chat_new_blocked_row. src/renderer/chat-dialogs.js"
  },
  "chat.new.guestRow": {
    "message": "Guests can't get direct messages.",
    "description": "New message dialog: line under a guest's name, shown switched off. Android chat_new_guest_row. src/renderer/chat-dialogs.js"
  },
  "chat.new.nobody": {
    "message": "Nobody else is in {workspace} yet",
    "description": "New message and Add people dialogs: line when the workspace has nobody else; owners and admins get an Invite people button beside it. {workspace}: the workspace name. Android chat_new_nobody. src/renderer/chat-dialogs.js"
  },
  "chat.new.start": {
    "message": "Start conversation",
    "description": "New message dialog: button that starts the conversation. src/renderer/chat-dialogs.js"
  },
  "chat.new.open": {
    "message": "Open conversation",
    "description": "New message dialog: button when a conversation with exactly these people is open already. src/renderer/chat-dialogs.js"
  },
  "chat.new.hostNote": {
    "message": "Everyone you add can read and post right away. {host} can read direct messages, like everything in this workspace.",
    "description": "New message dialog: line under the list of people about what they and the host can read. {host}: the server's host name. src/renderer/chat-dialogs.js"
  },
  "chat.block.title": {
    "message": "Block {name}?",
    "description": "Block a person: confirmation title. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.block.body": {
    "message": "{name} can't start conversations with you in {workspace}. Every conversation you're both in closes for everyone in it, group ones too, and stays closed if you unblock. {name} isn't told, but may notice that your conversations closed. Mentions from {name} stop notifying you. You still see each other's posts in shared channels. Unblock in Workspace settings.",
    "description": "Block a person: confirmation text with what a block does: it applies to this workspace only, closes every direct message both people are in (group ones too) for everyone in it for good, the other person gets no message about it but may notice the closed conversations, and it is undone in Workspace settings. {name}: that person. {workspace}: the workspace name. Android chat_block_body. src/renderer/chat-dialogs.js"
  },
  "chat.block.confirm": {
    "message": "Block",
    "description": "Block a person: confirmation button. src/renderer/chat-dialogs.js"
  },
  "chat.block.done": {
    "message": "Blocked {name}",
    "description": "Block a person: toast after the block. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.block.unblock": {
    "message": "Unblock",
    "description": "Workspace settings and member menus: button that ends a block. src/renderer/chat-dialogs.js"
  },
  "chat.block.unblocked": {
    "message": "Unblocked {name}. Start a new conversation to talk again.",
    "description": "Workspace settings and member menus: toast after a block ends. {name}: that person. src/renderer/chat-dialogs.js"
  },
  "chat.block.list": {
    "message": "Blocked people",
    "description": "Workspace settings dialog: section heading over the people the user blocked. src/renderer/chat-dialogs.js"
  },
  "chat.block.none": {
    "message": "You haven't blocked anyone.",
    "description": "Workspace settings dialog: line when the user blocked nobody. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.title": {
    "message": "Close this conversation for everyone?",
    "description": "Close conversation in an open direct message: confirmation title. Android chat_leave_dm_title. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.body": {
    "message": "{names} can still read it, but nobody can write in it again. To stop notifications only, use Mute.",
    "description": "Close conversation in an open direct message: confirmation text. {names}: the other people in it, joined as the language lists them (\"Mila and Sanne\"). Mute is the header menu item chat.head.mute. Android chat_leave_dm_body. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.submit": {
    "message": "Close for everyone",
    "description": "Close conversation in an open direct message: confirmation button. Android chat_leave_dm_submit. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.removeTitle": {
    "message": "Remove from your list?",
    "description": "Remove from list on a closed direct message: confirmation title. Android chat_leave_dm_remove_title. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.bodyClosed": {
    "message": "You can't read it anymore after this.",
    "description": "Remove from list on a closed direct message: confirmation text. Android chat_leave_dm_body_closed. src/renderer/chat-dialogs.js"
  },
  "chat.leaveDm.removeSubmit": {
    "message": "Remove",
    "description": "Remove from list on a closed direct message: confirmation button. Android chat_leave_dm_remove_submit. src/renderer/chat-dialogs.js"
  },
  "chat.mute.done": {
    "message": "Muted {name}. No notifications or counts, even for mentions.",
    "description": "Conversation pane: toast after Mute in the header's More menu; it says that mute silences mentions too. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.mute.undone": {
    "message": "Unmuted {name}",
    "description": "Conversation pane: toast after Unmute in the header's More menu. {name}: the channel or the people in the conversation. src/renderer/chat-view.js"
  },
  "chat.leave.title": {
    "message": "Leave {workspace}?",
    "description": "Leave a workspace: confirmation title. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.leave.body": {
    "message": "You lose access to its channels and direct messages, and the group conversations you're in close for the others too. Messages you wrote stay.",
    "description": "Leave a workspace: confirmation text; leaving closes every direct message the person is in, group ones too, for everyone in it. Android chat_leave_body. src/renderer/chat-dialogs.js"
  },
  "chat.leave.submit": {
    "message": "Leave",
    "description": "Leave a workspace: confirmation button. src/renderer/chat-dialogs.js"
  },
  "chat.leave.managerFirst": {
    "message": "You're the only manager of these channels. Choose who manages each one after you.",
    "description": "Leave a workspace as the only manager of some channels: text above a picker per channel for who manages it next; the dialog's button hands them over and leaves. src/renderer/chat-dialogs.js"
  },
  "chat.leave.onlyOwnerHint": {
    "message": "Make someone else an owner first.",
    "description": "Workspace menu and Workspace settings: quiet line under the Leave workspace item, and beside the Leave workspace button, while the user is the workspace's only owner, who can't leave yet. Android chat_leave_only_owner_hint. src/renderer/chat-dialogs.js"
  },
  "chat.leave.lastOwner": {
    "message": "You're the only owner. Make someone else an owner first.",
    "description": "Leave a workspace: dialog when the user is its only owner. src/renderer/chat-dialogs.js"
  },
  "chat.leave.deleteInstead": {
    "message": "Nobody else is in {workspace}, so you can delete it instead.",
    "description": "Leave a workspace: second line of the only-owner dialog when the user is its only member, above Delete workspace. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.delete.title": {
    "message": "Delete {workspace}?",
    "description": "Delete a workspace: confirmation title. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.delete.body": {
    "message": "This deletes every channel and message in it. You can't undo this.",
    "description": "Delete a workspace: confirmation text. src/renderer/chat-dialogs.js"
  },
  "chat.delete.submit": {
    "message": "Delete workspace",
    "description": "Delete a workspace: confirmation button. src/renderer/chat-dialogs.js"
  },
  "chat.delete.onlyMember": {
    "message": "You can delete a workspace when you're its only member.",
    "description": "Workspace settings dialog: note beside the disabled Delete workspace button while Rukoo doesn't know yet who else is in the workspace (its member list hasn't loaded). States only the rule, without saying others are in it. src/renderer/chat-dialogs.js"
  },
  "chat.delete.onlyYou": {
    "message": "You can delete a workspace when you're its only member. Remove everyone else first.",
    "description": "Workspace settings dialog: note beside the disabled Delete workspace button while other members are left. src/renderer/chat-dialogs.js"
  },
  "chat.delete.done": {
    "message": "Deleted {workspace}",
    "description": "Delete a workspace: toast after the workspace was deleted. {workspace}: its name. src/renderer/chat-dialogs.js"
  },
  "chat.name.title": {
    "message": "Your name in {workspace}",
    "description": "Your name dialog: title, also the row in Workspace settings. {workspace}: the workspace name. src/renderer/chat-dialogs.js"
  },
  "chat.name.hint": {
    "message": "People in this workspace see this name. It doesn't change your mail or account name.",
    "description": "Your name dialog: hint under the field. src/renderer/chat-dialogs.js"
  },
  "chat.settings.you": {
    "message": "You",
    "description": "Workspace settings dialog: section heading about the user. src/renderer/chat-dialogs.js"
  },
  "chat.settings.role": {
    "message": "Your role",
    "description": "Workspace settings dialog: row with the user's role. src/renderer/chat-dialogs.js"
  },
  "chat.settings.host": {
    "message": "Host",
    "description": "Workspace settings dialog: section heading about the server. src/renderer/chat-dialogs.js"
  },
  "chat.settings.limits": {
    "message": "Up to {members} members per workspace on this server.",
    "description": "Workspace settings dialog: row with the server's member limit. {members}: the most members a workspace can have. src/renderer/chat-dialogs.js"
  },
  "chat.settings.invitations": {
    "message": "Invitations",
    "description": "Workspace settings dialog: section heading over the invitations. src/renderer/chat-dialogs.js"
  },
  "chat.billing.title": {
    "message": "Billing",
    "description": "Workspace settings dialog: section heading over the workspace's billing, for owners and admins when the server bills workspaces. src/renderer/chat-dialogs.js"
  },
  "chat.billing.loading": {
    "message": "Loading billing…",
    "description": "Workspace settings dialog, Billing section: shown while the billing status loads. src/renderer/chat-dialogs.js"
  },
  "chat.billing.retry": {
    "message": "Try again",
    "description": "Workspace settings dialog, Billing section: button after the billing status failed to load. src/renderer/chat-dialogs.js"
  },
  "chat.billing.statusLabel": {
    "message": "Status",
    "description": "Workspace settings dialog, Billing section: label of the row with the subscription's status pill. src/renderer/chat-dialogs.js"
  },
  "chat.billing.status.none": {
    "message": "Not set up",
    "description": "Billing status pill: the workspace has no subscription. src/renderer/chat-billing.js"
  },
  "chat.billing.status.incomplete": {
    "message": "Waiting for payment",
    "description": "Billing status pill: Checkout finished but the first payment hasn't gone through yet. src/renderer/chat-billing.js"
  },
  "chat.billing.status.trialing": {
    "message": "Trial",
    "description": "Billing status pill: the subscription is in a free trial. src/renderer/chat-billing.js"
  },
  "chat.billing.status.active": {
    "message": "Active",
    "description": "Billing status pill: the subscription is paid and running. src/renderer/chat-billing.js"
  },
  "chat.billing.status.pastDue": {
    "message": "Payment overdue",
    "description": "Billing status pill: a renewal payment failed and Stripe is retrying it. src/renderer/chat-billing.js"
  },
  "chat.billing.status.unpaid": {
    "message": "Unpaid",
    "description": "Billing status pill: Stripe stopped retrying a failed payment. src/renderer/chat-billing.js"
  },
  "chat.billing.status.paused": {
    "message": "Paused",
    "description": "Billing status pill: the subscription is paused in Stripe. src/renderer/chat-billing.js"
  },
  "chat.billing.status.canceled": {
    "message": "Ended",
    "description": "Billing status pill: the subscription was cancelled and has ended. src/renderer/chat-billing.js"
  },
  "chat.billing.status.unknown": {
    "message": "Unknown",
    "description": "Billing status pill: a status this version of Rukoo doesn't know. src/renderer/chat-billing.js"
  },
  "chat.billing.seatsLabel": {
    "message": "Paid seats",
    "description": "Billing section row label: how many seats Stripe bills. The value is a number. src/renderer/chat-billing.js"
  },
  "chat.billing.seatsToBeLabel": {
    "message": "Paid seats once set up",
    "description": "Billing section row label before billing is set up: how many seats Checkout will bill, one per member. The value is a number. src/renderer/chat-billing.js"
  },
  "chat.billing.totalLabel": {
    "message": "Monthly total",
    "description": "Billing section row label: what the workspace pays each month. src/renderer/chat-billing.js"
  },
  "chat.billing.totalToBeLabel": {
    "message": "Monthly total once set up",
    "description": "Billing section row label before billing is set up: what the workspace will pay each month. src/renderer/chat-billing.js"
  },
  "chat.billing.total": {
    "message": "{amount} a month",
    "description": "Billing section: the monthly total when the price says nothing about VAT. {amount}: the amount with its currency, such as €58.50. src/renderer/chat-billing.js"
  },
  "chat.billing.totalIncl": {
    "message": "{amount} a month, VAT included",
    "description": "Billing section: the monthly total for a price that includes VAT. {amount}: the amount with its currency, such as €58.50. src/renderer/chat-billing.js"
  },
  "chat.billing.totalExcl": {
    "message": "{amount} a month plus VAT",
    "description": "Billing section: the monthly total for a price without VAT. {amount}: the amount with its currency. src/renderer/chat-billing.js"
  },
  "chat.billing.perSeat": {
    "message": "{amount} per member a month",
    "description": "Billing section: help under the monthly total, the price of one seat, when the price says nothing about VAT. {amount}: such as €19.50. src/renderer/chat-billing.js"
  },
  "chat.billing.perSeatIncl": {
    "message": "{amount} per member a month, VAT included",
    "description": "Billing section: help under the monthly total, the price of one seat including VAT. {amount}: such as €19.50. src/renderer/chat-billing.js"
  },
  "chat.billing.perSeatExcl": {
    "message": "{amount} per member a month plus VAT",
    "description": "Billing section: help under the monthly total, the price of one seat without VAT. {amount}: the amount. src/renderer/chat-billing.js"
  },
  "chat.billing.renewsLabel": {
    "message": "Renews on",
    "description": "Billing section row label: the date the subscription renews. The value is a date. src/renderer/chat-billing.js"
  },
  "chat.billing.endsLabel": {
    "message": "Ends on",
    "description": "Billing section row label: the date a cancelled subscription ends. The value is a date. src/renderer/chat-billing.js"
  },
  "chat.billing.failedOwner": {
    "message": "The last payment failed. Update the payment method in Manage billing.",
    "description": "Billing section note for an owner when the last invoice payment failed. src/renderer/chat-billing.js"
  },
  "chat.billing.failedAdmin": {
    "message": "The last payment failed. An owner can update the payment method.",
    "description": "Billing section note for an admin when the last invoice payment failed. src/renderer/chat-billing.js"
  },
  "chat.billing.whoCounts": {
    "message": "Every person who joined is a paid seat, guests included. Agents aren't seats.",
    "description": "Billing section note before billing is set up: who counts as a paid seat. src/renderer/chat-billing.js"
  },
  "chat.billing.vacant": {
    "message": { "one": "{count} seat is vacant. Someone who joins takes it at no extra charge; if it's still vacant at renewal, it leaves the bill.", "other": "{count} seats are vacant. People who join take them at no extra charge; seats still vacant at renewal leave the bill." },
    "description": "Billing section note: members left, and their seats stay billed until renewal. {count}: the vacant seats. src/renderer/chat-billing.js"
  },
  "chat.billing.pending": {
    "message": { "one": "{count} open invitation isn't billed until someone joins with it.", "other": "{count} open invitations aren't billed until people join with them." },
    "description": "Billing section note: open invitations hold no seat. {count}: the open invitations. src/renderer/chat-billing.js"
  },
  "chat.billing.syncing": {
    "message": "Updating the seats in Stripe…",
    "description": "Billing section note: a seat change is on its way to Stripe. src/renderer/chat-billing.js"
  },
  "chat.billing.ownersOnly": {
    "message": "Only owners can change billing.",
    "description": "Billing section note for an admin, who sees billing but can't change it. src/renderer/chat-billing.js"
  },
  "chat.billing.setUp": {
    "message": "Set up billing",
    "description": "Billing section button for an owner: opens Stripe Checkout in the browser. src/renderer/chat-billing.js"
  },
  "chat.billing.manage": {
    "message": "Manage billing",
    "description": "Billing section button for an owner: opens Stripe's customer portal in the browser, for the payment method, invoices and cancelling. src/renderer/chat-billing.js"
  },
  "chat.billing.opened": {
    "message": "Stripe opened in your browser. Come back here when you're done.",
    "description": "Toast after Set up billing or Manage billing opened a Stripe page in the browser. src/renderer/chat-dialogs.js"
  },
  "chat.notify.body": {
    "message": "{name}: {text}",
    "description": "Team chat notification: body line. {name}: the author; {text}: the first 120 characters of the message, with mentions as @Name. src/main/workspaces/notify.js"
  },
  "chat.notify.reply": {
    "message": "{name} replied: {text}",
    "description": "Team chat notification: body line for a reply in a thread, which shows only in its thread; a click opens the thread at it. {name}: the author; {text}: the first 120 characters of the reply, with mentions as @Name. src/main/workspaces/notify.js"
  },
  "chat.notify.open": {
    "message": "Open",
    "description": "Team chat toast: button on an alert shown while Rukoo's window has focus; it opens the conversation at the message, and a reply in its thread, as a click on the notification does. src/renderer/app.js, src/renderer/web-shell.js"
  },
  "chat.notify.summaryTitle": {
    "message": "Team chat",
    "description": "Team chat notification: title of the summary when more than three conversations have new messages. src/main/workspaces/notify.js"
  },
  "chat.notify.summaryBody": {
    "message": { "one": "New messages in {count} conversation", "other": "New messages in {count} conversations" },
    "description": "Team chat notification: body of the summary when more than three conversations have new messages. {count}: the conversations. src/main/workspaces/notify.js"
  },
  "chat.errors.invalid": {
    "message": "The server didn't accept this. Check what you entered.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the server refused the input (400 invalid). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.invalidName": {
    "message": "Use 1 to 80 characters.",
    "description": "Team chat error, shown under a workspace, channel or display name field that the server refused (400 invalid). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.forbidden": {
    "message": "You're not allowed to do that here.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user's role doesn't allow the action (403 forbidden). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.workspaceLimit": {
    "message": "You're in as many workspaces as {host} allows.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user is in the most workspaces the server allows (403 workspace_limit). {host}: the server's host name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.workspacesFull": {
    "message": "{host} can't hold more workspaces right now.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the server holds no more workspaces (403 workspaces_full). {host}: the server's host name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.accountScope": {
    "message": "This account can only be used for team chat.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the account was made for team chat only (403 workspace_account_scope). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.goneWorkspace": {
    "message": "You're not in this workspace anymore.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user lost access to the workspace (404 with scope workspace). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.goneConversation": {
    "message": "You're not in this conversation anymore.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user lost access to the conversation (404 with scope conversation). src/renderer/chat.js (chatErrorText)"
  },
  "chat.lostUnsent": {
    "message": { "one": "{count} chat message hadn't been sent yet and was lost when Rukoo had to repair its chat storage.", "other": "{count} chat messages hadn't been sent yet and were lost when Rukoo had to repair its chat storage." },
    "description": "Team chat: toast, shown once, after a damaged chat cache was made again with unsent messages in it (contract 3.4, ChatState.lostUnsent). {count}: the messages lost. Same wording as Android's chat_lost_unsent. src/renderer/chat.js (noticeLostUnsent)"
  },
  "chat.webLostUnsentSignedOut": {
    "message": { "one": "{count} chat message hadn't been sent yet and was lost because this browser was signed out.", "other": "{count} chat messages hadn't been sent yet and were lost because this browser was signed out." },
    "description": "Team chat in the browser: toast, shown once, after this tab's sign-in ended without this tab asking (a sign-out or a sign-in to another account in another tab, or the server ending the session) and took its unsent messages with it. Also after this tab's own sign-out for messages sent while it ran, which its confirmation didn't count. Takes the place of chat.lostUnsent then. {count}: the messages lost. src/renderer/chat.js (noticeLostUnsent), src/web/host.js (settleEnding)"
  },
  "chat.errors.notFound": {
    "message": "That no longer exists.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: what the action was about no longer exists (404 without a scope). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.inviteGone": {
    "message": "This invitation was used, withdrawn or has expired. Ask for a new one.",
    "description": "Team chat error, shown in the Join a workspace dialog: the invitation was used, withdrawn or expired (410 invite_gone). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.operationConflict": {
    "message": "This message clashes with one Rukoo sent before. Discard it and write it again.",
    "description": "Team chat error, shown under an unsent message: it clashes with one Rukoo sent before (409 operation_conflict). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.archived": {
    "message": "This channel is archived.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the channel is archived (409 archived). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.nameTaken": {
    "message": "There's already a channel with that name.",
    "description": "Team chat error, shown under the channel name field: another open channel has that name (409 name_taken). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.lastOwner": {
    "message": "You're the only owner. Make someone else an owner first.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user is the workspace's only owner (409 last_owner). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.lastManager": {
    "message": "Choose a new manager first.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the user is the channel's only manager (409 last_manager). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.membersRemain": {
    "message": "Remove everyone else first.",
    "description": "Team chat error, shown in Workspace settings when deleting a workspace that still has other members (409 members_remain). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.blocked": {
    "message": "You blocked {name}. Unblock them to start a conversation.",
    "description": "Team chat error, shown in the New message dialog: the user blocked one of the people (409 blocked), shown with an Unblock action. {name}: that person. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.dmUnavailable": {
    "message": "You can't start a conversation with these people.",
    "description": "Team chat error, shown in the New message dialog: the server refused a direct message with these people (403 dm_unavailable). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentLimit": {
    "message": "{workspace} has as many agents as it can have. Remove one first.",
    "description": "Team chat error in the Add an agent dialog: the workspace reached its limit of agents (409 agent_limit). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentInDm": {
    "message": "Agents can't be in direct messages.",
    "description": "Team chat error: the server refused a direct message with an agent in it (400 agent_in_dm). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentNotManager": {
    "message": "An agent can't manage a channel.",
    "description": "Team chat error: the server refused to make an agent a channel manager or successor (400 agent_not_manager). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentBlock": {
    "message": "You can't block an agent. The person who made it, or an admin, can remove it.",
    "description": "Team chat error: the server refused to block an agent (400 agent_block). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentRole": {
    "message": "An agent's role can't change.",
    "description": "Team chat error: the server refused a workspace role change for an agent (400 agent_role). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.agentSponsorNotInChannel": {
    "message": "An agent can be in a private channel only while the person who made it is in it.",
    "description": "Team chat error: the server refused to add an agent to a private channel its sponsor isn't in (409 sponsor_not_in_channel). Shown after Couldn't add {names}. in Add people. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.dailyDms": {
    "message": "You started 20 conversations today. Try again later.",
    "description": "Team chat error, shown in the New message dialog: the user started the most direct messages allowed per day (429 with limit dailyDms). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.quota": {
    "message": "{workspace} is full.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the workspace reached a limit the server didn't name (413 quota). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.quotaMembers": {
    "message": "{workspace} has as many members as it can hold.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the workspace reached its member limit (413 quota, limit members). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.quotaConversations": {
    "message": "{workspace} can't hold more channels or conversations.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the workspace reached its limit of channels and conversations (413 quota, limit conversations). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.quotaInvites": {
    "message": "{workspace} has too many open invitations. Withdraw some first.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the workspace reached its limit of open invitations (413 quota, limit invites). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.quotaBytes": {
    "message": "{workspace} is out of space for messages.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the workspace reached its limit of stored messages (413 quota, limit bytes). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.upgrade": {
    "message": "Update Rukoo to keep using team chat on {host}.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the server needs a newer Rukoo (426). {host}: the server's host name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.webUpgrade": {
    "message": "Reload the page to keep using team chat on {host}.",
    "description": "Team chat error in the browser, shown in the dialog, message row or toast of the failed action: the server needs a newer Rukoo (426); the browser version of chat.errors.upgrade. {host}: the server's host name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.webFilesElsewhere": {
    "message": "{host} keeps its files at another address, which Rukoo in the browser can't reach. Open them in the Rukoo app.",
    "description": "Team chat error in the browser, as a toast when a file or image in a message can't be opened or downloaded: the server's operator set a separate address for files (WORKSPACE_FILES_ORIGIN), which the page may not connect to. Attach is hidden then. {host}: the server's host name. src/renderer/chat.js (chatErrorText); src/web/host.js"
  },
  "chat.errors.rateLimited": {
    "message": { "one": "Too many requests. Rukoo tries again in {count} second.", "other": "Too many requests. Rukoo tries again in {count} seconds." },
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: the server asked Rukoo to slow down (429). {count}: seconds until Rukoo tries again. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.network": {
    "message": "Rukoo can't reach {host}.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: no connection to the server. {host}: the server's host name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.signedOut": {
    "message": "You're signed out. Sign in to keep using team chat.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action: there is no Rukoo account session, or it ended (401). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.notSaved": {
    "message": "Rukoo couldn't save this message on this computer, so it wasn't sent. Free up disk space and try again.",
    "description": "Team chat error, shown under an unsent message: Rukoo couldn't store it on disk, so it didn't send it. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.webNotSaved": {
    "message": "Rukoo couldn't keep this message in the browser, so it wasn't sent. Copy its text, reload the page and send it again.",
    "description": "Team chat error in the browser, shown under an unsent message: the page couldn't store it, so it didn't send it; the browser version of chat.errors.notSaved. A reload empties the page, hence copying the text first. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.paused": {
    "message": "{workspace} is stopped. Start over to use it again.",
    "description": "Team chat error, shown in the dialog or toast of an action in a workspace Rukoo stopped (see chat.banner.paused). {workspace}: the workspace name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.mentions": {
    "message": "Someone you mentioned isn't in this conversation any more.",
    "description": "Team chat error, shown under an unsent message: the server refused it because someone it mentions left the conversation. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.rootRemoved": {
    "message": "The message you replied to is no longer available.",
    "description": "Team chat error, shown under an unsent reply in a thread: the server refused it because the thread's first message was removed meanwhile. src/renderer/chat-view.js (reasonText)"
  },
  "chat.errors.reactionLimit": {
    "message": "This message has 20 different reactions, the most it can hold.",
    "description": "Team chat error, in a toast: a 21st different emoji on a message (409 reaction_limit). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.filesOff": {
    "message": "{host} doesn't take files.",
    "description": "Team chat error, in a toast: the server has no file storage (403 files_off). {host}: the server. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.billingActive": {
    "message": "This workspace still has billing. Cancel it in Manage billing, and delete the workspace once billing has ended.",
    "description": "Team chat error: deleting a workspace whose subscription can still charge, or opening Checkout for one that has billing (409 billing_active). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.billingNone": {
    "message": "This workspace has no billing yet.",
    "description": "Team chat error: Manage billing for a workspace without a subscription (409 billing_none). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.billingUnavailable": {
    "message": "Stripe couldn't be reached. Try again in a moment.",
    "description": "Team chat error: the server couldn't reach Stripe for Checkout or the portal (502 billing_unavailable). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.fileTooLargeSize": {
    "message": "This file is larger than {size}, the most this server takes.",
    "description": "Team chat error, in a toast or under an attached file: the file is over the server's limit (413 too_large). {size}: the limit, such as \"25 MB\". src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.fileTooLarge": {
    "message": "This file is too large for this server.",
    "description": "Team chat error, in a toast or under an attached file: the file is over the server's limit (413 too_large) and Rukoo doesn't know the limit; chat.errors.fileTooLargeSize names it. src/renderer/chat.js (chatErrorText); src/main/workspaces/wire.js"
  },
  "chat.errors.quotaFiles": {
    "message": "{workspace} has no room for more files.",
    "description": "Team chat error: the workspace's file storage is full (413 quota with limit files). {workspace}: its name. src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.uploadsLimit": {
    "message": "You have 20 files waiting to be sent. Send or remove some first.",
    "description": "Team chat error: the person has 20 uploads that weren't sent yet (429 rate_limited with limit uploads). src/renderer/chat.js (chatErrorText); src/main/workspaces/wire.js"
  },
  "chat.errors.filesUnavailable": {
    "message": "A file in this message is no longer available. Attach it again.",
    "description": "Team chat error, under an unsent message and in toasts: a file it names expired, was sent already or is gone (409 files_unavailable, pending reason files). src/renderer/chat.js (chatErrorText); src/renderer/chat-view.js"
  },
  "chat.errors.uploadGone": {
    "message": "This upload stopped. Attach the file again.",
    "description": "Team chat error, under an attached file: its upload expired or was sent (409 invalid_state). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.fileExpired": {
    "message": "The file's link expired. Try again.",
    "description": "Team chat error, in a toast: a download or upload link ran out before it was used (410 expired). src/renderer/chat.js (chatErrorText)"
  },
  "chat.errors.fileUnreadable": {
    "message": "Rukoo couldn't read this file.",
    "description": "Team chat error, in a toast or under an attached file: Rukoo couldn't read a file on this computer to upload it (code unreadable). src/renderer/chat.js (chatErrorText); src/main/workspaces/wire.js"
  },
  "chat.errors.fileGone": {
    "message": "Rukoo no longer has the copy of this file that was uploaded. Remove it and attach it again.",
    "description": "Team chat error: taking an agent key out of an attached file needs the bytes that uploaded, which Rukoo can't read any more: a saved draft's file after a restart, or a picked file that was moved or deleted (code file_gone). The composer says chat.input.keyFileGone with the file's name instead. src/renderer/chat.js (chatErrorText); src/main/workspaces/wire.js"
  },
  "chat.errors.fileChanged": {
    "message": "This file changed after it was attached. Remove it and attach it again.",
    "description": "Team chat error: an attached file was edited on disk after it uploaded, so the agent key can't be taken out of the bytes that uploaded (code file_changed). The composer says chat.input.keyFileChanged with the file's name instead. src/renderer/chat.js (chatErrorText); src/main/workspaces/wire.js"
  },
  "chat.errors.webFileUnreadable": {
    "message": "Rukoo can't read this file any more. Remove it and attach it again.",
    "description": "Team chat error in the browser, in a toast or under an attached file: the browser refused to read a picked file again, which happens once the file changed or went on disk after it was picked (code unreadable). The browser version of chat.errors.fileUnreadable; the tray shows no Retry then, since only attaching it again gives the page a readable file. src/renderer/chat.js (chatErrorText), src/renderer/chat-rich.js (mountTray)"
  },
  "chat.errors.failed": {
    "message": "Something went wrong. Try again.",
    "description": "Team chat error, shown in the dialog, message row or toast of the failed action, for anything the other chat.errors keys don't cover. src/renderer/chat.js (chatErrorText)"
  },
  "chat.web.offTitle": {
    "message": "Team chat isn't turned on",
    "description": "Rukoo in the browser: title of the page when the account server has no team chat; the text under it (chat.web.offBody) names the server. src/renderer/web-shell.js (gate)"
  },
  "chat.web.offBody": {
    "message": "The Rukoo account server at {host} doesn't run team chat. Once it does, your workspaces show here.",
    "description": "Rukoo in the browser: text under chat.web.offTitle. {host}: the server's host name. src/renderer/web-shell.js (gate)"
  },
  "chat.web.unreachableTitle": {
    "message": "Rukoo can't reach {host}",
    "description": "Rukoo in the browser: title of the page when the account server didn't answer, so the page can't tell whether it has team chat. {host}: the server's host name. src/renderer/web-shell.js (gate)"
  },
  "chat.web.unreachableBody": {
    "message": "Check your connection, then try again.",
    "description": "Rukoo in the browser: text under chat.web.unreachableTitle. src/renderer/web-shell.js (gate)"
  },
  "chat.web.tryAgain": {
    "message": "Try again",
    "description": "Rukoo in the browser: button under chat.web.unreachableTitle that asks the server again. src/renderer/web-shell.js (gate)"
  },
  "chat.web.reload": {
    "message": "Reload page",
    "description": "Rukoo in the browser: button on the page that says team chat couldn't start; it reloads the page. src/renderer/web-shell.js (gate)"
  },
  "chat.web.signOut": {
    "message": "Sign out",
    "description": "Rukoo in the browser: button on the page that says the server has no team chat, while signed in. src/renderer/web-shell.js (gate)"
  },
  "chat.web.settings": {
    "message": "Settings",
    "description": "Rukoo in the browser: button on the page that says the server has no team chat or can't be reached; it opens Settings. src/renderer/web-shell.js (gate)"
  },
  "chat.web.statusOff": {
    "message": "Team chat off",
    "description": "Rukoo in the browser: status line in the sidebar foot while the server has no team chat. src/renderer/web-shell.js (footStatus)"
  },
  "chat.web.statusFailed": {
    "message": "Can't start",
    "description": "Rukoo in the browser: short status line in the sidebar foot when team chat couldn't start in this browser (for example a file it needs didn't load, or the browser is too old: chat.web.oldTitle); the page beside it says why. src/renderer/web-shell.js (gateStatus)"
  },
  "chat.web.oldTitle": {
    "message": "Rukoo doesn't work in this browser",
    "description": "Rukoo in the browser: title of the page when the browser lacks what team chat needs (an older Chrome, Edge, Firefox or Safari); the text under it is chat.web.oldBody. No buttons: nothing on the page works there. src/renderer/web-shell.js (gate)"
  },
  "chat.web.oldBody": {
    "message": "Rukoo needs Chrome or Edge 112, Firefox 119, Safari 17 or newer. Update this browser, or open this page in another one.",
    "description": "Rukoo in the browser: text under chat.web.oldTitle, also the tooltip of the sidebar's status line then. Keep the version numbers: they are the oldest versions with what the page needs. src/web/bridge.js, src/renderer/web-shell.js (gate, gateStatus)"
  },
  "chat.web.backTitle": {
    "message": "Back to conversations",
    "description": "Rukoo in the browser on a phone: tooltip and accessible name of the Back button in the title bar that goes from a conversation to the list of channels and direct messages. src/renderer/web-shell.js"
  },
  "chat.web.apps.title": {
    "message": "Get the Rukoo apps",
    "description": "Rukoo in the browser: title of the notice above the page, shown while signed in until the person closes it, that lists the Rukoo apps in the order to install them. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.intro": {
    "message": "Team chat works here in the browser. For the rest of Rukoo, install the apps in this order.",
    "description": "Rukoo in the browser: text under chat.web.apps.title; the three numbered steps follow (desktop app, phone app, Rukoo Voice). src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.dismiss": {
    "message": "Don't show again",
    "description": "Rukoo in the browser: tooltip and accessible name of the close button (an X) of the Rukoo apps notice. The browser remembers it, so the notice stays gone in every tab and after a reload. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.desktopName": {
    "message": "Rukoo on your computer",
    "description": "Rukoo in the browser, Rukoo apps notice: name of step 1, the desktop app (Windows, Mac and Linux). src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.desktopDesc": {
    "message": "Mail, calendar and meetings, with team chat beside them.",
    "description": "Rukoo in the browser, Rukoo apps notice: what the desktop app (step 1) is for, under chat.web.apps.desktopName. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.desktopDescPhone": {
    "message": "Mail, calendar and meetings, with team chat beside them. Install it on your computer.",
    "description": "Rukoo in the browser, Rukoo apps notice: chat.web.apps.desktopDesc when the page is open on a phone, where the desktop app can not be installed. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.phoneName": {
    "message": "Rukoo on your phone",
    "description": "Rukoo in the browser, Rukoo apps notice: name of step 2, Rukoo for Android. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.phoneDesc": {
    "message": "Your mail and team chat on an Android phone.",
    "description": "Rukoo in the browser, Rukoo apps notice: what Rukoo for Android (step 2) is for. Mentions Android because there is no iPhone app. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.voiceName": {
    "message": "Rukoo Voice",
    "description": "Rukoo in the browser, Rukoo apps notice: name of step 3, the dictation and meeting recording app. A product name: keep it as it is. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.voiceDesc": {
    "message": "Dictation and meeting recording for Rukoo on your computer, on Windows and on Macs with Apple silicon.",
    "description": "Rukoo in the browser, Rukoo apps notice: what Rukoo Voice (step 3) is for, and the systems it runs on: Windows, and Macs with an Apple chip (no Intel Mac build). src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadWindows": {
    "message": "Download for Windows",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 1 to the Windows installer, shown on Windows. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadMacArm": {
    "message": "Download for Apple silicon",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 1 to the Mac app for Macs with an Apple chip (M1 and later), shown on a Mac next to chat.web.apps.downloadMacIntel. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadMacIntel": {
    "message": "Download for Intel Macs",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 1 to the Mac app for Macs with an Intel processor, shown on a Mac. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadDeb": {
    "message": "Download .deb",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 1 to the Debian and Ubuntu package, shown on Linux. Keep .deb. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadAppImage": {
    "message": "Download AppImage",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 1 to the AppImage for other Linux systems, shown on Linux. Keep AppImage. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.otherSystems": {
    "message": "Other systems",
    "description": "Rukoo in the browser, Rukoo apps notice: quieter link after the download links of step 1, to every download on rukoo.io, for when the page guessed the system wrong. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.allDownloads": {
    "message": "See the downloads",
    "description": "Rukoo in the browser, Rukoo apps notice: the only link of step 1 on a phone or an unknown system; it opens the downloads on rukoo.io. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadAndroid": {
    "message": "Download for Android",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 2 to the Android app. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  },
  "chat.web.apps.downloadVoice": {
    "message": "Get Rukoo Voice",
    "description": "Rukoo in the browser, Rukoo apps notice: link in step 3 to the Rukoo Voice release page, which has the Windows and Mac downloads. src/renderer/web-shell.js (renderApps), src/renderer/web-apps.js"
  }
};
  if (typeof module === 'object' && module.exports) module.exports = messages;
  else (root.RukooLocales ||= {})['en'] = messages;
})(globalThis);
