# pi-goal

A goal that outlives one assistant turn.

Normally pi stops as soon as the model replies without a tool call. With a goal set, pi keeps
asking for the next step until the model reports the goal done — and then waits for you to accept
it.

```
/goal make the failing tests pass without changing the test file
```

## Install

```bash
pi install git:github.com/brynne8/pi-goal
```

Or from a local checkout: `pi install ./pi-goal`.

Works in the pi CLI and in pi-web, which loads the same extension packages.

## Commands

| Command | Effect |
|---|---|
| `/goal <text>` | Start a goal and begin work on it. |
| `/goal` | Show the goal, its state, and the summary the model reported. |
| `/goal approve` | Accept a goal that is in review and close it. |
| `/goal reject [reason]` | Reject a result in review or continue a paused goal, optionally sending feedback to the model. The feedback appears in the transcript. |
| `/goal stop` | Abandon the goal. |

The state is also shown in the status bar: `🎯 goal` while it runs, `⏸ goal paused` when it stopped
on its own, `🎯 goal · review` when the model says it is done.

## The finish report

When the model calls `finish_goal` it states what it did and the evidence for each requirement.
In [Pi Web](https://github.com/agegr/pi-web) that report is a card of its own, registered as the
turn's *outcome*: it stays outside the folded **Process details** group, never folds itself once
you scroll past, and stays open until you close it. Accepting or sending the result back is
still yours — `/goal approve`, `/goal reject [reason]`.

## How it works

- `/goal <text>` writes a `goal` entry to the session and sends the goal as one instruction, so
  the model knows what to work towards.
- At the `agent_before_settle` boundary — the point where pi would go idle — the extension appends
  a hidden reminder and requests one more request while the goal is `active`.
- The model ends the loop by calling `finish_goal` with a summary and the evidence for each
  requirement. That moves the goal to `review` and removes the tool, so the loop stops there.
  `/goal approve` closes it; `/goal reject [reason]` returns it to `active`, with the optional
  reason sent to the model as feedback to address before it can finish again.
- The state is never a variable: every read replays the current branch of the transcript, so
  `/tree` navigation and resume restore the goal that branch actually has.

## When it stops by itself

- **You interrupted it** (Escape / Ctrl+C): the run is aborted, the boundary is skipped, and the
  goal is paused instead of re-armed.
- **The model stopped making progress**: two settle boundaries in a row without a single tool call,
  or 60 continuations in one uninterrupted stretch, pause the goal.

Both leave it in `paused`; `/goal reject` continues, `/goal stop` abandons.

## Deliberately not included

No verifier agent. `finish_goal` trusts the model's own claim — the hole this plugin closes is a
model that stops early, not one that lies. The human approval step is the whole check.
