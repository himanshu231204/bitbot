// Decides what to do with a slash command in an issue comment. Used by
// .github/workflows/issue-claim.yml; pure, so tests/repo can check it.
//   /claim            assign the issue to yourself, if nobody holds it
//   /release          give back an issue you hold
//   /assign @login    maintainers only: assign someone else
// Returns null for anything that is not a command on an open issue.
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const COMMANDS = ["/claim", "/release", "/assign"];

const HOW_TO_START = "CONTRIBUTING.md has the setup and test commands.";
const HOW_TO_STOP = "Comment `/release` if you stop, so someone else can take it.";

function plan(comment, assign = [], unassign = []) {
  return { assign, unassign, comment };
}

function mention(logins) {
  return logins.map((l) => `@${l}`).join(", ");
}

function claim(commenter, assignees) {
  if (assignees.includes(commenter)) {
    return plan(`@${commenter}, this issue is already yours.`);
  }
  if (assignees.length) {
    const holder = mention(assignees);
    return plan(`This issue is taken by ${holder}. Please pick another open issue.`);
  }
  const welcome = `Thanks @${commenter}, this issue is yours.`;
  return plan(`${welcome} ${HOW_TO_START} ${HOW_TO_STOP}`, [commenter]);
}

function release(commenter, assignees) {
  if (assignees.includes(commenter)) {
    const others = assignees.filter((l) => l !== commenter);
    if (others.length) {
      return plan(
        `You released this issue. It's still assigned to ${mention(others)}.`,
        [],
        [commenter],
      );
    }
    return plan("This issue is open for someone else to take.", [], [commenter]);
  }
  if (assignees.length) {
    return plan(`Only the person holding this issue (${mention(assignees)}) can release it.`);
  }
  return plan("Nobody holds this issue. Comment `/claim` to take it.");
}

function assign(words, isMaintainer) {
  if (!isMaintainer) {
    return plan("Only a maintainer can assign someone else. Use `/claim` to take it yourself.");
  }
  const mentions = words.filter((w) => w.startsWith("@"));
  if (mentions.length > 1) return plan("Please assign one person at a time: `/assign @login`");
  const target = (mentions[0] || "").slice(1);
  if (!LOGIN.test(target)) return plan("Usage: `/assign @login`");
  return plan(`@${target}, a maintainer assigned this issue to you. ${HOW_TO_START}`, [target]);
}

export function planCommand(input) {
  const { body, commenter, commenterType, isPullRequest, state } = input;
  const assignees = input.assignees || [];
  if (isPullRequest || state !== "open" || commenterType === "Bot") return null;
  const words = String(body || "")
    .trim()
    .split(/\s+/);
  const command = words[0].toLowerCase();
  if (!COMMANDS.includes(command)) return null;
  if (command === "/claim") return claim(commenter, assignees);
  if (command === "/release") return release(commenter, assignees);
  return assign(words, Boolean(input.isMaintainer));
}
