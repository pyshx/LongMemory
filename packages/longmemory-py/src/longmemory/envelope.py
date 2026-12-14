#      __                      __  ___
#     / /   ____  ____  ____ _/  |/  /__  ____ ___  ____  _______  __
#    / /   / __ \/ __ \/ __ `/ /|_/ / _ \/ __ `__ \/ __ \/ ___/ / / /
#   / /___/ /_/ / / / / /_/ / /  / /  __/ / / / / / /_/ / /  / /_/ /
#  /_____/\____/_/ /_/\__, /_/  /_/\___/_/ /_/ /_/\____/_/   \__, /
#                     /____/                                 /____/
#
#  cavira oss (c) 2026  -  nullure (c) 2026
#  ----------------------------------------------------------
#  file  : packages/longmemory-py/src/longmemory/errors.py
#  file  : packages/longmemory-py/src/longmemory/envelope.py
#  usage : parses stored-text replies that arrive inside one longmemory-data envelope

from __future__ import annotations

import json
from typing import Any

from .errors import LongMemoryError

_OPEN_TAG = "<longmemory-data>"
_CLOSE_TAG = "</longmemory-data>"


def _invalid(message: str) -> LongMemoryError:
    return LongMemoryError(message, code="invalid_response")


def parse_enveloped_json(text: Any) -> Any:
    """Return the JSON between the one longmemory-data pair in ``text``.

    Raises LongMemoryError when ``text`` is not a string, holds zero or several
    envelopes, or the enclosed body is not JSON.
    """
    if not isinstance(text, str):
        raise _invalid("stored-text reply is not a longmemory-data envelope")
    start = text.find(_OPEN_TAG)
    end = text.rfind(_CLOSE_TAG)
    if start < 0 or end < start or text.find(_OPEN_TAG, start + 1) >= 0 or text.find(_CLOSE_TAG) != end:
        raise _invalid("text is not one longmemory-data envelope")
    body = text[start + len(_OPEN_TAG) : end]
    if body.startswith("\n"):
        body = body[1:]
    if body.endswith("\n"):
        body = body[:-1]
    try:
        return json.loads(body)
    except json.JSONDecodeError as error:
        raise _invalid("longmemory-data envelope does not hold valid JSON") from error
