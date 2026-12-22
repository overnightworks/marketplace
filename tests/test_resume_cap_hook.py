from __future__ import annotations

import json
from pathlib import Path

import pytest

from hook_fixtures import fire_hook
from script_under_test import HOOKS_DIRECTORY, load_script


resume_cap = load_script("resume_cap", HOOKS_DIRECTORY)

CAP = resume_cap.CONTEXT_LIMIT_TOKENS
OVER_CAP = CAP + 100_000
TURN_CAP_MESSAGE = f"{resume_cap.TURN_CAP_PHRASE.capitalize()}."

SESSION = "session-one"
AGENT = "a0123456789abcdef"
SMALL_USAGE = {"input_tokens": 10, "cache_read_input_tokens": 20, "cache_creation_input_tokens": 30, "output_tokens": 40}


def assistant_line(usage: object) -> dict[str, object]:
    return {"type": "assistant", "message": {"usage": usage}}


def usage_of_total(total: int) -> dict[str, int]:
    return {**SMALL_USAGE, "input_tokens": total - 90}


def usage_limit_stop_line() -> dict[str, object]:
    """The entry the runtime writes itself when the usage limit stops an agent."""
    return {"type": "assistant", "message": {"model": "<synthetic>", "usage": dict.fromkeys(SMALL_USAGE, 0)}}


COMPACTED = [assistant_line(SMALL_USAGE), {"type": "system", "subtype": "compact_boundary"}, assistant_line(SMALL_USAGE)]
FINISHED = {"finished": True}


