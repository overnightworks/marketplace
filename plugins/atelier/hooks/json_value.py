"""What parsed JSON holds, and the narrowings that type it where a program of the plugin or of `scripts/` reads it,
except the printer, which runs standalone.

A narrowing that refuses a value raises `TypeError`, so a reader's handling of malformed input covers it.
"""

from __future__ import annotations

type Json = None | bool | int | float | str | list[Json] | dict[str, Json]
type JsonObject = dict[str, Json]
type Scalar = None | bool | int | float | str


def json_object(value: Json) -> JsonObject:
    if not isinstance(value, dict):
        raise TypeError(f"expected a JSON object, not {type(value).__name__}")
    return value


def json_list(value: Json) -> list[Json]:
    if not isinstance(value, list):
        raise TypeError(f"expected a JSON array, not {type(value).__name__}")
    return value


def json_collection(value: Json) -> list[Json] | JsonObject | str:
    """The value as what can be iterated and counted: a list, an object's keys or a string's characters."""
    if not isinstance(value, list | dict | str):
        raise TypeError(f"expected a JSON collection, not {type(value).__name__}")
    return value


def json_scalar(value: Json) -> Scalar:
    """The value when it is no list or object, so it can key a dict or a set."""
    if isinstance(value, list | dict):
        raise TypeError(f"expected a JSON scalar, not {type(value).__name__}")
    return value


def json_text(value: Json) -> str:
    if not isinstance(value, str):
        raise TypeError(f"expected a JSON string, not {type(value).__name__}")
    return value


def json_number(value: Json) -> int | float:
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise TypeError(f"expected a JSON number, not {type(value).__name__}")
    return value


def coerced_integer(value: Json) -> int:
    """`int(value)`, which reads a number or a numeric string."""
    if value is None or isinstance(value, list | dict):
        raise TypeError(f"expected a JSON number, not {type(value).__name__}")
    return int(value)


def json_integer(value: Json) -> int:
    """The value when it already is an integer; a numeric string or a boolean is none."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"expected a JSON integer, not {type(value).__name__}")
    return value


def text_list(value: Json) -> list[str] | None:
    """The value when it is a list of strings, else None."""
    if not isinstance(value, list):
        return None
    texts = [item for item in value if isinstance(item, str)]
    return texts if len(texts) == len(value) else None
