# First-run setup

A new profile opens on the setup wizard. It asks what you'll use Rukoo for and then shows only the steps those choices need. A rail on the left lists the steps; a step you have reached stays one click away, and nothing is set up behind your back until you continue.

| Step | Shows when | What it sets |
| --- | --- | --- |
| Welcome | always | Language and theme, at once. **Try it with sample data** adds the demo account and opens Rukoo straight away. **I have a Rukoo account** goes to the Rukoo account step. |
| What you'll use | always | Mail, Calendar and booking, Meetings and dictation, Team chat and Agent chat. The tabs you leave out are saved as [Settings → General → What Rukoo shows](tabs.md) when you continue. Agent chat has no tab; leaving it out only skips the Agent step. |
| Email | Mail, Calendar or Meetings | The provider (Google, Microsoft 365, Outlook.com, Yahoo, Exchange or Other server) and your address, then that provider's own sign-in form. With Mail chosen, also one inbox or [inbox categories](categories.md), with rules only or with Jev. Calendar and Meet run on a mail account, so they bring this step without Mail. |
| Calendar | Calendar | The calendar from your email account, or a CalDAV server on the account you just added. Calendar only, or with a [booking page](booking.md), which brings the Rukoo account step. |
| Rukoo account | Team chat, a booking page, or "I have a Rukoo account" | First what the server can and can't read: account data is end-to-end encrypted, a workspace's host can read team chat, and a booking page's free and busy times are public. Then join with an invitation link, create an account, sign in, or not now. |
| Agent | Agent chat | Claude Code or Codex on this computer, which the step marks as found or not found, Hermes or OpenClaw on a server, or later. Then the starting [permission level](agents.md#permission-level): Ask, or Auto ("Ask before sending or deleting"). Full stays in Settings. |
| Rukoo Voice | Meetings | Why [Rukoo Voice](../voice/README.md) is a separate app, the steps for this computer's system and the downloads from rukoo.io. The card under them follows Voice's connection as it changes: waiting, connecting, connected with the two meeting privacy switches, or which app needs an update. **Install later** goes on without it. On Linux the step says Voice doesn't run there yet. |
| Ready | always | A recap and **Open Rukoo**. Without a mail account, and without team chat to open in, it offers **Open with sample data** and **Connect email** instead. |

Inbox categories and Jev are set up when you open Rukoo, so the first sort runs once there is mail to sort. A profile that went through the wizard doesn't get the "What's new in Rukoo 2.1" guide, which asks the same questions for people who used Rukoo before 2.1.

Add email account in Settings → Accounts, and the setup page a tab opens when it needs a mail account, still show the plain provider grid with the same sign-in forms. The Google form keeps its import of your own Google sign-in setup behind **Advanced**, with a link to the [help center's guide](https://help.rukoo.io/mail/google-sign-in/).

The wizard lives in `src/renderer/setup.js` (`startWizard`), with its step plan in `src/renderer/setup-plan.js`. `test/setup-plan.test.js` checks the plan and `test/e2e/onboarding.spec.js` the wizard in the app.