class Subagents:
    """A session directory beside its transcript, holding the transcripts and meta files of subagents."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
        self.directory = root / SESSION / "subagents"
        self.directory.mkdir(parents=True)
        self.monkeypatch = monkeypatch
        self.capsys = capsys
        self.transcript_path = root / f"{SESSION}.jsonl"

    def arrange(self, lines: list[object] | str | None, meta: object | str | None, agent: str = AGENT) -> None:
        if lines is not None:
            text = lines if isinstance(lines, str) else "\n".join(json.dumps(line) for line in lines)
            (self.directory / f"agent-{agent}.jsonl").write_text(text)
        if meta is not None:
            (self.directory / f"agent-{agent}.meta.json").write_text(meta if isinstance(meta, str) else json.dumps(meta))

    def send(self, to: str, message: str = "Revise the plan.") -> dict[str, object]:
        return fire_hook(
            resume_cap, self.monkeypatch, self.capsys, "PreToolUse", SESSION,
            transcript_path=str(self.transcript_path), tool_name="SendMessage", tool_input={"to": to, "message": message},
        )


@pytest.fixture
def subagents(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> Subagents:
    return Subagents(tmp_path, monkeypatch, capsys)


def decision(output: dict[str, object]) -> str:
    specific = output["hookSpecificOutput"]
    assert specific["hookEventName"] == "PreToolUse"
    return specific["permissionDecision"]


# Each case is (transcript lines, meta file, recipient, message); the recipient defaults to the arranged agent.
REFUSED = {
    "context one token over the cap": ([assistant_line(usage_of_total(CAP + 1))], FINISHED, AGENT, "Revise."),
    "agent past the cap that the usage limit stopped": (
        [assistant_line(usage_of_total(OVER_CAP)), usage_limit_stop_line()], FINISHED, AGENT, "Revise."
    ),
    "agent stopped by the usage limit before the model reported a size": (
        [usage_limit_stop_line()], FINISHED, AGENT, "Revise."
    ),
    "compacted agent that reports a small context": (COMPACTED, FINISHED, AGENT, "Revise."),
    "usage with a missing field": ([assistant_line({"input_tokens": 1})], FINISHED, AGENT, "Revise."),
    "usage that is not numbers": ([assistant_line(dict.fromkeys(SMALL_USAGE, "many"))], FINISHED, AGENT, "Revise."),
    "transcript without an assistant line": ([{"type": "user"}], FINISHED, AGENT, "Revise."),
    "transcript with a broken line": ("not json", FINISHED, AGENT, "Revise."),
    "transcript that is not an object per line": ("[1]", FINISHED, AGENT, "Revise."),
    "finished agent whose transcript is missing": (None, FINISHED, AGENT, "Revise."),
    "message that only mentions the turn-cap phrase": (
        [assistant_line(usage_of_total(OVER_CAP))], FINISHED, AGENT, f"Please {resume_cap.TURN_CAP_PHRASE}."
    ),
}
PASSED = {
    "context exactly at the cap": ([assistant_line(usage_of_total(CAP))], FINISHED, AGENT, "Revise."),
    "last assistant line counts, not an earlier larger one": (
        [assistant_line(usage_of_total(OVER_CAP)), assistant_line(SMALL_USAGE)], FINISHED, AGENT, "Revise."
    ),
    "agent within the cap that the usage limit stopped": (
        [assistant_line(SMALL_USAGE), usage_limit_stop_line()], FINISHED, AGENT, "Revise."
    ),
    "running agent past the cap": ([assistant_line(usage_of_total(OVER_CAP))], {"finished": False}, AGENT, "Revise."),
    "agent whose meta file is missing": ([assistant_line(usage_of_total(OVER_CAP))], None, AGENT, "Revise."),
    "agent whose meta file is broken": ([assistant_line(usage_of_total(OVER_CAP))], "{", AGENT, "Revise."),
    "agent whose meta file is no object": ([assistant_line(usage_of_total(OVER_CAP))], "[]", AGENT, "Revise."),
    "turn-cap message to an agent past the cap": (
        [assistant_line(usage_of_total(OVER_CAP))], FINISHED, AGENT, TURN_CAP_MESSAGE
    ),
    "turn-cap message that starts with whitespace": (
        [assistant_line(usage_of_total(OVER_CAP))], FINISHED, AGENT, f"  \n{TURN_CAP_MESSAGE}"
    ),
    "recipient that is no id of this session": ([assistant_line(usage_of_total(OVER_CAP))], FINISHED, "bbbbbbbbbbbbbbbbb", "Revise."),
}


@pytest.mark.parametrize("case", REFUSED)
def test_refuses_a_resume_of_a_finished_subagent_that_is_over_or_unreadable(subagents: Subagents, case: str) -> None:
    lines, meta, recipient, message = REFUSED[case]
    subagents.arrange(lines, meta)

    output = subagents.send(recipient, message)

    assert decision(output) == "deny"
    reason = output["hookSpecificOutput"]["permissionDecisionReason"]
    assert "HEAD.md, Steps" in reason
    assert "fresh agent" in reason


@pytest.mark.parametrize("case", PASSED)
def test_passes_a_message_that_is_no_resume_past_the_cap(subagents: Subagents, case: str) -> None:
    lines, meta, recipient, message = PASSED[case]
    subagents.arrange(lines, meta)

    assert subagents.send(recipient, message) == {}


@pytest.mark.parametrize("recipient", ["reviewer", "abc"])
def test_passes_a_message_to_a_name_even_when_a_finished_subagent_past_the_cap_bears_it(
    subagents: Subagents, recipient: str
) -> None:
    subagents.arrange([assistant_line(usage_of_total(OVER_CAP))], FINISHED, agent=recipient)

    assert subagents.send(recipient) == {}


def test_resumes_nothing_for_an_agent_of_another_session(subagents: Subagents, tmp_path: Path) -> None:
    other = tmp_path / "other-session" / "subagents"
    other.mkdir(parents=True)
    (other / f"agent-{AGENT}.meta.json").write_text(json.dumps(FINISHED))
    (other / f"agent-{AGENT}.jsonl").write_text(json.dumps(assistant_line(usage_of_total(OVER_CAP))))

    assert subagents.send(AGENT) == {}

