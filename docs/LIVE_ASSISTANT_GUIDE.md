# Using Live Assistant

Live Assistant listens to a call, writes down what is said and suggests answers in a small popup. This page is for the person using it. How it works inside is in [the module document](modules/LIVE_ASSISTANT.md).

Follow the rules of the interview or meeting, and ask for permission where it is needed.

## Before the first call

If Nestor opens in Job Finder, click **Job Finder** at the top and choose **Live Assistant**. You can practice by typing as soon as AI works.

### Choose a connection

**Downloaded Mac app** — Open the Apple Silicon disk image, drag Nestor into Applications and launch it. In **Settings → AI**, choose **Add key** for your provider, then **Connect** and **Test connection**. A first connection selects a default model. The provider may charge for requests. A Codex subscription alone doesn’t provide the API key. Developer connections are available only in development builds.

**Running from source with Codex** — Follow the [build prerequisites](../README.md#building-from-source) and run `pnpm install`. Install the official CLI with `npm install -g @openai/codex` if needed. If you’re already signed in, skip the login command.

```sh
codex login
NESTOR_LIVE_LOCAL_CLI=codex pnpm desktop:dev
```

This command opens Live Assistant directly. On a fresh profile it selects Codex for live and after-call work. No proxy or environment file is required. In **Settings → AI → Developer connections**, press **Test** beside Codex. If you previously chose another tool, check both **Live answers** and **After the call**. [Per-task choices](AI_PROVIDER_SETUP.md#developer-connections-live-assistant) take priority.

### Try it by typing

Choose **New call**. If you see **Choose a model**, select a chat model. A custom connection can also list models that only generate images. You can skip the speech download.

Type a question in **Prep chat** to keep it with the call. For a mock interview, choose **Practice with me → Ask the first question**. Use **Finish and get feedback** before closing the practice window. Closing it clears that practice round.

To start a call with typing only, open **Call setup**, turn off **Your microphone** and **Call audio**, then press **Start**. If you want to come back before starting, give the call a name. You can find it later under **Search by name** as a **Prep draft**.

### Test my setup

Choose **New call → Test my setup** or open it in **Settings → Audio & access**. Pick any check. Nothing starts a call or goes into call history.

- Speak for **Test microphone** and play someone talking for **Test call audio**. Check the words Nestor heard from each source.
- Put a window with sample content behind Nestor. **Preview window** shows a local screenshot. Click the thumbnail to inspect it. The preview stays on this computer.
- **Test connection** checks the answer model for this call. **Test image support** sends a generated color chart to the screenshot model. Your AI provider may charge for these tests.
- Under **Test a shortcut**, click **Test** and press a saved shortcut within ten seconds. Its action won’t run.

### Check sound and start

1. On a Mac, open **Settings → Audio & access → Mac permissions**. Allow Screen & System Audio Recording for screenshots and sound from a selected app. Allow Microphone if you want your own words transcribed. Look for **Nestor** when installed, or the launching terminal, editor or **Electron** when developing. Quit and reopen if macOS asks. Accessibility is optional for typing from another app and showing speaker names.
2. In **Settings → Audio & access**, choose the running meeting app or **All apps**. Download the English speech model (about 542 MB) under **Transcription**. Once installed, play a voice in the meeting app for **Test call audio**. Speak for **Test microphone** if enabled.
3. Press **New call → Start**. Check the first-call switches before choosing **Agree and start**.

**One Chrome or Edge tab only** — Select **Browser meeting tab** as the call source and choose **Set up extension**. The first pairing also lets Job Finder switch to that browser if needed. To opt out, select **Job Finder → Settings → App & device → Built-in browser only**. After starting the call, choose Nestor in the meeting tab’s Extensions menu. Extension setup is also under **Settings → General → Advanced**. Skip it for app or computer audio.

### Screenshots in Zen or another meeting app

For Google Meet in Zen, use the Mac’s audio or choose Zen as the call source. Leave **Browser meeting tab** for Chrome and Edge. In **Settings → Audio & access → Mac permissions**, check **Screen & System Audio Recording** for screenshots.

Bring the window showing the shared screen to the front on the same display as the popup. Click the camera (**Screenshot**) or press **Option+Shift+X** to attach a picture without sending it. On macOS 14 or later, a window spanning two displays is cropped to the popup’s display. Click the thumbnail or **1 picture** to check it. **Full display** means Nestor captured that entire display. Check it for private content before sending. Choose how to send it to an AI that accepts images.

- **Answer with picture** sends the screenshot with the one question waiting in **Ask first**. It appears when the question has no picture, you have one image attached and the text box is empty. Plain **Answer** leaves your draft alone.
- **Enter** or the send arrow sends the picture with anything you type in the box.
- On macOS 14 or later, **Option+Shift+S** sends the front window immediately. On older Macs, use the camera and review the entire display before sending.

**For automatic spoken answers only**, click the mode at the top of the popup, choose **Automatic** and turn off **Automatic screenshots**. The camera still works. You can also change this switch in **Call setup**, **Quick settings** or **Settings → General**. Changing modes or choosing a window keeps your choice. Earlier pictures you sent may remain in the AI’s call context.

The **Automatic screenshots** switch starts on. In **Ask first** or **Automatic**, allow the meeting window when prompted or use **… → Quick settings → Meeting window → Choose a window**. Native window pictures require macOS 14 or later.

To check the AI separately from Mac capture, open **Settings → AI → Advanced → Screenshots → Test image support**. The test uses a generated color chart.

## From Prep to Review

Open a scheduled interview, select a saved **Prep draft** or choose **New call**.

1. If **Prep** needs a connection, click **Choose a model**. You can practice and type questions before downloading the speech model. Under **Choose what Nestor uses**, leave **This prep chat** on to include the last six questions and answers in live suggestions. Switch it off to leave them out.
2. **Open meeting** opens the meeting link. Join there, then choose **Start** in Nestor. The popup and the main window show the same live suggestions.
3. **End call** opens **Review**. **Conversation** lets you read what was said and what Nestor suggested. Expand **Call timing** to compare caption processing with the time from an AI request to its first text. Neither number measures the entire pause after a spoken question.
4. In **Write-up**, choose **Write summary** to ask your AI provider for a recap. If there’s no transcript, the recap covers your private questions and notes. Choose **Write again** to replace an existing summary. For more practice, return to **Prep**.

## Who starts an answer

Click the mode at the top of the popup to switch during a call. Click the listening status beside it to read the latest transcript.

In **Automatic**, the question fills in as the other person speaks, in both the popup and the main chat. You can keep reading the previous answer while you wait.

The line below the question explains the wait. **Still talking…** means Nestor hears more speech. If the speaker pauses mid-sentence, the words stay visible with **Waiting for the rest of the question…**. **Checking the question…** means Nestor is deciding whether those words need an answer or belong to the previous question. **Waiting for a pause…** means an answer is being held in case the speaker continues. **Waiting for AI…** means the reply hasn’t started yet.

| Mode                    | What happens                                      |
| ----------------------- | ------------------------------------------------- |
| **Ask first** (default) | Nestor shows each question. You press **Answer**. |
| **Automatic**           | Nestor answers their questions by itself.         |
| **On demand**           | Nestor only answers when you ask.                 |

## On or off at the start

| On                                                    | Off until you turn it on             |
| ----------------------------------------------------- | ------------------------------------ |
| Your microphone and the call's sound                  | Stealth                              |
| Send what I say                                       | The shortcut bar                     |
| Pictures of a connected meeting, for screen questions | Speaker names                        |
| Two questions to ask, when they invite some           | Meeting chat                         |
| The popup opens with the call                         | Sending only the shared screen       |
| Hide from screen share                                | Looking up the company's other roles |
| Reminders, and a write-up after interviews            | The browser extension                |

**Ask first** and **Automatic** may send unclear speech to the AI to check whether it’s a question. Turning off **Send what I say** leaves microphone transcription on. Turn off **Your microphone** in Audio to stop it. When you ask for a summary, or a call ends with automatic write-up enabled for it, Nestor sends the full transcript, notes and private questions to your AI provider.

Local copies of pictures sent to your AI are deleted after 7 days by default, unless you keep one.

## Four things that sound alike

- **Hide from screen share** asks your computer to leave Nestor out of what you share. Some apps still show it, so check your share preview.
- **Hide the popup** puts it away until the next question.
- **Hide everything** puts all of Nestor away until you bring it back.
- **Stealth** leaves the popup in view but out of the way: clicks go through it, and the page in front keeps the keyboard. Use the shortcuts to work with it.

## Shortcuts

They work during a call, in any app. On a Mac, Alt is Option (⌥).

| Keys                 | What they do                                         |
| -------------------- | ---------------------------------------------------- |
| Alt+Shift+A          | Answer what they said so far                         |
| Alt+Shift+Enter      | Answer the waiting question                          |
| Alt+Shift+X          | Attach a screenshot for review before sending        |
| Alt+Shift+S          | Send a screenshot of the front window immediately    |
| Alt+Shift+T          | Type to Nestor without leaving the meeting, or stop  |
| Alt+Shift+Up or Down | Scroll the answers                                   |
| Alt+Shift+H          | Hide the popup until the next question, or show it   |
| Alt+Shift+V          | Hide everything until you bring it back              |
| Alt+Shift+K          | Stealth on or off                                    |
| Alt+Shift+L          | Show or hide the shortcut bar, a small list of these |
| Alt+Shift+E, twice   | Quit Nestor                                          |

The keyboard button beside **Settings** shows all of them. To change one, open **Settings → Popup & shortcuts**, click it and press the new keys.
