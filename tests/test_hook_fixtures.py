from __future__ import annotations

import pytest

from hook_fixtures import wait_for


def test_a_wait_that_runs_out_of_time_fails_naming_its_condition():
    with pytest.raises(AssertionError, match="the marker to appear"):
        wait_for(lambda: False, "the marker to appear", seconds=0)
